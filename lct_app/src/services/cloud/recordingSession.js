import { SonioxStream } from './sonioxStream.js';
import { requestTranscriptionSession } from './sonioxSessionClient.js';
import { recordRecordingTiming } from './recordingTiming.js';
import { maxRecordingAudioBytes } from './recordingLimits.js';

const MIC_WAIT_MS = 15000;
const SESSION_WAIT_MS = 10000;
const RECORDER_STOP_MS = 3000;
// How long audio must have arrived before its rate says when the size limit will be reached.
const RATE_KNOWN_MS = 5000;
const sizeLimitMessage = (bytes) => `Recording stopped at its size limit of ${Math.round(bytes / 1048576)} MiB. Nothing after that was recorded.`;
const STOPPED_AT = {
  time: () => 'Recording stopped at its time limit. Nothing after that was recorded.',
  size: (bytes) => sizeLimitMessage(bytes),
};
const TYPES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'];
// Like the timer that ends the recording, this does not count the time a computer sleeps.
const monotonic = () => globalThis.performance?.now?.() ?? Date.now();
const error = (message) => new Error(`Recording ${message}`);


function bounded(promise, ms, signal, label, onTimeout) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (handler, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      handler(value);
    };
    const abort = () => finish(reject, error('was canceled.'));
    const timer = setTimeout(() => {
      finish(reject, error(`${label} timed out.`));
      onTimeout?.();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    // A rejection may carry text this page must not show, so it becomes the general sentence. The one
    // exception is a sentence the session client marked as its own fixed copy (sign-in, the shared budget):
    // that one says why, and is passed on unchanged.
    Promise.resolve(promise).then((value) => finish(resolve, value),
      (cause) => finish(reject, cause instanceof Error && cause.fixedCopy === true ? cause : error(`${label} failed.`)));
  });
}

function stopTracks(stream) {
  for (const track of stream?.getTracks?.() ?? []) {
    try { track.stop(); } catch { /* best effort */ }
  }
}

export class RecordingSession {
  constructor({ onStage, onAudio, onAudioChunk, onTranscript, onFailure, StreamClass = SonioxStream,
    mediaDevices = globalThis.navigator?.mediaDevices, MediaRecorderClass = globalThis.MediaRecorder,
    requestSession = requestTranscriptionSession } = {}) {
    this.onStage = onStage;
    this.onAudio = onAudio;
    this.onAudioChunk = onAudioChunk;
    this.onTranscript = onTranscript;
    this.onFailure = onFailure;
    this.StreamClass = StreamClass;
    this.mediaDevices = mediaDevices;
    this.MediaRecorderClass = MediaRecorderClass;
    this.requestSession = requestSession;
    this.state = 'idle';
    this.generation = 0;
  }

  /** How long this recording may still run, as far as is known; null before it runs. It stands still once it stops. */
  remainingMs() {
    if (this.state !== 'recording') return this.leftMs ?? null;
    const recorded = monotonic() - this.recordingFrom;
    const bySize = this.bytes && recorded >= RATE_KNOWN_MS ? (this.maxAudioBytes - this.bytes) * recorded / this.bytes : Infinity;
    return Math.max(0, Math.round(Math.min(this.lengthMs - recorded, bySize)));
  }

  /** How long it has been recording, sleep not counted; null before it is. Read when it stops. */
  recordedMs() { return this.recordingFrom == null ? null : Math.max(0, Math.round(monotonic() - this.recordingFrom)); }

  stage(stage, message, extra) {
    const now = Date.now();
    if (['microphone', 'authorizing', 'connecting', 'recording', 'finalizing'].includes(this.state)) recordRecordingTiming(this.state, this.mode, this.phaseStartedAt, stage === 'error' ? message.includes('timed out') ? 'timeout' : 'error' : stage === 'cancelled' ? 'cancelled' : 'success');
    this.phaseStartedAt = now;
    this.state = stage;
    try { this.onStage?.({ stage, startedAt: now, message, ...extra }); } catch { /* caller owns callback */ }
  }

