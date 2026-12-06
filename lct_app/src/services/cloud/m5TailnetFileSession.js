// Test intent:
// - Posts audio files directly from the browser to the owner's HTTPS tailnet M5 STT server
//   with diarization enabled and parses timed speaker segments into canonical finalTokens.
// - Rejects non-HTTPS URLs and hosts outside the build's own tailnet (services/tailnetEndpoint.js).
// - Marks network/unreachable errors with canTryNext=true so an import moves on to the next engine
//   when the browser is off-tailnet.
// - Checks /health before uploading, so an unreachable or blocked server fails in seconds
//   and nothing is sent to it.
// - Never decodes the file or reads it into memory: the browser streams it from disk.
// - Allows a wait scaled to the audio's length and the file's size, publishes the deadline with the stage, and
//   names the reason it stopped: health check, timeout, dropped connection, bad reply, skipped.
// - Fails closed for an address outside the configured tailnet;
//   a health reply that is not JSON does not count as the speech server; redirects are refused.
// - A passage a diarized reply leaves without a speaker is marked as not identified, never 'Speaker 1'
//   (FluidAudio's own first speaker is "1"). Diarization intervals keep speaker 0 as "0" and drop any
//   interval with no speaker instead of crediting it to "1".
// - A reply that names nobody at all is 'Speaker 1' for a file import. A caller that asked for speakers for
//   one part of a longer recording (the live session) has it marked as not identified instead.

import { importAudioSeconds, importFileType } from './audioImportFile.js';
import { lengthText, MAX_IMPORT_SECONDS } from './importEngines.js';
import { DEFAULT_TAILNET_STT_URL, isAllowedTailnetUrl, normalizeTailnetUrl } from '../tailnetEndpoint.js';
import { normalizeSpeakerId, UNATTRIBUTED_SPEAKER } from '../speakerDisplay.js';
import { readQualifiedVoiceSamples, requestQualifiedVoiceSamples } from './voiceIdentity.js';

export { isAllowedTailnetUrl };
export const DEFAULT_M5_TAILNET_URL = DEFAULT_TAILNET_STT_URL;

export const M5_DEFAULT_LIMIT_MS = 180_000;
const SLOW_UPLOAD_BYTES_PER_SECOND = 512 * 1024;
const LOW_BITRATE_BYTES_PER_SECOND = 1000;

/**
 * How long to wait for one file, upload included. The M5 transcribes with speaker labels at roughly 30x
 * real time (an hour of audio in about two minutes), so allow a minute to get going plus a tenth of the
 * audio's length, plus the upload at 512 KiB/s (a slow relayed tailnet link). When the length cannot be
 * read it is taken from the size, as if the file were speech at 8 kbit/s, up to the 4 hours the server takes.
 */
export function m5TranscriptionLimitMs(seconds, bytes = 0) {
  const size = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const known = Number.isFinite(seconds) && seconds > 0;
  const length = Math.min(known ? seconds : size / LOW_BITRATE_BYTES_PER_SECOND, MAX_IMPORT_SECONDS);
  const limit = Math.round((60 + length / 10 + size / SLOW_UPLOAD_BYTES_PER_SECOND) * 1000);
  return known ? limit : Math.max(limit, M5_DEFAULT_LIMIT_MS);
}

// The server returns one passage per sentence. In a long recording that is more than a transcript file may hold
// (8192) and makes the map request too large, so one person's consecutive sentences are joined into passages of
// at most 30 s. Shorter recordings keep every sentence's own time.
export const MAX_SEPARATE_PASSAGES = 1500;
const JOINED_MS = 30_000;
export function joinPassages(tokens) {
  if (tokens.length <= MAX_SEPARATE_PASSAGES) return tokens;
  const joined = [];
  for (const token of tokens) {
    const last = joined.at(-1);
    if (last && last.speaker === token.speaker && token.endMs - last.startMs <= JOINED_MS && token.startMs >= last.startMs) {
      last.text += ` ${token.text.trim()}`; last.endMs = Math.max(last.endMs, token.endMs);
    } else joined.push({ ...token });
  }
  return joined;
}

// What the server says when a file is over its own limit; its figures, in case they differ from the app's.
async function tooLargeText(response) {
  const reply = await response.json().catch(() => null);
  if (Number.isFinite(reply?.max_audio_seconds)) return `it takes up to ${lengthText(reply.max_audio_seconds)} of audio and this file is longer`;
  if (Number.isFinite(reply?.max_upload_bytes)) return `it takes files up to ${Math.floor(reply.max_upload_bytes / 1024 / 1024)} MiB and this one is larger`;
  return 'it is larger or longer than the server takes';
}

