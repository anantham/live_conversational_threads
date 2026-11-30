// Test intent (tests/intent/live-map-availability.md): the live map's status pill covers nothing. Every button
// on the canvas header, "Graph view" included, is what a press at its centre reaches, with the longest pill
// the page shows, at desktop and phone width. A saved synthetic conversation stands in for a recording.
import { test, expect } from '@playwright/test';
import { mockSiteApi } from './siteApi.js';

const id = '00000000-0000-4000-8000-0000000000e2';
const tokens = [{ text: 'Hello there.', speaker: 'S1', startMs: 0, endMs: 900 }, { text: ' Synthetic words about a garden.', speaker: 'S2', startMs: 1000, endMs: 4000 }];
const text = tokens.map(token => token.text).join('');
// What createRecordingThreads makes of these words; the page's own validator reads it back on open.
const map = JSON.parse('{"format":"lct.threads","format_version":2,"conversation_id":"00000000-0000-4000-8000-0000000000e2","conversation_title":"Synthetic garden","executive_summary":"","recorded_at":"1970-01-01T00:00:00.001Z","transcription_complete":true,"graph_data":[{"id":"m","semantic_level":1,"semantic_type":"chunk","node_name":"A synthetic moment","source_ref":{"utterance_ids":["utterance-0001"]},"summary":"Two synthetic turns about a garden.","source_excerpt":"Hello there."}],"edge_schema":{"version":1,"directed":true,"endpoint_space":"graph_data.id"},"edges":[],"argument_topology":{"status":"not_run","version":"unknown"},"source_tokens":[{"text":"Hello there.","speaker":"S1","start_ms":0,"end_ms":900},{"text":" Synthetic words about a garden.","speaker":"S2","start_ms":1000,"end_ms":4000}],"utterances":[{"id":"utterance-0001","sequence_number":1,"speaker_id":"S1","text":"Hello there.","timestamp_start":0,"timestamp_end":0.9,"duration_seconds":0.9},{"id":"utterance-0002","sequence_number":2,"speaker_id":"S2","text":" Synthetic words about a garden.","timestamp_start":1,"timestamp_end":4,"duration_seconds":3}],"full_transcript":"Hello there. Synthetic words about a garden.","transcript_source":"verbatim","coverage":{"total_turns":2,"covered_turns":1,"pct":50,"auditable":true}}');
const saved = { id, version: 1, recording: { id, startedAt: 1, transcribe: true, retention: 'local' }, audio: null, stage: 'stopped', updatedAt: 1, segments: [],
  transcript: { finalText: text, partialText: '', finalTokens: tokens, partialTokens: [] }, map };

async function open(page) {
  const site = await mockSiteApi(page, { '/api/cloud/map/status': { body: { available: false, personal_available: false, attempt_limit_reached: false, personal: true, audience: 'public',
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
  }), saved);
  await page.goto(`/new?local=${id}`);
  await expect(page.getByLabel('Live map', { exact: true })).toContainText('Map is busy · checking again');
  return site;
}
/** What the pill overlaps: the visible buttons outside it whose box it intersects. */
const covered = page => page.evaluate(() => {
  const pill = document.querySelector('[aria-label="Live map"] > div');
  const a = pill.getBoundingClientRect();
  return [...document.querySelectorAll('button, a[href], summary, h2')].filter(node => !pill.contains(node) && node.checkVisibility()).filter(node => {
    const b = node.getBoundingClientRect();
    return b.width > 1 && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  }).map(node => node.textContent.trim() || node.getAttribute('aria-label'));
});

for (const [name, width, height] of [['desktop', 1280, 800], ['phone', 375, 812]]) {
  test(`the live map pill covers no control at ${name} width`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const site = await open(page);
    const pill = page.getByLabel('Live map', { exact: true });
    // The longest label a recording can show, which cannot be reached here without a microphone.
    await pill.locator('[title]').evaluate(node => { node.firstChild.nodeValue = 'Mapping next · 12,345 new words'; });
    expect(await covered(page)).toEqual([]);
    const graphView = page.getByRole('button', { name: 'Graph view' });
    await graphView.click({ timeout: 4000 }); // a real click: Playwright refuses when something else would receive it
    await expect(page.getByRole('button', { name: 'Landscape' })).toBeVisible();
    expect(await covered(page)).toEqual([]);
    await page.getByRole('button', { name: 'Landscape' }).click({ timeout: 4000 });
    await expect(graphView).toBeVisible();
    // The pill and the two top-bar icons are all inside the window, and its own action works.
    for (const part of [pill, page.getByRole('button', { name: 'AI map', exact: true }), page.getByRole('button', { name: 'More options' })]) {
      const box = await part.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await pill.getByRole('button', { name: 'See why' }).click({ timeout: 4000 });
    await expect(page.getByText('Map making is busy: a request just started')).toBeVisible();
    await site.expectClean();
  });
}
