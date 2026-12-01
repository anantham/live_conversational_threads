// Test intent:
// - Checks /health and records one playable archive per uninterrupted microphone capture. A parallel PCM
//   tap uploads standalone overlapping windows, or the existing independently decoded slices on a
//   browser without a running PCM tap. Upload timestamps are relative to the saved audio.
// - Every way of ending reaches a terminal stage the page can act on: a failed health check or a refused
//   microphone emits 'error'; Stop before anything is recorded cancels; Stop, Pause and Resume in any
//   order never leave a microphone open behind the session's back.
// - Each audio chunk carries its slice number and index, the shape the browser store saves.
// - One stalled request cannot hold up later slices or Stop: each has a deadline. Slices that fail are
//   retried once at Stop, and any still missing are reported as gaps in the transcript.
// - Stop ends the session within M5_FINALIZE_MS even if the server hangs: whatever is not transcribed by
//   then is abandoned (its request cancelled) and reported as a gap, and the audio is kept.
// - Fails closed: a configured address that is not allowed is refused by the health check, never
//   swapped for the default host; redirects are refused.
// - With diarization the session sends one recording id with every slice (and with a retry), so the server
//   can keep its speaker ids across slices. A reply that says it is tracked and names its tracker keeps the
//   server's ids: as they are for the first tracker, under "tracker-N:" for each later one, because a server
//   restart or an expired tracker reuses the numbers for different people. Any other reply is labelled per
//   request, so its labels are namespaced by slice ("segment-N:SPEAKER_00"), as the cloud session does for
//   each resumed part. No id is sent without diarization, or when the browser cannot make one.
// - With diarization, a passage whose reply names no speaker for it is marked as not identified, never
//   'Speaker 1', which the panel shows exactly like the tracked speaker "1". The marker takes no prefix: it
//   is one id in every slice and tracker, and the dynamics view recognises it by that exact id.
// - Every upload is marked `live_slice`, so the server can take a slice's text from an engine that copes
//   with clips starting mid-sentence (Parakeet returns nothing for some of them).
// - A slice the server heard speech in (its diarization) but returned no text for is not dropped
//   silently: it is retried at Stop, and stays a gap if it is still empty. The diarization is the
//   only evidence of speech in a reply, so with speaker labels off an empty slice cannot be told from
//   a quiet one and is not reported.
// - A sliver (Stop or Pause just after a cut) that the server refuses as too short, or as holding no audio,
//   is an answered slice without words: no retry, no message, no gap, and its audio is kept. It is still
//   uploaded, because the server's live-text engine can return a word from it. Any other error, or such a
//   refusal of a slice too long for it (half a second, or a tenth for "no audio"), is a failure as before.

import { DEFAULT_M5_TAILNET_URL, parseM5Segments, probeM5TailnetEndpoint } from './m5TailnetFileSession.js';
import { normalizeTailnetUrl } from '../tailnetEndpoint.js';
import { UNATTRIBUTED_SPEAKER } from '../speakerDisplay.js';
import { PCM_HOP_MS, PCM_WINDOW_MS, PcmWindowBuffer, reconcileWindowPassages } from './pcmWindowBuffer.js';

const MAX_PENDING_PCM_WINDOWS = 8;
const ARCHIVE_CHUNK_MS = 1000;
const DEFAULT_SLICE_TIMEOUT_MS = 60_000;
// How long to wait for a recorder's final data after asking it to stop.
const RECORDER_STOP_MS = 5000;
// The recording screen has no Cancel, so Stop must end in bounded time, as it does on the Soniox path
// (up to 3 s for the recorder and 10 s for the provider, recordingSession.js). Without this, Stop waited
// for the whole upload queue and then retried each failed slice, each request allowed 60 s. The deadline
// runs from Stop and covers the recorder's last data (up to RECORDER_STOP_MS), leaving about 15 s for the
// last slice and the retries: a server that answers normally needs far less, so this only cuts in when
// it hangs or cannot be reached.
export const M5_FINALIZE_MS = 20_000;
const TERMINAL = new Set(['stopped', 'cancelled', 'error']);
// An empty reply counts as lost speech only when the server's diarizer heard at least this much talking
// in the slice. Below it, a cough or a one-word reply would be reported as a gap.
const UNTRANSCRIBED_SPEECH_SECONDS = 2;

