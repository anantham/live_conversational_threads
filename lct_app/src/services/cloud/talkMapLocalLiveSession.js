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
const SLICE_DURATION_MS = 6000;
const AUDIO_TIMEOUT_MS = 60_000;
const MAX_SLICE_ATTEMPTS = 2;
// Live capture protocol (docs/TALKMAP_BRIDGE_API.md, "Live capture"). TalkMap lists it in /health capabilities.
export const CAPTURE_PROTOCOL = 'capture_id_v1';
export const CAPTURE_HEADER = 'X-TalkMap-Session-Id';
export const OUTDATED_TALKMAP_MESSAGE = 'This TalkMap version cannot tie Stop to this recording. Update TalkMap on the Mac to record from this page; nothing was started.';
const UNCERTAIN_START_MESSAGE = 'TalkMap did not confirm the start. Checking what the Mac is doing…';
const STOP_UNCONFIRMED_MESSAGE = 'TalkMap may still be recording. Check the Mac and stop capture there if needed.';
const CANCEL_PENDING_MESSAGE = 'Cancelled here. Waiting for the Mac to confirm capture is off; check the Mac if this does not clear.';
const newOperationId = () => globalThis.crypto?.randomUUID?.() ?? `op-${Date.now()}-${Math.random().toString(16).slice(2)}`;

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
async function fetchWithTimeout(fetchImpl, url, init, { timeoutMs = REQUEST_TIMEOUT_MS, signal, read } = {}) {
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
  const timer = globalThis.setTimeout(abort, timeoutMs);
  try {
    const res = await Promise.race([fetchImpl(url, {
      cache: 'no-store',
      redirect: 'error',
      ...init,
      signal: controller.signal,
    }), aborted]);
    return read ? await Promise.race([read(res), aborted]) : res;
  } finally {
    globalThis.clearTimeout(timer);
    signal?.removeEventListener?.('abort', abort);
  }
}

// Reads JSON inside the request deadline. `data` is null for a non-2xx status or an unreadable body.
const readJson = async res => ({ res, data: res.ok ? await res.json().catch(() => null) : null });
// Reads the JSON body whatever the status, for replies whose refusal body matters (409 capture_mismatch).
const readAnyJson = async res => ({ res, data: await res.json().catch(() => null) });
const readBlob = async res => ({ res, blob: res.ok ? await res.blob() : null });
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// TalkMap sanitizes IDs and may change their case, so compare case-insensitively.
const sameId = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

