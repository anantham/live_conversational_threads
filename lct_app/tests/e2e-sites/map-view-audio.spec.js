// Test intent: tests/intent/map-view-download-audio.md
// The built Site with a real browser store: a saved recording is reopened, its map explored, and its audio
// downloaded from the map view. All content is synthetic; siteApi.js fails any other request.
import { test, expect } from '@playwright/test';
import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { mockSiteApi } from './siteApi.js';

const ID = '00000000-0000-4000-8000-0000000000aa';
const transcript = { finalText: 'Synthetic words about a garden.', partialText: '', partialTokens: [], finalTokens: [{ text: 'Synthetic words about a garden.', speaker: 'S1', startMs: 0, endMs: 900 }] };
const map = {
  format: 'lct.threads', format_version: 2, conversation_id: ID, conversation_title: 'Synthetic garden', executive_summary: '',
  graph_data: [{ id: 'moment', semantic_level: 1, semantic_type: 'chunk', node_name: 'Garden watering', source_ref: { utterance_ids: ['utterance-0001'] } }],
  edges: [], edge_schema: { version: 1, directed: true, endpoint_space: 'graph_data.id' },
  utterances: [{ id: 'utterance-0001', text: 'Synthetic words about a garden.', speaker_id: 'S1', sequence_number: 1, start_time: 0, end_time: 0.9 }], full_transcript: 'Synthetic words about a garden.',
};
const part = (number, text, complete = true) => ({ number, text, complete });

/** Store a recording the way the recording page does: one record, and each part as two chunks. */
async function saveRecording(page, parts, { stage = 'stopped', source, at = '/new' } = {}) {
  await page.goto('/privacy');
  await page.evaluate(async ({ id, transcript, map, parts, stage, source }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('lct_recorded_conversations', 2);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('conversations', { keyPath: 'id' }).createIndex('recentAudioImports', ['audioCacheTime', 'audioCacheKey']);
        request.result.createObjectStore('chunks', { keyPath: ['recordingId', 'segment', 'index'] }).createIndex('recordingId', 'recordingId');
      };
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(['conversations', 'chunks'], 'readwrite');
    const whole = p => p.bytes ? new Blob([Uint8Array.from(atob(p.bytes), c => c.charCodeAt(0))]) : new Blob([p.text]);
    tx.objectStore('conversations').put({ id, version: 1, revision: 'r', title: 'Synthetic garden', stage, updatedAt: 2, transcript, map,
      recording: { id, startedAt: 1, transcribe: true, retention: 'local', ...(source ? { source } : {}) },
      segments: parts.filter(p => p.complete).map(p => ({ number: p.number, mimeType: 'audio/webm', complete: true, bytes: whole(p).size })) });
    for (const p of parts) for (const [index, blob] of [whole(p).slice(0, 5), whole(p).slice(5)].entries()) tx.objectStore('chunks').put({ recordingId: id, segment: p.number, index, mimeType: 'audio/webm;codecs=opus', blob });
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    db.close();
  }, { id: ID, transcript, map, parts, stage, source });
  await page.goto(`${at}?local=${ID}`);
}
async function explore(page) {
  await page.locator('footer').getByRole('button', { name: 'Explore map' }).click();
  await expect(page.getByText('Map copy · kept in this view · not saved')).toBeVisible();
}
async function downloaded(page, press) {
  const [download] = await Promise.all([page.waitForEvent('download'), press()]);
  return [download.suggestedFilename(), await readFile(await download.path())];
}
// Reopening a saved recording saves its map again, and leaving during that save asks first. The answer is yes.
test.beforeEach(({ page }) => { page.on('dialog', dialog => dialog.accept()); });

const status = { '/api/cloud/map/status': { body: { available: false, providers: {} } } };

test('one part is one press and downloads whole', async ({ page }) => {
  const site = await mockSiteApi(page, status);
  await saveRecording(page, [part(1, 'first part bytes')]);
  await explore(page);
  await expect(page.getByText('Audio saved in this browser', { exact: true })).toBeVisible();
  expect(await downloaded(page, () => page.getByRole('button', { name: 'Download audio', exact: true }).click())).toEqual([`recording-${ID}.webm`, Buffer.from('first part bytes')]);
  await site.expectClean();
});

/** Real recordings, one per tone, each by its own recorder, as the live M5 session makes them. Returns [base64, ms]. */
const record = (page, tones, ms) => page.evaluate(async ({ tones, ms }) => {
  const context = new AudioContext(), tone = context.createOscillator(), out = context.createMediaStreamDestination();
  tone.connect(out); tone.start(); await context.resume();
  const parts = [];
  for (const hz of tones) {
    tone.frequency.value = hz;
    parts.push(await new Promise(resolve => {
      const chunks = [], recorder = new MediaRecorder(out.stream, { mimeType: 'audio/webm;codecs=opus' });
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = async () => resolve(btoa(String.fromCharCode(...new Uint8Array(await new Blob(chunks).arrayBuffer()))));
      recorder.start(); setTimeout(() => recorder.stop(), ms);
    }));
  }
  return parts;
}, { tones, ms });

