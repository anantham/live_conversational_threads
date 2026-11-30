// Test intent (tests/intent/recording-screen-clean.md): opening a saved conversation adds no line to the
// screen (owner, 2026-11-30). Measured in a real browser, because a class name says nothing about what is
// drawn: the announcement takes no room, the space above the canvas is the same as while recording, and the
// microphone, which the removed line spoke about, is never asked for. A synthetic saved conversation.
import { test, expect } from '@playwright/test';
import { mockSiteApi } from './siteApi.js';

const id = '00000000-0000-4000-8000-0000000000e3';
const tokens = [{ text: 'Hello there.', speaker: '1', startMs: 0, endMs: 900 }, { text: ' Synthetic words about a garden.', speaker: '2', startMs: 1000, endMs: 4000 }];
const text = tokens.map(token => token.text).join('');
const saved = stage => ({ id, version: 1, recording: { id, startedAt: 1, transcribe: true, retention: 'local' }, audio: null, stage, updatedAt: 1, segments: [],
  transcript: { finalText: text, partialText: '', finalTokens: tokens, partialTokens: [] }, map: null });

async function open(page, stage) {
  await page.addInitScript(() => {
    window.__micAsked = 0;
    const devices = navigator.mediaDevices;
    if (devices) devices.getUserMedia = () => { window.__micAsked += 1; return Promise.reject(new DOMException('Not in this test', 'NotAllowedError')); };
  });
  const site = await mockSiteApi(page, { '/api/cloud/map/status': { body: { available: true, personal_available: true, attempt_limit_reached: false, personal: true, audience: 'public',
    providers: { openrouter: { enabled: true, model: 'synthetic/model', provider: 'synthetic', fallback_models: [] } } } } });
  await page.goto('/privacy');
  await page.evaluate(record => new Promise((resolve, reject) => {
    const request = indexedDB.open('lct_recorded_conversations', 2);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('conversations', { keyPath: 'id' }).createIndex('recentAudioImports', ['audioCacheTime', 'audioCacheKey']);
      request.result.createObjectStore('chunks', { keyPath: ['recordingId', 'segment', 'index'] }).createIndex('recordingId', 'recordingId');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction('conversations', 'readwrite');
      tx.objectStore('conversations').put(record);
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), saved(stage));
  await page.goto(`/new?local=${id}`);
  await expect(page.getByText('Synthetic words about a garden.').first()).toBeVisible();
  return site;
}

for (const [name, width, height] of [['desktop', 1280, 800], ['phone', 375, 812]]) for (const stage of ['stopped', 'recording']) {
  test(`opening a conversation saved as ${stage} adds no line to the screen at ${name} width`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const site = await open(page, stage);
    const status = page.getByRole('status').filter({ hasText: 'Opened from this device.' });
    await expect(status).toHaveText('Opened from this device. Your microphone is off.');
    const drawn = await status.evaluate(node => { const box = node.getBoundingClientRect(); return { width: box.width, height: box.height }; });
    expect(drawn.width).toBeLessThanOrEqual(1); expect(drawn.height).toBeLessThanOrEqual(1);
    // Only its padding is left of the strip that held the line.
    const strip = await status.evaluate(node => node.parentElement.getBoundingClientRect().height);
    expect(strip).toBeLessThanOrEqual(16);
    await expect(page.getByRole('button', { name: 'Start session' })).toBeEnabled();
    expect(await page.evaluate(() => window.__micAsked)).toBe(0);
    await site.expectClean();
  });
}