function m5Failure(reason, message, cause) {
  const failure = new Error(message);
  failure.reason = reason;
  failure.canTryNext = true;
  if (cause) failure.cause = cause;
  return failure;
}

function healthFailure(health) {
  if (health.status === 'invalid') {
    return m5Failure('invalid_url', 'The M5 Tailnet STT address must use HTTPS on the configured tailnet. Your audio was not sent to it.');
  }
  if (health.status === 'bad_reply') {
    return m5Failure('health_bad_reply',
      'Something answered at the M5 Tailnet STT address, but not as a speech server. Your audio was not sent to it.');
  }
  if (health.status === 'timeout') {
    return m5Failure('health_timeout', 'M5 Tailnet STT did not answer its health check. Your audio was not sent to it.');
  }
  if (health.status === 'http_error') {
    return m5Failure('health_http', health.httpStatus === 503
      ? 'M5 Tailnet STT is still loading its models. Your audio was not sent to it.'
      : `M5 Tailnet STT health check returned HTTP ${health.httpStatus}. Your audio was not sent to it.`);
  }
  return m5Failure('unreachable',
    'M5 Tailnet STT did not answer this browser. Connect to Tailscale, or check that the M5 server allows this site (CORS). Your audio was not sent to it.');
}

export async function probeM5TailnetEndpoint(url = DEFAULT_M5_TAILNET_URL, { token = '', timeoutMs = 8000, signal } = {}) {
  const endpoint = normalizeTailnetUrl(typeof url === 'string' && url.trim() ? url : DEFAULT_M5_TAILNET_URL);
  if (!endpoint) {
    return { ok: false, status: 'invalid', message: 'Enter an HTTPS endpoint on the configured tailnet.' };
  }
  const healthUrl = new URL('/health', new URL(endpoint).origin).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const relay = () => controller.abort();
  signal?.addEventListener('abort', relay, { once: true });
  if (signal?.aborted) relay();
  const startedAt = Date.now();
  try {
    const headers = typeof token === 'string' && token.trim() ? { Authorization: `Bearer ${token.trim()}` } : {};
    const response = await fetch(healthUrl, { method: 'GET', headers, redirect: 'error', signal: controller.signal });
    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (!response.ok) {
      return {
        ok: false,
        status: 'http_error',
        httpStatus: response.status,
        latencyMs,
        message: `M5 endpoint responded with HTTP ${response.status} (${latencyMs} ms).`,
      };
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      // Running out of time or being stopped while the body arrives is a timeout or a stop, not a reply.
      if (controller.signal.aborted) throw error;
      payload = null;
    }
    // A 200 does not identify a service: a proxy page or another app on the same address also answers 200.
    // The speech server answers /health with a JSON object, so anything else is refused before audio is sent.
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return {
        ok: false,
        status: 'bad_reply',
        latencyMs,
        message: `Something answered in ${latencyMs} ms, but not as an M5 speech server (its health reply was not JSON).`,
      };
    }
    const details = [
      payload?.engine,
      payload?.model,
      payload?.diarization ? `diarization: ${payload.diarization}` : '',
    ].filter(Boolean);
    return {
      ok: true,
      status: 'ready',
      latencyMs,
      engine: payload?.engine || '',
      model: payload?.model || '',
      diarization: payload?.diarization || '',
      message: details.length
        ? `Connected in ${latencyMs} ms · ${details.join(' · ')}`
        : `Connected in ${latencyMs} ms.`,
    };
  } catch (error) {
    if (signal?.aborted) return { ok: false, status: 'cancelled', message: 'Stopped.' };
    if (error?.name === 'AbortError') {
      return {
        ok: false,
        status: 'timeout',
        message: 'Timed out waiting for M5 Tailnet STT. Check that Tailscale is connected and the server is running.',
      };
    }
    return {
      ok: false,
      status: 'unreachable',
      message: 'Could not reach M5 Tailnet STT from this browser. Check Tailscale connection and CORS headers on the M5 server.',
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', relay);
  }
}

// A time in seconds, or NaN. Number() alone reads null, '' and false as 0, which would turn a missing start into
// "from the beginning" and credit a speaker with time nobody said was theirs.
const seconds = value => (typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN);

// A diarizer may place its first frame slightly before zero. Anything earlier is a sentinel or a fault, not a time.
const EARLY_START_SECONDS = 0.5;
const intervalStart = value => { const start = seconds(value); return start >= -EARLY_START_SECONDS ? Math.max(0, start) : NaN; };

