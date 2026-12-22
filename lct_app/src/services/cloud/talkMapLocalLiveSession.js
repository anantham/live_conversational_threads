// Test intent:
// - Probes the hardened TalkMap M5 Tailscale bridge (and can fall back without a token to http://127.0.0.1:8789
//   on local Mac localhost/127.0.0.1 browsers) with bounded timeouts and strict URL validation.
// - Sends Authorization: Bearer <token> on /health and all /api/v1/* calls when a token is provided,
//   reporting clear status: 'connected' (M5 Connected), 'token_required' (Token Required),
//   'invalid_url', or 'offline' (M5 Offline / Tailscale Disconnected).
// - Fails closed on arbitrary or untrusted URLs (never fetches non-tailnet remote hosts or follows redirects).
// - Provides Shared M5 Library operations (list, fetch .threads, fetch audio blob/URL, upsert session,
//   upload audio, rename/patch, delete to macOS Trash), LLM model listing, and STT engine status.

import {
  DEFAULT_TALKMAP_TAILNET_BRIDGE_URL,
  LOCAL_TALKMAP_BRIDGE_URL,
  isLocalBrowserHost,
  normalizeTailnetUrl,
  normalizeTalkMapBridgeUrl,
} from '../tailnetEndpoint.js';
import { parseM5Segments } from './m5TailnetFileSession.js';
import { readQualifiedVoiceSamples, requestQualifiedVoiceSamples } from './voiceIdentity.js';

export const DEFAULT_TALKMAP_BRIDGE_URL = DEFAULT_TALKMAP_TAILNET_BRIDGE_URL;
export { LOCAL_TALKMAP_BRIDGE_URL };

