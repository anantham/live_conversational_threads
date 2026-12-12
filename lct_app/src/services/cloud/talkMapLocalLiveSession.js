// Test intent:
// - Probes the local TalkMap macOS menu-bar audio helper (127.0.0.1:8789/health) with a short bounded
//   timeout so mobile/non-Mac browsers fail fast and silently without blocking startup.
// - Implements the exact live session contract consumed by SitesNewConversation.jsx
//   (start, pause, resume, stop, cancel, onStage, onTranscript, onAudio, onAudioChunk, onMetrics, onFailure).
// - Streams dual-channel Me (mic) + Remote (CoreAudio Process Tap) tokens from TalkMap into LCT's
//   existing live graph, speaker renaming, live checks, and archive with zero duplicated UI.
// - When an M5 FluidAudio diarization endpoint (m5Url) is configured, uploads TalkMap's 6-second
//   Remote WAV slices for multi-speaker diarization and merges diarized remote speakers chronologically
//   with hardware-separated Me tokens.
// - Fetches TalkMap's mixed WAV recording on pause/stop and emits it via onAudio/onAudioChunk so LCT's
//   archive, playback, and private file saving work identically to browser recordings.

import { parseM5Segments } from './m5TailnetFileSession.js';
import { readQualifiedVoiceSamples, requestQualifiedVoiceSamples } from './voiceIdentity.js';

export const DEFAULT_TALKMAP_BRIDGE_URL = 'http://127.0.0.1:8789';
const PROBE_TIMEOUT_MS = 1200;
const DEFAULT_POLL_MS = 750;
const SLICE_DURATION_MS = 6000;

function trimSlash(url) {
  return String(url || DEFAULT_TALKMAP_BRIDGE_URL).trim().replace(/\/+$/, '');
}

/**
 * Probes whether the local TalkMap macOS helper is running on this machine.
 * Always resolves (never throws) so non-Mac / mobile browsers fall back cleanly.
 */