/**
 * The diarization intervals a reply can be trusted for: each names a speaker (numeric 0 stays "0") and has a real
 * time range inside the recording (a start a little before zero is held at zero). Shared by the transcript (whether the reply is diarized) and the session (the intervals it keeps),
 * so the two cannot disagree. An interval with no speaker cannot say who held the floor; calling it "1" would
 * credit a real speaker.
 */
export function diarizationIntervals(payload) {
  if (!Array.isArray(payload?.diarization)) return [];
  return payload.diarization
    .map(d => ({ speaker: normalizeSpeakerId(d?.speaker), start: intervalStart(d?.start), end: seconds(d?.end) }))
    .filter(d => d.speaker && Number.isFinite(d.start) && Number.isFinite(d.end) && d.end > d.start);
}

const segmentSpeaker = row => [row?.speaker, row?.speaker_id, row?.speaker_label].map(normalizeSpeakerId).find(Boolean) || '';

/**
 * The passages of one reply. `diarizationRequested` is for a caller that asked for speakers and whose reply
 * is one part of a longer recording (the live session): there a reply that names nobody has identified
 * nobody, and 'Speaker 1' would be shown as the recording's tracked speaker "1". A file import does not pass it.
 */
export function parseM5Segments(payload, { diarizationRequested = false } = {}) {
  const rawSegments = Array.isArray(payload?.segments) ? payload.segments : [];
  // A diarized reply that leaves a passage without a speaker has not identified who said it. 'Speaker 1'
  // would credit FluidAudio's real speaker "1", or add a third speaker beside "1" and "2". Only a reply
  // with no speaker labels at all is one speaker throughout, and only when its caller did not ask for speakers.
  // Only intervals the session keeps count (diarizationIntervals), so the two cannot disagree.
  const diarized = rawSegments.some(row => segmentSpeaker(row)) || diarizationIntervals(payload).length > 0;
  const nobodyNamed = diarizationRequested ? UNATTRIBUTED_SPEAKER : 'Speaker 1';
  const unlabelled = diarized ? UNATTRIBUTED_SPEAKER : nobodyNamed;
  const timed = rawSegments
    .filter(row => row && typeof row.text === 'string' && row.text.trim())
    .map((row, index) => {
      const start = Number.isFinite(Number(row.start)) && Number(row.start) >= 0 ? Number(row.start) : 0;
      const end = Number.isFinite(Number(row.end)) && Number(row.end) >= start ? Number(row.end) : start;
      const speaker = segmentSpeaker(row) || unlabelled;
      return {
        text: (index ? '\n' : '') + row.text.trim(),
        speaker,
        startMs: Math.round(start * 1000),
        endMs: Math.round(end * 1000),
      };
    });
  if (timed.length) return timed;
  const fallbackText = typeof payload?.text === 'string' ? payload.text.trim() : '';
  if (!fallbackText) return [];
  // The same rule as for a timed passage (main, #290): a reply that was diarized has not said who spoke this
  // text; one that names nobody at all follows what its caller asked for.
  return [{ text: fallbackText, speaker: unlabelled, startMs: 0, endMs: 0 }];
}

export class M5TailnetFileSession {
  constructor({ url = DEFAULT_M5_TAILNET_URL, token = '', diarize = true, onStage, onAudio, onTranscript,
    onVoiceSamples, readSeconds = importAudioSeconds } = {}) {
    Object.assign(this, {
      url: typeof url === 'string' && url.trim() ? (normalizeTailnetUrl(url) || url.trim()) : DEFAULT_M5_TAILNET_URL,
      token: typeof token === 'string' ? token.trim() : '',
      diarize,
      onStage,
      onAudio,
      onTranscript,
      onVoiceSamples,
      readSeconds,
    });
    this.controller = new AbortController();
    this.skipped = false;
  }

  /** Why this.controller was aborted: the user stopped the import, or asked for the next provider. */
  stopped() {
    return this.skipped ? m5Failure('skipped', 'Skipped M5 Tailnet STT.') : new DOMException('Aborted', 'AbortError');
  }