async function probeSingleOrigin(origin, { token = '', fetchImpl = globalThis.fetch, timeoutMs = PROBE_TIMEOUT_MS, signal } = {}) {
  const startedAt = Date.now();
  try {
    const { res, data } = await fetchWithTimeout(
      fetchImpl,
      `${origin}/health`,
      { method: 'GET', headers: bridgeHeaders(token) },
      { timeoutMs, signal, read: readJson },
    );
    if (!res.ok) return { ok: false, status: 'offline', url: origin, httpStatus: res.status };
    if (data?.ok !== true || data?.service !== 'TalkMap') {
      return { ok: false, status: 'offline', url: origin };
    }
    // Authentication must be stated, not inferred from missing fields. Only the loopback helper may
    // run without a token, and then it must say so (authRequired: false).
    if (typeof data.authRequired !== 'boolean' || typeof data.authenticated !== 'boolean') {
      return { ok: false, status: 'offline', url: origin, message: 'This TalkMap did not state whether it requires a token. Update TalkMap.' };
    }
    const authRequired = data.authRequired || origin !== LOCAL_TALKMAP_BRIDGE_URL;
    const authenticated = data.authenticated || (!authRequired && origin === LOCAL_TALKMAP_BRIDGE_URL);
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
  const candidates = resolveTalkMapBridgeCandidates({ url, hostname, fallbackToLocal: fallbackToLocal && !token });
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
    const result = await probeSingleOrigin(origin, { token, fetchImpl, timeoutMs, signal });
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
  if (!res.ok || !Array.isArray(data?.sessions)) {
    throw Object.assign(new Error(`The M5 library did not return a list (HTTP ${res.status}).`), { status: res.status, code: 'unreadable' });
  }
  return data.sessions.filter(row => isObject(row) && typeof row.id === 'string' && row.id);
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
  if (data?.ok !== true || !sameId(data.id, sessionId)) {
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
        if (typeof item === 'string') return { id: item, label: item };
        const id = typeof item?.id === 'string' ? item.id : typeof item?.name === 'string' ? item.name : '';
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
  } = {}) {
    // Explicit bridge URL is required: fail closed (never default to loopback while retaining a tailnet token).
    this.url = typeof url === 'string' && url.trim() ? (normalizeTalkMapBridgeUrl(url) || '') : '';
    this.token = this.url && typeof token === 'string' ? token.trim() : '';
    this.mode = mode === 'in_person' ? 'in_person' : 'meeting';
    // Fail closed on untrusted diarization endpoints so remote WAV slices and m5Token never leave the tailnet.
    this.m5Url = typeof m5Url === 'string' && m5Url.trim() ? (normalizeTailnetUrl(m5Url) || '') : '';
    this.m5Token = this.m5Url && typeof m5Token === 'string' ? m5Token.trim() : '';
    this.pollMs = pollMs;
    this.fetchImpl = fetchImpl;
    Object.assign(this, { onStage, onTranscript, onAudio, onAudioChunk, onVoiceSamples, onMetrics, onFailure });
    this.state = 'idle';
    this.pollTimer = null;
    this.startMark = null;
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
    // Set when a recorded part's audio could not be downloaded: the archive is then incomplete.
    this.missingAudioParts = [];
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

  _clearPoll() {
    if (this.pollTimer !== null) {
      globalThis.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  _buildMergedTokens(snapshot) {
    const offset = this.elapsedOffsetMs;
    const rawFinal = Array.isArray(snapshot?.finalTokens)
      ? snapshot.finalTokens
      : Array.isArray(snapshot?.utterances)
        ? snapshot.utterances.map((u, i) => ({
            text: `${i ? '\n' : ''}${String(u.text || '').trim()}`,
            speaker: u.speaker || 'Speaker 1',
            startMs: Number.isFinite(u.startMs) ? u.startMs : 0,
            endMs: Number.isFinite(u.endMs) ? u.endMs : 0,
          })).filter(t => t.text.trim())
        : [];
    const rawPartial = Array.isArray(snapshot?.partialTokens) ? snapshot.partialTokens : [];

    const hasDiarizedRemote = this.diarizedRemoteTokens.length > 0;
    // Replace TalkMap's own Remote words only where a slice was diarized; keep them elsewhere,
    // so one failed slice never deletes speech. Untimed words cannot be placed and are kept.
    const replaced = t => t.speaker === 'Remote' && t.startMs != null
      && this.diarizedRanges.some(([from, to]) => Number(t.startMs) + offset >= from && Number(t.startMs) + offset < to);
    const bridgeFinal = rawFinal
      .filter(t => !replaced(t))
      .map(t => ({
        text: String(t.text ?? ''),
        speaker: t.speaker ?? null,
        startMs: t.startMs == null ? null : Number(t.startMs) + offset,
        endMs: t.endMs == null ? null : Number(t.endMs) + offset,
      }));

    let currentSegmentFinal;
    if (hasDiarizedRemote) {
      const spokenOnly = [
        ...bridgeFinal.filter(t => t.text !== '\n' && t.text.trim().length > 0),
        ...this.diarizedRemoteTokens,
      ].sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0));
      currentSegmentFinal = [];
      for (let i = 0; i < spokenOnly.length; i += 1) {
        if (i > 0) currentSegmentFinal.push({ text: '\n', speaker: null, startMs: null, endMs: null });
        currentSegmentFinal.push(spokenOnly[i]);
      }
    } else {
      currentSegmentFinal = bridgeFinal;
    }

    const shiftedPartial = rawPartial.map(t => ({
      text: String(t.text ?? ''),
      speaker: t.speaker ?? null,
      startMs: t.startMs == null ? null : Number(t.startMs) + offset,
      endMs: t.endMs == null ? null : Number(t.endMs) + offset,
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

  _applySnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    this.lastBridgeSnapshot = snapshot;

    const remoteSliceCount = Number(snapshot.remoteSliceCount) || 0;
    if (this.m5Url && this.mode === 'meeting' && remoteSliceCount > 0) {
      for (let idx = 0; idx < remoteSliceCount; idx += 1) {
        if (!this.diarizedSliceIndices.has(idx) && (this.sliceAttempts.get(idx) || 0) < MAX_SLICE_ATTEMPTS) {
          this.diarizedSliceIndices.add(idx);
          this.sliceAttempts.set(idx, (this.sliceAttempts.get(idx) || 0) + 1);
          const sliceOffsetMs = this.elapsedOffsetMs + idx * SLICE_DURATION_MS;
          this.diarizeQueue = this.diarizeQueue.then(() => this._diarizeRemoteSlice(idx, sliceOffsetMs));
        }
      }
    }

    this._emitTranscriptIfChanged(snapshot);
  }

  _emitTranscriptIfChanged(snapshot) {
    const merged = this._buildMergedTokens(snapshot);
    this.lastFinalTokens = merged.finalTokens;

    const sig = `${merged.finalTokens.length}:${merged.finalText}:${merged.partialText}`;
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

  // Path for a request about this capture only; the Mac refuses it for any other capture.
  _capturePath(path) {
    return `${this.url}/api/v1/session/${path}?sessionId=${encodeURIComponent(this.captureId)}`;
  }

  // Media must say which capture it belongs to; bytes from another capture are never used.
  _mediaBelongsHere(res) {
    return res.headers?.get?.(CAPTURE_HEADER) === this.captureId;
  }

  async _diarizeRemoteSlice(index, sliceOffsetMs) {
    if (this.state === 'cancelled' || !this.url || !this.m5Url || !this.captureId) return;
    const captureId = this.captureId;
    try {
      const { res: sliceRes, blob: wavBlob } = await fetchWithTimeout(this.fetchImpl, this._capturePath(`remote-slices/${index}`), {
        method: 'GET',
        headers: bridgeHeaders(this.token),
      }, { timeoutMs: REQUEST_TIMEOUT_MS, read: readBlob });
      if (this.state === 'cancelled' || this.captureId !== captureId) return;
      if (!sliceRes.ok || !this._mediaBelongsHere(sliceRes) || !wavBlob?.size) throw new Error('slice unavailable');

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
      }, { timeoutMs: REQUEST_TIMEOUT_MS, read: readJson });
      if (this.state === 'cancelled' || this.captureId !== captureId) return;
      if (!m5Res.ok || !payload) throw new Error('diarization unavailable');

      const segments = parseM5Segments(payload);
      const visibleSpeakers = new Set();
      for (const seg of segments) {
        const text = String(seg.text || '').trim();
        if (!text) continue;
        if (seg.speaker) visibleSpeakers.add(seg.speaker);
        const speakerLabel = seg.speaker ? `Remote: ${seg.speaker}` : 'Remote';
        const startMs = seg.startMs != null ? sliceOffsetMs + seg.startMs : sliceOffsetMs;
        const endMs = seg.endMs != null ? sliceOffsetMs + seg.endMs : startMs;
        this.diarizedRemoteTokens.push({ text, speaker: speakerLabel, startMs, endMs });
      }
      // Only a slice the M5 answered replaces TalkMap's own Remote words for its time range.
      this.diarizedRanges.push([sliceOffsetMs, sliceOffsetMs + SLICE_DURATION_MS]);
      if (this.onVoiceSamples) {
        const qualified = readQualifiedVoiceSamples(payload)
          .filter(sample => visibleSpeakers.has(sample.speaker))
          .map(sample => ({ ...sample, speaker: `Remote: ${sample.speaker}` }));
        if (qualified.length) {
          this.onVoiceSamples(qualified);
        }
      }
      if (this.lastBridgeSnapshot && this.state !== 'cancelled') {
        this._emitTranscriptIfChanged(this.lastBridgeSnapshot);
      }
    } catch {
      // TalkMap's own Remote words stay for this range; the next snapshot may retry the slice.
      if (this.captureId === captureId) this.diarizedSliceIndices.delete(index);
    }
  }

  async _fetchAndEmitSessionAudio(complete) {
    if (!this.url || !this.captureId) return;
    const part = this.segmentNumber;
    let blob = null;
    try {
      const fetched = await fetchWithTimeout(this.fetchImpl, this._capturePath('audio'), {
        method: 'GET',
        headers: bridgeHeaders(this.token),
      }, { timeoutMs: AUDIO_TIMEOUT_MS, read: readBlob });
      if (fetched.res.ok && this._mediaBelongsHere(fetched.res) && fetched.blob?.size) blob = fetched.blob;
    } catch {
      blob = null;
    }
    if (this.state === 'cancelled') return;
    if (!blob) {
      // Never pass a later part off as the whole recording.
      this.missingAudioParts.push(part);
      this.onFailure?.({
        recoverable: true,
        message: `TalkMap did not return the audio for part ${part}. The recording on this page is incomplete; the Mac may still have it.`,
      });
      return;
    }
    const mimeType = 'audio/wav';
    const seg = { number: part, blob, mimeType, complete: true };
    this.audioSegments.push(seg);
    this.onAudioChunk?.({ segment: part, index: 0, mimeType, blob });
    this._emitAudio(complete || this.finishRequested);
  }

  _emitAudio(complete) {
    const last = this.audioSegments[this.audioSegments.length - 1];
    if (!last) return;
    this.onAudio?.({
      ...last,
      complete: Boolean(complete) && this.missingAudioParts.length === 0,
      missingParts: [...this.missingAudioParts],
      segments: [...this.audioSegments],
    });
  }

  async _pollOnce() {
    if (this.state !== 'recording' || !this.url || !this.captureId || this.stopPending || this.stopUnconfirmed) return;
    const captureId = this.captureId;
    try {
      const { res, data: snap } = await fetchWithTimeout(this.fetchImpl, this._capturePath('snapshot'), {
        method: 'GET',
        headers: bridgeHeaders(this.token),
      }, { timeoutMs: REQUEST_TIMEOUT_MS, read: readJson });
      if (!res.ok || !isObject(snap)) return;
      if (this.state !== 'recording' || this.stopPending || this.stopUnconfirmed || this.captureId !== captureId) return;
      // Apply only snapshots of the capture this session started.
      if (snap.sessionId !== captureId) return;
      this._applySnapshot(snap);
      if (snap.isRecording === false) {
        this.onFailure?.({ recoverable: true, message: 'TalkMap reports this recording has stopped on the Mac.' });
      }
      if (snap.error) {
        this.onFailure?.({ recoverable: true, message: `TalkMap: ${snap.error}` });
      }
    } catch {
      // Transient poll error; keep session alive until Stop or next poll.
    }
  }

  // Live capture needs a TalkMap that scopes every command to one capture (capture_id_v1).
  // An older TalkMap cannot refuse a Stop meant for another capture, so it is refused here.
  async _requireCaptureProtocol(controller) {
    const { res, data } = await fetchWithTimeout(this.fetchImpl, `${this.url}/health`, {
      method: 'GET',
      headers: bridgeHeaders(this.token),
    }, { timeoutMs: REQUEST_TIMEOUT_MS, signal: controller.signal, read: readJson });
    if (!res.ok || data?.ok !== true || data?.service !== 'TalkMap') {
      throw Object.assign(new Error('Could not reach TalkMap on the Mac.'), { code: 'offline' });
    }
    if (!Array.isArray(data.capabilities) || !data.capabilities.includes(CAPTURE_PROTOCOL)) {
      throw Object.assign(new Error(OUTDATED_TALKMAP_MESSAGE), { code: 'talkmap_outdated' });
    }
  }

  async start() {
    if (this.stopPending || !['idle', 'paused', 'stopped', 'cancelled', 'error'].includes(this.state)) return { ok: false, skipped: true };
    if (!this.url) {
      const err = invalidBridgeError();
      this._emitStage('error', err.message);
      this.onFailure?.({ recoverable: false, message: err.message });
      throw err;
    }
    const startMark = {};
    this.startMark = startMark;
    const controller = new AbortController();
    this.startController = controller;
    this.segmentNumber += 1;
    this.startedAt = Date.now();
    this.diarizedSliceIndices.clear();
    this.sliceAttempts.clear();
    this.captureId = null;
    this.operationId = null;
    this.startUncertain = false;
    this.stopUnconfirmed = false;
    this._emitStage('connecting', 'Connecting to TalkMap bridge…');
    try {
      await this._requireCaptureProtocol(controller);
    } catch (err) {
      if (this.startController === controller) this.startController = null;
      if (this.startMark !== startMark) return { ok: false, cancelled: true };
      const message = err?.code === 'talkmap_outdated' ? err.message : 'Could not reach TalkMap bridge.';
      this._emitStage('error', message);
      this.onFailure?.({ recoverable: false, message });
      throw Object.assign(new Error(message), { code: err?.code || 'offline' });
    }
    if (this.startMark !== startMark) return { ok: false, cancelled: true };
    const operationId = newOperationId();
    this.operationId = operationId;
    let res = null;
    let payload = null;
    try {
      ({ res, data: payload } = await fetchWithTimeout(this.fetchImpl, `${this.url}/api/v1/session/start`, {
        method: 'POST',
        headers: bridgeHeaders(this.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ mode: this.mode, operationId }),
      }, { timeoutMs: REQUEST_TIMEOUT_MS, signal: controller.signal, read: readAnyJson }));
    } catch {
      res = null;
    } finally {
      if (this.startController === controller) this.startController = null;
    }
    // cancel() already asked the Mac to stop this operation; never send a second command here.
    if (this.startMark !== startMark) return { ok: false, cancelled: true };
    const confirmed = res?.ok && isObject(payload) && payload.operationId === operationId
      && typeof payload.sessionId === 'string' && payload.sessionId && payload.isRecording === true;
    if (confirmed) {
      this._beginRecording(payload);
      return { ok: true };
    }
    if (res && !res.ok && payload?.ok === false) {
      // An explicit refusal: the Mac did not start this operation.
      const message = payload.error === 'capture_active'
        ? 'TalkMap is already recording another conversation. Stop it on the Mac first.'
        : payload.error || `TalkMap capture could not start (HTTP ${res.status}).`;
      this._emitStage('error', message);
      this.onFailure?.({ recoverable: false, message });
      throw new Error(message);
    }
    // No reply, or one that does not describe this operation: the Mac may be recording.
    return this._reconcileStart(startMark);
  }

  _beginRecording(snapshot) {
    this.captureId = snapshot.sessionId;
    this.stopUnconfirmed = false;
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

  // After an uncertain Start, ask the Mac what it runs. Adopt the capture only if it reports
  // this operation; otherwise make sure the operation can no longer start, and say so.
  async _reconcileStart(startMark) {
    const operationId = this.operationId;
    this._emitStage('connecting', UNCERTAIN_START_MESSAGE);
    let snap = null;
    try {
      ({ data: snap } = await fetchWithTimeout(this.fetchImpl, `${this.url}/api/v1/session/snapshot`, {
        method: 'GET',
        headers: bridgeHeaders(this.token),
      }, { timeoutMs: REQUEST_TIMEOUT_MS, read: readJson }));
    } catch {
      snap = null;
    }
    if (this.startMark !== startMark) return { ok: false, cancelled: true };
    if (isObject(snap) && snap.operationId === operationId && typeof snap.sessionId === 'string' && snap.sessionId && snap.isRecording === true) {
      this._beginRecording(snap);
      return { ok: true, reconciled: true };
    }
    const off = isObject(snap) && (snap.operationId !== operationId || snap.isRecording === false)
      && await this._cancelOperation(operationId);
    if (this.startMark !== startMark) return { ok: false, cancelled: true };
    const message = off
      ? 'TalkMap did not start recording. Try again.'
      : 'TalkMap may be recording on the Mac, but did not confirm it. Check the Mac and stop capture there if needed.';
    this.startUncertain = !off;
    this._emitStage('error', message);
    this.onFailure?.({ recoverable: !off, message });
    throw Object.assign(new Error(message), { code: off ? 'not_started' : 'start_uncertain' });
  }

  // Asks the Mac to stop (or refuse, if it has not run yet) one start operation.
  async _cancelOperation(operationId) {
    try {
      const { res, data } = await fetchWithTimeout(this.fetchImpl, `${this.url}/api/v1/session/stop`, {
        method: 'POST',
        headers: bridgeHeaders(this.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ operationId }),
      }, { timeoutMs: REQUEST_TIMEOUT_MS, read: readJson });
      return Boolean(res.ok && data?.operationId === operationId && data.isRecording === false);
    } catch {
      return false;
    }
  }

  // Returns true only when the Mac confirmed that this capture is off. Otherwise the session
  // stays in 'recording' with a recoverable warning and exports nothing; Stop may retry,
  // because the Mac applies the stop only to this capture.
  async _stopBridge() {
    this._clearPoll();
    if (!this.url || !this.captureId) {
      await this.diarizeQueue;
      return this.state !== 'cancelled';
    }
    let confirmed = false;
    let snap = null;
    try {
      const { res, data } = await fetchWithTimeout(this.fetchImpl, `${this.url}/api/v1/session/stop`, {
        method: 'POST',
        headers: bridgeHeaders(this.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ sessionId: this.captureId }),
      }, { timeoutMs: REQUEST_TIMEOUT_MS, read: readAnyJson });
      if (res.ok && isObject(data) && data.sessionId === this.captureId && data.isRecording === false && data.ok !== false) {
        confirmed = true;
        snap = data;
      } else if (res.status === 409 && data?.error === 'capture_mismatch') {
        // The Mac runs a different capture, so this one is no longer recording. Its media stays
        // addressable by its ID.
        confirmed = true;
      }
    } catch {
      confirmed = false;
    }
    if (this.state === 'cancelled') return false;
    if (!confirmed) {
      this.stopUnconfirmed = true;
      this._emitStage('recording', STOP_UNCONFIRMED_MESSAGE);
      this.onFailure?.({ recoverable: true, message: STOP_UNCONFIRMED_MESSAGE });
      return false;
    }
    this.stopUnconfirmed = false;
    if (snap) this._applySnapshot(snap);
    await this.diarizeQueue;
    return this.state !== 'cancelled';
  }

  async pause() {
    if (this.state !== 'recording' || this.stopPending) return;
    this.stopPending = true;
    this.finishRequested = false;
    try {
      if (!await this._stopBridge()) return;
      await this._fetchAndEmitSessionAudio(false);
    } finally {
      this.stopPending = false;
    }
    if (this.state === 'cancelled') return;
    if (this.finishRequested) {
      this._emitStage('stopped', 'Conversation complete (captured locally via TalkMap).');
      return;
    }
    const lastEnd = this.lastFinalTokens.reduce((max, t) => Math.max(max, t.endMs || t.startMs || 0), 0);
    this.elapsedOffsetMs = Math.max(this.elapsedOffsetMs + Math.max(0, Date.now() - this.startedAt), lastEnd);
    this.baseFinalTokens = [...this.lastFinalTokens];
    this._emitStage('paused', 'Paused. TalkMap audio capture is off. Resume to continue.');
  }

  async resume() {
    if (this.state !== 'paused') return;
    await this.start();
  }

  async stop() {
    if (this.stopPending) {
      // A pause is already stopping the Mac; finish once it is confirmed.
      this.finishRequested = true;
      return;
    }
    if (this.state === 'connecting') { this.cancel(); return; }
    if (this.state === 'stopped' || this.state === 'cancelled') return;
    if (this.state === 'error' && this.startUncertain) {
      // The Mac may have started this operation without telling us. Stop it by operation;
      // claim nothing until the Mac confirms.
      if (!await this._cancelOperation(this.operationId)) {
        this.onFailure?.({ recoverable: true, message: STOP_UNCONFIRMED_MESSAGE });
        return;
      }
      this.startUncertain = false;
    } else if (this.state === 'recording') {
      this.stopPending = true;
      try {
        this._emitStage('finalizing', 'Finalizing TalkMap transcript & audio…');
        if (!await this._stopBridge()) return;
        await this._fetchAndEmitSessionAudio(true);
      } finally {
        this.stopPending = false;
      }
      if (this.state === 'cancelled') return;
    } else {
      this._clearPoll();
      // Stopping from paused marks the parts already captured complete, unless one is missing.
      if (this.state === 'paused') this._emitAudio(true);
    }
    this._emitStage('stopped', 'Conversation complete (captured locally via TalkMap).');
  }

  cancel() {
    const wasActive = this.state === 'recording' || this.state === 'connecting' || this.state === 'finalizing'
      || this.stopUnconfirmed || this.startUncertain;
    const captureId = this.captureId;
    const operationId = this.operationId;
    this.startMark = null;
    this.startController?.abort();
    this.startController = null;
    this._clearPoll();
    this._emitStage('cancelled', wasActive ? CANCEL_PENDING_MESSAGE : 'TalkMap capture cancelled.');
    if (!this.url || !wasActive) return;
    // Scoped to this capture (or, before the Mac answered Start, to this start operation), so it
    // can never stop another client's capture. The warning stays until the Mac confirms.
    const body = captureId ? { sessionId: captureId } : operationId ? { operationId } : null;
    if (!body) return;
    void fetchWithTimeout(this.fetchImpl, `${this.url}/api/v1/session/stop`, {
      method: 'POST',
      headers: bridgeHeaders(this.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    }, { timeoutMs: REQUEST_TIMEOUT_MS, read: readAnyJson }).then(({ res, data }) => {
      const off = res.ok && data?.isRecording === false
        && (captureId ? data.sessionId === captureId : data.operationId === operationId);
      const elsewhere = res.status === 409 && data?.error === 'capture_mismatch';
      if (!off && !elsewhere) throw new Error('unconfirmed');
      this.onStage?.({ stage: 'cancelled', startedAt: this.startedAt || Date.now(), elapsedOffsetMs: this.elapsedOffsetMs, message: 'TalkMap capture cancelled. The Mac confirmed capture is off.' });
    }).catch(() => {
      this.onFailure?.({ recoverable: true, message: STOP_UNCONFIRMED_MESSAGE });
    });
  }
}
