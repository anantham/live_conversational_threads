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

async function fetchWithTimeout(fetchImpl, url, init, { timeoutMs = REQUEST_TIMEOUT_MS, signal } = {}) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener?.('abort', onAbort, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      cache: 'no-store',
      redirect: 'error',
      ...init,
      signal: controller.signal,
    });
  } finally {
    globalThis.clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

async function probeSingleOrigin(origin, { token = '', fetchImpl = globalThis.fetch, timeoutMs = PROBE_TIMEOUT_MS, signal } = {}) {
  const startedAt = Date.now();
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${origin}/health`,
      { method: 'GET', headers: bridgeHeaders(token) },
      { timeoutMs, signal },
    );
    if (!res.ok) return { ok: false, status: 'offline', url: origin, httpStatus: res.status };
    const data = await res.json().catch(() => null);
    if (!data?.ok || data?.service !== 'TalkMap') {
      return { ok: false, status: 'offline', url: origin };
    }
    const authRequired = Boolean(data.authRequired);
    const authenticated = !authRequired || Boolean(data.authenticated);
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
 * Resolves to [] gracefully when M5 is offline, unauthenticated, or URL is invalid.
 */
export async function listTalkMapSessions({
  url = '',
  token = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 4000,
  signal,
} = {}) {
  if (typeof fetchImpl !== 'function') return [];
  let origin;
  try { origin = requireBridgeOrigin(url, { fallbackToLocal: false }); } catch { return []; }
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${origin}/api/v1/sessions`,
      { method: 'GET', headers: bridgeHeaders(token) },
      { timeoutMs, signal },
    );
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    return Array.isArray(data?.sessions) ? data.sessions : [];
  } catch {
    return [];
  }
}

/**
 * Fetches a saved M5 TalkMap session as a canonical `.threads` v2 artifact JSON object.
 */