  async start({ file }) {
    const signal = this.controller.signal;
    const mimeType = importFileType(file);
    const upload = file.type === mimeType ? file : new File([file], file.name, { type: mimeType });
    this.onAudio?.({
      blob: upload,
      mimeType,
      complete: true,
      segments: [{ number: 1, blob: upload, mimeType, complete: true }],
    });
    try {
      this.onStage?.({ stage: 'connecting', message: 'Checking M5 Tailnet STT.', startedAt: Date.now() });
      const health = await probeM5TailnetEndpoint(this.url, { token: this.token, signal });
      if (signal.aborted) throw this.stopped();
      if (!health.ok) throw healthFailure(health);

      const limitMs = m5TranscriptionLimitMs(await this.readSeconds(upload, { signal }), upload.size);
      if (signal.aborted) throw this.stopped();
      const startedAt = Date.now();
      this.onStage?.({ stage: 'transcribing', message: 'Transcribing your audio on M5 Tailnet STT.',
        startedAt, deadlineAt: startedAt + limitMs, skippable: true });

      const form = new FormData();
      form.append('file', upload, upload.name || 'audio.wav');
      form.append('response_format', 'verbose_json');
      if (this.diarize) {
        form.append('diarize', 'true');
        if (this.onVoiceSamples) requestQualifiedVoiceSamples(form);
      }
      const headers = this.token ? { Authorization: `Bearer ${this.token}` } : {};
      // One request controller, so the deadline covers the reply body as well as the upload.
      const request = new AbortController();
      const relay = () => request.abort();
      signal.addEventListener('abort', relay, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; request.abort(); }, limitMs);
      let response, payload, tooLarge;
      try {
        // A stop or skip that landed before the listener above was attached would otherwise go unseen.
        if (signal.aborted) throw this.stopped();
        response = await fetch(this.url, { method: 'POST', body: form, headers, redirect: 'error', signal: request.signal });
        if (response.ok) payload = await response.json();
        // Read here, so the deadline, Stop and Skip cover it too.
        else if (response.status === 413) tooLarge = await tooLargeText(response);
      } catch (cause) {
        if (signal.aborted) throw this.stopped();
        if (timedOut) {
          throw m5Failure('timeout',
            `M5 Tailnet STT did not finish within ${Math.round(limitMs / 1000)} s. It may be busy. Your original audio is preserved.`, cause);
        }
        if (cause instanceof SyntaxError) {
          throw m5Failure('bad_reply', 'M5 Tailnet STT sent a reply that could not be read. Your original audio is preserved.', cause);
        }
        throw m5Failure('dropped',
          'The connection to M5 Tailnet STT dropped, or the browser blocked its reply (CORS). Your original audio is preserved.', cause);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', relay);
      }
      if (signal.aborted) throw this.stopped();
      if (!response.ok) {
        const err = new Error(response.status === 413
          ? `M5 Tailnet STT refused this file: ${tooLarge}. Your original audio is preserved.`
          : `M5 Tailnet STT returned HTTP ${response.status}. Your original audio is preserved.`);
        err.reason = 'http';
        // Refusals that say "not this server, not this file, not now": the next provider may still manage.
        if (response.status >= 500 || [401, 403, 404, 408, 413, 415, 422, 429].includes(response.status)) {
          err.canTryNext = true;
        }
        throw err;
      }
      const finalTokens = joinPassages(parseM5Segments(payload));
      if (!finalTokens.length) throw new Error('M5 Tailnet STT returned no usable speech passages. Your original audio is preserved.');
      const diarization = diarizationIntervals(payload);
      const transcript = {
        finalTokens,
        finalText: finalTokens.map(token => token.text).join(''),
        partialText: '',
        partialTokens: [],
        ...(diarization.length ? { diarization } : {}),
      };
      this.onTranscript?.(transcript);
      if (this.onVoiceSamples && !signal.aborted) {
        const visibleSpeakers = new Set(finalTokens.map(token => token.speaker));
        this.onVoiceSamples(readQualifiedVoiceSamples(payload).filter(sample => visibleSpeakers.has(sample.speaker)));
      }
      this.onStage?.({ stage: 'stopped', message: 'Transcript ready (M5 Tailnet).', startedAt: Date.now() });
      return transcript;
    } catch (error) {
      // Whatever was in flight when the user stopped or skipped, report it as that stop or skip, so a
      // skip always lets the next provider run.
      if (signal.aborted) throw this.stopped();
      this.onStage?.({ stage: 'error', message: error.message, startedAt: Date.now() });
      throw error;
    } finally {
      this.controller.abort();
    }
  }

  /** Give up on this provider and let the import move to the next one. */
  skip() {
    if (this.controller.signal.aborted) return;
    this.skipped = true;
    this.controller.abort();
  }

  cancel() {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    this.onStage?.({ stage: 'cancelled', message: 'Import stopped. Your original audio is preserved.', startedAt: Date.now() });
  }
}