const PROBE_TIMEOUT_MS = 2500;
const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_POLL_MS = 750;
// Without one good snapshot for this long, the page says it can no longer confirm recording.
const POLL_STALE_MS = 30_000;
// A Stop receipt (a long conversation's final snapshot) may take this long in all, then it counts
// as unanswered and the person is told the Mac may still be recording.
const STOP_MAX_MS = 180_000;
const AUDIO_TIMEOUT_MS = 60_000;
const MAX_SLICE_ATTEMPTS = 2;
const REPLACE_SLACK_MS = 250;
// How far a TalkMap word may stick out of the M5 span that covers it.
const COVER_SLACK_MS = 100;
// An end-only word is placed this far before its end: inside the slice that end closes, even
// for fractional times, and after any word that ended earlier.
const END_ONLY_BEFORE_MS = 0.001;
// One word in a script that separates words with spaces; any other token must be fully covered.
const ONE_WORD = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]+(?:['’][\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]+)*$/u;
// A batch of slice jobs: aborting it stops them; `running` holds slices whose attempt is counted.
const newJobs = () => Object.assign(new AbortController(), { running: new Set() });
const MAX_SLICES = 2400; // four hours of six-second slices
// After Stop, diarization still waiting gets this long; the recording itself is fetched first.
const FINALIZE_DIARIZE_MS = 120_000;
// Live capture protocol (docs/TALKMAP_BRIDGE_API.md, "Live capture"). TalkMap lists it in /health capabilities.
export const CAPTURE_PROTOCOL = 'capture_id_v1';
export const CAPTURE_HEADER = 'X-TalkMap-Session-Id';
export const OUTDATED_TALKMAP_MESSAGE = 'This TalkMap version cannot tie Stop to this recording. Update TalkMap on the Mac to record from this page; nothing was started.';
const UNCERTAIN_START_MESSAGE = 'TalkMap did not confirm the start. Checking what the Mac is doing…';
const STOP_UNCONFIRMED_MESSAGE = 'TalkMap may still be recording. Check the Mac and stop capture there if needed.';
const CANCEL_PENDING_MESSAGE = 'Cancelled here. Waiting for the Mac to confirm capture is off; check the Mac if this does not clear.';
const STOP_REFUSED_NOTE = 'TalkMap refused this page\'s bridge token: pair again in Settings, then press Stop.';
const POLL_REFUSED_MESSAGE = 'TalkMap refused this page\'s access token, so it can no longer check whether this conversation is still recording. Reconnect TalkMap, then press Stop to save it.';
const EARLIER_START_MESSAGE = 'TalkMap may still be recording from an earlier start on this page. Stop capture on the Mac, then try again.';
const POLL_STALE_MESSAGE = 'TalkMap has not answered for 30 seconds, so this page cannot confirm the conversation is still recording. It keeps trying; press Stop to save what was captured.';
const ARCHIVE_FULL_MESSAGE = 'TalkMap\'s recording reached its size limit, so it stopped recording on its own. Press Stop to save what was captured.';
const CAPTURE_GONE_MESSAGE = 'TalkMap no longer has this conversation: it stopped recording and the Mac has since removed it. Only what this page already holds can be saved.';
// Why TalkMap stopped on its own, when it says; otherwise it was stopped on the Mac or elsewhere.
const PERSON_ENDINGS = new Set(['stopped_by_client', 'stopped_on_mac']);
const endedMessage = reason => {
  if (reason === 'archive_full') return ARCHIVE_FULL_MESSAGE;
  if (reason === 'device_lost') return 'TalkMap stopped recording because an audio device went away. Press Stop to save what was captured.';
  if (typeof reason === 'string' && reason && !PERSON_ENDINGS.has(reason)) {
    return `TalkMap is no longer recording this conversation (it reports: ${reason.slice(0, 80)}). Press Stop to save what was captured.`;
  }
  return ENDED_ELSEWHERE_MESSAGE;
};
// Endings the person did not choose, said once at Stop.
const AUTOMATIC_ENDINGS = new Set(['archive_full', 'device_lost']);
const ENDED_ELSEWHERE_MESSAGE = 'TalkMap is no longer recording this conversation (it was stopped on the Mac or by another page). Press Stop to save what was captured.';
// Live capture routes (capture_id_v1). They are new paths on purpose: a TalkMap that predates the
// protocol answers 404 instead of running an unscoped start or stop.
const CAPTURE_BASE = '/api/v2/capture';
// Capture and operation IDs: non-blank, header-safe, compared exactly.
// A snapshot's revision: a finite JSON number, or NaN (never coerced from other types).
const revisionOf = snapshot => (isObject(snapshot) && Number.isSafeInteger(snapshot.revision) && snapshot.revision >= 0 ? snapshot.revision : NaN);
// A token time: a finite JSON number of milliseconds; anything else is unknown (null).
const timeOf = value => (typeof value === 'number' && Number.isFinite(value) ? value : NaN);
const shiftTime = (value, offset) => (Number.isFinite(timeOf(value)) ? value + offset : null);
const tokenText = value => (typeof value === 'string' ? value : '');
const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

// Settles with the promise, or rejects when the signal aborts or the deadline passes.
function untilAborted(promise, signal, timeoutMs) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const abort = () => { done(); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
    const done = () => { signal?.removeEventListener('abort', abort); globalThis.clearTimeout(timer); };
    if (signal?.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
    signal?.addEventListener('abort', abort, { once: true });
    if (timeoutMs) timer = globalThis.setTimeout(() => { done(); reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' })); }, timeoutMs);
    promise.then(value => { done(); resolve(value); }, error => { done(); reject(error); });
  });
}

async function blobBytes(blob, count) {
  const part = blob.slice(0, count);
  if (typeof part.arrayBuffer === 'function') return new Uint8Array(await part.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(part);
  });
}

// Reads a whole WAV file's structure: RIFF/WAVE with the declared size matching the bytes received,
// a PCM-family fmt chunk and a non-empty, frame-aligned data chunk inside the file. Returns its
// duration, or null, so a truncated, partial (206), empty or error body is never used as audio.
async function wholeWavInfo(blob) {
  if (!blob || blob.size < 44) return null;
  // The data chunk must start within the first 64 KiB and be the file's last chunk (canonical form).
  const head = await blobBytes(blob, Math.min(blob.size, 65536)).catch(() => null);
  if (!head || head.length < 12) return null;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const tag = at => String.fromCharCode(...head.slice(at, at + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || view.getUint32(4, true) + 8 !== blob.size) return null;
  let fmt = null;
  for (let at = 12; at + 8 <= head.length;) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    if (id === 'fmt ' && !fmt && size >= 16 && at + 24 <= head.length) {
      fmt = {
        format: view.getUint16(at + 8, true), channels: view.getUint16(at + 10, true), sampleRate: view.getUint32(at + 12, true),
        byteRate: view.getUint32(at + 16, true), blockAlign: view.getUint16(at + 20, true), bits: view.getUint16(at + 22, true),
      };
    } else if (id === 'fmt ') {
      return null; // a second or short fmt chunk is ambiguous
    } else if (id === 'data') {
      // Integer PCM only (format 1), with every field consistent with the others.
      const ok = fmt && fmt.format === 1 && fmt.channels >= 1 && fmt.channels <= 8
        && fmt.sampleRate >= 8000 && fmt.sampleRate <= 192000 && [8, 16, 24, 32].includes(fmt.bits)
        && fmt.blockAlign === fmt.channels * (fmt.bits / 8) && fmt.byteRate === fmt.sampleRate * fmt.blockAlign
        && size > 0 && size % fmt.blockAlign === 0 && at + 8 + size + (size % 2) === blob.size;
      return ok ? { durationMs: (size / fmt.byteRate) * 1000 } : null;
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

function bridgeHeaders(token, extra = {}) {
  const trimmed = typeof token === 'string' ? token.trim() : '';
  return {
    ...(trimmed ? { Authorization: `Bearer ${trimmed}` } : {}),
    ...extra,
  };
}

function invalidBridgeError() {
  return Object.assign(
    new Error('M5 Bridge URL must use HTTPS on the configured tailnet or http://127.0.0.1:<port>.'),
    { code: 'invalid_url' },
  );
}

/**
 * Resolves the ordered list of validated bridge origins to probe.
 * - If `url` is explicitly provided, validates it strictly (returns [] when invalid so callers fail closed).
 * - Otherwise uses the build's default Tailscale bridge URL.
 * - On localhost/127.0.0.1 (or when `fallbackToLocal: true`), appends http://127.0.0.1:8789 as a seamless fallback.
 */
export function resolveTalkMapBridgeCandidates({
  url = '',
  hostname = globalThis.location?.hostname,
  fallbackToLocal = isLocalBrowserHost(hostname),
} = {}) {
  const hasExplicit = typeof url === 'string' && url.trim().length > 0;
  const primary = hasExplicit
    ? normalizeTalkMapBridgeUrl(url)
    : normalizeTalkMapBridgeUrl(DEFAULT_TALKMAP_TAILNET_BRIDGE_URL);
  if (hasExplicit && !primary) return [];
  const candidates = [];
  if (primary) candidates.push(primary);
  if (fallbackToLocal && !candidates.includes(LOCAL_TALKMAP_BRIDGE_URL)) {
    candidates.push(LOCAL_TALKMAP_BRIDGE_URL);
  }
  return candidates;
}

function requireBridgeOrigin(url, options) {
  const hasExplicit = typeof url === 'string' && url.trim().length > 0;
  if (hasExplicit) {
    const valid = normalizeTalkMapBridgeUrl(url);
    if (!valid) throw invalidBridgeError();
    return valid;
  }
  const candidates = resolveTalkMapBridgeCandidates({ url: '', ...options });
  if (!candidates.length) throw invalidBridgeError();
  return candidates[0];
}

/**
 * fetch() with a deadline and caller cancellation that also cover reading the body: pass
 * `read(res)` to consume it inside the guard. Without `read`, only the headers are guarded,
 * so callers that read a body must pass it. A stalled body rejects with code 'aborted'.
 */
async function fetchWithTimeout(fetchImpl, url, init, { timeoutMs = REQUEST_TIMEOUT_MS, maxMs = Infinity, signal, read } = {}) {
  const controller = new AbortController();
  let rejectAborted;
  const aborted = new Promise((_, reject) => { rejectAborted = reject; });
  aborted.catch(() => {});
  const abort = () => {
    controller.abort();
    rejectAborted(Object.assign(new Error('TalkMap request timed out or was cancelled.'), { code: 'aborted' }));
  };
  signal?.addEventListener?.('abort', abort, { once: true });
  if (signal?.aborted) abort();
  // The deadline restarts whenever the reader reports progress, so a long body that keeps
  // arriving is never cut off; one that stalls for timeoutMs is.
  let timer;
  const arm = () => { globalThis.clearTimeout(timer); timer = globalThis.setTimeout(abort, timeoutMs); };
  arm();
  // However steadily a reply arrives, it never takes longer than maxMs in all.
  const cap = Number.isFinite(maxMs) ? globalThis.setTimeout(abort, maxMs) : null;
  try {
    const res = await Promise.race([fetchImpl(url, {
      cache: 'no-store',
      redirect: 'error',
      ...init,
      signal: controller.signal,
    }), aborted]);
    return read ? await Promise.race([read(res, arm), aborted]) : res;
  } finally {
    globalThis.clearTimeout(timer);
    if (cap !== null) globalThis.clearTimeout(cap);
    signal?.removeEventListener?.('abort', abort);
  }
}

// Reads a body as text, reporting progress per chunk so a large reply that keeps arriving (a
// long conversation's final snapshot) keeps its deadline alive.
const readText = async (res, progress) => {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    progress?.();
  }
  return text + decoder.decode();
};
const parseJson = text => { try { return JSON.parse(text); } catch { return null; } };
const bodyJson = (res, progress) => (res.body?.getReader
  ? readText(res, progress).then(parseJson, () => null)
  : Promise.resolve().then(() => res.json()).catch(() => null));
// Reads JSON within the stall deadline. `data` is null for a non-2xx status or an unreadable body.
const readJson = async (res, progress) => {
  if (!res.ok) { discard(res); return { res, data: null }; }
  return { res, data: await bodyJson(res, progress) };
};
// Reads the JSON body whatever the status, for replies whose refusal body matters (409 capture_mismatch).
const readAnyJson = async (res, progress) => {
  if (res.status === 401 || res.status === 403) { discard(res); return { res, data: null }; }
  return { res, data: await bodyJson(res, progress) };
};
// A refused token needs no body: the status alone says so, even if the body never arrives.
// Only a JSON 200 or 410 can be a snapshot or a Stop receipt; any other reply (a proxy's error or
// login page) is dropped at once, so it never keeps a deadline alive while the Mac records.
const isJson = res => /json/i.test(res.headers?.get?.('content-type') || '');
const readReceipt = (res, progress) => {
  if ((res.status === 200 || res.status === 410) && isJson(res)) return readAnyJson(res, progress);
  discard(res);
  return Promise.resolve({ res, data: null });
};
// A small JSON reply (an operation lookup) must arrive whole within one request deadline: progress
// does not extend it, and anything but a JSON 200 is dropped at once.
const readSmallJson = res => {
  if (res.status !== 200 || !isJson(res)) { discard(res); return Promise.resolve({ res, data: null }); }
  return bodyJson(res).then(data => ({ res, data }));
};
const readPollReply = readReceipt;
const readStopReply = readReceipt; // a refused token is read from the status alone
// A body nobody reads is cancelled, so a refused reply that stalls never holds a connection.
const discard = res => { try { res.body?.cancel?.()?.catch?.(() => {}); } catch { /* already closed */ } };
const readBlob = async res => {
  if (!res.ok) { discard(res); return { res, blob: null }; }
  return { res, blob: await res.blob() };
};
// Reads a body chunk by chunk, reporting progress so a long download keeps its deadline alive.
// The browser keeps the body (it may spill to disk); chunks pass through a counter on their way,
// one stream, so the download never runs ahead of the browser storing it.
const readBlobWithProgress = async (res, progress) => {
  if (!res.ok) { discard(res); return { res, blob: null }; }
  if (typeof res.body?.pipeThrough !== 'function' || typeof TransformStream !== 'function') return { res, blob: await res.blob() };
  const counted = res.body.pipeThrough(new TransformStream({
    transform(chunk, controller) { progress?.(); controller.enqueue(chunk); },
  }));
  return { res, blob: await new Response(counted, { headers: res.headers }).blob() };
};
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// TalkMap sanitizes IDs and may change their case, so compare case-insensitively.
const sameId = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

// What a TalkMap /health reply says about this browser's access. Authentication must be stated,
// not inferred from missing fields; only the loopback helper may run without a token, and then
// it must say so (authRequired: false). Used by discovery and again before every live capture.
function healthAccess(origin, data, token = '') {
  if (data?.ok !== true || data?.service !== 'TalkMap') return { reachable: false };
  if (typeof data.authRequired !== 'boolean' || typeof data.authenticated !== 'boolean') {
    return { reachable: false, message: 'This TalkMap did not state whether it requires a token. Update TalkMap.' };
  }
  const authRequired = data.authRequired || origin !== LOCAL_TALKMAP_BRIDGE_URL;
  // A remote Mac can only have authenticated this browser if it sent a token.
  // Without a token only a loopback Mac that says it needs none counts; anything else needs a token
  // the Mac says it accepted.
  const authenticated = token ? data.authenticated : origin === LOCAL_TALKMAP_BRIDGE_URL && !authRequired;
  return { reachable: true, authRequired, authenticated };
}

async function probeSingleOrigin(origin, { token: rawToken = '', fetchImpl = globalThis.fetch, timeoutMs = PROBE_TIMEOUT_MS, signal } = {}) {
  // One normalized token for the header and for judging what the Mac could have authenticated.
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  const startedAt = Date.now();
  try {
    const { res, data } = await fetchWithTimeout(
      fetchImpl,
      `${origin}/health`,
      { method: 'GET', headers: bridgeHeaders(token) },
      { timeoutMs, signal, read: readJson },
    );
    if (res.status === 401 || res.status === 403) {
      // Reachable, but this token is refused: the person needs to pair again, not find the Mac.
      return { ok: true, status: 'token_required', authenticated: false, authRequired: true, url: origin, httpStatus: res.status, capabilities: [] };
    }
    if (!res.ok) return { ok: false, status: 'offline', url: origin, httpStatus: res.status };
    const access = healthAccess(origin, data, token);
    if (!access.reachable) return { ok: false, status: 'offline', url: origin, ...(access.message ? { message: access.message } : {}) };
    const { authRequired, authenticated } = access;
    const status = authenticated ? 'connected' : 'token_required';
    return {
      ok: true,
      status,
      authenticated,
      authRequired,
      url: origin,
      latencyMs: Math.max(0, Date.now() - startedAt),
      version: typeof data.version === 'string' ? data.version : '',
      capabilities: Array.isArray(data.capabilities) ? data.capabilities : [],
      isRecording: Boolean(data.isRecording),
      defaultModel: typeof data.defaultModel === 'string' ? data.defaultModel : '',
      message: authenticated ? 'M5 Connected' : 'Token Required',
    };
  } catch {
    return { ok: false, status: 'offline', url: origin };
  }
}

/**
 * Probes the TalkMap M5 bridge. Only token-free discovery may try a second origin.
 * Always resolves (never throws) so offline or mobile browsers fail fast and gracefully.
 */
export async function probeTalkMapBridge({
  url = '',
  token = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = PROBE_TIMEOUT_MS,
  signal,
  hostname = globalThis.location?.hostname,
  fallbackToLocal = isLocalBrowserHost(hostname),
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 'offline', authenticated: false, authRequired: false, url: '', message: 'M5 Offline / Tailscale Disconnected' };
  }
  const sentToken = typeof token === 'string' ? token.trim() : '';
  const candidates = resolveTalkMapBridgeCandidates({ url, hostname, fallbackToLocal: fallbackToLocal && !sentToken });
  if (!candidates.length) {
    return {
      ok: false,
      status: 'invalid_url',
      authenticated: false,
      authRequired: false,
      url: '',
      message: invalidBridgeError().message,
    };
  }
  let tokenRequiredResult = null;
  for (const origin of candidates) {
    const result = await probeSingleOrigin(origin, { token: sentToken, fetchImpl, timeoutMs, signal });
    if (result.ok && result.authenticated) return result;
    if (result.ok && result.status === 'token_required' && !tokenRequiredResult) {
      tokenRequiredResult = result;
    }
  }
  if (tokenRequiredResult) return tokenRequiredResult;
  return {
    ok: false,
    status: 'offline',
    authenticated: false,
    authRequired: false,
    url: candidates[0],
    message: 'M5 Offline / Tailscale Disconnected',
  };
}

/**
 * Lists saved sessions from the M5 TalkMap library (GET /api/v1/sessions).
 * Throws when the library cannot be read, so an unreachable or refused library is never shown as empty.
 */
export async function listTalkMapSessions({
  url = '',
  token = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 4000,
  signal,
} = {}) {
  const origin = requireBridgeOrigin(url, { fallbackToLocal: false });
  const { res, data } = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions`,
    { method: 'GET', headers: bridgeHeaders(token) },
    { timeoutMs, signal, read: readJson },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  // A failure envelope, a missing list or any row without an ID is not a library listing:
  // showing it as empty (or as fewer recordings) would hide recordings that exist.
  const rows = data?.sessions;
  if (!res.ok || data?.ok === false || !Array.isArray(rows)
    || !rows.every(row => isObject(row) && typeof row.id === 'string' && row.id.trim())) {
    throw Object.assign(new Error(`The M5 library did not return a readable list (HTTP ${res.status}).`), { status: res.status, code: 'unreadable' });
  }
  return rows;
}

/**
 * Fetches a saved M5 TalkMap session as a canonical `.threads` v2 artifact JSON object.
 */
export async function fetchTalkMapThreadsArtifact(
  sessionId,
  { url = '', token = '', fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS, signal } = {},
) {
  const origin = requireBridgeOrigin(url, { fallbackToLocal: false });
  const { res, data } = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}.threads`,
    { method: 'GET', headers: bridgeHeaders(token) },
    { timeoutMs, signal, read: readJson },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not load TalkMap session ${sessionId} (HTTP ${res.status}).`), { status: res.status });
  }
  if (!isObject(data)) throw new Error(`TalkMap session ${sessionId} was not readable JSON.`);
  return data;
}

function extensionForAudioMime(mimeType) {
  const lower = String(mimeType || '').toLowerCase();
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('ogg')) return 'ogg';
  return 'webm';
}

/**
 * Fetches saved audio bytes for an M5 TalkMap session (GET /api/v1/sessions/:id/audio) with Bearer auth.
 * Returns { blob, mimeType, file } so callers can hand `file` directly to `/view` playback on iPad/desktop.
 */
export async function fetchTalkMapSessionAudioBlob(
  sessionId,
  { url = '', token = '', title = '', fetchImpl = globalThis.fetch, timeoutMs = 30_000, signal } = {},
) {
  const origin = requireBridgeOrigin(url, { fallbackToLocal: false });
  const { res, blob } = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}/audio`,
    { method: 'GET', headers: bridgeHeaders(token) },
    { timeoutMs, signal, read: readBlob },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not load audio for TalkMap session ${sessionId} (HTTP ${res.status}).`), { status: res.status });
  }
  if (!blob?.size) throw new Error(`TalkMap returned no audio for session ${sessionId}.`);
  const mimeType = res.headers?.get?.('content-type')?.split(';')[0]?.trim() || blob.type || 'audio/wav';
  const ext = extensionForAudioMime(mimeType);
  const safeBase = String(title || sessionId).replace(/[^\w.-]+/g, '_').slice(0, 80) || 'audio';
  const file = typeof File === 'function'
    ? new File([blob], `${safeBase}.${ext}`, { type: mimeType })
    : blob;
  return { blob, mimeType, file };
}

/**
 * Fetches authenticated session audio and returns an Object URL + revoke cleanup helper.
 */
export async function fetchTalkMapSessionAudioUrl(sessionId, options = {}) {
  const { blob, mimeType, file } = await fetchTalkMapSessionAudioBlob(sessionId, options);
  const objectUrl = URL.createObjectURL(blob);
  return { url: objectUrl, mimeType, blob, file, revoke: () => URL.revokeObjectURL(objectUrl) };
}

/**
 * Upserts a browser/iPad conversation (`.threads` v2 JSON or session payload) into the M5 TalkMap library.
 */
export async function saveSessionToTalkMapBridge(
  payload,
  { url = '', token = '', fetchImpl = globalThis.fetch, timeoutMs = 15_000, signal } = {},
) {
  const origin = requireBridgeOrigin(url, { fallbackToLocal: false });
  const { res, data } = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions`,
    {
      method: 'POST',
      headers: bridgeHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    },
    { timeoutMs, signal, read: readJson },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not save session to M5 library (HTTP ${res.status}).`), { status: res.status });
  }
  return data;
}

/**
 * Uploads raw audio bytes to an M5 TalkMap session (PUT /api/v1/sessions/:id/audio).
 */
export async function uploadAudioToTalkMapBridge(
  sessionId,
  audioBlob,
  { url = '', token = '', mimeType = '', fetchImpl = globalThis.fetch, timeoutMs = 60_000, signal } = {},
) {
  if (!audioBlob || !audioBlob.size) throw new Error('No audio data to upload to M5.');
  const origin = requireBridgeOrigin(url, { fallbackToLocal: false });
  const contentType = (mimeType || audioBlob.type || 'audio/webm').split(';')[0].trim();
  const { res, data } = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}/audio`,
    {
      method: 'PUT',
      headers: bridgeHeaders(token, { 'Content-Type': contentType }),
      body: audioBlob,
    },
    { timeoutMs, signal, read: readJson },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not upload audio to M5 library (HTTP ${res.status}).`), { status: res.status });
  }
  // No receipt is not a success: the caller checks ok, id and bytes.
  return data;
}

/**
 * Renames or updates notes on a saved M5 TalkMap session (PATCH /api/v1/sessions/:id).
 */
export async function renameTalkMapSession(
  sessionId,
  patch,
  { url = '', token = '', fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS, signal } = {},
) {
  const origin = requireBridgeOrigin(url, { fallbackToLocal: false });
  const body = {};
  if (typeof patch === 'string') body.title = patch;
  else if (patch && typeof patch === 'object') {
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.notes !== undefined) body.notes = patch.notes;
  }
  const { res, data } = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: 'PATCH',
      headers: bridgeHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    },
    { timeoutMs, signal, read: readJson },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not rename TalkMap session (HTTP ${res.status}).`), { status: res.status });
  }
  // TalkMap echoes the title it stored (it may tidy it); no title means the rename did not happen.
  const titleConfirmed = body.title === undefined || (typeof data?.title === 'string' && data.title.trim());
  if (data?.ok !== true || !sameId(data.id, sessionId) || !titleConfirmed) {
    throw Object.assign(new Error('The M5 did not confirm the rename. Refresh the library to see its current state.'), { code: 'unconfirmed' });
  }
  return data;
}