// FluidAudio refuses audio under 300 ms. In Chromium the time from start to the stop request was 0 to 60 ms
// longer than the audio recorded, so a slice counts as a sliver below this, not below 300 ms. A longer slice
// refused the same way is audio that did not survive, which is a loss.
const SLIVER_MS = 500;
// Stopped within about 50 ms, Chromium writes a file header and no sound, which the server answers with 415.
const HEADER_ONLY_MS = 100;

/** True when an error reply only says that a slice which really was short holds too little to transcribe. */
async function refusedAsTooShort(response, slice) {
  if (!(slice.recordedMs < SLIVER_MS)) return false;
  if (response.status === 415) return slice.recordedMs < HEADER_ONLY_MS;
  const reply = await response.json().catch(() => null);
  return /must be at least \d+ ?ms/i.test(String(reply?.error ?? ''));
}

/** Seconds of the slice in which the server's diarizer heard anyone speaking; overlapping speakers count once. */
function diarizedSpeechSeconds(payload) {
  const spans = (Array.isArray(payload?.diarization) ? payload.diarization : [])
    .map(span => [span?.start, span?.end])
    // Number.isFinite is false for null and for strings; Number(null) would read as 0 s.
    .filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start)
    .sort((a, b) => a[0] - b[0]);
  let total = 0, coveredTo = -Infinity;
  for (const [start, end] of spans) {
    if (end <= coveredTo) continue;
    total += end - Math.max(start, coveredTo);
    coveredTo = end;
  }
  return total;
}

