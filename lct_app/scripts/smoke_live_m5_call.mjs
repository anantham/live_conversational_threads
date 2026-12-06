#!/usr/bin/env node
/**
 * Zero-mock live call E2E smoke test:
 * - Serves the real built Sites Worker (`dist/server/index.js`) + `dist/client` locally (no stubbed /api routes)
 * - Launches real Chromium streaming a 2-speaker WAV via `--use-file-for-fake-audio-capture`
 * - Sends real HTTPS requests directly to your live Tailscale Serve M5 `fluidaudio-stt` endpoint (no `page.route`)
 * - Exercises live continuous-archive PCM windows, Back -> Pause -> Forward -> Resume, Stop, and IndexedDB WebM decode.
 *
 * Usage:
 *   node scripts/smoke_live_m5_call.mjs [--stt-url https://<host>.ts.net:5443/v1/audio/transcriptions] [--wav /path/to.wav]
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const DIST_CLIENT = path.join(APP_DIR, 'dist', 'client');
const DIST_WORKER = path.join(APP_DIR, 'dist', 'server', 'index.js');
const require = createRequire(path.join(APP_DIR, 'package.json'));
const { chromium } = require('@playwright/test');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

function parseArgs(argv) {
  const args = { sttUrl: process.env.M5_STT_URL || '', wav: process.env.M5_SMOKE_WAV || '', screenshot: '' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--stt-url' && argv[i + 1]) args.sttUrl = argv[++i];
    else if (argv[i] === '--wav' && argv[i + 1]) args.wav = argv[++i];
    else if (argv[i] === '--screenshot' && argv[i + 1]) args.screenshot = argv[++i];
  }
  return args;
}

function detectTailnetSttUrl() {
  try {
    const out = execFileSync('tailscale', ['serve', 'status'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const match = out.match(/https:\/\/[^\s]+\.ts\.net:5443/);
    if (match) return `${match[0]}/v1/audio/transcriptions`;
  } catch { /* tailscale CLI not available */ }
  return 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions';
}

function synthesizeTwoSpeakerWav(dir) {
  const wav = path.join(dir, 'call_2speaker.wav');
  const turns = [
    ['Samantha', 'Hello Daniel, let us review the rainwater cistern plan for the garden today.'],
    ['Daniel', 'Sounds good Samantha. I think we should install two barrels near the greenhouse.'],
    ['Samantha', 'Agreed, two barrels will handle heavy winter storms without overflowing the terrace.'],
    ['Daniel', 'Great, let us order the brass valves tomorrow morning and start on Saturday.'],
  ];
  const aiffs = turns.map(([voice, text], i) => {
    const file = path.join(dir, `t${i + 1}.aiff`);
    execFileSync('say', ['-v', voice, '-r', '165', '-o', file, text]);
    return file;
  });
  execFileSync('ffmpeg', [
    '-y',
    '-i', aiffs[0], '-f', 'lavfi', '-t', '0.8', '-i', 'anullsrc=r=16000:cl=mono',
    '-i', aiffs[1], '-f', 'lavfi', '-t', '0.8', '-i', 'anullsrc=r=16000:cl=mono',
    '-i', aiffs[2], '-f', 'lavfi', '-t', '0.8', '-i', 'anullsrc=r=16000:cl=mono',
    '-i', aiffs[3], '-f', 'lavfi', '-t', '2.0', '-i', 'anullsrc=r=16000:cl=mono',
    '-filter_complex',
    '[0:a]aresample=16000,aformat=sample_fmts=s16:channel_layouts=mono[a0];' +
    '[2:a]aresample=16000,aformat=sample_fmts=s16:channel_layouts=mono[a2];' +
    '[4:a]aresample=16000,aformat=sample_fmts=s16:channel_layouts=mono[a4];' +
    '[6:a]aresample=16000,aformat=sample_fmts=s16:channel_layouts=mono[a6];' +
    '[a0][1:a][a2][3:a][a4][5:a][a6][7:a]concat=n=8:v=0:a=1[out]',
    '-map', '[out]', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav,
  ], { stdio: 'ignore' });
  return wav;
}

