import { RecordingSession } from './recordingSession.js';

const empty = () => ({ finalText: '', partialText: '', finalTokens: [], partialTokens: [] });

/** Conversation lifetime; each resumed segment has its own bounded provider connection. */
export class CloudConversationSession {
  constructor({ SessionClass = RecordingSession, resumeFrom = null, ...callbacks } = {}) {
    this.SessionClass = SessionClass;
    this.callbacks = callbacks;
    this.state = 'idle';
    this.epoch = 0;
    this.segments = [];
    this.transcript = empty();
    this.usedMs = 0;
    this.segmentNumber = 0;
    this.gaps = 0;
    this.otherMs = 0;
    this.ending = false;
    this.pending = [];
    this.speakers = null;
    if (resumeFrom) {
      // A resumed conversation goes on with the next part number, after the time already used.
      this.segments = [...resumeFrom.segments];
      this.transcript = resumeFrom.transcript;
      this.usedMs = resumeFrom.elapsedMs;
      // The limit counts this engine's own time, not what another engine recorded.
      this.otherMs = resumeFrom.elapsedMs - (resumeFrom.countedMs ?? resumeFrom.elapsedMs);
      this.resumed = true;
      this.segmentNumber = resumeFrom.segment;
      this.gaps = resumeFrom.gaps;
      // The M5's, for a later session on it: slices without words, and who its speakers are.
      this.pending = resumeFrom.pending;
      this.speakers = resumeFrom.speakers;
    }
  }
  /** What the part that is being recorded adds, sleep not counted. */
  runningMs() { return this.captureStarted == null ? 0 : this.current?.recordedMs?.() ?? Math.max(0, Date.now() - this.captureStarted); }
  /** Everything a later session needs to go on from here (recordingResume.js). */
  resumeInfo() {
    return {
      v: 1, provider: this.options?.transcribe ? 'soniox' : null,
      elapsedMs: Math.round(this.usedMs + this.runningMs()),
      segment: this.segmentNumber, base: this.transcript.finalTokens.length, gaps: this.gaps, pending: this.pending, speakers: this.speakers,
      countedMs: Math.max(0, Math.round(this.usedMs - this.otherMs + this.runningMs())),
    };
  }
  stage(value) {
    this.state = value.stage;
    const missing = value.stage === 'stopped' ? this.gaps + this.pending.length : 0;
    if (missing) this.callbacks.onFailure?.(new Error(`${missing === 1 ? 'One part' : `${missing} parts`} of this recording could not be transcribed, so the transcript has gaps. The audio is kept.`));
    this.callbacks.onStage?.({ ...value, elapsedOffsetMs: this.usedMs });
  }
  async start(options) {
    if (!['idle', 'stopped', 'cancelled', 'error'].includes(this.state)) {
      throw new Error('Conversation already started. Use Resume if it is paused.');
    }
    this.options = options;
    return this.beginSegment();
  }
  async beginSegment() {
    const remaining = Math.floor(this.options.maxSessionSeconds - (this.usedMs - this.otherMs) / 1000);
    if (remaining < (this.options.transcribe ? 15 : 1)) {
      // Resuming a saved recording must not end it: nothing has been recorded, and it can be finished as it is.
      if ((this.resumed && this.state === 'idle') || this.pending.length) throw new Error('This conversation has reached the duration limit of this transcription service, so it was not resumed. Your recording is kept. You can finish it.');
      this.stage({ stage: 'stopped', startedAt: Date.now(), limit: 'time', message: 'Too little of the time limit was left, so this recording was not resumed. Nothing more was recorded.' });
      return;
    }
    const epoch = ++this.epoch, number = ++this.segmentNumber;
    const base = this.transcript.finalTokens;
    const offset = Math.max(this.usedMs, ...base.map(t => t.endMs || t.startMs || 0));
    this.pauseRequested = false;
    this.captureStarted = null;
    const normalize = tokens => (tokens || []).map(token => ({ ...token,
      speaker: number > 1 && token.speaker ? `segment-${number}:${token.speaker}` : token.speaker,
      startMs: token.startMs == null ? null : token.startMs + offset,
      endMs: token.endMs == null ? null : token.endMs + offset,
    }));
    const { requestSession, ...options } = this.options;
    const next = new this.SessionClass({
      ...(requestSession ? { requestSession } : {}),
      onStage: value => {
        if (epoch !== this.epoch) return;
        if (value.stage === 'recording') this.captureStarted = Date.now();
        if (value.stage !== 'recording' && this.captureStarted != null) {
          this.usedMs += this.runningMs();
          this.captureStarted = null;
        }
        // While earlier parts can still get their words, only a person ends the conversation, not a limit or the microphone.
        const keep = value.stage === 'stopped' && this.pending.length > 0 && !this.ending;
        if (keep && !this.pauseRequested) value = { ...value, stage: 'paused', message: `${value.message} It is paused, so that earlier parts can still get their words.` };
        if (value.stage === 'stopped' && this.pauseRequested) value = { ...value, stage: 'paused', message: 'Paused. Microphone off. Resume to continue this conversation.' };
        // The open microphone, for a level display only. Every stage outside capture reports it closed.
        this.callbacks.onMicStream?.(['authorizing', 'connecting', 'recording'].includes(value.stage) ? next.mediaStream || null : null);
        this.stage(value);
      },
      onTranscript: snapshot => {
        if (epoch !== this.epoch) return;
        const added = normalize(snapshot.finalTokens);
        // Also before words that are not confirmed yet: a crash may leave only those, and they are a new line.
        const separator = base.length && !base.at(-1).text.endsWith('\n') && (added.length || snapshot.partialTokens?.length) ? [{ text: '\n', speaker: null, startMs: null, endMs: null }] : [];
        const finalTokens = [...base, ...separator, ...added];
        const partialTokens = normalize(snapshot.partialTokens);
        this.transcript = { finalTokens, partialTokens, finalText: finalTokens.map(t => t.text).join(''), partialText: snapshot.partialText || '' };
        this.callbacks.onTranscript?.(this.transcript);
      },
      onAudioChunk: chunk => { if (epoch === this.epoch) this.callbacks.onAudioChunk?.({ ...chunk, segment: number }); },
      onAudio: audio => {
        if (epoch !== this.epoch) return;
        this.segments.push({ ...audio, number, offsetMs: offset });
        this.emitAudio();
      },
      onFailure: failure => { if (epoch === this.epoch) this.callbacks.onFailure?.(failure); },
    });
    this.current = next;
    await next.start({ ...options, maxSessionSeconds: remaining });
  }
  /** How long the conversation may still be recorded; null before it is. */
  remainingMs() { return this.current?.remainingMs?.() ?? null; }
  emitAudio() {
    if (!this.segments.length) return;
    this.callbacks.onAudio?.({ ...this.segments.at(-1), complete: this.segments.every(s => s.complete), segments: [...this.segments], ...(this.gaps + this.pending.length ? { transcriptGaps: this.gaps + this.pending.length } : {}) });
  }
  pause() {
    if (this.state !== 'recording') return Promise.resolve();
    this.pauseRequested = true;
    return this.current.stop();
  }
  /** The page is going: the microphone is off when this returns. The promise settles when the part is complete. */
  leave() {
    if (this.state === 'recording') return Promise.resolve(this.pause());
    if (['idle', 'stopped', 'cancelled', 'error', 'paused'].includes(this.state)) return Promise.resolve();
    if (this.state === 'finalizing') return Promise.resolve(this.current?.stop());
    // Pausing again before the microphone was open: what was recorded before is paused, not cancelled.
    if (this.segments.length) {
      this.epoch++;
      this.current?.cancel();
      this.stage({ stage: 'paused', startedAt: Date.now(), message: 'Paused. Microphone off.' });
    } else this.cancel();
    return Promise.resolve();
  }
  /** Ends a paused recording that was opened from this browser. No microphone, and nothing is sent. */
  async finishSaved({ accept = () => true, ...options } = {}) {
    if (this.pending.length && !await accept(this.pending.length)) return false;
    this.options = options;
    this.emitAudio();
    this.callbacks.onTranscript?.(this.transcript); // words that were never confirmed are words of the finished recording
    this.stage({ stage: 'stopped', startedAt: Date.now(), message: 'Conversation complete.' });
    return true;
  }
  resume() {
    if (this.state !== 'paused') return Promise.resolve();
    return this.beginSegment();
  }
  /** How many earlier parts have no words, which stopping would make final. */
  waitingParts() { return this.pending.length; }
  stop() {
    this.pauseRequested = false;
    this.ending = true;
    if (this.state === 'paused') {
      this.stage({ stage: 'stopped', startedAt: Date.now(), message: 'Conversation complete.' });
      return Promise.resolve();
    }
    return this.current?.stop();
  }
  cancel() {
    this.pauseRequested = false;
    if (this.state === 'paused') this.stage({ stage: 'cancelled', startedAt: Date.now(), message: 'Conversation ended. Captured segments are preserved.' });
    else this.current?.cancel();
    this.epoch++;
  }
}
