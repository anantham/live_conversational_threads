// Test intent (tests/intent/recording-screen-clean.md): opening a saved conversation adds no line to the
// screen (owner, 2026-11-30). Measured in a real browser, because a class name says nothing about what is
// drawn: the announcement takes no room, the space above the canvas is the same as while recording, and the
// microphone, which the removed line spoke about, is never asked for. An audio-only recording has nothing on
// the canvas, so its audio opens in Files; otherwise it would look like a new page. Synthetic recordings.
import { test, expect } from '@playwright/test';
import { mockSiteApi } from './siteApi.js';

const id = '00000000-0000-4000-8000-0000000000e3';
const tokens = [{ text: 'Hello there.', speaker: '1', startMs: 0, endMs: 900 }, { text: ' Synthetic words about a garden.', speaker: '2', startMs: 1000, endMs: 4000 }];
const text = tokens.map(token => token.text).join('');
const saved = stage => ({ id, version: 1, recording: { id, startedAt: 1, transcribe: true, retention: 'local' }, audio: null, stage, updatedAt: 1, segments: [],
  transcript: { finalText: text, partialText: '', finalTokens: tokens, partialTokens: [] }, map: null });

async function open(page, record, audio = '') {
  await page.addInitScript(() => {
    window.__micAsked = 0;
    const devices = navigator.mediaDevices;
    if (devices) devices.getUserMedia = () => { window.__micAsked += 1; return Promise.reject(new DOMException('Not in this test', 'NotAllowedError')); };
  });
  const site = await mockSiteApi(page, { '/api/cloud/map/status': { body: { available: true, personal_available: true, attempt_limit_reached: false, personal: true, audience: 'public',
    providers: { openrouter: { enabled: true, model: 'synthetic/model', provider: 'synthetic', fallback_models: [] } } } } });
  await page.goto('/privacy');
  await page.evaluate(({ record, audio }) => new Promise((resolve, reject) => {
    const request = indexedDB.open('lct_recorded_conversations', 2);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('conversations', { keyPath: 'id' }).createIndex('recentAudioImports', ['audioCacheTime', 'audioCacheKey']);
      request.result.createObjectStore('chunks', { keyPath: ['recordingId', 'segment', 'index'] }).createIndex('recordingId', 'recordingId');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction(['conversations', 'chunks'], 'readwrite');
      tx.objectStore('conversations').put(record);
      if (audio) tx.objectStore('chunks').put({ recordingId: record.id, segment: 1, index: 0, mimeType: 'audio/webm', blob: new Blob([audio], { type: 'audio/webm' }) });
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), { record, audio });
  await page.goto(`/new?local=${id}`);
  return site;
}

for (const [name, width, height] of [['desktop', 1280, 800], ['phone', 375, 812]]) for (const stage of ['stopped', 'recording']) {
  test(`opening a conversation saved as ${stage} adds no line to the screen at ${name} width`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const site = await open(page, saved(stage));
    await expect(page.getByText('Synthetic words about a garden.').first()).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Conversation tools' })).toBeHidden();
    const status = page.getByRole('status').filter({ hasText: 'Opened from this device.' });
    await expect(status).toHaveText('Opened from this device. Your microphone is off.');
    const drawn = await status.evaluate(node => { const box = node.getBoundingClientRect(); return { width: box.width, height: box.height }; });
    expect(drawn.width).toBeLessThanOrEqual(1); expect(drawn.height).toBeLessThanOrEqual(1);
    // The words cannot run out of that box, and there is no second copy of them.
    expect(await status.evaluate(node => { const style = getComputedStyle(node); return `${style.overflow} ${style.clipPath}`; })).toBe('hidden inset(50%)');
    await expect(page.getByText('Opened from this device')).toHaveCount(1);
    // Only its padding is left of the strip that held the line (polled: the saved keys are read a moment later).
    await expect.poll(() => status.evaluate(node => node.parentElement.getBoundingClientRect().height)).toBeLessThanOrEqual(16);
    await expect(page.getByRole('button', { name: 'Start session' })).toBeEnabled();
    expect(await page.evaluate(() => window.__micAsked)).toBe(0);
    await site.expectClean();
  });
}

for (const [name, width, height] of [['desktop', 1280, 800], ['phone', 375, 812]]) for (const [stage, sentence] of [['stopped', 'Captured audio preserved.'], ['recording', 'Partial audio preserved.']]) {
  test(`an audio-only recording saved as ${stage} opens its audio at ${name} width`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const bytes = 'synthetic audio';
    const site = await open(page, { ...saved(stage), recording: { id, startedAt: 1, transcribe: false, retention: 'local' },
      transcript: { finalText: '', partialText: '', finalTokens: [], partialTokens: [] }, segments: stage === 'stopped' ? [{ number: 1, complete: true, bytes: bytes.length }] : [] }, bytes);
    const tools = page.getByRole('complementary', { name: 'Conversation tools' });
    await expect(tools.getByText(sentence)).toBeVisible();
    await expect(tools.locator('audio')).toBeVisible();
    // One that was cut off can be resumed (lct_app/tests/intent/pause-and-resume.md); Resume is never under the panel.
    await expect(page.getByRole('button', { name: stage === 'stopped' ? 'Start session' : 'Resume recording' })).toBeEnabled();
    expect(await page.evaluate(() => window.__micAsked)).toBe(0);
    await tools.getByRole('button', { name: 'Close tools' }).click();
    await expect(tools).toBeHidden();
    await site.expectClean();
  });
}