  async start({ transcribe = false, maxSessionSeconds = 300 } = {}) {
    if (!['idle', 'stopped', 'cancelled', 'error'].includes(this.state)) throw error('is already active.');
    if (!Number.isInteger(maxSessionSeconds) || maxSessionSeconds < 1 || maxSessionSeconds > 18000) throw error('requires a valid maximum duration.');
    if (!this.mediaDevices?.getUserMedia || !this.MediaRecorderClass) throw error('microphone recording is unavailable.');
    const generation = ++this.generation;
    this.startedAt = Date.now();
    this.mode = transcribe ? 'transcription' : 'local';
    this.abort = new AbortController();
    this.chunks = [];
    this.bytes = 0;
    this.maxAudioBytes = maxRecordingAudioBytes(maxSessionSeconds);
    this.audioEmitted = false;
    this.incomplete = false;
    this.providerFailed = false;
    this.failureEmitted = false;
    this.stopPromise = null;
    this.limit = null;
    this.micEnded = false;
    this.recordingFrom = null;
    this.leftMs = null;
    this.stream = null;
    this.recorder = null;
    this.mediaStream = null;
    this.stage('microphone', 'Waiting for microphone access.');
    try {
      const micPromise = Promise.resolve().then(() => this.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }));
      micPromise.then((stream) => {
        if (this.generation !== generation || this.state !== 'microphone') stopTracks(stream);
      }, () => {});
      this.mediaStream = await bounded(micPromise, MIC_WAIT_MS, this.abort.signal, 'microphone');
      if (this.generation !== generation || this.abort.signal.aborted) throw error('was canceled.');
      let providerCap = null;
      let providerConnectedAt = null;
      if (transcribe) {
        this.stage('authorizing', 'Authorizing live transcription.');
        const response = await bounded(
          Promise.resolve().then(() => this.requestSession({ signal: this.abort.signal })),
          SESSION_WAIT_MS, this.abort.signal, 'authorization', () => this.abort.abort(),
        );
        if (this.generation !== generation || this.abort.signal.aborted) throw error('was canceled.');
        const maxAllowedCap = Math.min(3600, Math.max(900, maxSessionSeconds));
        if (!response || typeof response !== 'object' || Array.isArray(response)
          || typeof response.api_key !== 'string' || !response.api_key || response.api_key.length > 4096
          || typeof response.expires_at !== 'string' || response.expires_at.length > 64
          || typeof response.session_id !== 'string' || !response.session_id || response.session_id.length > 256
          || !Number.isInteger(response.max_session_seconds)
          || response.max_session_seconds < 15 || response.max_session_seconds > maxAllowedCap) {
          throw error('authorization returned an invalid session.');
        }
        providerCap = response.max_session_seconds;
        this.stage('connecting', 'Connecting live transcription.');
        this.stream = new this.StreamClass({
          onTranscript: (snapshot) => {
            if (this.generation === generation && ['recording', 'finalizing'].includes(this.state)) {
              try { this.onTranscript?.(snapshot); } catch { /* caller owns callback */ }
            }
          },
          onFailure: () => { if (this.generation === generation) this.providerFailure(); },
          onFinished: () => {
            if (this.generation === generation && this.state === 'recording') this.providerFailure();
          },
        });
        await bounded(this.stream.connect({ apiKey: response.api_key, expiresAt: response.expires_at,
          maxSessionSeconds: providerCap, signal: this.abort.signal }), SESSION_WAIT_MS,
        this.abort.signal, 'connection', () => this.abort.abort());
        providerConnectedAt = Date.now();
        if (this.generation !== generation || this.abort.signal.aborted) throw error('was canceled.');
      }
      const mimeType = TYPES.find((type) => this.MediaRecorderClass.isTypeSupported?.(type));
      if (!mimeType) throw error('has no supported audio format.');
      this.mimeType = mimeType;
      this.recorder = new this.MediaRecorderClass(this.mediaStream, { mimeType, audioBitsPerSecond: 32000 });
      const onData = (event) => {
        if (this.generation === generation) this.acceptChunk(event.data);
      };
      const onError = () => {
        if (this.generation === generation) this.fail(error('audio capture failed.'));
      };
      // The browser stops the recorder itself when the microphone goes away. Nothing more is recorded from then on.
      const onStopped = () => {
        if (this.generation !== generation || this.state !== 'recording') return;
        this.micEnded = true; this.incomplete = true;
        void this.stop();
      };
      const recorder = this.recorder;
      recorder.addEventListener('stop', onStopped);
      recorder.addEventListener('dataavailable', onData);
      recorder.addEventListener('error', onError);
      this.detachRecorder = () => { recorder.removeEventListener('stop', onStopped); recorder.removeEventListener('dataavailable', onData); recorder.removeEventListener('error', onError); };
      this.recorder.start(250);
      const providerDeadline = providerCap == null ? Infinity : providerConnectedAt + providerCap * 1000 - 5000;
      const requestedDeadline = Date.now() + maxSessionSeconds * 1000 - (transcribe ? 5000 : 0);
      this.endsAt = Math.min(providerDeadline, requestedDeadline);
      this.lengthMs = Math.max(0, this.endsAt - Date.now());
      this.recordingFrom = monotonic();
      this.cutTimer = setTimeout(() => { if (this.generation === generation) this.stopAt('time'); },
        this.lengthMs);
      this.stage('recording', transcribe ? 'Recording and transcribing.' : 'Recording locally.');
    } catch (cause) {
      if (this.generation !== generation || this.state === 'cancelled') throw error('was canceled.');
      const safe = cause instanceof Error && cause.message.startsWith('Recording ') ? cause : error('could not start.');
      this.fail(safe);
      throw safe;
    }
  }

  acceptChunk(blob) {
    if (!['recording', 'finalizing'].includes(this.state) || !blob || !Number.isFinite(blob.size) || blob.size <= 0) return;
    if (this.bytes + blob.size > this.maxAudioBytes) {
      this.incomplete = true;
      this.stopAt('size');
      return;
    }
    this.chunks.push(blob);
    this.bytes += blob.size;
    try { this.onAudioChunk?.({ blob, index: this.chunks.length - 1, mimeType: this.mimeType }); } catch { /* storage failure cannot stop capture */ }
    if (this.stream && !this.providerFailed) {
      try { this.stream.sendAudio(blob); }
      catch { this.providerFailure(); }
    }
  }

  providerFailure() {
    if (this.providerFailed || ['idle', 'stopped', 'cancelled', 'error'].includes(this.state)) return;
    this.providerFailed = true;
    this.incomplete = true;
    // The provider has the same limit a moment later, and says so first when our timer is late (a tab in the background).
    if (this.state === 'recording' && monotonic() - this.recordingFrom >= this.lengthMs) this.limit = 'time';
    this.notifyFailure(error('live transcription failed; local audio was retained.'));
    if (this.state === 'recording') void this.stop();
  }

  notifyFailure(cause) {
    if (this.failureEmitted) return;
    this.failureEmitted = true;
    try { this.onFailure?.(cause); } catch { /* caller owns callback */ }
  }

  stopAt(limit) {
    if (this.state !== 'recording') return;
    this.limit = limit;
    void this.stop();
  }

  stop() {
    if (this.stopPromise) return this.stopPromise;
    if (['microphone', 'authorizing', 'connecting'].includes(this.state)) { this.cancel(); return Promise.resolve(); }
    if (this.state !== 'recording') return Promise.resolve();
    const generation = this.generation;
    const recorder = this.recorder;
    const mediaStream = this.mediaStream;
    const stream = this.stream;
    const signal = this.abort.signal;
    // The size counts anew after a pause; the time does not.
    this.leftMs = Math.max(0, Math.round(this.lengthMs - this.recordedMs()));
    this.stage('finalizing', this.limit ? 'Recording limit reached. Finalizing.' : 'Finalizing recording.');
    clearTimeout(this.cutTimer);
    this.stopPromise = (async () => {
      let recorderStopped = false;
      try {
        if (recorder?.state !== 'inactive') {
          const stopped = new Promise((resolve) => {
            const finish = (value) => {
              clearTimeout(timer);
              recorder.removeEventListener('stop', onStop);
              signal.removeEventListener('abort', onAbort);
              resolve(value);
            };
            const onStop = () => finish(true);
            const onAbort = () => finish(false);
            const timer = setTimeout(() => finish(false), RECORDER_STOP_MS);
            recorder.addEventListener('stop', onStop, { once: true });
            signal.addEventListener('abort', onAbort, { once: true });
          });
          recorder.stop();
          stopTracks(mediaStream);
          recorderStopped = await stopped;
        } else {
          stopTracks(mediaStream);
          recorderStopped = true;
        }
      } catch { this.incomplete = true; stopTracks(mediaStream); }
      if (this.generation !== generation) return;
      this.detachRecorder?.();
      if (!recorderStopped) this.incomplete = true;
      if (stream) {
        if (this.providerFailed) stream.cancel();
        else {
          try {
            await bounded(stream.finish(), SESSION_WAIT_MS, this.abort.signal, 'finalization', () => stream.cancel());
          }
          catch { this.providerFailure(); stream.cancel(); }
        }
      }
      if (this.generation !== generation) return;
      this.emitAudio(!this.incomplete);
      if (this.generation === generation && this.state !== 'cancelled') this.stage(this.providerFailed ? 'error' : 'stopped',
        this.limit ? `${STOPPED_AT[this.limit](this.maxAudioBytes)}${this.providerFailed ? ' Live transcription ended before its last words; local audio is available.' : ''}`
          : this.providerFailed ? `${this.micEnded ? 'The microphone stopped, so the recording ended there. ' : ''}Live transcription ended; local audio is available.` : this.micEnded ? 'The microphone stopped, so the recording ended there. What was recorded until then is kept.' : this.incomplete ? 'Recording stopped; partial audio is available.' : 'Recording complete.',
        this.limit ? { limit: this.limit } : undefined);
    })();
    return this.stopPromise;
  }

  emitAudio(complete) {
    if (this.audioEmitted || !this.bytes) return;
    this.audioEmitted = true;
    try { this.onAudio?.({ blob: new Blob(this.chunks, { type: this.mimeType }), mimeType: this.mimeType, complete }); }
    catch { /* caller owns callback */ }
  }

  fail(cause) {
    clearTimeout(this.cutTimer);
    this.abort?.abort();
    this.stream?.cancel();
    this.detachRecorder?.();
    try { if (this.recorder?.state === 'recording') this.recorder.stop(); } catch { /* best effort */ }
    stopTracks(this.mediaStream);
    this.incomplete = true;
    this.emitAudio(false);
    this.stage('error', cause.message);
    this.notifyFailure(cause);
  }

  cancel() {
    if (['idle', 'stopped', 'cancelled', 'error'].includes(this.state)) return;
    this.generation += 1;
    clearTimeout(this.cutTimer);
    this.abort?.abort();
    this.stream?.cancel();
    this.detachRecorder?.();
    try { if (this.recorder?.state === 'recording') this.recorder.stop(); } catch { /* best effort */ }
    stopTracks(this.mediaStream);
    this.incomplete = true;
    this.emitAudio(false);
    this.stage('cancelled', 'Recording canceled.');
  }
}
