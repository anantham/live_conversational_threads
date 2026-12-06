// Test Intent: sites-live-workspace.md. All audio, tokens and provider keys are synthetic.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { CloudConversationSession } from './cloudConversationSession.js';
import { RecordingSession } from './recordingSession.js';
import { requestTranscriptionSession } from './sonioxSessionClient.js';

function setup(extra = {}) {
  const recorders = [], connections = [], tracks = [];
  class Recorder extends EventTarget {
    static isTypeSupported(type) { return type === 'audio/webm;codecs=opus'; }
    constructor() { super(); this.state = 'inactive'; recorders.push(this); }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.dispatchEvent(new MessageEvent('dataavailable', { data: new Blob(['synthetic segment']) })); this.dispatchEvent(new Event('stop')); }
  }
  class Stream {
    constructor(callbacks) { this.callbacks = callbacks; this.finish = vi.fn(async () => {}); this.cancel = vi.fn(); connections.push(this); }
    async connect() {}
    sendAudio() {}
  }
  const requestSession = vi.fn(async () => ({ api_key: 'synthetic', expires_at: new Date(Date.now() + 60000).toISOString(), session_id: 'synthetic-session', max_session_seconds: 60 }));
  class Session extends RecordingSession {
    constructor(callbacks) { super({ ...callbacks, StreamClass: Stream, MediaRecorderClass: Recorder, requestSession, mediaDevices: { getUserMedia: async () => { const track = { stop: vi.fn() }; tracks.push(track); return { getTracks: () => [track] }; } } }); }
  }
  const onStage = vi.fn(), onAudio = vi.fn(), onTranscript = vi.fn(), onFailure = vi.fn();
  const session = new CloudConversationSession({ SessionClass: Session, onStage, onAudio, onTranscript, onFailure, ...extra });
  return { session, recorders, connections, tracks, onStage, onAudio, onTranscript, onFailure, requestSession };
}
const snapshot = text => ({ finalTokens: [{ text, speaker: '1', startMs: 100, endMs: 500 }], partialTokens: [], finalText: text, partialText: '' });
afterEach(() => vi.useRealTimers());
describe('cloud conversation continuity', () => {
  it.each(['starting', 'recording'])('rejects repeated Start while %s and keeps the first segment cancellable', async phase => {
    vi.useFakeTimers();
    const f = setup();
    const options = { transcribe: true, maxSessionSeconds: 60 };
    const first = f.session.start(options);
    if (phase === 'recording') await first;

    try {
      await expect(f.session.start(options)).rejects.toThrow('Conversation already started. Use Resume if it is paused.');
      await first;
      expect(f.tracks).toHaveLength(1);
      expect(f.recorders).toHaveLength(1);
      expect(f.requestSession).toHaveBeenCalledOnce();
      expect(f.recorders[0].state).toBe('recording');
    } finally {
      f.session.cancel();
    }

    expect(f.recorders[0].state).toBe('inactive');
    expect(f.tracks[0].stop).toHaveBeenCalledOnce();
    expect(f.connections[0].cancel).toHaveBeenCalledOnce();
    expect(f.onStage.mock.lastCall[0].stage).toBe('cancelled');
  });

  it('keeps the paused conversation available for Resume after an attempted Start', async () => {
    const f = setup();
    const options = { transcribe: true, maxSessionSeconds: 60 };
    await f.session.start(options);
    try {
      f.connections[0].callbacks.onTranscript(snapshot('Keep the first segment.'));
      await f.session.pause();
      await expect(f.session.start({ ...options, transcribe: false })).rejects.toThrow('Use Resume');
      expect(f.requestSession).toHaveBeenCalledOnce();
      await f.session.resume();
      expect(f.requestSession).toHaveBeenCalledTimes(2);
      f.connections[1].callbacks.onTranscript(snapshot('Continue here.'));
      expect(f.onTranscript.mock.lastCall[0].finalText).toBe('Keep the first segment.\nContinue here.');
      await f.session.stop();
      expect(f.onAudio.mock.lastCall[0].segments).toHaveLength(2);
      // Each stretch carries the offset its words got: here the last word of the first stretch ended at 500 ms.
      const { segments } = f.onAudio.mock.lastCall[0], words = f.onTranscript.mock.lastCall[0].finalTokens;
      expect(segments.map(segment => segment.offsetMs)).toEqual([0, words.at(-1).startMs - 100]);
      expect(segments[1].offsetMs).toBeGreaterThanOrEqual(500);
    } finally {
      f.session.cancel();
    }
  });

  it('pauses the real recorder/stream, resumes with fresh authorization, preserves exact segments and ignores stale callbacks', async () => {
    vi.useFakeTimers(); const f = setup();
    await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
    f.connections[0].callbacks.onTranscript(snapshot('First thought.'));
    await vi.advanceTimersByTimeAsync(5000);
    await f.session.pause();
    expect(f.tracks[0].stop).toHaveBeenCalled();
    expect(f.connections[0].finish).toHaveBeenCalledOnce();
    expect(f.session.state).toBe('paused');
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.requestSession).toHaveBeenCalledOnce();
    await f.session.resume();
    expect(f.requestSession).toHaveBeenCalledTimes(2);
    f.connections[0].callbacks.onTranscript(snapshot('Late old words.'));
    f.connections[1].callbacks.onTranscript(snapshot('A new tangent.'));
    expect(f.onTranscript.mock.lastCall[0].finalText).toBe('First thought.\nA new tangent.');
    expect(f.onTranscript.mock.lastCall[0].finalTokens.at(-1)).toMatchObject({ speaker: 'segment-2:1', startMs: 5100 });
    await f.session.stop();
    expect(f.onAudio.mock.lastCall[0].segments).toHaveLength(2);
    expect(f.onAudio.mock.lastCall[0].segments.every(s => s.blob.size === 17)).toBe(true);
    expect(f.session.state).toBe('stopped');
    expect(f.tracks.every(t => t.stop.mock.calls.length > 0)).toBe(true);
  });
  it('finishes from pause without starting a new connection and cannot resume a cancelled conversation', async () => {
    const f = setup(); await f.session.start({ transcribe: false, maxSessionSeconds: 60 });
    await f.session.pause(); await f.session.stop();
    expect(f.session.state).toBe('stopped'); expect(f.recorders).toHaveLength(1);
    await f.session.resume(); expect(f.recorders).toHaveLength(1);
    expect(f.requestSession).not.toHaveBeenCalled();
    f.session.cancel();
  });
  it('does not reset the total active duration allowance after pausing', async () => {
    vi.useFakeTimers(); const f = setup(); await f.session.start({ transcribe: true, maxSessionSeconds: 30 });
    await vi.advanceTimersByTimeAsync(16000); await f.session.pause(); await f.session.resume();
    expect(f.session.state).toBe('stopped'); expect(f.requestSession).toHaveBeenCalledOnce();
    expect(f.onAudio.mock.lastCall[0].segments).toHaveLength(1);
  });
  it('preserves prior source/audio when resumed authorization fails', async () => {
    const f = setup(); await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
    f.connections[0].callbacks.onTranscript(snapshot('Retain this.')); await f.session.pause();
    f.requestSession.mockRejectedValueOnce(new Error('provider failure'));
    await expect(f.session.resume()).rejects.toThrow();
    expect(f.session.transcript.finalText).toBe('Retain this.');
    expect(f.onAudio.mock.lastCall[0].segments).toHaveLength(1);
    expect(f.session.state).toBe('error'); expect(f.tracks[1].stop).toHaveBeenCalled();
  });
  // Test intent (review round 9): Resume asks for a new session. When the shared budget refuses it, the
  // visitor reads the session client's own sentence on the live page. Audio from the segment before the pause
  // was already sent, so the sentence may speak only of the refused attempt: a bare "No audio was sent."
  // would be untrue here.
  it.each([
    ['used up', 429, 'budget_limit'], ['paused', 503, 'budget_invalid'], ['held by other requests', 429, 'budget_busy'],
  ])('says only that the refused attempt sent no audio when a Resume meets a shared budget that is %s', async (_name, status, code) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'server text', code }), { status })));
    try {
      const f = setup(); await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
      const sent = vi.spyOn(f.connections[0], 'sendAudio');
      await f.session.pause();
      expect(sent).toHaveBeenCalled(); // The first segment's audio went to the provider.
      // The real session client answers the Resume.
      f.requestSession.mockImplementationOnce(({ signal }) => requestTranscriptionSession({ signal }));
      const error = await f.session.resume().catch(value => value);
      expect(error.message).toMatch(/shared budget for this Site/);
      expect(error.message).toMatch(/No audio was sent for this attempt\./);
      expect(error.message).not.toMatch(/No audio was sent\.|server text/);
      expect(f.onFailure.mock.lastCall[0].message).toBe(error.message);
      // True of the attempt: no connection was opened for it.
      expect(f.connections).toHaveLength(1);
    } finally { vi.unstubAllGlobals(); }
  });
  it('refuses Resume during finalization and retains the provider flush before opening the next segment', async () => {
    const f = setup(); await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
    f.connections[0].callbacks.onTranscript(snapshot('First draft.'));
    let finish; f.connections[0].finish.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const pausing = f.session.pause();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(f.session.state).toBe('finalizing');
    await f.session.resume(); expect(f.requestSession).toHaveBeenCalledOnce();
    f.connections[0].callbacks.onTranscript(snapshot('Final flushed words.')); finish(); await pausing;
    expect(f.session.state).toBe('paused');
    await f.session.resume(); f.connections[1].callbacks.onTranscript(snapshot('Next segment.'));
    expect(f.onTranscript.mock.lastCall[0].finalText).toBe('Final flushed words.\nNext segment.');
    await f.session.stop();
  });

});

