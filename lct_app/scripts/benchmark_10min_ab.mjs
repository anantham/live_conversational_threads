#!/usr/bin/env node
// Pass a synthetic 16 kHz mono PCM16 WAV and an explicitly selected M5 Tailnet transcription URL.
// This compares caption windows against a full-file ASR reference. It does not measure recorder seams.
import { randomUUID } from 'node:crypto';
import { stat, readFile } from 'node:fs/promises';
import { PcmWindowBuffer, PCM_SAMPLE_RATE, reconcileWindowPassages } from '../src/services/cloud/pcmWindowBuffer.js';
import { normalizeTailnetUrl } from '../src/services/tailnetEndpoint.js';
import { parseM5Segments } from '../src/services/cloud/m5TailnetFileSession.js';
import { resolvePinLineId } from '../src/components/recording/transcriptAnnotations.js';

const [file, url, ...extra] = process.argv.slice(2);
const endpoint = normalizeTailnetUrl(url);
if (!file || !endpoint || extra.length) {
  throw new Error('Usage: node scripts/benchmark_10min_ab.mjs SYNTHETIC_PCM16.wav TRUSTED_M5_TRANSCRIPTION_URL');
}
const fileSize = (await stat(file)).size;
if (fileSize > 20 * 1024 * 1024) throw new Error('Use a synthetic WAV of up to 10 minutes.');
const wav = await readFile(file);
function readPcm16(bytes) {
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Expected RIFF/WAVE.');
  }
  let format, data;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const tag = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8, end = start + size;
    if (end > bytes.length) throw new Error('Truncated WAV chunk.');
    if (tag === 'fmt ') format = bytes.subarray(start, end);
    if (tag === 'data') data = bytes.subarray(start, end);
    offset = end + (size % 2);
  }
  if (!format || format.length < 16 || !data?.length || data.length % 2 ||
    format.readUInt16LE(0) !== 1 || format.readUInt16LE(2) !== 1 ||
    format.readUInt32LE(4) !== PCM_SAMPLE_RATE || format.readUInt16LE(14) !== 16) {
    throw new Error('Expected 16 kHz, mono, 16-bit PCM WAV.');
  }
  return Float32Array.from({ length: data.length / 2 }, (_, i) => data.readInt16LE(i * 2) / 32768);
}

async function transcribe(blob, filename, sessionId) {
  const form = new FormData();
  form.append('file', blob, filename);
  form.append('response_format', 'verbose_json');
  form.append('diarize', 'true');
  if (sessionId) {
    form.append('live_slice', 'true');
    form.append('session_id', sessionId);
  }
  const token = process.env.M5_STT_TOKEN?.trim();
  const start = performance.now();
  const reply = await fetch(endpoint, {
    method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(sessionId ? 60000 : 120000),
    ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
  });
  if (!reply.ok) throw new Error(`The benchmark speech server returned HTTP ${reply.status}.`);
  const body = await reply.json();
  return { tokens: parseM5Segments(body, { diarizationRequested: true }), engine: body._engine, ms: performance.now() - start };
}

const wordsOf = tokens => tokens.flatMap(token => token.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
function edits(reference, candidate) {
  let row = Uint32Array.from({ length: candidate.length + 1 }, (_, n) => n);
  for (let i = 0; i < reference.length; i += 1) {
    const next = new Uint32Array(row.length);
    next[0] = i + 1;
    for (let j = 0; j < candidate.length; j += 1) next[j + 1] = Math.min(row[j + 1] + 1, next[j] + 1, row[j] + Number(reference[i] !== candidate[j]));
    row = next;
  }
  return row.at(-1);
}

const pcm = readPcm16(wav);
if (pcm.length > 600 * PCM_SAMPLE_RATE) throw new Error('Use a synthetic WAV of up to 10 minutes.');
const reference = await transcribe(new Blob([wav], { type: 'audio/wav' }), 'reference.wav');
const referenceWords = wordsOf(reference.tokens);
if (!referenceWords.length) throw new Error('The reference returned no words, so there is nothing to compare.');

async function measure(overlap) {
  const buffer = new PcmWindowBuffer(overlap ? {} : { windowMs: 6000, hopMs: 6000, silenceRms: 0 });
  const id = randomUUID(), responses = [], engines = new Set();
  let skipped = 0, empty = 0, milliseconds = 0, number = 0;
  async function run(windows) {
    for (const window of windows) {
      number += 1;
      if (!window.blob) { skipped += 1; continue; }
      const result = await transcribe(window.blob, `window-${number}.wav`, id);
      if (result.engine) engines.add(result.engine);
      if (!result.tokens.length) empty += 1;
      milliseconds += result.ms;
      responses.push({ ...window, blob: undefined, tokens: result.tokens.map(t => ({
        ...t, startMs: t.startMs + window.startMs, endMs: t.endMs + window.startMs,
      })) });
    }
  }
  for (let i = 0; i < pcm.length; i += PCM_SAMPLE_RATE) await run(buffer.push(pcm.subarray(i, i + PCM_SAMPLE_RATE)));
  const tail = buffer.flush();
  if (tail) await run([tail]);
  const tokens = overlap ? reconcileWindowPassages(responses, { final: true }).committed : responses.flatMap(window => window.tokens);
  const words = wordsOf(tokens);
  return { tokens, summary: { words: words.length, referenceWordEditRate: edits(referenceWords, words) / referenceWords.length,
    requests: responses.length, empty, skipped, meanResponseMs: responses.length ? Math.round(milliseconds / responses.length) : null, engines: [...engines] } };
}

const cuts = await measure(false), windows = await measure(true);
const lines = tokens => tokens.map((token, id) => ({ ...token, id }));
const finalLines = lines(reference.tokens), liveLines = lines(windows.tokens);
const fixtures = finalLines.filter(line => line.endMs > line.startMs && wordsOf([line]).length >= 3);
const pins = Array.from({ length: Math.min(10, fixtures.length) }, (_, i) => fixtures[Math.floor(i * fixtures.length / 10)]);
const matchingPins = pins.filter(line => {
  const pin = { audioMs: (line.startMs + line.endMs) / 2 };
  const live = liveLines[resolvePinLineId(pin, liveLines)];
  const liveWords = live && new Set(wordsOf([live]));
  const agreedWords = liveWords && wordsOf([line]).filter(word => liveWords.has(word)).length;
  return live?.startMs <= pin.audioMs && live.endMs >= pin.audioMs && agreedWords >= 3;
}).length;
console.log(JSON.stringify({
  durationSeconds: pcm.length / PCM_SAMPLE_RATE,
  reference: { words: referenceWords.length, responseMs: Math.round(reference.ms), engine: reference.engine },
  hardCuts: cuts.summary, overlappingWindows: windows.summary,
  pins: { matched: matchingPins, checked: pins.length },
}, null, 2));