export async function probeTalkMapBridge({
  url = DEFAULT_TALKMAP_BRIDGE_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = PROBE_TIMEOUT_MS,
  signal,
} = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false };
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener?.('abort', onAbort, { once: true });
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${trimSlash(url)}/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false };
    const data = await res.json().catch(() => null);
    if (!data?.ok || data?.service !== 'TalkMap') return { ok: false };
    return {
      ok: true,
      url: trimSlash(url),
      version: data.version || '',
      capabilities: Array.isArray(data.capabilities) ? data.capabilities : [],
      isRecording: Boolean(data.isRecording),
    };
  } catch {
    return { ok: false };
  } finally {
    globalThis.clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

/**
 * Lists saved TalkMap Mac sessions from the local helper (127.0.0.1:8789/api/v1/sessions).
 * Resolves to [] silently on mobile/non-Mac browsers when TalkMap isn't running.
 */
export async function listTalkMapSessions({
  url = DEFAULT_TALKMAP_BRIDGE_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = PROBE_TIMEOUT_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') return [];
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${trimSlash(url)}/api/v1/sessions`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    return Array.isArray(data?.sessions) ? data.sessions : [];
  } catch {
    return [];
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * Fetches a saved TalkMap session as a canonical `.threads` v2 artifact JSON object.
 */
export async function fetchTalkMapThreadsArtifact(
  sessionId,
  { url = DEFAULT_TALKMAP_BRIDGE_URL, fetchImpl = globalThis.fetch } = {},
) {
  const res = await fetchImpl(
    `${trimSlash(url)}/api/v1/sessions/${encodeURIComponent(sessionId)}.threads`,
    { method: 'GET', cache: 'no-store' },
  );
  if (!res.ok) {
    throw new Error(`Could not load TalkMap session ${sessionId} (HTTP ${res.status}).`);
  }
  return res.json();
}

export class TalkMapLocalLiveSession {
  constructor({
    url = DEFAULT_TALKMAP_BRIDGE_URL,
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
    this.url = trimSlash(url);
    this.mode = mode === 'in_person' ? 'in_person' : 'meeting';
    this.m5Url = typeof m5Url === 'string' ? m5Url.trim() : '';
    this.m5Token = typeof m5Token === 'string' ? m5Token.trim() : '';
    this.pollMs = pollMs;
    this.fetchImpl = fetchImpl;
    Object.assign(this, { onStage, onTranscript, onAudio, onAudioChunk, onVoiceSamples, onMetrics, onFailure });

    this.state = 'idle';
    this.pollTimer = null;
    this.startedAt = 0;
    this.elapsedOffsetMs = 0;
    this.baseFinalTokens = [];
    this.lastFinalTokens = [];
    this.lastBridgeSnapshot = null;
    this.lastSignature = '';
    this.ttftMs = null;
    this.segmentNumber = 0;
    this.audioSegments = [];

    // Phase 3: M5 FluidAudio remote diarization state
    this.diarizeSessionId = globalThis.crypto?.randomUUID?.() ?? `tm-${Date.now()}`;
    this.diarizedSliceIndices = new Set();
    this.diarizedRemoteTokens = [];
    this.diarizeQueue = Promise.resolve();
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
    if (this.pollTimer != null) {
      globalThis.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  _buildMergedTokens(snapshot) {
    const offset = this.elapsedOffsetMs;
    const rawFinal = Array.isArray(snapshot?.finalTokens) ? snapshot.finalTokens : [];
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
    return {
      finalTokens,
      partialTokens: shiftedPartial,
      finalText: finalTokens.map(t => t.text).join(''),
      partialText: shiftedPartial.map(t => t.text).join(''),
    };
  }

  _applySnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    this.lastBridgeSnapshot = snapshot;

    // Queue any newly completed remote WAV slices for M5 FluidAudio speaker diarization.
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
      if (this.ttftMs == null && (merged.finalTokens.length || merged.partialTokens.length)) {
        this.ttftMs = Math.max(0, Date.now() - this.startedAt);
      }
      this.onTranscript?.(merged);
      this.onMetrics?.({
        provider: 'talkmap_mac',
        ttftMs: this.ttftMs,
        lastLatencyMs: null,
        lastWordAt: merged.finalTokens.length || merged.partialTokens.length ? Date.now() : null,
        audioSeconds: snapshot?.elapsedMs ? Math.round((snapshot.elapsedMs + this.elapsedOffsetMs) / 1000) : null,
        costUsd: 0,
      });
    }
  }

  async _diarizeRemoteSlice(index, sliceOffsetMs) {
    if (this.state === 'cancelled') return;
    try {
      const sliceRes = await this.fetchImpl(`${this.url}/api/v1/session/remote-slices/${index}`, {
        method: 'GET',
        cache: 'no-store',
      });
      if (!sliceRes.ok) return;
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
      const m5Res = await this.fetchImpl(this.m5Url, {
        method: 'POST',
        body: form,
        headers,
      });
      if (!m5Res.ok) return;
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
      if (this.lastBridgeSnapshot) {
        this._emitTranscriptIfChanged(this.lastBridgeSnapshot);
      }
    } catch {
      // Non-fatal: fall back gracefully to TalkMap's on-device Remote tokens.
    }
  }

  async _fetchAndEmitSessionAudio(complete) {
    try {
      const res = await this.fetchImpl(`${this.url}/api/v1/session/audio`, {
        method: 'GET',
        cache: 'no-store',
      });
      if (!res.ok) return;
      const blob = await res.blob();
      if (!blob?.size) return;
      const mimeType = 'audio/wav';
      const seg = { number: this.segmentNumber, blob, mimeType, complete: true };
      this.audioSegments.push(seg);
      this.onAudioChunk?.({ segment: this.segmentNumber, index: 0, mimeType, blob });
      this.onAudio?.({
        ...seg,
        complete: Boolean(complete),
        segments: [...this.audioSegments],
      });
    } catch {
      // Best-effort audio archive export
    }
  }

  async _pollOnce() {
    if (this.state !== 'recording') return;
    try {
      const res = await this.fetchImpl(`${this.url}/api/v1/session/snapshot`, {
        method: 'GET',
        cache: 'no-store',
      });
      if (!res.ok) return;
      const snap = await res.json().catch(() => null);
      if (this.state !== 'recording') return;
      this._applySnapshot(snap);
      if (snap?.error) {
        this.onFailure?.({ recoverable: true, message: `TalkMap: ${snap.error}` });
      }
    } catch {
      // Transient local poll failure; keep session alive until Stop or next poll.
    }
  }

  async start() {
    if (!['idle', 'paused', 'stopped', 'cancelled', 'error'].includes(this.state)) return;
    const startMark = {};
    this.startMark = startMark;
    this.segmentNumber += 1;
    this.startedAt = Date.now();
    this.diarizedSliceIndices.clear();
    this.diarizedRemoteTokens = [];
    this._emitStage('connecting', 'Connecting to TalkMap Mac audio capture…');

    try {
      const res = await this.fetchImpl(`${this.url}/api/v1/session/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: this.mode }),
      });
      const payload = await res.json().catch(() => ({}));
      if (this.startMark !== startMark) {
        // A late helper response must not restart polling or upload audio after Stop/leaving.
        await this.fetchImpl(`${this.url}/api/v1/session/stop`, { method: 'POST' }).catch(() => {});
        return;
      }
      if (!res.ok || payload?.ok === false) {
        const message = payload?.error || `TalkMap capture could not start (HTTP ${res.status}).`;
        this._emitStage('error', message);
        this.onFailure?.({ recoverable: false, message });
        throw new Error(message);
      }
      this._emitStage(
        'recording',
        this.mode === 'meeting'
          ? 'Capturing Mic + System Audio via TalkMap (on-device Apple Silicon).'
          : 'Capturing Microphone via TalkMap (on-device Apple Silicon).'
      );
      this._applySnapshot(payload);
      this._clearPoll();
      this.pollTimer = globalThis.setInterval(() => {
        void this._pollOnce();
      }, this.pollMs);
    } catch (err) {
      if (this.startMark !== startMark) return;
      if (this.state !== 'error') {
        const message = err?.message || 'Could not reach TalkMap on 127.0.0.1:8789.';
        this._emitStage('error', message);
        this.onFailure?.({ recoverable: false, message });
      }
      throw err;
    }
  }

  async _stopBridge() {
    this._clearPoll();
    try {
      const res = await this.fetchImpl(`${this.url}/api/v1/session/stop`, { method: 'POST' });
      const snap = res.ok ? await res.json().catch(() => null) : null;
      if (snap) this._applySnapshot(snap);
    } catch {
      // Best-effort stop on bridge
    }
    await this.diarizeQueue;
  }

  async pause() {
    if (this.state !== 'recording') return;
    await this._stopBridge();
    await this._fetchAndEmitSessionAudio(false);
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
    if (this.state === 'connecting') { this.cancel(); return; }
    if (this.state === 'stopped' || this.state === 'cancelled') return;
    if (this.state === 'recording') {
      this._emitStage('finalizing', 'Finalizing TalkMap transcript & audio…');
      await this._stopBridge();
      await this._fetchAndEmitSessionAudio(true);
    } else {
      this._clearPoll();
    }
    this._emitStage('stopped', 'Conversation complete (captured locally via TalkMap).');
  }

  cancel() {
    this.startMark = null;
    this._clearPoll();
    if (this.state === 'recording' || this.state === 'connecting') {
      void this.fetchImpl(`${this.url}/api/v1/session/stop`, { method: 'POST' }).catch(() => {});
    }
    this._emitStage('cancelled', 'TalkMap capture cancelled.');
  }
}