export async function fetchTalkMapThreadsArtifact(
  sessionId,
  { url = '', token = '', fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS, signal } = {},
) {
  const origin = requireBridgeOrigin(url, { fallbackToLocal: false });
  const res = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}.threads`,
    { method: 'GET', headers: bridgeHeaders(token) },
    { timeoutMs, signal },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not load TalkMap session ${sessionId} (HTTP ${res.status}).`), { status: res.status });
  }
  return res.json();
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
  const res = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}/audio`,
    { method: 'GET', headers: bridgeHeaders(token) },
    { timeoutMs, signal },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not load audio for TalkMap session ${sessionId} (HTTP ${res.status}).`), { status: res.status });
  }
  const blob = await res.blob();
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
  const res = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions`,
    {
      method: 'POST',
      headers: bridgeHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    },
    { timeoutMs, signal },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not save session to M5 library (HTTP ${res.status}).`), { status: res.status });
  }
  return res.json();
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
  const res = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}/audio`,
    {
      method: 'PUT',
      headers: bridgeHeaders(token, { 'Content-Type': contentType }),
      body: audioBlob,
    },
    { timeoutMs, signal },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not upload audio to M5 library (HTTP ${res.status}).`), { status: res.status });
  }
  return res.json().catch(() => ({ ok: true }));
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
  const res = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: 'PATCH',
      headers: bridgeHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    },
    { timeoutMs, signal },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not rename TalkMap session (HTTP ${res.status}).`), { status: res.status });
  }
  return res.json().catch(() => ({ ok: true, id: sessionId, ...body }));
}

/**
 * Moves a saved M5 TalkMap session to macOS Trash (DELETE /api/v1/sessions/:id).
 */
export async function deleteTalkMapSession(
  sessionId,
  { url = '', token = '', fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS, signal } = {},
) {
  const origin = requireBridgeOrigin(url, { fallbackToLocal: false });
  const res = await fetchWithTimeout(
    fetchImpl,
    `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE', headers: bridgeHeaders(token) },
    { timeoutMs, signal },
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('M5 Bridge token is missing or invalid.'), { status: res.status, code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Could not move TalkMap session to Trash (HTTP ${res.status}).`), { status: res.status });
  }
  return res.json().catch(() => ({ ok: true, id: sessionId }));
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
    const res = await fetchWithTimeout(
      fetchImpl,
      `${origin}/api/v1/llm/models`,
      { method: 'GET', headers: bridgeHeaders(token) },
      { timeoutMs, signal },
    );
    if (!res.ok) return { ok: false, status: res.status, defaultModel: '', models: [] };
    const data = await res.json().catch(() => null);
    const rawModels = Array.isArray(data?.models) ? data.models : [];
    const models = rawModels
      .map(item => {
        if (typeof item === 'string') return { id: item, label: item };
        const id = typeof item?.id === 'string' ? item.id : typeof item?.name === 'string' ? item.name : '';
        return id ? { id, label: typeof item?.label === 'string' && item.label.trim() ? item.label.trim() : id } : null;
      })
      .filter(Boolean);
    return {
      ok: Boolean(data?.ok !== false),
      defaultModel: typeof data?.defaultModel === 'string' ? data.defaultModel : '',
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
    const res = await fetchWithTimeout(
      fetchImpl,
      `${origin}/api/v1/stt/status`,
      { method: 'GET', headers: bridgeHeaders(token) },
      { timeoutMs, signal },
    );
    if (!res.ok) return { ok: false, status: res.status, engines: {} };
    const data = await res.json().catch(() => null);
    return {
      ok: Boolean(data?.ok !== false),
      engines: data?.engines && typeof data.engines === 'object' ? data.engines : {},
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
    // Mac capture identity and stop bookkeeping: a lost or contradictory stop
    // receipt must never be reported as "capture is off" (see _stopBridge).
    this.captureId = null;
    this.stopPending = false;
    this.stopUnconfirmed = false;
    this.finishRequested = false;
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
    const bridgeFinal = rawFinal
      .filter(t => !(hasDiarizedRemote && t.speaker === 'Remote'))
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
        if (!this.diarizedSliceIndices.has(idx)) {
          this.diarizedSliceIndices.add(idx);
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

  async _diarizeRemoteSlice(index, sliceOffsetMs) {
    if (this.state === 'cancelled' || !this.url || !this.m5Url) return;
    try {
      const sliceRes = await fetchWithTimeout(this.fetchImpl, `${this.url}/api/v1/session/remote-slices/${index}`, {
        method: 'GET',
        cache: 'no-store',
        redirect: 'error',
        headers: bridgeHeaders(this.token),
      }, { timeoutMs: REQUEST_TIMEOUT_MS });
      if (!sliceRes.ok || this.state === 'cancelled') return;
      const wavBlob = await sliceRes.blob();
      if (!wavBlob?.size || this.state === 'cancelled') return;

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
      const m5Res = await fetchWithTimeout(this.fetchImpl, this.m5Url, {
        method: 'POST',
        body: form,
        redirect: 'error',
        headers,
      }, { timeoutMs: REQUEST_TIMEOUT_MS });
      if (!m5Res.ok || this.state === 'cancelled') return;
      const payload = await m5Res.json().catch(() => null);
      if (!payload || this.state === 'cancelled') return;

      const segments = parseM5Segments(payload);
      if (!segments.length) return;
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
      // Non-fatal: fall back gracefully to TalkMap's on-device Remote tokens.
    }
  }

  async _fetchAndEmitSessionAudio(complete) {
    if (!this.url) return;
    try {
      const res = await fetchWithTimeout(this.fetchImpl, `${this.url}/api/v1/session/audio`, {
        method: 'GET',
        cache: 'no-store',
        redirect: 'error',
        headers: bridgeHeaders(this.token),
      }, { timeoutMs: REQUEST_TIMEOUT_MS });
      if (!res.ok) return;
      const blob = await res.blob();
      if (!blob?.size || this.state === 'cancelled') return;
      const mimeType = 'audio/wav';
      const seg = { number: this.segmentNumber, blob, mimeType, complete: true };
      this.audioSegments.push(seg);
      this.onAudioChunk?.({ segment: this.segmentNumber, index: 0, mimeType, blob });
      this.onAudio?.({
        ...seg,
        complete: Boolean(complete || this.finishRequested),
        segments: [...this.audioSegments],
      });
    } catch {
      // Best-effort audio archive export
    }
  }

  async _pollOnce() {
    if (this.state !== 'recording' || !this.url || this.stopPending || this.stopUnconfirmed) return;
    try {
      const res = await fetchWithTimeout(this.fetchImpl, `${this.url}/api/v1/session/snapshot`, {
        method: 'GET',
        cache: 'no-store',
        redirect: 'error',
        headers: bridgeHeaders(this.token),
      }, { timeoutMs: REQUEST_TIMEOUT_MS });
      if (!res.ok) return;
      const snap = await res.json().catch(() => null);
      if (this.state !== 'recording' || !snap || this.stopPending || this.stopUnconfirmed) return;
      // Apply only snapshots of the capture this session started.
      if (this.captureId && snap.sessionId !== this.captureId) return;
      this._applySnapshot(snap);
      if (snap?.error) {
        this.onFailure?.({ recoverable: true, message: `TalkMap: ${snap.error}` });
      }
    } catch {
      // Transient poll error; keep session alive until Stop or next poll.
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
    this.diarizedRemoteTokens = [];
    this._emitStage('connecting', 'Connecting to TalkMap bridge…');
    try {
      const res = await fetchWithTimeout(this.fetchImpl, `${this.url}/api/v1/session/start`, {
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        headers: bridgeHeaders(this.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ mode: this.mode }),
      }, { timeoutMs: REQUEST_TIMEOUT_MS, signal: controller.signal });
      const payload = await res.json().catch(() => ({}));
      if (this.startMark !== startMark) {
        // cancel() already sent /stop and aborted this connect; never send a duplicate /stop that could kill a newer session.
        return { ok: false, cancelled: true };
      }
      if (!res.ok || payload?.ok === false) {
        const message = payload?.error || `TalkMap capture could not start (HTTP ${res.status}).`;
        this._emitStage('error', message);
        this.onFailure?.({ recoverable: false, message });
        throw new Error(message);
      }
      this.captureId = typeof payload?.sessionId === 'string' && payload.sessionId ? payload.sessionId : null;
      this.stopUnconfirmed = false;
      this._emitStage(
        'recording',
        this.mode === 'meeting'
          ? 'Capturing Mic + System Audio via TalkMap (on-device Apple Silicon).'
          : 'Capturing Microphone via TalkMap (on-device Apple Silicon).',
      );
      this._applySnapshot(payload);
      this._clearPoll();
      this.pollTimer = globalThis.setInterval(() => { void this._pollOnce(); }, this.pollMs);
      return { ok: true };
    } catch (err) {
      if (this.startMark !== startMark) return { ok: false, cancelled: true };
      if (this.state !== 'error') {
        const message = err?.message || 'Could not reach TalkMap bridge.';
        this._emitStage('error', message);
        this.onFailure?.({ recoverable: false, message });
      }
      throw err;
    } finally {
      if (this.startController === controller) this.startController = null;
    }
  }

  // Returns true only when the Mac confirmed that this session's capture is
  // off. Otherwise the session stays in 'recording' with a recoverable warning,
  // exports nothing, and a later Stop re-checks before sending another command.
  async _stopBridge() {
    this._clearPoll();
    if (!this.url) {
      await this.diarizeQueue;
      return this.state !== 'cancelled';
    }
    const request = async (path, method) => {
      const res = await fetchWithTimeout(this.fetchImpl, `${this.url}/api/v1/session/${path}`, {
        method,
        cache: 'no-store',
        redirect: 'error',
        headers: bridgeHeaders(this.token),
      }, { timeoutMs: REQUEST_TIMEOUT_MS });
      if (!res.ok) return null;
      const snap = await res.json().catch(() => null);
      if (!snap || snap.ok === false || (this.captureId && snap.sessionId !== this.captureId)) return null;
      return snap;
    };
    let snap = null;
    try {
      // A lost reply may already have stopped the Mac. Recheck this capture
      // before issuing another command against whatever the Mac runs now.
      if (this.stopUnconfirmed) {
        snap = this.captureId ? await request('snapshot', 'GET') : null;
      }
      if (this.state === 'cancelled') return false;
      if (!this.stopUnconfirmed || snap?.isRecording === true) {
        snap = await request('stop', 'POST');
      }
    } catch {
      snap = null;
    }
    if (this.state === 'cancelled') return false;
    if (snap?.isRecording !== false) {
      this.stopUnconfirmed = true;
      const message = 'TalkMap may still be recording. Check the Mac and stop capture there if needed.';
      this._emitStage('recording', message);
      this.onFailure?.({ recoverable: true, message });
      return false;
    }
    this.stopUnconfirmed = false;
    this._applySnapshot(snap);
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
    if (this.state === 'recording') {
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
      // Stopping from paused must mark previously captured segments complete for archive/save paths.
      if (this.state === 'paused' && this.audioSegments.length > 0) {
        const last = this.audioSegments[this.audioSegments.length - 1];
        this.onAudio?.({
          ...last,
          complete: true,
          segments: [...this.audioSegments],
        });
      }
    }
    this._emitStage('stopped', 'Conversation complete (captured locally via TalkMap).');
  }

  cancel() {
    this.startMark = null;
    this.startController?.abort();
    this.startController = null;
    this._clearPoll();
    // While a stop is pending or unconfirmed, a second blind /stop could hit a
    // replacement capture on the Mac; tell the user to check the Mac instead.
    const stopInFlight = this.stopPending || this.stopUnconfirmed;
    if (this.url && !stopInFlight && (this.state === 'recording' || this.state === 'connecting')) {
      void fetchWithTimeout(this.fetchImpl, `${this.url}/api/v1/session/stop`, {
        method: 'POST',
        redirect: 'error',
        headers: bridgeHeaders(this.token),
      }, { timeoutMs: REQUEST_TIMEOUT_MS }).catch(() => {});
    }
    this._emitStage('cancelled', stopInFlight
      ? 'Disconnected. Check the Mac to confirm capture has stopped.'
      : 'TalkMap capture cancelled.');
  }
}
