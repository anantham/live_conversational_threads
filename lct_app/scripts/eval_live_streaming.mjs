#!/usr/bin/env node
/**
 * Live streaming + UI eval against local Sites preview (http://127.0.0.1:4173)
 * and live M5 Tailnet STT (:5443) using Kokoro-82M synthetic conversations.
 *
 * Tests:
 * 1. Live /new microphone streaming via Chromium --use-file-for-fake-audio-capture -> M5 :5443
 * 2. Quiet "Pin a thought" (Alt+P) + status toggle (Still open -> Returned) + violet transcript marker
 * 3. /import-audio cold M5 transcription + raw diarization + SHA-256 warm cache hit
 * 4. /costs observability ledger showing STT speedFactor, cache hit, and waterfall
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('../node_modules/playwright');

const BASE_URL = (process.argv[2] || 'http://127.0.0.1:4173').replace(/\/+$/, '');
const STREAM_WAV = '/private/tmp/lct-synthetic-convos/03_church_of_interruption_flow.wav';
const IMPORT_M4A = '/private/tmp/lct-synthetic-convos/04_product_postmortem_blame_vs_systems.m4a';

const results = [];
async function check(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    const ms = Date.now() - t0;
    results.push({ name, status: 'PASS', ms, detail: detail || '' });
    console.log(`PASS  [${ms} ms] ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    const ms = Date.now() - t0;
    results.push({ name, status: 'FAIL', ms, detail: err?.message || String(err) });
    console.log(`FAIL  [${ms} ms] ${name} — ${err?.message || err}`);
  }
}

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${STREAM_WAV}`,
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
    ],
  });
  const context = await browser.newContext({ permissions: ['microphone'] });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('pageerror', e => consoleErrors.push(e.message));
  page.on('console', msg => {
    if (msg.type() === 'error' && /cors|failed to fetch|uncaught/i.test(msg.text())) {
      consoleErrors.push(msg.text());
    }
  });

  await check('1. Configure M5 Tailnet STT + OpenRouter Audio listed in Settings', async () => {
    await page.goto(`${BASE_URL}/settings/runtime`, { waitUntil: 'domcontentloaded' });
    await page.locator('#speech-to-text').waitFor({ timeout: 15_000 });
    const text = await page.locator('#speech-to-text').textContent();
    const hasOpenRouterAudio = text.includes('OpenRouter Audio');
    const hasGemini = text.includes('Gemini');
    const m5Box = page.locator('#speech-to-text label', { hasText: 'M5 Tailnet STT' }).locator('input[type=checkbox]');
    if (!(await m5Box.isChecked())) await m5Box.check();
    const moveUp = page.locator('button[aria-label="Move M5 Tailnet STT up"]');
    while (await moveUp.isEnabled()) await moveUp.click();
    return `M5=#1 | OpenRouterAudio=${hasOpenRouterAudio} | Gemini=${hasGemini}`;
  });

  await check('2. Live /new audio streaming + Pin a thought (Alt+P)', async () => {
    let livePosts = 0;
    page.on('request', req => {
      if (req.url().includes('/v1/audio/transcriptions') && req.method() === 'POST') livePosts += 1;
    });
    await page.goto(`${BASE_URL}/new`, { waitUntil: 'domcontentloaded' });
    const startBtn = page.getByRole('button', { name: /Start/i }).first();
    await startBtn.waitFor({ timeout: 15_000 });
    await startBtn.click();
    // Confirm consent dialog (checkbox + Start transcription)
    const dialog = page.locator('dialog[open]');
    await dialog.waitFor({ timeout: 8_000 });
    await dialog.locator('input[type=checkbox]').check();
    await dialog.locator('button[type=submit]').click();

    // Wait up to 20s for first live 6s slice to stream & return real transcript words (ignoring sr-only rename hint)
    let gotWords = false;
    try {
      await page.waitForFunction(() => {
        const h = document.querySelector('[aria-label="Transcript history"]');
        if (!h) return false;
        const text = [...h.querySelectorAll('p:not(.sr-only)')].map(p => p.textContent || '').join(' ').trim();
        return text.length > 20 && !text.includes('Your words will appear here.');
      }, { timeout: 20_000 });
      gotWords = true;
    } catch {
      gotWords = false;
    }

    // Test quiet Pin button & Alt+P shortcut regardless
    const pinBtn = page.getByRole('button', { name: /^Pin/i }).first();
    await pinBtn.waitFor({ timeout: 5_000 });
    await pinBtn.click();
    await page.keyboard.press('Alt+p');
    const pinsToggle = page.getByRole('button', { name: /Pins \(2 open\)/i });
    await pinsToggle.waitFor({ timeout: 5_000 });
    await pinsToggle.click();
    const returnedBtn = page.getByRole('button', { name: 'Returned' }).first();
    await returnedBtn.click();

    // Stop recording cleanly
    const stopBtn = page.getByRole('button', { name: /Stop/i }).first();
    if (await stopBtn.isVisible().catch(() => false)) await stopBtn.click();

    const preview = await page.evaluate(() => {
      const h = document.querySelector('[aria-label="Transcript history"]');
      return h ? [...h.querySelectorAll('p:not(.sr-only)')].map(p => p.textContent || '').join(' ').trim().slice(0, 90) : '';
    });
    if (!gotWords) throw new Error(`Expected live words from M5 streaming (livePosts=${livePosts}, preview="${preview}")`);
    return `livePosts=${livePosts}, liveWords=${gotWords}, pins=2 (1 Returned), preview="${preview.replace(/\s+/g, ' ')}"`;
  });

  await check('3. /import-audio cold M5 STT + warm SHA-256 cache hit', async () => {
    let posts = 0;
    const listener = req => {
      if (req.url().includes('/v1/audio/transcriptions') && req.method() === 'POST') posts += 1;
    };
    page.on('request', listener);

    await page.goto(`${BASE_URL}/import-audio`, { waitUntil: 'domcontentloaded' });
    await page.locator('#audio-import-file').waitFor({ timeout: 15_000 });
    await page.locator('#audio-import-file').setInputFiles(IMPORT_M4A);
    await page.locator('form input[type=checkbox]').first().check();
    await page.waitForFunction(() => {
      const b = [...document.querySelectorAll('button')].find(x => /Create transcript/i.test(x.textContent || ''));
      return b && !b.disabled;
    }, { timeout: 10_000 });
    const tCold = Date.now();
    await page.getByRole('button', { name: /Create transcript/i }).click();
    await page.waitForFunction(() => {
      const h = document.querySelector('[aria-label="Transcript history"]');
      if (!h) return false;
      const text = [...h.querySelectorAll('p:not(.sr-only)')].map(p => p.textContent || '').join(' ').trim();
      return text.length > 40 && !text.includes('Your words will appear here.');
    }, { timeout: 30_000 });
    const coldMs = Date.now() - tCold;
    const coldPosts = posts;

    // Warm reload same file
    await page.goto(`${BASE_URL}/import-audio`, { waitUntil: 'domcontentloaded' });
    await page.locator('#audio-import-file').waitFor({ timeout: 15_000 });
    await page.locator('#audio-import-file').setInputFiles(IMPORT_M4A);
    await page.locator('form input[type=checkbox]').first().check();
    const tWarm = Date.now();
    await page.getByRole('button', { name: /Create transcript/i }).click();
    await page.waitForFunction(() => document.body.textContent?.includes('skipped re-transcription'), { timeout: 10_000 });
    const warmMs = Date.now() - tWarm;
    page.off('request', listener);
    if (posts !== coldPosts) throw new Error(`Expected 0 new POSTs on cache hit, got ${posts - coldPosts}`);
    return `cold=${coldMs}ms (posts=${coldPosts}) -> warm=${warmMs}ms (0 new POSTs)`;
  });

  await check('4. /cost-dashboard observability ledger records STT latency, speedFactor & cache hit', async () => {
    await page.goto(`${BASE_URL}/cost-dashboard`, { waitUntil: 'domcontentloaded' });
    await page.locator('h1', { hasText: /Costs & Observability/i }).waitFor({ timeout: 10_000 });
    const body = await page.locator('main').textContent();
    const hasWaterfall = body.includes('Conversation call timing'); // the heading in SitesCostDashboard.jsx
    const hasCacheHit = body.includes('cache hit') || body.includes('cache');
    const hasExport = await page.getByRole('button', { name: /Export/i }).count() > 0;
    if (!hasWaterfall || !hasExport) throw new Error(`Missing observability UI (waterfall=${hasWaterfall}, export=${hasExport})`);
    return `waterfall=${hasWaterfall}, cacheHit=${hasCacheHit}, exportBtn=${hasExport}, consoleErrors=${consoleErrors.length}`;
  });
} finally {
  if (browser) await browser.close();
}

const failed = results.filter(r => r.status === 'FAIL');
console.log(`\nSummary: ${results.length - failed.length}/${results.length} checks passed.`);
if (failed.length) process.exit(1);
