// Test intent:
// - Probes the local TalkMap macOS menu-bar audio helper (127.0.0.1:8789/health) with a short bounded
//   timeout so mobile/non-Mac browsers fail fast and silently without blocking startup.
// - Implements the exact live session contract consumed by SitesNewConversation.jsx
//   (start, pause, resume, stop, cancel, onStage, onTranscript, onMetrics, onFailure).
// - Streams dual-channel Me (mic) + Remote (CoreAudio Process Tap) tokens from TalkMap into LCT's
//   existing live graph, speaker renaming, live checks, and archive with zero duplicated UI.
// - Preserves prior finalized tokens across pause/resume segments and never leaves a poll timer running
//   after stop, cancel, or error.

export const DEFAULT_TALKMAP_BRIDGE_URL = 'http://127.0.0.1:8789';
const PROBE_TIMEOUT_MS = 1200;
const DEFAULT_POLL_MS = 750;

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

export class TalkMapLocalLiveSession {
  constructor({
    url = DEFAULT_TALKMAP_BRIDGE_URL,
    mode = 'meeting',
    pollMs = DEFAULT_POLL_MS,
    fetchImpl = globalThis.fetch,
    onStage,
    onTranscript,
    onMetrics,
    onFailure,
  } = {}) {
    this.url = trimSlash(url);
    this.mode = mode === 'in_person' ? 'in_person' : 'meeting';
    this.pollMs = pollMs;
    this.fetchImpl = fetchImpl;
    Object.assign(this, { onStage, onTranscript, onMetrics, onFailure });

    this.state = 'idle';
    this.pollTimer = null;
    this.startedAt = 0;
    this.elapsedOffsetMs = 0;
    this.baseFinalTokens = [];
    this.lastFinalTokens = [];
    this.lastSignature = '';
    this.ttftMs = null;
    this.segmentNumber = 0;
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

  _applySnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    const offset = this.elapsedOffsetMs;
    const rawFinal = Array.isArray(snapshot.finalTokens) ? snapshot.finalTokens : [];
    const rawPartial = Array.isArray(snapshot.partialTokens) ? snapshot.partialTokens : [];

    const shiftedFinal = rawFinal.map(t => ({
      text: String(t.text ?? ''),
      speaker: t.speaker ?? null,
      startMs: t.startMs == null ? null : Number(t.startMs) + offset,
      endMs: t.endMs == null ? null : Number(t.endMs) + offset,
    }));
    const shiftedPartial = rawPartial.map(t => ({
      text: String(t.text ?? ''),
      speaker: t.speaker ?? null,
      startMs: t.startMs == null ? null : Number(t.startMs) + offset,
      endMs: t.endMs == null ? null : Number(t.endMs) + offset,
    }));

    const sep = this.baseFinalTokens.length && shiftedFinal.length
      ? [{ text: '\n', speaker: null, startMs: null, endMs: null }]
      : [];
    const finalTokens = [...this.baseFinalTokens, ...sep, ...shiftedFinal];
    const finalText = finalTokens.map(t => t.text).join('');
    const partialText = shiftedPartial.map(t => t.text).join('');

    this.lastFinalTokens = finalTokens;

    const sig = `${finalTokens.length}:${finalText.length}:${partialText}`;
    if (sig !== this.lastSignature) {
      this.lastSignature = sig;
      if (this.ttftMs == null && (finalTokens.length || shiftedPartial.length)) {
        this.ttftMs = Math.max(0, Date.now() - this.startedAt);
      }
      this.onTranscript?.({
        finalText,
        partialText,
        finalTokens,
        partialTokens: shiftedPartial,
      });
      this.onMetrics?.({
        provider: 'talkmap_mac',
        ttftMs: this.ttftMs,
        lastLatencyMs: null,
        lastWordAt: finalTokens.length || shiftedPartial.length ? Date.now() : null,
        audioSeconds: snapshot.elapsedMs ? Math.round((snapshot.elapsedMs + offset) / 1000) : null,
        costUsd: 0,
      });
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
    this.segmentNumber += 1;
    this.startedAt = Date.now();
    this._emitStage('connecting', 'Connecting to TalkMap Mac audio capture…');

    try {
      const res = await this.fetchImpl(`${this.url}/api/v1/session/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: this.mode }),
      });
      const payload = await res.json().catch(() => ({}));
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
  }

  async pause() {
    if (this.state !== 'recording') return;
    await this._stopBridge();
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
    if (this.state === 'stopped' || this.state === 'cancelled') return;
    if (this.state === 'recording') {
      this._emitStage('finalizing', 'Finalizing TalkMap transcript…');
      await this._stopBridge();
    } else {
      this._clearPoll();
    }
    this._emitStage('stopped', 'Conversation complete (captured locally via TalkMap).');
  }

  cancel() {
    this._clearPoll();
    if (this.state === 'recording') {
      void this.fetchImpl(`${this.url}/api/v1/session/stop`, { method: 'POST' }).catch(() => {});
    }
    this._emitStage('cancelled', 'TalkMap capture cancelled.');
  }
}