/**
 * Moves a saved M5 TalkMap session to macOS Trash (DELETE /api/v1/sessions/:id).
 */
export async function deleteTalkMapSession(
  sessionId,
  { url = '', token = '', fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS, signal } = {},
) {
  const origin = requireBridgeOrigin(url, { fallbackToLocal: false });
  const { res, data } = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE', headers: bridgeHeaders(token) },
    { timeoutMs, signal, read: readJson },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not move TalkMap session to Trash (HTTP ${res.status}).`), { status: res.status });
  }
  if (data?.ok !== true || !sameId(data.id, sessionId) || data.trashed !== true) {
    throw Object.assign(new Error('The M5 did not confirm the move to Trash. Refresh the library to see its current state.'), { code: 'unconfirmed' });
  }
  return data;
}

/**
 * Lists Ollama models available on the M5 bridge (GET /api/v1/llm/models).
 */
export async function fetchTalkMapLlmModels({
  url = '',
  token = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
  signal,
} = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false, defaultModel: '', models: [] };
  let origin;
  try { origin = requireBridgeOrigin(url, { fallbackToLocal: false }); } catch { return { ok: false, defaultModel: '', models: [] }; }
  try {
    const { res, data } = await fetchWithTimeout(
      fetchImpl,
      `${origin}/api/v1/llm/models`,
      { method: 'GET', headers: bridgeHeaders(token) },
      { timeoutMs, signal, read: readJson },
    );
    if (!res.ok) return { ok: false, status: res.status, defaultModel: '', models: [] };
    // An unreadable reply or one without a model list is not an available service.
    if (data?.ok !== true || !Array.isArray(data.models)) return { ok: false, status: res.status, defaultModel: '', models: [] };
    const rawModels = data.models;
    const models = rawModels
      .map(item => {
        if (typeof item === 'string') return item.trim() ? { id: item.trim(), label: item.trim() } : null;
        const id = typeof item?.id === 'string' ? item.id.trim() : typeof item?.name === 'string' ? item.name.trim() : '';
        return id ? { id, label: typeof item?.label === 'string' && item.label.trim() ? item.label.trim() : id } : null;
      })
      .filter(Boolean);
    return {
      ok: models.length > 0,
      defaultModel: typeof data.defaultModel === 'string' ? data.defaultModel : '',
      models,
    };
  } catch {
    return { ok: false, defaultModel: '', models: [] };
  }
}

/**
 * Checks multilingual STT engine readiness on the M5 bridge (GET /api/v1/stt/status).
 */
export async function fetchTalkMapSttStatus({
  url = '',
  token = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 4000,
  signal,
} = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false, engines: {} };
  let origin;
  try { origin = requireBridgeOrigin(url, { fallbackToLocal: false }); } catch { return { ok: false, engines: {} }; }
  try {
    const { res, data } = await fetchWithTimeout(
      fetchImpl,
      `${origin}/api/v1/stt/status`,
      { method: 'GET', headers: bridgeHeaders(token) },
      { timeoutMs, signal, read: readJson },
    );
    if (!res.ok) return { ok: false, status: res.status, engines: {} };
    // Only an engine that says ready: true is ready; a missing field means unknown, not ready.
    const engines = isObject(data?.engines)
      ? Object.fromEntries(Object.entries(data.engines).filter(([, value]) => isObject(value))
        .map(([id, value]) => [id, { ...value, ready: value.ready === true }]))
      : {};
    return {
      ok: data?.ok === true && Object.values(engines).some(engine => engine.ready),
      engines,
    };
  } catch {
    return { ok: false, engines: {} };
  }
}

/**
 * Local/Bridge live capture session controller for TalkMap macOS helper.
 * Supports authenticated Tailscale and local loopback bridges, dual-channel Me/Remote
 * streaming, optional M5 FluidAudio remote WAV diarization + ADR-058 voice identity,
 * pause/resume elapsed offsets, and mixed WAV archive export.
 */
export class TalkMapLocalLiveSession {
  constructor({
    url = '',
    token = '',
    mode = 'meeting',
    m5Url = '',
    m5Token = '',
    pollMs = DEFAULT_POLL_MS,
    fetchImpl = globalThis.fetch,
    onStage,
    onTranscript,
    onAudio,
    onAudioChunk,
    onVoiceSamples,
    onMetrics,
    onFailure,
    audioStallMs = AUDIO_TIMEOUT_MS,
  } = {}) {
    // Explicit bridge URL is required: fail closed (never default to loopback while retaining a tailnet token).
    this.url = typeof url === 'string' && url.trim() ? (normalizeTalkMapBridgeUrl(url) || '') : '';
    this.token = this.url && typeof token === 'string' ? token.trim() : '';
    this.mode = mode === 'in_person' ? 'in_person' : 'meeting';
    // Fail closed on untrusted diarization endpoints so remote WAV slices and m5Token never leave the tailnet.
    this.m5Url = typeof m5Url === 'string' && m5Url.trim() ? (normalizeTailnetUrl(m5Url) || '') : '';
    this.m5Token = this.m5Url && typeof m5Token === 'string' ? m5Token.trim() : '';
    this.pollMs = pollMs;
    this.audioStallMs = audioStallMs;
    this.fetchImpl = fetchImpl;
    Object.assign(this, { onStage, onTranscript, onAudio, onAudioChunk, onVoiceSamples, onMetrics, onFailure });
    this.state = 'idle';
    this.pollTimer = null;
    this.startController = null;
    this.startedAt = 0;
    this.elapsedOffsetMs = 0;
    this.baseFinalTokens = [];
    this.lastFinalTokens = [];
    this.lastBridgeSnapshot = null;
    this.lastSignature = '';
    this.ttftMs = null;
    this.segmentNumber = 0;
    this.audioSegments = [];
    this.diarizeSessionId = globalThis.crypto?.randomUUID?.() ?? `tm-${Date.now()}`;
    this.diarizedSliceIndices = new Set();
    this.diarizedDone = new Set();
    this.jobs = newJobs();
    this.confirmedOff = new Set(); // captures the Mac confirmed off (stopped or unknown)
    this.diarizedRemoteTokens = [];
    this.diarizeQueue = Promise.resolve();
    // Capture identity (TalkMap capture_id_v1, see docs/TALKMAP_BRIDGE_API.md "Live capture"):
    // every stop, snapshot, audio and slice request names this capture, and the Mac refuses
    // a request for any other one. A lost or contradictory reply is never reported as "off".
    this.captureId = null;
    this.operationId = null;
    this.stopPending = false;
    this.stopUnconfirmed = false;
    this.finishRequested = false;
    // Ranges [startMs, endMs) whose Remote speech was replaced by M5 diarization.
    this.diarizedRanges = [];
    this.sliceAttempts = new Map();
    // Bumped by every start and cancel; a late reply from an older one changes nothing.
    this.generation = 0;
    // { sessionId } or { operationId } the Mac has not confirmed as off. Resolved before any new start.
    this.unresolved = null;
    // Set when a recorded part's audio could not be downloaded: the archive is then incomplete.
    this.missingAudioParts = [];
    // True from the first recorded part until Stop or Cancel; decides whether Start continues it.
    this.conversationOpen = false;
    this.pollSeq = 0;
    this.lastAppliedPoll = 0;
    this.pollInFlight = null;
    this.lastRevision = -Infinity;
    this.pollEpoch = 0;
    this.endedElsewhere = false;
    this.partDurationMs = null;
  }

  _emitStage(stage, message) {
    this.state = stage;
    this.onStage?.({
      stage,
      startedAt: this.startedAt || Date.now(),
      elapsedOffsetMs: this.elapsedOffsetMs,
      message,
    });
  }

  // Also retires any poll still in flight, so a late reply cannot undo Stop or a terminal reply.
  _clearPoll() {
    this.pollEpoch = (this.pollEpoch || 0) + 1;
    // A retired poll stops downloading, so it never holds up the next capture's polling.
    if (this.pollInFlight) this.pollInFlight.abort();
    this.pollInFlight = null;
    if (this.pollTimer !== null) {
      globalThis.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  _buildMergedTokens(snapshot) {
    const offset = this.elapsedOffsetMs;
    const rawFinal = Array.isArray(snapshot?.finalTokens)
      ? snapshot.finalTokens.filter(isObject)
      : Array.isArray(snapshot?.utterances)
        ? snapshot.utterances.filter(isObject).map((u, i) => ({
            text: `${i ? '\n' : ''}${tokenText(u.text).trim()}`,
            speaker: u.speaker || 'Speaker 1',
            startMs: Number.isFinite(u.startMs) ? u.startMs : null,
            endMs: Number.isFinite(u.endMs) ? u.endMs : null,
          })).filter(t => t.text.trim())
        : [];
    const rawPartial = Array.isArray(snapshot?.partialTokens) ? snapshot.partialTokens.filter(isObject) : [];

    const hasDiarizedRemote = this.diarizedRemoteTokens.length > 0;
    // Replace TalkMap's own Remote words only where a slice was diarized; keep them elsewhere,
    // so one failed slice never deletes speech. Untimed words cannot be placed and are kept.
    // A TalkMap Remote word is replaced only when one span the M5 heard covers all of it (within
    // REPLACE_SLACK_MS); a word that runs past that span keeps its speech. Untimed words stay.
    // Diarization replaces whole slices, never single words: a slice's Remote words are replaced by
    // the M5's segments for that slice only if every TalkMap Remote word placed in it (by its middle,
    // or an untimed word by its place) is timed and lies inside one span the M5 heard. Otherwise TalkMap keeps the whole slice. So no
    // two recognizers' words are interleaved within a slice's Remote speech.
    const slices = new Map(); // sliceFrom -> { to, spans, tokens }
    this.diarizedRanges.forEach(([from, to, sliceFrom, sliceTo], r) => {
      if (!slices.has(sliceFrom)) slices.set(sliceFrom, { from: sliceFrom, to: sliceTo, spans: [], tokens: [], ok: true });
      const slice = slices.get(sliceFrom);
      slice.spans.push([from, to]);
      slice.tokens.push(this.diarizedRemoteTokens[r]);
    });
    const sorted = [...slices.values()].sort((a, b) => a.from - b.from);
    const sliceAt = ms => { // binary search: slices do not overlap
      let lo = 0;
      let hi = sorted.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (ms < sorted[mid].from) hi = mid - 1;
        else if (ms >= sorted[mid].to) lo = mid + 1;
        else return sorted[mid];
      }
      return null;
    };
    // A word that is not replaced keeps TalkMap's words in every slice it touches (an untimed one:
    // the slice at its place), so the same speech is never shown twice.
    const touching = (from, to) => { // slices overlapping [from, to], or holding a point
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid].to <= from) lo = mid + 1; else hi = mid; }
      const out = [];
      for (let i = lo; i < sorted.length && (sorted[i].from < to || (from === to && sorted[i].from <= from)); i += 1) out.push(sorted[i]);
      return out;
    };
    const holdSlices = (from, to) => { for (const slice of touching(from, to)) slice.ok = false; };
    // A word with one known time is placed at that time; with none, after the word before it.
    // An end-only word's speech lies before its end, so it belongs to the slice that end closes.
    const anchorOf = (start, end, key) => (Number.isFinite(start) ? start : Number.isFinite(end) ? end - END_ONLY_BEFORE_MS : key);
    // Each TalkMap word: a place in time that never decreases along TalkMap's order (its start,
    // or for an untimed word the end of the word before it).
    let lastKey = offset;
    let lastEnd = offset;
    // Where a system-audio word without times was heard: after the system-audio word before it
    // (microphone words run on their own clock and say nothing about it).
    let heardEnd = offset;
    const placeHeard = (start, end) => {
      const at = anchorOf(start, end, heardEnd);
      heardEnd = Number.isFinite(end) ? end : Number.isFinite(start) ? start : at;
      return at;
    };
    const entries = rawFinal.map(t => {
      const start = shiftTime(t.startMs, offset);
      const end = shiftTime(t.endMs, offset);
      const timed = Number.isFinite(start) && Number.isFinite(end) && end >= start;
      const key = Math.max(lastKey, anchorOf(start, end, lastEnd));
      lastKey = key;
      lastEnd = Math.max(key, Number.isFinite(end) ? end : key);
      const place = t.speaker === 'Me' ? null : placeHeard(start, end);
      const slice = t.speaker === 'Me' ? null : sliceAt(timed ? (start + end) / 2 : place);
      // Covered: a Remote word whose middle lies inside one span the M5 heard, and the whole word
      // within that span give or take COVER_SLACK_MS. Any other word placed in the slice (an
      // untimed one, or system-audio speech under another label) keeps the slice TalkMap's.
      const middle = (start + end) / 2;
      const slack = ONE_WORD.test(tokenText(t.text).trim()) ? COVER_SLACK_MS : 0;
      const covered = slice && t.speaker === 'Remote' && timed && slice.spans.some(([from, to]) => middle >= from && middle <= to
        && start >= from - slack && end <= to + slack);
      if (t.speaker !== 'Me' && !covered) holdSlices(timed ? start : place, timed ? end : place);
      return { t, key, timed, start, end, slice: t.speaker === 'Remote' ? slice : null };
    });
    // Words TalkMap has not finalized yet keep their slice TalkMap's too, so live text never shows
    // the same speech twice.
    for (const t of rawPartial) {
      const start = shiftTime(t.startMs, offset);
      const end = shiftTime(t.endMs, offset);
      const key = Math.max(lastKey, anchorOf(start, end, lastEnd));
      lastKey = key;
      lastEnd = Math.max(key, Number.isFinite(end) ? end : key);
      if (t.speaker === 'Me') continue;
      const place = placeHeard(start, end);
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) holdSlices(start, end);
      else holdSlices(place, place);
    }
    // A covered word kept because its slice stays TalkMap's holds every slice it touches as well;
    // repeat until nothing changes, so no kept word sits beside a replacement of itself.
    // Each slice is visited once: when it stops being replaced, its timed Remote words hold the
    // slices they touch.
    const wordsIn = new Map();
    for (const e of entries) if (e.slice && e.timed) (wordsIn.get(e.slice) || wordsIn.set(e.slice, []).get(e.slice)).push(e);
    const held = sorted.filter(slice => !slice.ok);
    while (held.length) {
      for (const e of wordsIn.get(held.pop()) || []) {
        for (const other of touching(e.start, e.end)) if (other.ok) { other.ok = false; held.push(other); }
      }
    }
    const order = new Map();
    const bridgeFinal = entries
      .filter(e => !(e.slice && e.slice.ok))
      .map(({ t, key }) => {
        const token = {
          text: tokenText(t.text),
          speaker: t.speaker ?? null,
          startMs: shiftTime(t.startMs, offset),
          endMs: shiftTime(t.endMs, offset),
        };
        order.set(token, key);
        return token;
      });

    let currentSegmentFinal;
    let diarizedShown = [];
    if (hasDiarizedRemote) {
      // Two ordered lists merged by time: TalkMap's kept words (never reordered) and the M5's
      // segments of the replaced slices (in their time order). A tie goes to the TalkMap word.
      const kept = bridgeFinal.filter(word => word.text !== '\n' && word.text.trim().length > 0);
      const startOf = d => (Number.isFinite(d.startMs) ? d.startMs : 0);
      const diarized = [...slices.values()].filter(slice => slice.ok).flatMap(slice => slice.tokens)
        .sort((a, b) => startOf(a) - startOf(b));
      diarizedShown = diarized;
      const spokenOnly = [];
      let next = 0;
      for (const t of kept) {
        while (next < diarized.length && startOf(diarized[next]) < order.get(t)) {
          spokenOnly.push(diarized[next]);
          next += 1;
        }
        spokenOnly.push(t);
      }
      spokenOnly.push(...diarized.slice(next));
      // A line break separates M5 segments and speaker changes; TalkMap's own consecutive words
      // keep their own spacing.
      const fromM5 = new Set(diarizedShown);
      currentSegmentFinal = [];
      for (let i = 0; i < spokenOnly.length; i += 1) {
        const prev = spokenOnly[i - 1];
        const cur = spokenOnly[i];
        if (prev && (fromM5.has(prev) || fromM5.has(cur) || prev.speaker !== cur.speaker)) {
          currentSegmentFinal.push({ text: '\n', speaker: null, startMs: null, endMs: null });
        }
        currentSegmentFinal.push(cur);
      }
    } else {
      currentSegmentFinal = bridgeFinal;
    }

    const shiftedPartial = rawPartial.map(t => ({
      text: tokenText(t.text),
      speaker: t.speaker ?? null,
      startMs: shiftTime(t.startMs, offset),
      endMs: shiftTime(t.endMs, offset),
    }));

    const sep = this.baseFinalTokens.length && currentSegmentFinal.length
      ? [{ text: '\n', speaker: null, startMs: null, endMs: null }]
      : [];
    const finalTokens = [...this.baseFinalTokens, ...sep, ...currentSegmentFinal];
    const partialText = shiftedPartial.length
      ? shiftedPartial.map(t => t.text).join('')
      : (typeof snapshot?.partialText === 'string' ? snapshot.partialText : '');
    return {
      finalTokens,
      partialTokens: shiftedPartial,
      finalText: finalTokens.map(t => t.text).join(''),
      partialText,
    };
  }

  // `schedule: false` updates the transcript without fetching or sending any audio.
  _applySnapshot(snapshot, { schedule = true } = {}) {
    if (!snapshot || typeof snapshot !== 'object') return;
    this.lastBridgeSnapshot = snapshot;

    // A count or length outside what a real recording can have schedules nothing.
    const count = snapshot.remoteSliceCount;
    const sliceMs = snapshot.sliceDurationMs;
    const validSlices = Number.isSafeInteger(count) && count >= 0 && count <= MAX_SLICES
      && Number.isFinite(sliceMs) && sliceMs >= 1000 && sliceMs <= 60_000;
    const remoteSliceCount = validSlices ? count : 0;
    if (schedule && this.m5Url && this.mode === 'meeting' && remoteSliceCount > 0 && this.captureId) {
      // Each job is bound to the capture it was queued for, never to whatever runs when it executes.
      const captureId = this.captureId;
      for (let idx = 0; idx < remoteSliceCount; idx += 1) {
        if (!this.diarizedSliceIndices.has(idx) && (this.sliceAttempts.get(idx) || 0) < MAX_SLICE_ATTEMPTS) {
          this.diarizedSliceIndices.add(idx);
          const job = { index: idx, captureId, generation: this.generation, jobs: this.jobs, fromMs: this.elapsedOffsetMs + idx * sliceMs, sliceMs };
          this.diarizeQueue = this.diarizeQueue.then(() => this._diarizeRemoteSlice(job));
        }
      }
    }

    this._emitTranscriptIfChanged(snapshot);
  }

  _emitTranscriptIfChanged(snapshot) {
    const merged = this._buildMergedTokens(snapshot);
    this.lastFinalTokens = merged.finalTokens;

    // Speaker and timing corrections are changes too.
    const sig = JSON.stringify([merged.finalTokens, merged.partialTokens, merged.partialText]);
    if (sig !== this.lastSignature) {
      this.lastSignature = sig;
      if (this.ttftMs == null && (merged.finalTokens.length || merged.partialTokens.length || merged.partialText)) {
        this.ttftMs = Math.max(0, Date.now() - this.startedAt);
      }
      this.onTranscript?.(merged);
      this.onMetrics?.({
        provider: 'talkmap_mac',
        ttftMs: this.ttftMs,
        lastLatencyMs: null,
        lastWordAt: merged.finalTokens.length || merged.partialTokens.length || merged.partialText ? Date.now() : null,
        audioSeconds: snapshot?.elapsedMs ? Math.round((snapshot.elapsedMs + this.elapsedOffsetMs) / 1000) : null,
        costUsd: 0,
      });
    }
  }

  async _post(path, body, read = readAnyJson) {
    const generation = this.generation;
    const reply = await fetchWithTimeout(this.fetchImpl, `${this.url}${CAPTURE_BASE}/${path}`, {
      method: 'POST',
      headers: bridgeHeaders(this.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    }, { timeoutMs: REQUEST_TIMEOUT_MS, maxMs: path === 'stop' ? STOP_MAX_MS : Infinity, read });
    this._noteRefusal(reply.res, generation);
    return reply;
  }

  // Remembers whether TalkMap last refused this page's token, so an "it may still be recording"
  // warning also says what to do about it.
  _noteRefusal(res, generation = this.generation) {
    if (!res) return;
    // Only an accepted request clears a refusal (a proxy error says nothing about the token), and
    // only one sent in the current attempt: an older reply may predate the refusal.
    if (generation !== this.generation) return; // an earlier attempt's reply says nothing now
    if (res.status === 401 || res.status === 403) this.tokenRefused = true;
    else if (res.ok) this.tokenRefused = false;
  }

  _uncertain(message) {
    return this.tokenRefused ? `${message} ${STOP_REFUSED_NOTE}` : message;
  }

  // Path for a request about one capture only; the Mac refuses it for any other capture.
  _capturePath(captureId, path) {
    return `${this.url}${CAPTURE_BASE}/sessions/${encodeURIComponent(captureId)}/${path}`;
  }

  // Media is used only when it names its capture and is one whole WAV file.
  async _readCaptureMedia(captureId, path, timeoutMs, signal, { streamed = false } = {}) {
    // Status and capture header are checked before the body is read, so a reply that is not this
    // capture's media (a proxy page that keeps arriving) is dropped at once instead of downloaded.
    const read = (res, progress) => {
      if (res.status !== 200 || res.headers?.get?.(CAPTURE_HEADER) !== captureId) {
        discard(res);
        return Promise.resolve({ res, blob: null });
      }
      return streamed ? readBlobWithProgress(res, progress) : readBlob(res);
    };
    const { res, blob } = await fetchWithTimeout(this.fetchImpl, this._capturePath(captureId, path), {
      method: 'GET',
      headers: bridgeHeaders(this.token),
    }, { timeoutMs, signal, read });
    // The archive's refusal is what its warning explains; a slice reply says nothing about it.
    if (path === 'audio') this._noteRefusal(res);
    if (!blob) return null;
    // Cancel does not wait for the header read either; its late result is ignored.
    const info = await untilAborted(wholeWavInfo(blob), signal, REQUEST_TIMEOUT_MS);
    return info ? { blob, durationMs: info.durationMs } : null;
  }

  async _diarizeRemoteSlice({ index, captureId, generation, jobs, fromMs, sliceMs }) {
    // Cancel and every Start bump the generation, so a job from a cancelled or earlier capture
    // never sends audio or changes anything, even while a later Start is still resolving. Jobs are
    // also suspended (their batch aborted) when the capture ends elsewhere or finalizing runs out
    // of time; Stop queues what is left again.
    const current = () => this.state !== 'cancelled' && this.generation === generation && this.captureId === captureId
      && this.jobs === jobs && !jobs.signal.aborted;
    if (!current()) return;
    this.sliceAttempts.set(index, (this.sliceAttempts.get(index) || 0) + 1); // counted when it runs
    jobs.running.add(index);
    if (!current() || !this.url || !this.m5Url) return;
    try {
      const media = await this._readCaptureMedia(captureId, `remote-slices/${index}`, REQUEST_TIMEOUT_MS, jobs.signal);
      if (!current()) return;
      if (!media) throw new Error('slice unavailable');
      const wavBlob = media.blob;
      // Speech can only be placed inside the audio that was actually sent.
      const heardMs = Math.min(sliceMs, media.durationMs);

      const form = new FormData();
      form.append('file', wavBlob, `remote-slice-${index}.wav`);
      form.append('response_format', 'verbose_json');
      form.append('live_slice', 'true');
      form.append('diarize', 'true');
      form.append('session_id', this.diarizeSessionId);
      if (this.onVoiceSamples && this.diarizeSessionId) {
        requestQualifiedVoiceSamples(form);
      }

      const headers = this.m5Token ? { Authorization: `Bearer ${this.m5Token}` } : {};
      const { res: m5Res, data: payload } = await fetchWithTimeout(this.fetchImpl, this.m5Url, {
        method: 'POST',
        body: form,
        headers,
      }, { timeoutMs: REQUEST_TIMEOUT_MS, signal: jobs.signal, read: readJson });
      if (!current()) return;
      if (!m5Res.ok || !isObject(payload) || payload.ok === false) throw new Error('diarization unavailable');

      // Only timed speech inside this slice replaces TalkMap's words, and only for the span the
      // M5 heard; an untimed or out-of-range segment cannot be placed, so it changes nothing.
      const tokens = [];
      const ranges = [];
      const visibleSpeakers = new Set();
      for (const seg of parseM5Segments(payload)) {
        const text = String(seg.text || '').trim();
        const from = Number(seg.startMs);
        const to = Number(seg.endMs);
        if (!text || !Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from || from >= heardMs || to > heardMs + REPLACE_SLACK_MS) continue;
        if (seg.speaker) visibleSpeakers.add(seg.speaker);
        const startMs = fromMs + from;
        const endMs = fromMs + Math.min(to, heardMs);
        tokens.push({ text, speaker: seg.speaker ? `Remote: ${seg.speaker}` : 'Remote', startMs, endMs });
        ranges.push([startMs, endMs, fromMs, fromMs + heardMs]);
      }
      // No usable speech is not a replacement: TalkMap's own Remote words stay.
      if (!tokens.length) throw new Error('no diarized speech');
      this.diarizedRemoteTokens.push(...tokens);
      this.diarizedRanges.push(...ranges);
      if (this.onVoiceSamples) {
        const qualified = readQualifiedVoiceSamples(payload)
          .filter(sample => visibleSpeakers.has(sample.speaker))
          .map(sample => ({ ...sample, speaker: `Remote: ${sample.speaker}` }));
        if (qualified.length) this.onVoiceSamples(qualified);
      }
      this.diarizedDone.add(index);
      if (this.lastBridgeSnapshot) this._emitTranscriptIfChanged(this.lastBridgeSnapshot);
    } catch {
      // TalkMap's own Remote words stay for this range; the next snapshot may retry the slice.
      if (current()) this.diarizedSliceIndices.delete(index);
    } finally {
      jobs.running.delete(index);
    }
  }

  // Fetch this part's recording at once; publish it now, or (publish: false) return a function
  // that publishes it, so Stop can still be cancelled while diarization finishes.
  async _fetchAndEmitSessionAudio(complete, { publish = true } = {}) {
    const captureId = this.captureId;
    if (!this.url || !captureId) return () => {};
    const part = this.segmentNumber;
    // Cancel aborts this download, so a new Start is not held up by it.
    const download = new AbortController();
    this.download = download;
    // A long recording takes minutes to download: the deadline is for a stall, not the whole body.
    const media = await this._readCaptureMedia(captureId, 'audio', this.audioStallMs, download.signal, { streamed: true }).catch(() => null);
    if (this.download === download) this.download = null;
    if (this.state === 'cancelled' || download.signal.aborted || this.captureId !== captureId) return () => {};
    const blob = media?.blob || null;
    // The part's length as recorded, so Resume places the next part after it, not after the time
    // spent stopping and downloading.
    this.partDurationMs = media ? media.durationMs : null;
    const emit = () => {
      if (!blob) {
        // Never pass a later part off as the whole recording, and say so in the archive too.
        this.missingAudioParts.push(part);
        this.onFailure?.({
          recoverable: true,
          message: this.captureGone !== captureId && this.tokenRefused
            ? `TalkMap refused this page's bridge token, so the audio for part ${part} could not be downloaded. The Mac may still have it: pair again in Settings and look for it in the TalkMap library.`
            : this.captureGone === captureId
              ? `TalkMap no longer has part ${part}, so its audio could not be saved. The recording on this page is incomplete.`
              : `TalkMap did not return the audio for part ${part}. The recording on this page is incomplete; the Mac may still have it.`,
        });
      } else {
        const mimeType = 'audio/wav';
        this.audioSegments.push({ number: part, blob, mimeType, complete: true });
        this.onAudioChunk?.({ segment: part, index: 0, mimeType, blob });
      }
      this._emitAudio(complete || this.finishRequested);
    };
    if (publish) emit();
    return publish ? () => {} : emit;
  }

  _emitAudio(complete) {
    const last = this.audioSegments[this.audioSegments.length - 1];
    if (!last) return;
    this.lastArchiveComplete = Boolean(complete);
    this.onAudio?.({
      ...last,
      complete: Boolean(complete) && this.missingAudioParts.length === 0,
      missingParts: [...this.missingAudioParts],
      segments: [...this.audioSegments],
    });
  }

  // A snapshot no older than the one shown; once the Mac sends revisions, every snapshot must carry one.
  _fresh(snapshot) {
    const revision = revisionOf(snapshot);
    if (Number.isFinite(revision) ? revision < this.lastRevision : Number.isFinite(this.lastRevision)) return false;
    if (Number.isFinite(revision)) this.lastRevision = revision;
    return true;
  }

  async _pollOnce() {
    // One poll at a time, so replies arrive in the order the Mac produced them.
    if (this.pollInFlight) { this._pollMissed(); return; } // a poll still downloading proves nothing
    if (this.state !== 'recording' || !this.url || !this.captureId || this.stopPending || this.stopUnconfirmed || this.endedElsewhere) return;
    const captureId = this.captureId;
    const epoch = this.pollEpoch;
    const seq = ++this.pollSeq;
    const askedAt = Date.now();
    const poll = new AbortController();
    this.pollInFlight = poll;
    try {
      const { res, data: snap } = await fetchWithTimeout(this.fetchImpl, this._capturePath(captureId, 'snapshot'), {
        method: 'GET',
        headers: bridgeHeaders(this.token),
      }, { timeoutMs: REQUEST_TIMEOUT_MS, signal: poll.signal, read: readPollReply });
      // A reply from before Stop, a terminal reply or a newer poll changes nothing.
      if (epoch !== this.pollEpoch || seq < this.lastAppliedPoll || this.captureId !== captureId) return;
      if (this.state !== 'recording' || this.stopPending || this.stopUnconfirmed) return;
      const gone = TalkMapLocalLiveSession._unknownCapture(res, snap, captureId);
      if (res.status === 401 || res.status === 403) {
        // A refused token is not a passing glitch: say the page can no longer see this capture.
        if (!this.pollRefused) this.onFailure?.({ recoverable: true, message: POLL_REFUSED_MESSAGE });
        this.pollRefused = true;
        return;
      }
      this.pollRefused = false;
      if (!gone && (!res.ok || !isObject(snap) || snap.sessionId !== captureId)) { this._pollMissed(); return; }
      // The snapshot describes the Mac when it was asked, not when the reply finished arriving.
      this.lastGoodPollAt = Math.max(this.lastGoodPollAt || 0, askedAt);
      if (Date.now() - askedAt < POLL_STALE_MS) this.pollStaleWarned = false; // only a fresh answer
      // A snapshot older than one already shown (by the Mac's revision, when it sends one) is skipped.
      // Once the Mac sends revisions (from the accepted Start on), every snapshot must carry one.
      // A matching terminal reply retires audio work even when its words cannot be shown.
      const terminal = gone || snap.isRecording === false;
      if (!terminal && !this._fresh(snap)) return;
      this.lastAppliedPoll = seq;
      if (terminal) {
        // Stop asking and retire audio work first; send nothing on the user's behalf. A terminal
        // snapshot updates the words only; audio is fetched when the person presses Stop.
        this.endedElsewhere = true;
        this.confirmedOff.add(captureId); // a stopped or unknown capture never records again
        this._suspendJobs();
        this._clearPoll();
        const reason = gone ? CAPTURE_GONE_MESSAGE : endedMessage(snap.endedReason);
        this.onFailure?.({ recoverable: true, message: reason });
        if (!gone && this._fresh(snap)) this._applySnapshot(snap, { schedule: false });
        return;
      }
      this._applySnapshot(snap);
      if (snap.error) this.onFailure?.({ recoverable: true, message: `TalkMap: ${snap.error}` });
    } catch {
      // Transient poll error; keep session alive until Stop or next poll.
      if (epoch === this.pollEpoch && this.captureId === captureId) this._pollMissed();
    } finally {
      if (this.pollInFlight === poll) this.pollInFlight = null;
    }
  }

  // A poll that brought no usable snapshot. Brief gaps are normal; a long one is reported once.
  _pollMissed() {
    if (this.state !== 'recording' || this.stopPending || this.endedElsewhere || this.pollStaleWarned) return;
    if (Date.now() - (this.lastGoodPollAt || 0) < POLL_STALE_MS) return;
    this.pollStaleWarned = true;
    this.onFailure?.({ recoverable: true, message: POLL_STALE_MESSAGE });
  }

  // Live capture needs a TalkMap that scopes every command to one capture (capture_id_v1), and
  // this browser must be authorized right now; an earlier discovery does not prove either.
  async _requireCaptureProtocol(controller) {
    const { res, data } = await fetchWithTimeout(this.fetchImpl, `${this.url}/health`, {
      method: 'GET',
      headers: bridgeHeaders(this.token),
    }, { timeoutMs: REQUEST_TIMEOUT_MS, signal: controller.signal, read: readJson });
    const refused = res.status === 401 || res.status === 403;
    const access = refused ? { reachable: true, authenticated: false } : res.ok ? healthAccess(this.url, data, this.token) : { reachable: false };
    if (!access.reachable) {
      throw Object.assign(new Error(access.message || 'Could not reach TalkMap bridge.'), { code: 'offline' });
    }
    if (!access.authenticated) {
      throw Object.assign(new Error('TalkMap on the Mac did not accept this page\'s bridge token. Pair again in Settings; nothing was started.'), { code: 'unauthorized' });
    }
    if (!Array.isArray(data.capabilities) || !data.capabilities.includes(CAPTURE_PROTOCOL) || !validId(data.captureEpoch)) {
      throw Object.assign(new Error(OUTDATED_TALKMAP_MESSAGE), { code: 'talkmap_outdated' });
    }
    // Pressing Stop on the Mac changes the epoch, so a start ID requested before that is refused.
    return data.captureEpoch;
  }

  // Per-capture state resets for every part. Conversation state resets only for a new conversation:
  // one that was never recorded, or whose last part was stopped or cancelled.
  _resetForStart(newConversation) {
    this.pollRefused = false;
    this.pollStaleWarned = false;
    this.lastGoodPollAt = Date.now();
    if (newConversation) {
      Object.assign(this, {
        baseFinalTokens: [], lastFinalTokens: [], lastSignature: '', ttftMs: null, elapsedOffsetMs: 0,
        segmentNumber: 0, audioSegments: [], missingAudioParts: [], finishRequested: false,
        diarizeSessionId: globalThis.crypto?.randomUUID?.() ?? `tm-${Date.now()}`,
      });
    }
    this.jobs.abort();
    this.jobs = newJobs();
    this.finishWhenSettled = false;
    this.diarizedSliceIndices = new Set();
    this.diarizedDone = new Set();
    this.sliceAttempts = new Map();
    this.diarizedRemoteTokens = [];
    this.diarizedRanges = [];
    this.diarizeQueue = Promise.resolve();
    this.lastBridgeSnapshot = null;
    this.partDurationMs = null;
    this.captureId = null;
    this.operationId = null;
    this.stopUnconfirmed = false;
    this.endedElsewhere = false;
  }

  // Abort every slice job in flight (downloads and M5 uploads) and forget the unfinished ones, so a
  // later Stop queues them again. Finished slices stay done.
  _suspendJobs() {
    // Slices cut short did not really try: give their attempts back now, before Stop reschedules.
    for (const index of this.jobs.running) {
      if (!this.diarizedDone.has(index)) this.sliceAttempts.set(index, Math.max(0, (this.sliceAttempts.get(index) || 1) - 1));
    }
    this.jobs.running.clear();
    this.jobs.abort();
    this.jobs = newJobs();
    this.diarizedSliceIndices = new Set(this.diarizedDone);
    this.diarizeQueue = Promise.resolve();
  }

  // After the recording is saved, give the remaining diarization a bounded time.
  async _drainDiarization() {
    let timer;
    const late = new Promise(resolve => { timer = globalThis.setTimeout(resolve, FINALIZE_DIARIZE_MS, 'late'); });
    const outcome = await Promise.race([this.diarizeQueue.then(() => 'done'), late]);
    globalThis.clearTimeout(timer);
    if (outcome === 'late') {
      this._suspendJobs();
      this.onFailure?.({ recoverable: true, message: 'Some Remote speaker labels did not finish in time; TalkMap\'s own words are kept there.' });
    }
  }

  _fail(message, code, recoverable = false) {
    this._emitStage('error', message);
    this.onFailure?.({ recoverable, message });
    throw Object.assign(new Error(message), { code });
  }

  async start() {
    if (this.stopPending || !['idle', 'paused', 'stopped', 'cancelled', 'error'].includes(this.state)) return { ok: false, skipped: true };
    if (!this.url) {
      const err = invalidBridgeError();
      this._emitStage('error', err.message);
      this.onFailure?.({ recoverable: false, message: err.message });
      throw err;
    }
    // Owned from here: a second Start is skipped while this one runs, and Cancel bumps the generation.
    const generation = ++this.generation;
    const controller = new AbortController();
    this.startController = controller;
    this._emitStage('connecting', this.unresolved ? 'Making sure the earlier TalkMap start is off…' : 'Connecting to TalkMap bridge…');
    const done = () => { if (this.startController === controller) this.startController = null; };
    // A capture or operation this page could not confirm as off is resolved before anything new.
    if (this.unresolved) {
      const off = await this._settleUnresolved();
      if (this.generation !== generation) { done(); return { ok: false, cancelled: true }; }
      if (!off && this.unresolved) { done(); return this._fail(this._uncertain(EARLIER_START_MESSAGE), 'start_uncertain', true); }
    }
    // A Stop that was waiting for this confirmation finishes its conversation first; the new
    // capture then starts a new one.
    if (this.finishWhenSettled && this.conversationOpen && !this.unresolved) {
      this.finishWhenSettled = false;
      this._emitAudio(true);
      this._finish();
      this._emitStage('connecting', 'Connecting to TalkMap bridge…');
    }
    const newConversation = !this.conversationOpen;
    this._resetForStart(newConversation);
    this.startedAt = Date.now();
    let operationId = null;
    try {
      const captureEpoch = await this._requireCaptureProtocol(controller);
      if (this.generation !== generation) { done(); return { ok: false, cancelled: true }; }
      // The Mac issues the start ID and lets it expire within a minute by its own clock, so a Start
      // delayed past that can never run, whatever this browser's clock says.
      const { res, data } = await fetchWithTimeout(this.fetchImpl, `${this.url}${CAPTURE_BASE}/operations`, {
        method: 'POST',
        headers: bridgeHeaders(this.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ mode: this.mode, captureEpoch }),
      }, { timeoutMs: REQUEST_TIMEOUT_MS, signal: controller.signal, read: readJson });
      if (res.status === 404) throw Object.assign(new Error(OUTDATED_TALKMAP_MESSAGE), { code: 'not_started' });
      if (res.status === 401 || res.status === 403) {
        throw Object.assign(new Error('TalkMap on the Mac did not accept this page\'s bridge token. Pair again in Settings; nothing was started.'), { code: 'unauthorized' });
      }
      if (res.status !== 200 || !isObject(data) || data.ok === false || !validId(data.operationId)) {
        throw Object.assign(new Error('TalkMap did not issue a start ID. Nothing was started.'), { code: 'not_started' });
      }
      operationId = data.operationId;
    } catch (err) {
      done();
      if (this.generation !== generation) return { ok: false, cancelled: true };
      return this._fail(err?.message || 'Could not reach TalkMap bridge.', err?.code || 'offline');
    }
    if (this.generation !== generation) { done(); return { ok: false, cancelled: true }; }
    this.operationId = operationId;
    // From here until confirmed off or adopted, this operation may be recording.
    this.unresolved = { operationId };
    let res = null;
    let payload = null;
    try {
      ({ res, data: payload } = await fetchWithTimeout(this.fetchImpl, `${this.url}${CAPTURE_BASE}/start`, {
        method: 'POST',
        headers: bridgeHeaders(this.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ mode: this.mode, operationId }),
        // A Start reply is small: its whole body must arrive within the deadline (progress does not
        // extend it), so an uncertain Start is reconciled and reported in bounded time.
      }, { timeoutMs: REQUEST_TIMEOUT_MS, signal: controller.signal, read: res => readAnyJson(res) }));
      this._noteRefusal(res, generation);
    } catch {
      res = null;
    } finally {
      done();
    }
    // cancel() already asked the Mac to stop this operation; never send a second command here.
    if (this.generation !== generation) return { ok: false, cancelled: true };
    if (res?.status === 200 && isObject(payload) && payload.ok !== false && payload.operationId === operationId
      && validId(payload.sessionId) && payload.isRecording === true) {
      this._beginRecording(payload);
      return { ok: true };
    }
    // Once Start was sent, no reply proves it did not record: the reply may answer a replay of a
    // delivery that did (a used ID, a token rotated since, a proxy that lost the route). So every
    // other reply is reconciled through the operation; the reply only words "did not start".
    const notStarted = res?.status === 409 && payload?.error === 'capture_active'
      ? 'TalkMap is already recording another conversation. Stop it on the Mac first.'
      : res?.status === 401 || res?.status === 403 ? 'TalkMap on the Mac did not accept this page\'s bridge token. Nothing was started.'
        : res?.status === 404 ? OUTDATED_TALKMAP_MESSAGE
          : 'TalkMap did not start recording. Try again.';
    return this._reconcileStart(generation, operationId, notStarted);
  }

  _beginRecording(snapshot) {
    this.captureId = snapshot.sessionId;
    this.unresolved = null;
    this.stopUnconfirmed = false;
    this.endedElsewhere = false;
    const revision = revisionOf(snapshot);
    this.lastRevision = Number.isFinite(revision) ? revision : -Infinity;
    this.conversationOpen = true;
    // Part numbers count recorded parts only.
    this.segmentNumber += 1;
    this.recordingSince = Date.now();
    this.lastGoodPollAt = this.recordingSince; // the Mac just said it is recording
    this.pollStaleWarned = false;
    this._emitStage(
      'recording',
      this.mode === 'meeting'
        ? 'Capturing Mic + System Audio via TalkMap (on-device Apple Silicon).'
        : 'Capturing Microphone via TalkMap (on-device Apple Silicon).',
    );
    this._applySnapshot(snapshot);
    this._clearPoll();
    this.pollTimer = globalThis.setInterval(() => { void this._pollOnce(); }, this.pollMs);
  }

  // After an uncertain Start, ask the Mac about this operation only. Adopt the capture if the Mac
  // says the operation is recording; in every other case stop the operation. "Did not start" is
  // said only when the Mac states the operation never started.
  async _reconcileStart(generation, operationId, notStarted = 'TalkMap did not start recording. Try again.') {
    this._emitStage('connecting', UNCERTAIN_START_MESSAGE);
    let op = null;
    try {
      let res;
      ({ res, data: op } = await fetchWithTimeout(this.fetchImpl, `${this.url}${CAPTURE_BASE}/operations/${encodeURIComponent(operationId)}`, {
        method: 'GET',
        headers: bridgeHeaders(this.token),
      }, { timeoutMs: REQUEST_TIMEOUT_MS, maxMs: REQUEST_TIMEOUT_MS, read: readSmallJson }));
      this._noteRefusal(res, generation);
    } catch {
      op = null;
    }
    if (this.generation !== generation) return { ok: false, cancelled: true };
    if (isObject(op) && op.ok !== false && op.operationId === operationId && op.state === 'recording'
      && validId(op.sessionId) && op.isRecording === true) {
      this._beginRecording(op);
      return { ok: true, reconciled: true };
    }
    const outcome = await this._cancelOperation(operationId);
    if (this.generation !== generation) return { ok: false, cancelled: true };
    if (outcome.off) {
      return outcome.started === false
        ? this._fail(notStarted, 'not_started')
        : this._fail('TalkMap confirmed that start is no longer recording. It may have recorded briefly first; nothing from it was saved on this page.', 'stopped_after_uncertain_start');
    }
    return this._fail(this._uncertain('TalkMap may be recording on the Mac, but did not confirm it. Press Stop, or stop capture on the Mac.'), 'start_uncertain', true);
  }

  // A stop receipt for one capture: 200 says it is off (with its final snapshot); 410
  // capture_unknown says the Mac no longer has it, which can only be a capture that ended.
  static _sessionOff(res, data, captureId) {
    if (!res || !isObject(data)) return false;
    if (res.status === 200) return data.ok !== false && data.sessionId === captureId && data.isRecording === false;
    return TalkMapLocalLiveSession._unknownCapture(res, data, captureId);
  }

  // 410 capture_unknown exactly as documented: not recording, and about this capture if it names one.
  static _unknownCapture(res, data, captureId) {
    return Boolean(res?.status === 410 && isObject(data) && data.ok === false && data.error === 'capture_unknown'
      && data.isRecording === false && (data.sessionId === undefined || data.sessionId === captureId));
  }

  // An operation stop receipt: the operation is off and can never start later. `started: false`
  // additionally says it never recorded.
  // `started` is required: true, false, or null when the Mac no longer knows (treated as maybe).
  static _operationOff(res, data, operationId) {
    const off = Boolean(res?.status === 200 && isObject(data) && data.ok !== false
      && data.operationId === operationId && data.isRecording === false
      && (typeof data.started === 'boolean' || data.started === null)
      && (data.state === undefined || ['stopped', 'cancelled'].includes(data.state)));
    return { off, started: off ? data.started : undefined };
  }

  // A confirming receipt is recorded even if Cancel or a newer Start came meanwhile.
  async _cancelOperation(operationId) {
    let outcome = { off: false };
    try {
      const { res, data } = await this._post('stop', { operationId }, readStopReply);
      outcome = TalkMapLocalLiveSession._operationOff(res, data, operationId);
    } catch {
      return outcome;
    }
    if (outcome.off && this.unresolved?.operationId === operationId) {
      this.unresolved = null;
      this._noteUnsavedPart(outcome.started);
      this._settledLate();
    }
    return outcome;
  }

  // A part of an open conversation that may have recorded but was never saved here: the archive
  // must say a part is missing rather than look complete.
  _noteUnsavedPart(started) {
    if (!this.conversationOpen || started === false) return;
    this.segmentNumber += 1;
    this.missingAudioParts.push(this.segmentNumber);
  }

  // Stops whatever this page could not confirm as off; true once the Mac confirms. Concurrent
  // callers share one request, so they cannot report different outcomes for the same capture.
  // The Mac confirmed this capture is off: nothing more to stop for it.
  // Whatever was left uncertain is now confirmed off: correct the status the page shows (once),
  // and finish a Stop-during-Resume that was waiting for exactly this.
  _settledLate() {
    if (this.unresolved) return;
    // Nothing is left to stop: a Stop retry still waiting for its own reply no longer blocks Start.
    if ((this.state === 'cancelled' || this.state === 'error') && this.finalizing) this._releaseFinalizing(this.finalizing);
    if (this.state === 'cancelled' && this.announcedCancel !== this.generation) {
      this.announcedCancel = this.generation;
      this._emitStage('cancelled', 'TalkMap capture cancelled. TalkMap confirmed this conversation is no longer recording.');
    } else if (this.state === 'error' && this.finishWhenSettled && this.conversationOpen) {
      this.finishWhenSettled = false;
      this._emitAudio(true);
      this._finish();
    } else if (this.state === 'error') {
      this._emitStage('error', 'TalkMap confirmed this conversation is no longer recording. You can start again.');
    }
  }

  // Pause and Stop hold the finalizing mark while they end the capture. Cancel releases it (the
  // request keeps running so its receipt is remembered, but a newer generation ignores the rest).
  _holdFinalizing() {
    const finalizing = {};
    this.finalizing = finalizing;
    this.stopPending = true;
    return finalizing;
  }

  _releaseFinalizing(finalizing) {
    if (this.finalizing !== finalizing) return;
    this.finalizing = null;
    this.stopPending = false;
  }

  _confirmOff(sessionId) {
    this.confirmedOff.add(sessionId);
    if (this.unresolved?.sessionId === sessionId) {
      this.unresolved = null;
      this._settledLate();
    }
    if (this.captureId === sessionId) this.stopUnconfirmed = false;
  }

  _settleUnresolved() {
    const pending = this.unresolved;
    if (!pending) return Promise.resolve(true);
    // One request per capture or operation, however many Cancels and Stops ask.
    const same = other => Boolean(other) && (pending.sessionId ? other.sessionId === pending.sessionId : other.operationId === pending.operationId);
    if (same(this.settling?.pending)) return this.settling.promise;
    const promise = (async () => {
      let off = false;
      let started;
      try {
        const { res, data } = await this._post('stop', pending, readStopReply);
        // This request speaks for the capture still unresolved here, whichever attempt sent it.
        if (res?.status === 401 || res?.status === 403) this.tokenRefused = true;
        if (pending.sessionId) {
          off = TalkMapLocalLiveSession._sessionOff(res, data, pending.sessionId);
        } else {
          ({ off, started } = TalkMapLocalLiveSession._operationOff(res, data, pending.operationId));
        }
      } catch {
        off = false;
      }
      if (this.settling?.promise === promise) this.settling = null;
      if (off && pending.sessionId) this._confirmOff(pending.sessionId);
      if (off && same(this.unresolved)) {
        this.unresolved = null;
        if (pending.operationId) this._noteUnsavedPart(started);
      }
      return off;
    })();
    this.settling = { pending, promise };
    return promise;
  }

  // Returns true only when the Mac confirmed that this capture is off. Otherwise the session
  // stays in 'recording' with a recoverable warning and exports nothing; Stop may retry,
  // because the Mac applies the stop only to this capture.
  async _stopBridge(generation = this.generation) {
    this._clearPoll();
    const captureId = this.captureId;
    if (!this.url || !captureId) return this.state !== 'cancelled';
    this.stopRequestedAt = Date.now();
    let res = null;
    let data = null;
    try {
      ({ res, data } = await this._post('stop', { sessionId: captureId }, readStopReply));
    } catch {
      res = null;
    }
    // A valid receipt is remembered even if Cancel came meanwhile: the capture is off.
    if (TalkMapLocalLiveSession._sessionOff(res, data, captureId)) this._confirmOff(captureId);
    // After Cancel (or a newer Start) this Stop only leaves its receipt; it changes nothing else.
    if (this.generation !== generation || this.state === 'cancelled' || this.captureId !== captureId) return false;
    if (!TalkMapLocalLiveSession._sessionOff(res, data, captureId) && this.confirmedOff.has(captureId)) {
      // The Mac already said this capture is off; only the final snapshot is missing.
      const message = this.tokenRefused
        ? `TalkMap refused this page's bridge token, so it could not save this conversation, which is already no longer recording. ${STOP_REFUSED_NOTE}`
        : 'TalkMap did not answer Stop. This conversation is already no longer recording; press Stop again to save what it recorded.';
      this._emitStage('recording', message);
      this.onFailure?.({ recoverable: true, message });
      return false;
    }
    if (!TalkMapLocalLiveSession._sessionOff(res, data, captureId)) {
      this.stopUnconfirmed = true;
      this.unresolved = { sessionId: captureId };
      const message = this._uncertain(STOP_UNCONFIRMED_MESSAGE);
      this._emitStage('recording', message);
      this.onFailure?.({ recoverable: true, message });
      return false;
    }
    this.stopUnconfirmed = false;
    this.unresolved = null;
    this.confirmedOff.add(captureId);
    // A stop receipt that carries the final transcript updates it; a bare receipt (for example
    // after a retry) must not replace the last transcript with nothing.
    // Either way, slices not yet labelled (for example after a capture ended elsewhere) are queued.
    // Words that cannot be shown never stop the recording from being saved.
    // An ending the person did not choose is said once, before the archive is saved.
    if (res.status === 200 && AUTOMATIC_ENDINGS.has(data.endedReason) && !this.endedElsewhere) {
      this.onFailure?.({ recoverable: true, message: endedMessage(data.endedReason).replace(/ Press Stop to save what was captured\.$/, ' What was captured is being saved.') });
    }
    if (res.status === 410) this.captureGone = captureId;
    const final = res.status === 200 && (Array.isArray(data.finalTokens) || Array.isArray(data.utterances)) && this._fresh(data);
    try {
      if (final) this._applySnapshot(data);
      else if (this.lastBridgeSnapshot) this._applySnapshot(this.lastBridgeSnapshot);
    } catch {
      if (final && this.lastBridgeSnapshot) {
        try { this._applySnapshot(this.lastBridgeSnapshot); } catch { /* keep the words shown */ }
      }
    }
    return this.state !== 'cancelled';
  }

  async pause() {
    if (this.state !== 'recording' || this.stopPending) return;
    const generation = this.generation;
    const finalizing = this._holdFinalizing();
    this.finishRequested = false;
    let publishArchive = null;
    try {
      if (!await this._stopBridge(generation)) return;
      this._emitStage('finalizing', 'TalkMap stopped recording. Saving this part…');
      // A paused part is published at once (incomplete); if Stop was pressed meanwhile, the
      // complete archive waits for diarization so Cancel can still discard it.
      publishArchive = await this._fetchAndEmitSessionAudio(false, { publish: false });
      if (this.generation !== generation) return;
      if (!this.finishRequested) { publishArchive(); publishArchive = null; }
      await this._drainDiarization();
    } finally {
      this._releaseFinalizing(finalizing);
    }
    if (this.state === 'cancelled' || this.generation !== generation) return;
    if (this.finishRequested) {
      if (publishArchive) publishArchive();
      else if (!this.lastArchiveComplete) this._emitAudio(true);
      this._finish();
      return;
    }
    // Place the next part after this one's recorded length (its audio, else TalkMap's elapsed time,
    // else the time until Stop was sent), never after time spent stopping and downloading.
    // The saved audio's length is authoritative; without it, never place the next part before
    // the last word heard.
    const lastEnd = this.lastFinalTokens.reduce((max, t) => {
      const end = Number.isFinite(t.endMs) ? t.endMs : Number.isFinite(t.startMs) ? t.startMs : 0;
      return Math.max(max, end);
    }, 0);
    const elapsed = timeOf(this.lastBridgeSnapshot?.elapsedMs);
    if (Number.isFinite(this.partDurationMs)) {
      this.elapsedOffsetMs += this.partDurationMs;
    } else {
      const partMs = Number.isFinite(elapsed) && elapsed >= 0 ? elapsed
        : Math.max(0, (this.stopRequestedAt || Date.now()) - (this.recordingSince || this.startedAt));
      this.elapsedOffsetMs = Math.max(this.elapsedOffsetMs + partMs, lastEnd);
    }
    this.baseFinalTokens = [...this.lastFinalTokens];
    this._emitStage('paused', 'Paused. TalkMap is no longer recording this conversation. Resume to continue.');
  }

  async resume() {
    if (this.state !== 'paused') return;
    await this.start();
  }

  _finish() {
    this.conversationOpen = false;
    this._emitStage('stopped', 'Conversation complete (captured locally via TalkMap).');
  }

  async stop() {
    if (this.stopPending && !((this.state === 'error' || this.state === 'cancelled') && this.unresolved)) {
      // A pause is already stopping the Mac; finish once it is confirmed.
      this.finishRequested = true;
      return;
    }
    if (this.state === 'connecting') {
      // Stop during a Resume ends the conversation with the parts already saved; otherwise it cancels.
      if (this.conversationOpen && this.segmentNumber > 0) this.cancel({ finish: true });
      else this.cancel();
      return;
    }
    if (this.state === 'stopped') return;
    if ((this.state === 'error' || this.state === 'cancelled') && this.unresolved) {
      // The Mac may still be recording something this page started. Stop it by its ID; claim
      // nothing until the Mac confirms, and let a newer start win.
      const generation = this.generation;
      const from = this.state;
      // An earlier Stop may still be waiting; this retries beside it.
      const finalizing = this.stopPending ? null : this._holdFinalizing();
      let off = false;
      try {
        off = await this._settleUnresolved();
      } finally {
        if (finalizing) this._releaseFinalizing(finalizing);
      }
      if (this.generation !== generation || this.state !== from) return;
      if (!off && this.unresolved) {
        // The person ended this conversation: a later confirming receipt (or Start) finishes it.
        if (from === 'error' && this.conversationOpen) this.finishWhenSettled = true;
        this.onFailure?.({ recoverable: true, message: this._uncertain(STOP_UNCONFIRMED_MESSAGE) });
        return;
      }
      this.finishWhenSettled = false;
      if (from === 'cancelled') {
        this._settledLate();
        return;
      }
      if (!this.conversationOpen) {
        // A Start that never reached this page: nothing of it was saved here.
        this._emitStage('stopped', 'TalkMap confirmed that start is no longer recording. Nothing from that attempt was saved on this page; the Mac may still have it.');
        return;
      }
      // Ending a conversation whose last Resume failed: publish the archive with its missing part.
      // A cancelled conversation's audio is never published.
      if (this.conversationOpen) this._emitAudio(true);
    } else if (this.state === 'cancelled') {
      return;
    } else if (this.state === 'recording') {
      const generation = this.generation;
      const finalizing = this._holdFinalizing();
      try {
        this._emitStage('finalizing', 'Finalizing TalkMap transcript & audio…');
        if (!await this._stopBridge(generation)) return;
        // Cancel stays possible until the archive is published, after diarization.
        const publishArchive = await this._fetchAndEmitSessionAudio(true, { publish: false });
        await this._drainDiarization();
        if (this.state !== 'cancelled' && this.generation === generation) publishArchive();
      } finally {
        this._releaseFinalizing(finalizing);
      }
      if (this.state === 'cancelled' || this.generation !== generation) return;
    } else {
      this._clearPoll();
      // Stopping from paused marks the parts already captured complete, unless one is missing.
      if (this.state === 'paused' || (this.state === 'error' && this.conversationOpen)) this._emitAudio(true);
    }
    if (!this.conversationOpen) {
      // Nothing was recorded on this page (for example a Start that failed); claim nothing.
      this._emitStage('stopped', 'Nothing was recorded on this page.');
      return;
    }
    this._finish();
  }

  // Stop pressed during a Resume: settle the Start (its part is listed as missing if it may have
  // recorded), then publish the earlier parts and finish. If the Mac does not confirm, Stop retries.
  async _finishAfterResume(generation, pending) {
    this._emitStage('finalizing', 'Stopping…');
    if (pending) {
      this.unresolved = pending;
      const finalizing = this._holdFinalizing(); // a second Stop waits for this one
      let off = false;
      try {
        off = await this._settleUnresolved();
      } finally {
        this._releaseFinalizing(finalizing);
      }
      if (this.generation !== generation) return;
      if (!off && this.unresolved) {
        this.finishWhenSettled = true; // a late confirming receipt finishes it
        this._emitStage('error', this._uncertain(STOP_UNCONFIRMED_MESSAGE));
        this.onFailure?.({ recoverable: true, message: this._uncertain(STOP_UNCONFIRMED_MESSAGE) });
        return;
      }
    }
    this._emitAudio(true);
    this._finish();
  }

  cancel({ finish = false } = {}) {
    // A capture the Mac confirmed off needs no second Stop; Cancel then only discards the archive.
    const pending = this.captureId && !this.confirmedOff.has(this.captureId)
      && (this.state === 'recording' || this.state === 'finalizing' || this.stopUnconfirmed)
      ? { sessionId: this.captureId }
      : this.unresolved;
    const generation = ++this.generation;
    // Nothing from a cancelled conversation carries into the next one.
    if (!finish) { this.conversationOpen = false; this.finishWhenSettled = false; }
    this.download?.abort();
    // A Stop still waiting for its reply keeps running (its receipt is still remembered), but it
    // no longer holds up the next Start; it cannot touch a newer capture.
    if (this.finalizing) { this.finalizing = null; this.stopPending = false; }
    this.jobs.abort();
    this.startController?.abort();
    this.startController = null;
    this._clearPoll();
    if (finish) {
      void this._finishAfterResume(generation, pending);
      return;
    }
    if (!this.url || !pending) {
      this._emitStage('cancelled', 'TalkMap capture cancelled. Nothing was recording on the Mac for this page.');
      return;
    }
    // Scoped to this capture (or, before the Mac answered Start, to this start operation), so it
    // can never stop another client's capture. The warning stays until the Mac confirms; Stop
    // retries it, and the next Start resolves it before sending anything new.
    this.unresolved = pending;
    this._emitStage('cancelled', CANCEL_PENDING_MESSAGE);
    void this._settleUnresolved().then(off => {
      // A newer Start or Stop on this page owns the status line now, and has resolved or
      // reported this capture itself.
      if (this.generation !== generation || this.state !== 'cancelled') return;
      if (!off && this.unresolved) {
        this.onFailure?.({ recoverable: true, message: this._uncertain(STOP_UNCONFIRMED_MESSAGE) });
        return;
      }
      this._settledLate();
    });
  }
}
