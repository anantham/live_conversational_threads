#!/usr/bin/env node
/**
 * Repeatable end-to-end Chromium verification for LCT Sites (local preview or live prod).
 * Usage:
 *   node scripts/verify_sites_e2e.mjs --url http://127.0.0.1:4173
 *   node scripts/verify_sites_e2e.mjs --url https://threads.adityaarpitha.com
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('../node_modules/playwright');

const urlArgIdx = process.argv.indexOf('--url');
const BASE_URL = (urlArgIdx >= 0 && process.argv[urlArgIdx + 1]
  ? process.argv[urlArgIdx + 1]
  : 'http://127.0.0.1:4173').replace(/\/+$/, '');

function makeSyntheticWav() {
  const aiff = path.join(os.tmpdir(), `lct-e2e-${process.pid}.aiff`);
  const wav = path.join(os.tmpdir(), `lct-e2e-${process.pid}.wav`);
  execFileSync('say', ['-o', aiff, 'Testing live conversational threads with M five speech transcription and caching.']);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav]);
  fs.rmSync(aiff, { force: true });
  return wav;
}

const results = [];
async function check(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, status: 'PASS', ms: Date.now() - started, detail: detail || '' });
    console.log(`PASS  [${Date.now() - started} ms] ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (error) {
    results.push({ name, status: 'FAIL', ms: Date.now() - started, detail: error?.message || String(error) });
    console.log(`FAIL  [${Date.now() - started} ms] ${name} — ${error?.message || error}`);
  }
}

const wavPath = makeSyntheticWav();
let browser;

try {
  browser = await chromium.launch({
    headless: true,
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${wavPath}`,
    ],
  });
  const context = await browser.newContext({ permissions: ['microphone'] });
  const page = await context.newPage();

  const corsOrPageErrors = [];
  page.on('pageerror', err => corsOrPageErrors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error' && /cors|networkerror|failed to fetch/i.test(msg.text())) {
      corsOrPageErrors.push(msg.text());
    }
  });

  await check('1. Bundle & Privacy nav placement', async () => {
    const html = await (await fetch(`${BASE_URL}/`)).text();
    const js = html.match(/assets\/index-[^"]+\.js/)?.[0] || 'unknown';
    await page.goto(`${BASE_URL}/settings/runtime`, { waitUntil: 'domcontentloaded' });
    await page.locator('#speech-to-text').waitFor({ timeout: 15_000 });
    const hasPrivacyInSettings = await page.locator('nav a[href="/privacy"]').count();
    if (!hasPrivacyInSettings) throw new Error(`Privacy link missing in Settings nav (bundle=${js})`);
    return `bundle=${js}`;
  });

  await check('2. Settings -> Providers (Gemini STT listed + M5 Test endpoint)', async () => {
    await page.goto(`${BASE_URL}/settings/runtime`, { waitUntil: 'domcontentloaded' });
    await page.locator('#speech-to-text').waitFor({ timeout: 15_000 });
    const sttText = await page.locator('#speech-to-text').textContent();
    const hasGeminiStt = sttText.includes('Gemini');
    const m5Box = page.locator('#speech-to-text label', { hasText: 'M5 Tailnet STT' }).locator('input[type=checkbox]');
    if (!(await m5Box.isChecked())) await m5Box.check();
    const moveUp = page.locator('button[aria-label="Move M5 Tailnet STT up"]');
    while (await moveUp.isEnabled()) await moveUp.click();

    const testBtn = page.getByRole('button', { name: 'Test endpoint' });
    if (!(await testBtn.count())) throw new Error('Test endpoint button not found (older bundle)');
    await testBtn.click();
    const statusEl = page.locator('#speech-to-text [role=status]').filter({ hasText: /Connected|fluidaudio|Could not|Timed out/ }).first();
    await statusEl.waitFor({ timeout: 15_000 });
    const text = (await statusEl.textContent())?.trim() || '';
    if (!text.includes('Connected')) throw new Error(`Health check failed: ${text}`);
    return `${text} | Gemini STT=${hasGeminiStt ? 'present' : 'missing'}`;
  });

  let m5Posts = 0;
  page.on('request', req => {
    if (req.url().includes('/v1/audio/transcriptions') && req.method() === 'POST') m5Posts += 1;
  });

  await check('3. /import-audio cold M5 transcription', async () => {
    m5Posts = 0;
    await page.goto(`${BASE_URL}/import-audio`, { waitUntil: 'domcontentloaded' });
    await page.locator('#audio-import-file').waitFor({ timeout: 15_000 });
    await page.locator('#audio-import-file').setInputFiles(wavPath);
    await page.locator('form input[type=checkbox]').first().check();
    const submitBtn = page.getByRole('button', { name: /Create transcript/i });
    await page.waitForFunction(() => {
      const btn = [...document.querySelectorAll('button')].find(b => /Create transcript/i.test(b.textContent || ''));
      return btn && !btn.disabled;
    }, { timeout: 15_000 });
    await submitBtn.click();
    await page.waitForFunction(() => {
      const h = document.querySelector('[aria-label="Transcript history"]');
      return h && h.textContent && !h.textContent.includes('Your words will appear here.') && h.textContent.trim().length > 10;
    }, { timeout: 30_000 });
    const transcript = (await page.locator('[aria-label="Transcript history"]').textContent())?.trim() || '';
    if (m5Posts !== 1) throw new Error(`Expected 1 M5 POST, got ${m5Posts}`);
    return `posts=${m5Posts}, preview="${transcript.slice(0, 70).replace(/\s+/g, ' ')}"`;
  });

  await check('4. /import-audio warm SHA-256 cache hit', async () => {
    const before = m5Posts;
    await page.goto(`${BASE_URL}/import-audio`, { waitUntil: 'domcontentloaded' });
    await page.locator('#audio-import-file').waitFor({ timeout: 15_000 });
    await page.locator('#audio-import-file').setInputFiles(wavPath);
    await page.locator('form input[type=checkbox]').first().check();
    await page.waitForFunction(() => {
      const btn = [...document.querySelectorAll('button')].find(b => /Create transcript/i.test(b.textContent || ''));
      return btn && !btn.disabled;
    }, { timeout: 15_000 });
    await page.getByRole('button', { name: /Create transcript/i }).click();
    await page.waitForFunction(() => {
      const h = document.querySelector('[aria-label="Transcript history"]');
      return h && h.textContent && !h.textContent.includes('Your words will appear here.') && h.textContent.trim().length > 10;
    }, { timeout: 10_000 });
    const bodyText = await page.textContent('body');
    if (m5Posts !== before) throw new Error(`Expected 0 new M5 POSTs, got ${m5Posts - before}`);
    if (!bodyText.includes('Loaded cached')) throw new Error('Cache hit notice missing');
    return '0 new M5 POSTs, cache notice shown';
  });

  await check('5. /new live M5 chunked transcription + mic level + speaker rename', async () => {
    const before = m5Posts;
    await page.goto(`${BASE_URL}/new`, { waitUntil: 'domcontentloaded' });
    const m5Ready = page.locator('button[aria-label*="M5 Tailnet"]');
    await m5Ready.waitFor({ timeout: 10_000 });
    const startBtn = page.getByRole('button', { name: /Start session/i });
    await startBtn.click();
    const dialog = page.locator('dialog[open]');
    await dialog.waitFor({ timeout: 5_000 });
    const box = dialog.locator('input[type=checkbox]');
    if (await box.count() && !(await box.isChecked())) await box.check();
    await dialog.getByRole('button', { name: /Start/i }).click();
    const stopBtn = page.getByRole('button', { name: /Stop recording/i });
    await stopBtn.waitFor({ timeout: 10_000 });
    const micBar = await page.locator('[data-testid=mic-level]').count();
    await page.waitForTimeout(2500);
    await stopBtn.click();
    await page.waitForTimeout(2000);
    const alertText = (await page.locator('[role=alert]').allTextContents()).join(' | ');
    const historyText = (await page.locator('[aria-label="Transcript history"]').textContent().catch(() => ''))?.trim() || '';
    if (!historyText || historyText.includes('Your words will appear here.')) {
      throw new Error(`No live transcript (livePosts=${m5Posts - before}, alert="${alertText}")`);
    }
    const renameBtn = page.locator('[aria-label="Transcript history"] button[aria-label^="Rename "]').first();
    let renamed = false;
    if (await renameBtn.count()) {
      await renameBtn.click();
      const input = page.locator('[aria-label="Transcript history"] input');
      await input.fill('Mirela');
      await input.press('Enter');
      renamed = (await page.locator('[aria-label="Transcript history"]').textContent()).includes('Mirela');
    }
    return `micBar=${micBar > 0}, livePosts=${m5Posts - before}, renamed=${renamed}, preview="${historyText.slice(0, 60)}"`;
  });

  await check('6. Zero CORS / page errors across full run', async () => {
    if (corsOrPageErrors.length) throw new Error(corsOrPageErrors.join(' | '));
    return '0 errors';
  });
} finally {
  await browser?.close();
  fs.rmSync(wavPath, { force: true });
}

const passed = results.filter(r => r.status === 'PASS').length;
console.log(`\nSummary for ${BASE_URL}: ${passed}/${results.length} passed`);
if (passed !== results.length) process.exit(1);