describe('open microphone for the level display', () => {
  it('is reported only while a segment is capturing, and closed across pause, resume and stop', async () => {
    const onMicStream = vi.fn();
    const f = setup({ onMicStream });
    await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
    const first = onMicStream.mock.calls.at(-1)[0];
    expect(first).toBeTruthy();
    // The microphone stage itself reports nothing open: permission may still be pending there.
    expect(onMicStream.mock.calls[0][0]).toBeNull();
    await f.session.pause();
    expect(onMicStream).toHaveBeenLastCalledWith(null);
    await f.session.resume();
    const second = onMicStream.mock.calls.at(-1)[0];
    expect(second).toBeTruthy(); expect(second).not.toBe(first);
    await f.session.stop();
    expect(onMicStream).toHaveBeenLastCalledWith(null);
  });

  it('is reported closed when the conversation is cancelled', async () => {
    const onMicStream = vi.fn();
    const f = setup({ onMicStream });
    await f.session.start({ transcribe: false, maxSessionSeconds: 60 });
    expect(onMicStream.mock.calls.at(-1)[0]).toBeTruthy();
    f.session.cancel();
    expect(onMicStream).toHaveBeenLastCalledWith(null);
  });

  // tests/intent/recording-says-its-limit.md
  it('what is left stands still while paused, goes on after Resume, and the limit is said at the end', async () => {
    vi.useFakeTimers();
    const f = setup();
    expect(f.session.remainingMs()).toBeNull();
    await f.session.start({ transcribe: false, maxSessionSeconds: 60 });
    await vi.advanceTimersByTimeAsync(20000); await f.session.pause();
    await vi.advanceTimersByTimeAsync(500000);
    expect(f.session.remainingMs()).toBe(40000);
    await f.session.resume();
    expect(f.session.remainingMs()).toBe(40000);
    await vi.advanceTimersByTimeAsync(40000);
    expect(f.onStage.mock.lastCall[0]).toMatchObject({ stage: 'stopped', limit: 'time' });
  });
  it('a sleep does not use up the time: what is shown can be resumed', async () => {
    const f = setup();
    await f.session.start({ transcribe: false, maxSessionSeconds: 60 });
    const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 600000);
    await f.session.pause(); expect(f.session.remainingMs()).toBeGreaterThan(50000);
    await f.session.resume(); vi.restoreAllMocks();
    expect(f.session.state).toBe('recording'); f.session.cancel();
  });
  it('Resume with nothing left ends it and says that nothing was added', async () => {
    vi.useFakeTimers();
    const f = setup();
    await f.session.start({ transcribe: false, maxSessionSeconds: 60 });
    await vi.advanceTimersByTimeAsync(59500); await f.session.pause(); await f.session.resume();
    expect(f.recorders).toHaveLength(1);
    expect(f.onStage.mock.lastCall[0]).toMatchObject({ stage: 'stopped', limit: 'time', message: 'Too little of the time limit was left, so this recording was not resumed. Nothing more was recorded.' });
  });
});
