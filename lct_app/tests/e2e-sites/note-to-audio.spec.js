// Test intent: tests/intent/note-to-audio.md
// The built Site with a real browser store and real recorded slices: a note leads to its words, its line in the
// transcript, and its moment of the audio. All content is synthetic; siteApi.js fails any other request.
import { test, expect } from '@playwright/test';
import { mockSiteApi } from './siteApi.js';

const ID = '00000000-0000-4000-8000-0000000000ab';
const TONES = [300, 600, 900, 1200];
const status = { '/api/cloud/map/status': { body: { available: false, providers: {} } } };
test.beforeEach(({ page }) => { page.on('dialog', dialog => dialog.accept()); });

/** Real recordings, one per tone, each by its own recorder, as the live M5 session makes them. */
const record = page => page.evaluate(async tones => {
  const context = new AudioContext(), tone = context.createOscillator(), out = context.createMediaStreamDestination();
  tone.connect(out); tone.start(); await context.resume();
  const parts = [];
  for (const hz of tones) {
    tone.frequency.value = hz;
    parts.push(await new Promise(resolve => {
      const chunks = [], recorder = new MediaRecorder(out.stream, { mimeType: 'audio/webm;codecs=opus' });
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = async () => resolve(btoa(String.fromCharCode(...new Uint8Array(await new Blob(chunks).arrayBuffer()))));
      recorder.start(); setTimeout(() => recorder.stop(), 1500);
    }));
  }
  return parts;
}, TONES);

// Slice k is spoken `gap` seconds apart: more than its own length, as after a pause.
async function save(page, slices, { gap = 10, offsets = true } = {}) {
  await page.evaluate(async ({ id, slices, gap, offsets }) => {
    const words = ['Harbour plan.', 'Boats and ropes.', 'The storm.', 'Going home.'];
    const transcript = { finalText: words.join('\n'), partialText: '', partialTokens: [], finalTokens: words.map((text, i) => ({ text: (i ? '\n' : '') + text, speaker: i % 2 ? 'segment-2:1' : '1', startMs: i * gap * 1000 + 200, endMs: i * gap * 1000 + 1200 })) };
    const map = { format: 'lct.threads', format_version: 2, conversation_id: id, conversation_title: 'Synthetic harbour', executive_summary: '',
      graph_data: words.map((_, i) => ({ id: `moment-${i}`, semantic_level: 1, semantic_type: 'chunk', node_name: `Note ${i}`, summary: 'Synthetic.', source_ref: { utterance_ids: [`utterance-000${i + 1}`] } })),
      edges: [], edge_schema: { version: 1, directed: true, endpoint_space: 'graph_data.id' },
      utterances: words.map((text, i) => ({ id: `utterance-000${i + 1}`, text, speaker_id: i % 2 ? 'segment-2:1' : '1', sequence_number: i + 1, timestamp_start: i * gap + 0.2, timestamp_end: i * gap + 1.2 })), full_transcript: words.join('\n'), conversation_threads: [], built_by: [] };
    const blobs = slices.map(base64 => new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))]));
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('lct_recorded_conversations', 2);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('conversations', { keyPath: 'id' }).createIndex('recentAudioImports', ['audioCacheTime', 'audioCacheKey']);
        request.result.createObjectStore('chunks', { keyPath: ['recordingId', 'segment', 'index'] }).createIndex('recordingId', 'recordingId');
      };
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(['conversations', 'chunks'], 'readwrite');
    tx.objectStore('conversations').put({ id, version: 1, revision: 'r', title: 'Synthetic harbour', stage: 'stopped', updatedAt: 2, transcript, map,
      recording: { id, startedAt: 1, transcribe: true, retention: 'local' },
      segments: blobs.map((blob, i) => ({ number: i + 1, mimeType: 'audio/webm', complete: true, bytes: blob.size, ...(offsets ? { offsetMs: i * gap * 1000 } : {}) })) });
    blobs.forEach((blob, i) => tx.objectStore('chunks').put({ recordingId: id, segment: i + 1, index: 0, mimeType: 'audio/webm', blob }));
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    db.close();
  }, { id: ID, slices, gap, offsets });
  await page.goto(`/new?local=${ID}`);
}