test('slices of a live recording come out as one file that plays through, in order, with its length', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const site = await mockSiteApi(page, status);
  await page.goto('/privacy');
  const tones = [300, 600, 900, 1200, 1500, 1800];
  const slices = await record(page, tones, 900);
  const singly = await page.evaluate(async list => { const context = new AudioContext(); let total = 0; for (const item of list) total += (await context.decodeAudioData(Uint8Array.from(atob(item), c => c.charCodeAt(0)).buffer)).duration; return total; }, slices);
  await saveRecording(page, slices.map((bytes, i) => ({ number: i + 1, bytes, complete: true })));
  await explore(page);
  const button = page.getByRole('button', { name: 'Download audio', exact: true });
  await button.focus();
  const [name, file] = await downloaded(page, () => page.keyboard.press('Enter'));
  expect(name).toBe(`recording-${ID}.webm`);
  await expect(button).toBeFocused();
  const played = await page.evaluate(async base64 => {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const element = new Audio(URL.createObjectURL(new Blob([bytes], { type: 'audio/webm' })));
    await new Promise((resolve, reject) => { element.onloadedmetadata = resolve; element.onerror = () => reject(new Error('not playable')); });
    const stated = element.duration, whole = await new AudioContext().decodeAudioData(bytes.buffer.slice(0)), samples = whole.getChannelData(0), rate = whole.sampleRate;
    const heard = [];
    for (let at = 0; at + rate / 10 <= samples.length; at += rate / 10) { let turns = 0; for (let i = at + 1; i < at + rate / 10; i++) if ((samples[i - 1] < 0) !== (samples[i] < 0)) turns++; heard.push(Math.round(turns * 5 / 300) * 300); }
    element.muted = true; element.playbackRate = 8; await element.play(); await new Promise((resolve, reject) => { element.onended = resolve; element.onerror = () => reject(new Error('stopped')); });
    return { stated, decoded: whole.duration, heard, end: element.currentTime };
  }, file.toString('base64'));
  expect(played.heard.filter((hz, i, all) => hz && hz !== all[i - 1])).toEqual(tones);
  expect(Math.abs(played.stated - played.decoded)).toBeLessThan(0.1);
  expect(Math.abs(played.decoded - singly)).toBeLessThan(0.1); // nothing lost, nothing doubled
  expect(Math.abs(played.end - played.stated)).toBeLessThan(0.1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  for (const control of [button, page.getByRole('button', { name: 'Download map' })]) {
    const box = await control.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(320); expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await site.expectClean();
});

test('a last slice stopped too soon to hold audio does not turn the recording into a zip', async ({ page }) => {
  const site = await mockSiteApi(page, status);
  await page.goto('/privacy');
  const slices = [...await record(page, [300, 600], 700), ...await record(page, [900], 0)];
  expect(slices[2].length).toBeLessThan(300);
  await saveRecording(page, slices.map((bytes, i) => ({ number: i + 1, bytes, complete: true })));
  await explore(page);
  const [name] = await downloaded(page, () => page.getByRole('button', { name: 'Download audio', exact: true }).click());
  expect(name).toBe(`recording-${ID}.webm`);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await site.expectClean();
});

test('parts that cannot be joined come whole in one zip, and the bar says so', async ({ page }) => {
  const site = await mockSiteApi(page, status);
  await saveRecording(page, [part(1, 'not a recording 1'), part(2, 'not a recording 2', false)]);
  await explore(page);
  const [name, file] = await downloaded(page, () => page.getByRole('button', { name: 'Download partial audio', exact: true }).click());
  expect(name).toBe(`recording-${ID}.zip`);
  for (const content of ['not a recording 1', 'not a recording 2', `recording-${ID}-part-1.webm`, `recording-${ID}-part-2.webm`]) expect(file.includes(content)).toBe(true);
  await expect(page.getByRole('alert').filter({ hasText: 'could not be joined' })).toBeVisible();
  await site.expectClean();
});

test('a recording without stored audio says so; a YouTube transcript says nothing', async ({ page }) => {
  const site = await mockSiteApi(page, status);
  await saveRecording(page, []);
  await explore(page);
  await expect(page.getByText('No audio saved in this browser')).toBeVisible();
  await expect(page.getByRole('button', { name: /audio/i })).toHaveCount(0);
  await saveRecording(page, [], { source: 'youtube-import' });
  await explore(page);
  await page.waitForTimeout(500);
  await expect(page.getByText(/audio saved/i)).toHaveCount(0);
  await site.expectClean();
});
