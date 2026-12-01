// Test intent: tests/intent/limit-yes-and-copy-together.md. The built Site, a fake microphone, a stand-in for Soniox,
// synthetic keys and words, and the browser's clock moved by hand.
import { Buffer } from 'node:buffer';
import { test, expect } from '@playwright/test';
import { fakeMicrophone, openWithOwnKeys, ownKeys } from './ownKeysRecording.js';
import { mockSiteApi } from './siteApi.js';

test.use(fakeMicrophone);
const dialog = page => page.locator('dialog');
const stop = page => page.getByRole('button', { name: 'Stop recording' });
const ended = page => page.locator('footer').getByText('Recording stopped at its time limit. Nothing after that was recorded.');
const heard = page => expect(page.getByText('We talk about a synthetic garden').first()).toBeVisible({ timeout: 15_000 });
async function record(page, { maps, promise = true }) {
  await page.getByRole('button', { name: 'Start session' }).click();
  if (promise) await dialog(page).getByLabel('I will only record people who have agreed to this.').check();
  if (maps) await dialog(page).getByLabel(/^Make maps while I record/).check();
  await dialog(page).getByRole('button', { name: 'Start transcription' }).click();
  await expect(stop(page)).toBeVisible(); await heard(page);
}

test('at 320 px the dialog says the limit, asks both questions, and all of it can be reached', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { site } = await openWithOwnKeys(page, ['anthropic', 'gemini']);
  await page.getByRole('button', { name: 'Start session' }).click();
  for (const part of [dialog(page).locator('#recording-consent-limit'), dialog(page).getByLabel('I will only record people'), dialog(page).getByLabel(/^Make maps while I record/), dialog(page).getByRole('button', { name: 'Start transcription' })]) {
    await part.scrollIntoViewIfNeeded(); await expect(part).toBeInViewport({ ratio: 1 });
  }
  await expect(dialog(page).locator('#recording-consent-limit')).toHaveText('The recording stops by itself after at most 5 minutes, pauses not counted, or 2 MiB of audio.');
  expect(await dialog(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await site.expectClean();
});

test('when only the question about maps is open, the limit is still said', async ({ page }) => {
  const { site } = await openWithOwnKeys(page);
  await record(page, { maps: false }); await stop(page).click();
  await ownKeys(page, ['anthropic', 'gemini']); await page.goto('/new');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(dialog(page).getByLabel('I will only record people')).toHaveCount(0);
  await expect(dialog(page).locator('#recording-consent-limit')).toBeVisible(); await expect(dialog(page).getByLabel(/^Make maps/)).not.toBeChecked();
  await site.expectClean();
});

test('after a no, no words go out: recording, pause, resume, the stop at the limit, and the next recording', async ({ page }) => {
  await page.clock.install();
  const { site, sent } = await openWithOwnKeys(page);
  await record(page, { maps: false });
  await page.clock.runFor(60_000);
  await page.getByRole('button', { name: 'Pause recording' }).click();
  await page.clock.runFor(60_000);
  await page.getByRole('button', { name: 'Resume recording' }).click();
  await expect(page.getByRole('button', { name: 'Pause recording' })).toBeEnabled({ timeout: 15_000 });
  await page.clock.runFor(240_000);
  await expect(ended(page)).toBeVisible({ timeout: 15_000 });
  await page.clock.runFor(120_000);
  expect(sent).toEqual([]);
  page.on('dialog', question => question.accept());
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(stop(page)).toBeVisible(); await expect(dialog(page)).toHaveCount(0); await heard(page);
  await expect(ended(page)).toHaveCount(0); // the new recording has its own
  await page.clock.runFor(60_000);
  expect(sent).toEqual([]);
  await site.expectClean();
});

for (const [name, refuse] of [['is being made', false], ['failed', true]]) {
  test(`after a yes, a map under way when the limit ends the recording does not hide the limit: that map ${name}`, async ({ page }) => {
    await page.clock.install();
    const { site, sent, say } = await openWithOwnKeys(page, ['anthropic'], { quiet: true });
    let release;
    await page.route('**/api/cloud/map/generate', async route => { sent.push(route.request().postDataJSON()); await new Promise(resolve => { release = resolve; }); await route.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"synthetic refusal"}' }).catch(() => {}); });
    await page.getByRole('button', { name: 'Start session' }).click();
    await dialog(page).getByLabel('I will only record people').check(); await dialog(page).getByLabel(/^Make maps/).check();
    await dialog(page).getByRole('button', { name: 'Start transcription' }).click();
    await expect(page.getByText(/^4:\d\d left$/)).toBeVisible();
    await page.clock.runFor(275_000); expect(sent).toEqual([]);
    say(); await heard(page); await page.clock.runFor(3_000);
    await expect.poll(() => sent.length, { timeout: 15_000 }).toBe(1);
    await page.clock.runFor(30_000);
    await expect(ended(page)).toBeVisible({ timeout: 15_000 });
    if (refuse) { release(); await expect(page.getByText('synthetic refusal').or(page.getByText('Last map did not finish')).first()).toBeVisible(); }
    await expect(ended(page)).toBeInViewport({ ratio: 1 });
    expect(sent[0].routes.map(route => route.backend)).toEqual(['anthropic']);
    expect(sent).toHaveLength(1); if (!refuse) release();
    await site.expectClean();
  });
}

const map = JSON.parse('{"format":"lct.threads","format_version":2,"conversation_id":"00000000-0000-4000-8000-0000000000e2","conversation_title":"Synthetic garden","executive_summary":"","recorded_at":"1970-01-01T00:00:00.001Z","transcription_complete":true,"graph_data":[{"id":"m","semantic_level":1,"semantic_type":"chunk","node_name":"A synthetic moment","source_ref":{"utterance_ids":["utterance-0001"]},"summary":"Two synthetic turns about a garden.","source_excerpt":"Hello there."}],"edge_schema":{"version":1,"directed":true,"endpoint_space":"graph_data.id"},"edges":[],"argument_topology":{"status":"not_run","version":"unknown"},"source_tokens":[{"text":"Hello there.","speaker":"S1","start_ms":0,"end_ms":900},{"text":" Synthetic words about a garden.","speaker":"S2","start_ms":1000,"end_ms":4000}],"utterances":[{"id":"utterance-0001","sequence_number":1,"speaker_id":"S1","text":"Hello there.","timestamp_start":0,"timestamp_end":0.9,"duration_seconds":0.9},{"id":"utterance-0002","sequence_number":2,"speaker_id":"S2","text":" Synthetic words about a garden.","timestamp_start":1,"timestamp_end":4,"duration_seconds":3}],"full_transcript":"Hello there. Synthetic words about a garden.","transcript_source":"verbatim","coverage":{"total_turns":2,"covered_turns":1,"pct":50,"auditable":true}}');
const id = '00000000-0000-4000-8000-0000000000e2';
const tokens = [{ text: 'Hello there.', speaker: 'S1', startMs: 0, endMs: 900 }, { text: ' Synthetic words about a garden.', speaker: 'S2', startMs: 1000, endMs: 4000 }];
const saved = { id, version: 1, recording: { id, startedAt: 1, transcribe: true, retention: 'local' }, audio: null, stage: 'stopped', updatedAt: 1, segments: [],
  transcript: { finalText: tokens.map(token => token.text).join(''), partialText: '', finalTokens: tokens, partialTokens: [] }, map };
test('"Explore map" asks nothing about the saved copy of the same conversation, and leaves it', async ({ page }) => {
  const site = await mockSiteApi(page, { '/api/cloud/map/status': { body: { available: false, personal_available: false, attempt_limit_reached: false, personal: true, audience: 'public', providers: { openrouter: { enabled: true, model: 'synthetic/model', provider: 'synthetic', fallback_models: [] } } } } });
  await page.goto('/browse');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'mine.threads', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...map, conversation_title: 'My own version' })) });
  const library = () => page.evaluate(() => new Promise(resolve => { const open = indexedDB.open('lct_threads_library'); open.onsuccess = () => { const all = open.result.transaction('artifacts').objectStore('artifacts').getAll(); all.onsuccess = () => { open.result.close(); resolve(all.result.map(row => [row.id, row.bundle.conversation_title])); }; }; }));
  await expect.poll(library).toEqual([[id, 'My own version']]);
  await page.goto('/privacy');
  await page.evaluate(record => new Promise((resolve, reject) => {
    const request = indexedDB.open('lct_recorded_conversations', 2);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('conversations', { keyPath: 'id' }).createIndex('recentAudioImports', ['audioCacheTime', 'audioCacheKey']);
      request.result.createObjectStore('chunks', { keyPath: ['recordingId', 'segment', 'index'] }).createIndex('recordingId', 'recordingId');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => { const tx = request.result.transaction('conversations', 'readwrite'); tx.objectStore('conversations').put(record); tx.oncomplete = () => { request.result.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
  }), saved);
  await page.goto(`/new?local=${id}`);
  page.on('dialog', question => question.accept());
  await page.getByRole('button', { name: 'Explore map' }).click();
  await expect(page).toHaveURL(/\/view/); await expect(page.getByText('Synthetic garden').first()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await library()).toEqual([[id, 'My own version']]);
  await site.expectClean();
});