async function startRealWorkerServer() {
  if (!fs.existsSync(DIST_WORKER) || !fs.existsSync(DIST_CLIENT)) {
    throw new Error('Sites build not found. Run `npm run build:sites` first.');
  }
  const worker = (await import(pathToFileURL(DIST_WORKER).href)).default;
  const assets = {
    async fetch(request) {
      const url = new URL(request.url);
      const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
      const filePath = path.join(DIST_CLIENT, rel);
      if (!filePath.startsWith(DIST_CLIENT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        return new Response('Not found', { status: 404 });
      }
      const ext = path.extname(filePath);
      return new Response(fs.readFileSync(filePath), {
        status: 200,
        headers: { 'content-type': MIME[ext] || 'application/octet-stream' },
      });
    },
  };
  const env = { ASSETS: assets };
  const ctx = { waitUntil() {}, passThroughOnException() {} };

  const server = http.createServer(async (req, res) => {
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length && !['GET', 'HEAD'].includes(req.method) ? Buffer.concat(chunks) : undefined;
      const request = new Request(new URL(req.url, origin), { method: req.method, headers: req.headers, body });
      const response = await worker.fetch(request, env, ctx);
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      const buf = Buffer.from(await response.arrayBuffer());
      res.end(buf);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(String(err?.stack || err));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

const args = parseArgs(process.argv.slice(2));
const sttUrl = args.sttUrl || detectTailnetSttUrl();
const sttOrigin = new URL(sttUrl).origin;
const tmpDir = args.wav ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'lct-smoke-m5-'));
const wavPath = args.wav || synthesizeTwoSpeakerWav(tmpDir);

const { server, baseUrl } = await startRealWorkerServer();
const uploads = [];
let browser;

try {
  // 1. Verify live Tailscale Serve HTTPS endpoint directly (no proxy, no mocks)
  const healthResp = await fetch(`${sttOrigin}/health`);
  if (!healthResp.ok) throw new Error(`STT health failed (${healthResp.status}) at ${sttOrigin}/health`);
  const health = await healthResp.json();
  console.log('[STT HEALTH]', sttOrigin, JSON.stringify(health));

  browser = await chromium.launch({
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${wavPath}`,
    ],
  });
  const context = await browser.newContext({ permissions: ['microphone'] });
  const page = await context.newPage();

  page.on('dialog', dialog => dialog.accept());

  // Passively observe real HTTPS responses from the Tailnet STT server (ZERO interception / mocking)
  page.on('response', async response => {
    const req = response.request();
    if (req.method() !== 'POST' || !response.url().startsWith(sttOrigin)) return;
    let parsed = null;
    try { parsed = await response.json(); } catch { /* ignore */ }
    const segs = parsed?.segments || [];
    const text = segs.map(s => s.text).join(' ').trim();
    const speakers = [...new Set(segs.map(s => s.speaker).filter(Boolean))];
    uploads.push({ status: response.status(), text, speakers, tracked: parsed?._session_tracked });
    console.log(`[REAL HTTPS STT] HTTP ${response.status()} | speakers=${JSON.stringify(speakers)} | tracked=${parsed?._session_tracked} | "${text}"`);
  });

  await page.addInitScript(() => {
    window.__tracks = [];
    if (!navigator.mediaDevices) return;
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await orig(constraints);
      window.__tracks.push(...stream.getTracks());
      return stream;
    };
  });

  // Configure M5 Tailnet URL in localStorage and open /new on the real local Worker
  await page.goto(`${baseUrl}/`);
  await page.evaluate(url => {
    localStorage.setItem('lct.sites.provider-preferences.v1', JSON.stringify({
      speech: ['m5_tailnet'],
      speechChosen: true,
      m5TailnetUrl: url,
    }));
  }, sttUrl);

  await page.goto(`${baseUrl}/new`);
  const startBtn = page.getByRole('button', { name: 'Start session', exact: true });
  await startBtn.waitFor({ state: 'visible', timeout: 10_000 });
  await startBtn.click();

  const dialog = page.locator('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 5_000 });
  await dialog.locator('input[type=checkbox]').first().check();
  await dialog.getByRole('button', { name: /^Start/ }).click();
  await page.locator('section[data-stage=recording]').waitFor({ state: 'visible', timeout: 10_000 });
  const localId = new URL(page.url()).searchParams.get('local');
  console.log('[RECORDING STARTED]', { localId, baseUrl, sttUrl });

  // Stream 14s (2 overlapping PCM windows) -> Back (pause-on-leave) -> Forward -> Resume -> 10s -> Stop
  await page.waitForTimeout(14_000);
  await page.evaluate(() => history.back());
  await page.waitForURL(u => u.pathname === '/', { timeout: 15_000 });
  await page.waitForTimeout(1500);
  const micAfterBack = await page.evaluate(() => window.__tracks.map(t => t.readyState));

  await page.evaluate(() => history.forward());
  await page.waitForURL(u => u.searchParams.get('local') === localId, { timeout: 10_000 });
  const resumeBtn = page.getByRole('button', { name: 'Resume recording', exact: true });
  await resumeBtn.waitFor({ state: 'visible', timeout: 10_000 });
  await resumeBtn.click();
  await page.locator('section[data-stage=recording]').waitFor({ state: 'visible', timeout: 10_000 });

  await page.waitForTimeout(10_000);
  await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
  await startBtn.waitFor({ state: 'visible', timeout: 25_000 });

  const readArchive = () => page.evaluate(async id => {
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('lct_recorded_conversations', 2);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction(['conversations', 'chunks']);
    const all = req => new Promise(resolve => { req.onsuccess = () => resolve(req.result); });
    const [record, chunks] = await Promise.all([
      all(tx.objectStore('conversations').get(id)),
      all(tx.objectStore('chunks').index('recordingId').getAll(id)),
    ]);
    db.close();
    const bySeg = {};
    for (const c of chunks) (bySeg[c.segment] ||= []).push(c);
    const parts = [];
    for (const [seg, list] of Object.entries(bySeg)) {
      list.sort((a, b) => a.index - b.index);
      const buf = await new Blob(list.map(c => c.blob)).arrayBuffer();
      const bytes = buf.byteLength;
      const decodedSeconds = Number((await new OfflineAudioContext(1, 1, 48000).decodeAudioData(buf)).duration.toFixed(2));
      parts.push({ segment: Number(seg), chunks: list.length, bytes, decodedSeconds });
    }
    const speakers = [...new Set((record?.transcript?.finalTokens || []).map(t => t.speaker).filter(Boolean))];
    return { stage: record?.stage, elapsedMs: record?.resume?.elapsedMs, gaps: record?.resume?.gaps, pending: record?.resume?.pending, speakers, parts };
  }, localId);

  // Poll until IndexedDB flushes stage === 'stopped'
  let archive = await readArchive();
  for (let i = 0; i < 20 && archive.stage !== 'stopped'; i += 1) {
    await page.waitForTimeout(250);
    archive = await readArchive();
  }

  const finalTranscript = await page.getByRole('region', { name: 'Transcript history' }).innerText();
  if (args.screenshot) await page.screenshot({ path: args.screenshot, fullPage: false });

  const lower = finalTranscript.toLowerCase();
  const matched = ['rainwater', 'garden', 'barrels', 'greenhouse'].filter(k => lower.includes(k));
  console.log('[ARCHIVE]', JSON.stringify(archive, null, 2));
  console.log('[KEYWORDS]', matched);

  const ok =
    uploads.length >= 3 &&
    uploads.every(u => u.status === 200) &&
    matched.length >= 3 &&
    archive.stage === 'stopped' &&
    archive.gaps === 0 &&
    archive.parts.length === 2 &&
    archive.parts.every(p => p.bytes > 0 && p.decodedSeconds > 5) &&
    micAfterBack.every(s => s === 'ended');

  console.log('[ZERO-MOCK E2E RESULT]', ok ? 'PASS' : 'FAIL');
  if (!ok) process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  server.close();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
}