function pickMimeType() {
  if (typeof MediaRecorder?.isTypeSupported !== 'function') return 'audio/webm';
  for (const candidate of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return '';
}

function extensionForMime(mimeType) {
  if (String(mimeType || '').includes('mp4')) return 'm4a';
  if (String(mimeType || '').includes('ogg')) return 'ogg';
  return 'webm';
}

function stopStream(stream) {
  for (const track of stream?.getTracks?.() ?? []) {
    try { track.stop(); } catch { /* already stopped */ }
  }
}

export class M5TailnetLiveSession {
  constructor({
    url = DEFAULT_M5_TAILNET_URL,
    token = '',
    diarize = true,
    sliceMs = PCM_HOP_MS,
    sliceTimeoutMs = DEFAULT_SLICE_TIMEOUT_MS,
    onStage,
    onAudio,
    onAudioChunk,
    onTranscript,
    onMetrics,
    onFailure,
    onMicStream,
  } = {}) {
    // An empty address means the default; anything else is kept as given so the health check can refuse it.
    this.url = typeof url === 'string' && url.trim() ? (normalizeTailnetUrl(url) || url.trim()) : DEFAULT_M5_TAILNET_URL;
    this.token = typeof token === 'string' ? token.trim() : '';
    this.diarize = diarize;
    this.sliceMs = sliceMs;
    this.sliceTimeoutMs = sliceTimeoutMs;
    Object.assign(this, { onStage, onAudio, onAudioChunk, onTranscript, onMetrics, onFailure, onMicStream });

    this.controller = new AbortController();
    // Aborts the uploads: on cancel (through the controller), or when Stop's deadline gives up on them.
    this.uploadController = new AbortController();
    this.controller.signal.addEventListener('abort', () => this.uploadController.abort(), { once: true });
    this.sessionId = globalThis.crypto?.randomUUID?.() ?? null;
    this.trackingEpochs = new Map();
    this.stream = null;
    this.recorder = null;
    this.stopRecorder = null;
    this.sliceTimer = null;
    this.slicePending = null;
    this.sliceNumber = 0;
    this.mimeType = pickMimeType();
    this.segments = [];
    this.legacyTokens = [];
    this.pcmTap = null;
    this.pcmWindows = new Map();
    this.windowNumber = 0;
    this.missedWindows = 0;
    this.failedSlices = [];
    // Slices handed to the upload queue and not transcribed yet; those left when the recording finishes are its gaps.
    this.untranscribed = new Set();
    this.transcriptGaps = 0;
    this.uploadQueue = Promise.resolve();
    this.recordingStartedAt = 0;
    this.elapsedOffsetMs = 0;
    this.ttftMs = null;
    this.chunksCompleted = 0;
    this.opening = null;
    this.stopping = null;
    // idle | connecting | microphone | recording | pausing | paused | resuming | finalizing | stopped | cancelled | error
    this.state = 'idle';
  }

  async start() {
    if (this.state !== 'idle') return;
    this.state = 'connecting';
    this.onStage?.({ stage: 'connecting', message: 'Checking M5 Tailnet STT.', startedAt: Date.now() });
    const health = await probeM5TailnetEndpoint(this.url, { token: this.token, signal: this.controller.signal });
    if (this.state !== 'connecting') return; // stopped or cancelled while checking
    if (!health.ok) this.failStart(health.message || 'M5 Tailnet STT could not be reached.', { reason: 'health', canTryNext: true });
    this.state = 'microphone';
    this.onStage?.({ stage: 'microphone', message: 'Starting microphone for M5 Tailnet STT.', startedAt: Date.now() });
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      if (this.state !== 'microphone') return;
      this.failStart(error?.message || 'Microphone access was denied.', { reason: 'microphone' });
    }
    if (this.state !== 'microphone') { stopStream(stream); return; }
    this.attach(stream);
    this.state = 'recording';
    this.recordingStartedAt = Date.now();
    this.onStage?.({ stage: 'recording', message: 'Recording with live M5 Tailnet transcription.', startedAt: this.recordingStartedAt, elapsedOffsetMs: 0 });
    this.beginSlice();
  }

  /** Ends a start that could not begin recording, with a stage the page treats as finished. */
  failStart(message, extra) {
    this.state = 'error';
    this.controller.abort();
    const failure = Object.assign(new Error(message), extra);
    this.onStage?.({ stage: 'error', message, startedAt: Date.now() });
    this.onFailure?.(failure);
    throw failure;
  }

  attach(stream) {
    this.stream = stream;
    for (const track of stream?.getAudioTracks?.() ?? stream?.getTracks?.() ?? []) {
      track.addEventListener?.('ended', () => {
        if (this.stream !== stream || this.state !== 'recording') return;
        this.onFailure?.(new Error('The microphone stopped. The audio recorded up to here is kept.'));
        void this.stop();
      }, { once: true });
    }
    this.onMicStream?.(stream);
  }

  releaseStream() {
    if (!this.stream) return;
    stopStream(this.stream);
    this.stream = null;
    this.onMicStream?.(null);
  }

  beginSlice() {
    if (this.state !== 'recording' || !this.stream) return;
    const number = ++this.sliceNumber;
    const chunks = [];
    let chunkIndex = 0, recorder, finish;
    // Set by Stop and Pause only; a slice the timer cut is full length. Up to the stop request: the stop event
    // can come much later, and no sound is recorded meanwhile.
    let recordedMs;
    const offsetMs = this.elapsedOffsetMs, startedAt = Date.now();
    this.slicePending = new Promise(resolve => { finish = resolve; });
    const pcmTap = this.openPcmTap(offsetMs);
    try {
      recorder = new MediaRecorder(this.stream, this.mimeType ? { mimeType: this.mimeType } : undefined);
    } catch {
      this.closePcmTap();
      finish();
      this.onFailure?.(new Error('Recording could not continue. The audio recorded up to here is kept.'));
      void this.stop();
      return;
    }
    const mimeType = () => recorder.mimeType || this.mimeType || 'audio/webm';
    recorder.ondataavailable = event => {
      // A recorder that outlived the 5 s wait after Stop belongs to a finished recording; its data is dropped.
      if (!(event?.data?.size > 0) || TERMINAL.has(this.state)) return;
      chunks.push(event.data);
      this.onAudioChunk?.({ segment: number, index: chunkIndex++, mimeType: mimeType(), blob: event.data });
    };
    recorder.onstop = () => {
      if (this.recorder === recorder) this.recorder = null;
      finish();
      // Late: the recording already finished without it. Nothing more may change.
      if (TERMINAL.has(this.state)) return;
      if (pcmTap && this.pcmTap === pcmTap) this.closePcmTap({ flush: true });
      const stopEventMs = Math.max(0, Date.now() - startedAt);
      this.elapsedOffsetMs += pcmTap ? (recordedMs ?? stopEventMs) : stopEventMs;
      if (chunks.length) {
        const blob = new Blob(chunks, { type: mimeType() });
        const slice = { number, blob, mimeType: mimeType(), offsetMs, recordedMs };
        this.segments.push({ number, blob, mimeType: slice.mimeType, complete: true, offsetMs });
        this.emitAudio(false);
        if (!pcmTap && !this.controller.signal.aborted) this.queueSlice(slice);
      }
      // Only the current slice starts the next one; a late stop from an earlier slice must not add a recorder.
      if (this.state === 'recording' && this.sliceNumber === number) {
        if (pcmTap) void this.stop();
        else this.beginSlice();
      }
    };
    this.recorder = recorder;
    this.stopRecorder = () => {
      recordedMs = Math.max(0, Date.now() - startedAt);
      recorder.stop();
    };
    recorder.onerror = () => {
      if (this.state !== 'recording') return;
      this.onFailure?.(new Error('Recording stopped unexpectedly. The audio recorded up to here is kept.'));
      void this.stop();
    };
    try {
      if (pcmTap) recorder.start(ARCHIVE_CHUNK_MS);
      else recorder.start();
    } catch {
      this.closePcmTap();
      this.recorder = null;
      finish();
      this.onFailure?.(new Error('Recording could not continue. The audio recorded up to here is kept.'));
      void this.stop();
      return;
    }
    if (pcmTap) return;
    clearTimeout(this.sliceTimer);
    this.sliceTimer = setTimeout(() => {
      if (this.recorder === recorder && recorder.state === 'recording') recorder.stop();
    }, this.sliceMs);
  }

  openPcmTap(offsetMs) {
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof AudioCtx !== 'function') return null;
    const tap = { offsetMs };
    this.pcmTap = tap;
    try {
      tap.context = new AudioCtx();
      // Preserve legacy recording where Web Audio is blocked by autoplay or unavailable.
      if (tap.context.state !== 'running') throw new Error('Web Audio is unavailable.');
      tap.buffer = new PcmWindowBuffer({
        sourceRate: tap.context.sampleRate, windowMs: this.sliceMs + PCM_WINDOW_MS - PCM_HOP_MS, hopMs: this.sliceMs,
      });
      tap.source = tap.context.createMediaStreamSource(this.stream);
      tap.processor = tap.context.createScriptProcessor(1024, 1, 1);
      tap.processor.onaudioprocess = event => {
        if (this.pcmTap !== tap || this.state !== 'recording') return;
        const input = event.inputBuffer.getChannelData(0);
        for (const window of tap.buffer.push(input)) this.queuePcmWindow(window, offsetMs);
      };
      tap.context.onstatechange = () => {
        if (this.pcmTap !== tap || this.state !== 'recording' || tap.context.state === 'running') return;
        this.missedWindows += 1;
        this.closePcmTap({ flush: true });
        const error = new Error('Live PCM transcription stopped. Your audio is still recording.');
        error.recoverable = true;
        this.onFailure?.(error);
      };
      // ScriptProcessor must be connected to run. Its output is silence, so the microphone is never played back.
      tap.source.connect(tap.processor);
      tap.processor.connect(tap.context.destination);
      return tap;
    } catch {
      this.closePcmTap();
      return null;
    }
  }

  closePcmTap({ flush = false } = {}) {
    const tap = this.pcmTap;
    if (!tap) return;
    this.pcmTap = null;
    if (tap.context) tap.context.onstatechange = null;
    if (tap.processor) tap.processor.onaudioprocess = null;
    if (flush) {
      const tail = tap.buffer?.flush();
      if (tail) this.queuePcmWindow(tail, tap.offsetMs);
    }
    try { tap.source?.disconnect(); } catch { /* already disconnected */ }
    try { tap.processor?.disconnect(); } catch { /* already disconnected */ }
    try { void tap.context?.close()?.catch(() => {}); } catch { /* already closed */ }
  }

  queueSlice(slice) {
    this.untranscribed.add(slice);
    this.uploadQueue = this.uploadQueue.then(() => this.transcribeSlice(slice));
  }

  queuePcmWindow(window, base) {
    const slice = {
      number: ++this.windowNumber,
      offsetMs: base + window.startMs,
      cutoffMs: base + window.cutoffMs,
      recordedMs: window.endMs - window.startMs,
      mimeType: 'audio/wav',
      blob: window.blob,
      pcm: true,
    };
    if (!slice.blob) return;
    // Keep the full archive even if the speech server cannot keep up with the uncompressed windows.
    if (this.untranscribed.size >= MAX_PENDING_PCM_WINDOWS) {
      this.missedWindows += 1;
      return;
    }
    this.queueSlice(slice);
  }

  /** Stops the current slice, if any, and waits until its audio has been handed over. */
  async closeSlice() {
    clearTimeout(this.sliceTimer);
    this.sliceTimer = null;
    this.closePcmTap({ flush: true });
    const pending = this.slicePending;
    if (this.recorder?.state === 'recording') {
      try { this.stopRecorder(); } catch { /* already stopping */ }
    }
    if (pending) await Promise.race([pending, new Promise(resolve => setTimeout(resolve, RECORDER_STOP_MS))]);
  }

  async transcribeSlice(slice, { retry = false } = {}) {
    const uploads = this.uploadController.signal;
    if (uploads.aborted || !slice.blob?.size) return;
    const startedAt = Date.now();
    const request = new AbortController();
    const relay = () => request.abort();
    uploads.addEventListener('abort', relay, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; request.abort(); }, this.sliceTimeoutMs);
    try {
      const form = new FormData();
      const filename = slice.pcm ? `window-${slice.number}.wav` : `slice-${slice.number}.${extensionForMime(slice.mimeType)}`;
      form.append('file', slice.blob, filename);
      form.append('response_format', 'verbose_json');
      form.append('live_slice', 'true');
      if (this.diarize) {
        form.append('diarize', 'true');
        if (this.sessionId) form.append('session_id', this.sessionId);
      }
      const headers = this.token ? { Authorization: `Bearer ${this.token}` } : {};
      const response = await fetch(this.url, { method: 'POST', body: form, headers, redirect: 'error', signal: request.signal });
      if (!response.ok && !await refusedAsTooShort(response, slice)) throw new Error(`returned HTTP ${response.status}`);
      const payload = response.ok ? await response.json() : {}; // refused as too short: answered, without words
      if (uploads.aborted) return; // cancelled, or already reported as a gap at Stop's deadline
      // When speakers were asked for, a reply that names nobody is a passage nobody was identified for.
      const passages = parseM5Segments(payload, { diarizationRequested: Boolean(this.diarize) });
      const heardSpeech = diarizedSpeechSeconds(payload) >= UNTRANSCRIBED_SPEECH_SECONDS;
      // A slice already found to hold speech stays that way: its retry may come back without
      // diarization, and an empty retry is then still a gap.
      const lostSpeech = !passages.length && (heardSpeech || slice.heldSpeech);
      if (lostSpeech && !retry) {
        // People were talking and no words came back. Try once more at Stop, quietly: the recording is
        // fine and the retry may succeed (the server's better engine may only have been busy). The
        // slice is not finished yet, so it is not counted as completed until the retry answers.
        slice.heldSpeech = true;
        this.failedSlices.push(slice);
        return;
      }
      // An empty retry of speech stays untranscribed, so it is reported as a gap when the recording finishes.
      if (!lostSpeech) this.untranscribed.delete(slice);
      this.chunksCompleted += 1;
      this.addPassages(passages, slice, {
        sessionTracked: payload?._session_tracked === true,
        trackingEpoch: payload?._session_tracking_epoch,
      });
      this.onMetrics?.({
        provider: 'm5_tailnet',
        ...(typeof payload?._engine === 'string' && payload._engine.length <= 64 ? { engine: payload._engine } : {}),
        ttftMs: this.ttftMs,
        lastLatencyMs: Math.max(0, Date.now() - startedAt),
        chunksCompleted: this.chunksCompleted,
        audioSeconds: Math.round(Math.max(this.elapsedOffsetMs, slice.offsetMs + (slice.recordedMs || 0)) / 1000),
        costUsd: 0,
      });
    } catch (error) {
      if (uploads.aborted) return;
      const what = timedOut ? `did not answer within ${Math.round(this.sliceTimeoutMs / 1000)} s`
        : error?.name === 'TypeError' ? 'could not be reached (check Tailscale and the server\'s CORS setting)'
          : error?.message || 'failed';
      if (retry) return; // stays untranscribed, so it is reported as a gap when the recording finishes
      this.failedSlices.push(slice);
      const failure = new Error(`M5 Tailnet live transcription ${what}. ${this.state === 'finalizing' ? 'Trying this part once more.' : 'Recording continues, and this part is retried when you stop.'}`);
      failure.recoverable = true; // cleared by the page if the retry at Stop succeeds
      this.onFailure?.(failure);
    } finally {
      clearTimeout(timer);
      uploads.removeEventListener('abort', relay);
    }
  }

  addPassages(parsed, slice, { sessionTracked = false, trackingEpoch } = {}) {
    if (!parsed.length && !slice.pcm) return;
    if (parsed.length && this.ttftMs == null) this.ttftMs = Math.max(0, Date.now() - this.recordingStartedAt);
    let speakerPrefix = `${slice.pcm ? 'window' : 'segment'}-${slice.number}:`;
    if (sessionTracked && typeof trackingEpoch === 'string' && trackingEpoch.length > 0) {
      // A server restart or expired tracker can reuse numeric IDs for different speakers.
      if (!this.trackingEpochs.has(trackingEpoch)) {
        this.trackingEpochs.set(trackingEpoch, this.trackingEpochs.size);
      }
      const epochIndex = this.trackingEpochs.get(trackingEpoch);
      speakerPrefix = epochIndex === 0 ? '' : `tracker-${epochIndex}:`;
    }
    const shifted = parsed.map(token => ({
      ...token,
      // "Not identified" names nobody, so it takes no namespace: it is one marker in every slice and tracker,
      // and the dynamics view recognises it by this exact id.
      speaker: token.speaker && token.speaker !== UNATTRIBUTED_SPEAKER ? `${speakerPrefix}${token.speaker}` : token.speaker,
      startMs: slice.offsetMs + (slice.pcm ? Math.min(token.startMs, slice.recordedMs) : token.startMs),
      endMs: slice.offsetMs + (slice.pcm ? Math.min(token.endMs, slice.recordedMs) : token.endMs),
    }));
    if (slice.pcm) {
      this.pcmWindows.set(slice.number, {
        startMs: slice.offsetMs, cutoffMs: slice.cutoffMs, tokens: shifted,
      });
    } else {
      this.legacyTokens.push(...shifted);
    }
    this.emitTranscript();
  }

  emitTranscript({ final = false } = {}) {
    const windows = [...this.pcmWindows.entries()].sort(([a], [b]) => a - b).map(([, window]) => window);
    const { committed, provisional } = reconcileWindowPassages(windows, { final });
    const finalTokens = [...this.legacyTokens, ...committed].sort((a, b) => a.startMs - b.startMs).map((token, index) => {
      const text = token.text.replace(/^\n/, '');
      return { ...token, text: index ? `\n${text}` : text };
    });
    this.onTranscript?.({
      finalTokens, finalText: finalTokens.map(token => token.text).join(''),
      partialText: provisional.map(token => token.text.trim()).join(' '), partialTokens: provisional,
    });
  }

  emitAudio(complete) {
    if (!this.segments.length) return;
    const mimeType = this.segments[0].mimeType;
    const blob = this.segments.length === 1 ? this.segments[0].blob : new Blob(this.segments.map(s => s.blob), { type: mimeType });
    this.onAudio?.({ blob, mimeType, complete, segments: [...this.segments], transcriptGaps: this.transcriptGaps });
  }

  async pause() {
    if (this.state !== 'recording') return;
    this.state = 'pausing';
    await this.closeSlice();
    this.releaseStream();
    if (this.state !== 'pausing') return; // stopped or cancelled meanwhile
    this.state = 'paused';
    this.onStage?.({ stage: 'paused', message: 'Paused. Microphone off.', startedAt: Date.now(), elapsedOffsetMs: this.elapsedOffsetMs });
  }

  resume() {
    if (this.state === 'resuming') return this.opening;
    if (this.state !== 'paused') return Promise.resolve();
    this.state = 'resuming';
    this.opening = (async () => {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (error) {
        if (this.state !== 'resuming') return;
        this.state = 'paused';
        const failure = new Error(error?.message || 'Microphone access was denied.');
        this.onFailure?.(failure);
        throw failure;
      }
      if (this.state !== 'resuming') { stopStream(stream); return; } // stopped or cancelled meanwhile
      this.attach(stream);
      this.state = 'recording';
      this.onStage?.({ stage: 'recording', message: 'Recording with live M5 Tailnet transcription.', startedAt: Date.now(), elapsedOffsetMs: this.elapsedOffsetMs });
      this.beginSlice();
    })().finally(() => { this.opening = null; });
    return this.opening;
  }

  stop() {
    if (this.stopping) return this.stopping;
    if (TERMINAL.has(this.state)) return Promise.resolve();
    // Nothing has been recorded yet, so there is nothing to finish.
    if (['idle', 'connecting', 'microphone'].includes(this.state)) { this.cancel(); return Promise.resolve(); }
    this.stopping = this.finish();
    return this.stopping;
  }

  async finish() {
    this.state = 'finalizing';
    this.onStage?.({ stage: 'finalizing', message: 'Finishing the last M5 Tailnet transcription…', startedAt: Date.now() });
    let deadline;
    const expired = new Promise(resolve => { deadline = setTimeout(resolve, M5_FINALIZE_MS); });
    await this.closeSlice();
    this.releaseStream();
    await Promise.race([this.drainUploads(), expired]);
    clearTimeout(deadline);
    if (this.controller.signal.aborted) return;
    // Whatever is still untranscribed is given up: any open request is cancelled, and each such slice is a gap.
    this.uploadController.abort();
    this.transcriptGaps = this.untranscribed.size + this.missedWindows;
    if (this.pcmWindows.size) this.emitTranscript({ final: true });
    this.state = 'stopped';
    this.emitAudio(true);
    if (this.transcriptGaps) {
      this.onFailure?.(new Error(`${this.transcriptGaps === 1 ? 'One part' : `${this.transcriptGaps} parts`} of this recording could not be transcribed, so the transcript has gaps. The audio is complete.`));
    }
    this.onStage?.({ stage: 'stopped', message: 'Recording finished (M5 Tailnet).', startedAt: Date.now() });
  }

  /** Waits for the queued uploads, then retries each failed slice once. */
  async drainUploads() {
    await this.uploadQueue;
    // Failed uploads first. Audio that diarizes as speech but has no words (music, a television) queues every
    // slice here, and those retries must not use up the time Stop has for audio the server never answered.
    const again = this.failedSlices.splice(0).sort((a, b) => Boolean(a.heldSpeech) - Boolean(b.heldSpeech));
    for (const slice of again) await this.transcribeSlice(slice, { retry: true });
  }

  cancel() {
    if (TERMINAL.has(this.state)) return; // a finished recording stays finished
    this.state = 'cancelled';
    this.controller.abort();
    this.closePcmTap();
    clearTimeout(this.sliceTimer);
    if (this.recorder && this.recorder.state !== 'inactive') {
      try { this.recorder.stop(); } catch { /* ignore */ }
    }
    this.releaseStream();
    this.onStage?.({ stage: 'cancelled', message: 'Recording cancelled.', startedAt: Date.now() });
  }
}