/** The tone under the player's position, from the audio the player itself holds. */
const heard = page => page.evaluate(async () => {
  const element = document.querySelector('audio'), at = element.currentTime;
  const whole = await new AudioContext().decodeAudioData(await (await fetch(element.src)).arrayBuffer());
  const samples = whole.getChannelData(0), rate = whole.sampleRate, from = Math.floor(at * rate) + 1;
  let turns = 0;
  for (let i = from; i < from + rate / 10; i += 1) if ((samples[i - 1] < 0) !== (samples[i] < 0)) turns += 1;
  return { at, hz: Math.round(turns * 5 / 100) * 100 };
});
const settled = page => expect.poll(() => page.evaluate(() => { const a = document.querySelector('audio'); return Boolean(a) && a.readyState >= 2 && !a.seeking && a.currentTime > 0.05; })).toBe(true);
const note = n => page => page.getByRole('button', { name: `Note ${n}`, exact: true });

for (const [size, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 375, height: 812 }]]) {
  test(`a note leads to its words, its line and its moment of the audio, across pauses (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const site = await mockSiteApi(page, status);
    await page.goto('/privacy');
    await save(page, await record(page));
    const idea = page.getByRole('complementary', { name: 'Selected idea' });
    for (const n of [2, 1]) { // the landscape shows three notes at a time
      await note(n)(page).click();
      await expect(idea).toContainText(['Harbour plan.', 'Boats and ropes.', 'The storm.', 'Going home.'][n]);
      await idea.getByRole('button', { name: `Play from 0:${n}0` }).click();
      await settled(page);
      await page.evaluate(() => document.querySelector('audio').pause());
      const { at, hz } = await heard(page);
      expect(hz, `at ${at}`).toBe(TONES[n]);
      await idea.getByRole('button', { name: new RegExp(`0:${n}0`) }).last().click();
      const line = page.getByRole('region', { name: 'Transcript history' }).locator('[aria-current="true"]');
      await expect(line).toHaveCount(1);
      await expect(line).toContainText(['', 'Boats and ropes.', 'The storm.'][n]);
      await expect(line).toBeInViewport();
      await idea.getByRole('button', { name: 'Close idea' }).click();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    await site.expectClean();
  });
}

test('a minimized transcript is expanded to show the line', async ({ page }) => {
  const site = await mockSiteApi(page, status);
  await page.goto('/privacy');
  await save(page, await record(page));
  await page.getByRole('button', { name: 'Collapse transcript' }).click();
  await note(2)(page).click();
  await page.getByRole('complementary', { name: 'Selected idea' }).getByRole('button', { name: /0:20/ }).last().click();
  await expect(page.getByRole('region', { name: 'Transcript history' }).locator('[aria-current="true"]')).toContainText('The storm.');
  await site.expectClean();
});

for (const [kind, options, n] of [['with the place of each slice', { gap: 10 }, 2], ['older, without it', { gap: 1.5, offsets: false }, 2]]) {
  test(`the map viewer plays a recording of many slices from a note (${kind})`, async ({ page }) => {
    const site = await mockSiteApi(page, status);
    await page.goto('/privacy');
    await save(page, await record(page), options);
    await page.locator('footer').getByRole('button', { name: 'Explore map' }).click();
    await note(n)(page).click();
    await settled(page);
    const { at, hz } = await heard(page);
    expect(hz, `at ${at}`).toBe(TONES[n]);
    await expect(page.locator('[data-playhead-active="true"]').filter({ hasText: 'The storm.' }).first()).toBeVisible();
    await site.expectClean();
  });
}
