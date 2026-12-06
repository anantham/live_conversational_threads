/**
 * Test Intent:
 * - Verify local recording never requests a paid session and preserves bounded audio.
 * - Verify live audio reaches the stream in order before graceful finalization.
 * - Verify timeout, cancellation, provider failure, and fresh-session isolation via public callbacks.
 * - Verify a session refusal keeps the session client's own fixed sentence (sign-in, the shared budget), and
 *   that any other rejection is still replaced by the general sentence, so no other text can reach the page.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecordingSession } from './recordingSession.js';

const recorders = [];
const streams = [];
class FakeRecorder extends EventTarget {
  static isTypeSupported(type) { return type === 'audio/webm;codecs=opus'; }
  constructor(stream, options) { super(); this.stream = stream; this.options = options; this.state = 'inactive'; recorders.push(this); }
  start(slice) { this.slice = slice; this.state = 'recording'; }
  emit(blob) { this.dispatchEvent(new MessageEvent('dataavailable', { data: blob })); }
  stop() { if (this.state === 'inactive') return; this.state = 'inactive'; this.emit(new Blob(['tail'])); this.dispatchEvent(new Event('stop')); }
}
class FakeStream {
  constructor(callbacks) { this.callbacks = callbacks; this.sent = []; streams.push(this); }
  async connect(config) { this.config = config; }
  sendAudio(blob) { this.sent.push(blob); }
  async finish() { this.sent.push('EOF'); }
  cancel() { this.cancelled = true; }
}
function media() {
  const track = { stop: vi.fn() };
  return { track, devices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) } };
}
function setup(options = {}) {
  const { track, devices } = media();
  const onAudio = vi.fn();
  const onStage = vi.fn();
  const onFailure = vi.fn();
  const onTranscript = vi.fn();
  const requestSession = vi.fn(async () => ({ api_key: 'temporary', expires_at: new Date(Date.now() + 60000).toISOString(), session_id: 'test-session', max_session_seconds: 60 }));
  const session = new RecordingSession({ onAudio, onStage, onFailure, onTranscript, requestSession, mediaDevices: devices, MediaRecorderClass: FakeRecorder, StreamClass: FakeStream, ...options });
  return { session, onAudio, onStage, onFailure, onTranscript, requestSession, track, devices };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); recorders.length = 0; streams.length = 0; });

const readBlob = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsText(blob);
});

describe('RecordingSession', () => {
  it('records locally with no session request and returns complete audio', async () => {
    const { session, requestSession, onAudio, onStage, track } = setup();
    await session.start();
    expect(requestSession).not.toHaveBeenCalled();
    expect(recorders[0].slice).toBe(250);
    expect(recorders[0].options).toEqual({ mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 });
    recorders[0].emit(new Blob(['first']));
    await session.stop();
    expect(await readBlob(onAudio.mock.lastCall[0].blob)).toBe('firsttail');
    expect(onAudio.mock.lastCall[0].complete).toBe(true);
    expect(onStage.mock.lastCall[0].stage).toBe('stopped');
    expect(track.stop).toHaveBeenCalled();
  });

  it('streams every chunk including final recorder chunk before EOF', async () => {
    const { session, requestSession, onAudio } = setup();
    await session.start({ transcribe: true, maxSessionSeconds: 50 });
    expect(requestSession).toHaveBeenCalledOnce();
    expect(streams[0].config.apiKey).toBe('temporary');
    recorders[0].emit(new Blob(['body']));
    await session.stop();
    expect(streams[0].sent.map((part) => typeof part === 'string' ? part : part.size)).toEqual([4, 4, 'EOF']);
    expect(onAudio.mock.lastCall[0].complete).toBe(true);
  });

  it('stops a microphone granted after cancellation', async () => {
    let grant;
    const { session, track, devices } = setup();
    devices.getUserMedia.mockImplementation(() => new Promise((resolve) => { grant = resolve; }));
    const starting = session.start();
    await Promise.resolve();
    session.cancel();
    await expect(starting).rejects.toThrow(/canceled/i);
    grant({ getTracks: () => [track] });
    await vi.waitFor(() => expect(track.stop).toHaveBeenCalledOnce());
  });

  it('times out microphone permission and stops a late grant', async () => {
    vi.useFakeTimers();
    let grant;
    const { session, track, devices, onFailure } = setup();
    devices.getUserMedia.mockImplementation(() => new Promise((resolve) => { grant = resolve; }));
    const starting = session.start();
    const assertion = expect(starting).rejects.toThrow(/microphone timed out/i);
    await vi.advanceTimersByTimeAsync(15000);
    await assertion;
    grant({ getTracks: () => [track] });
    await vi.advanceTimersByTimeAsync(1);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(onFailure).toHaveBeenCalledOnce();
  });

  it('aborts an in-flight authorization and ignores its late response', async () => {
    let respond;
    const { session, requestSession, track, onAudio } = setup();
    requestSession.mockImplementation(() => new Promise((resolve) => { respond = resolve; }));
    const starting = session.start({ transcribe: true });
    await vi.waitFor(() => expect(requestSession).toHaveBeenCalledOnce());
    session.cancel();
    await expect(starting).rejects.toThrow(/canceled/i);
    respond({ api_key: 'late', expires_at: new Date(Date.now() + 60000).toISOString(), session_id: 'late', max_session_seconds: 60 });
    await Promise.resolve();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(streams).toHaveLength(0);
    expect(onAudio).not.toHaveBeenCalled();
  });

  it('keeps local audio and halts capture after a provider failure', async () => {
    const { session, onAudio, onFailure, track } = setup();
    await session.start({ transcribe: true });
    recorders[0].emit(new Blob(['private']));
    streams[0].callbacks.onFailure(new Error('provider leaked private words'));
    await vi.waitFor(() => expect(onAudio).toHaveBeenCalledOnce());
    expect(await readBlob(onAudio.mock.lastCall[0].blob)).toContain('private');
    expect(onAudio.mock.lastCall[0].complete).toBe(false);
    expect(onFailure.mock.lastCall[0].message).not.toContain('private words');
    expect(track.stop).toHaveBeenCalled();
  });

  it('stops at byte cap and avoids storing the over-limit chunk', async () => {
    const { session, onAudio } = setup();
    await session.start();
    recorders[0].emit(new Blob([new Uint8Array(2097152)]));
    recorders[0].emit(new Blob(['extra']));
    await vi.waitFor(() => expect(onAudio).toHaveBeenCalledOnce());
    expect(onAudio.mock.lastCall[0].blob.size).toBe(2097152);
    expect(onAudio.mock.lastCall[0].complete).toBe(false);
  });

  it('is idempotent on stop and isolates old callbacks from a new session', async () => {
    const { session, onAudio, onTranscript } = setup();
    await session.start({ transcribe: true });
    const old = streams[0];
    const first = session.stop();
    expect(session.stop()).toBe(first);
    await first;
    await session.start({ transcribe: true });
    old.callbacks.onTranscript({ finalText: 'stale' });
    expect(onTranscript).not.toHaveBeenCalled();
    session.cancel();
    expect(onAudio).toHaveBeenCalledTimes(1);
  });

  it('cancels connection setup and discards a late connection result', async () => {
    let connect;
    class PendingStream extends FakeStream {
      connect(config) { this.config = config; return new Promise((resolve) => { connect = resolve; }); }
    }
    const { session, onStage, onAudio } = setup({ StreamClass: PendingStream });
    const starting = session.start({ transcribe: true });
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    session.cancel();
    await expect(starting).rejects.toThrow(/canceled/i);
    connect();
    await Promise.resolve();
    expect(recorders).toHaveLength(0);
    expect(streams[0].cancelled).toBe(true);
    expect(onStage.mock.lastCall[0].stage).toBe('cancelled');
    expect(onAudio).not.toHaveBeenCalled();
  });

  it('cancels finalization and preserves captured audio without late stage changes', async () => {
    let finish;
    class PendingFinishStream extends FakeStream {
      finish() { this.sent.push('EOF'); return new Promise((resolve) => { finish = resolve; }); }
    }
    const { session, onStage, onAudio } = setup({ StreamClass: PendingFinishStream });
    await session.start({ transcribe: true });
    recorders[0].emit(new Blob(['body']));
    const stopping = session.stop();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    session.cancel();
    await stopping;
    finish();
    expect(onAudio.mock.lastCall[0].blob.size).toBeGreaterThan(0);
    expect(onStage.mock.lastCall[0].stage).toBe('cancelled');
  });

  it('requests a bounded same-origin ephemeral session with explicit consent', async () => {
    const payload = { api_key: 'temporary', expires_at: new Date(Date.now() + 60000).toISOString(), session_id: 'id', max_session_seconds: 15 };
    const fetcher = vi.fn(async () => ({ ok: true, status: 201, text: async () => JSON.stringify(payload) }));
    vi.stubGlobal('fetch', fetcher);
    const { session } = setup({ requestSession: undefined });
    await session.start({ transcribe: true });
    expect(fetcher).toHaveBeenCalledWith('/api/cloud/soniox/session', expect.objectContaining({
      method: 'POST', credentials: 'same-origin', headers: { 'X-LCT-Soniox-Consent': 'transcribe-v1' },
    }));
    expect(fetcher.mock.lastCall[1]).not.toHaveProperty('body');
    session.cancel();
  });

  it('cuts live capture five seconds before the requested duration', async () => {
    vi.useFakeTimers();
    const { session, onAudio, track } = setup();
    await session.start({ transcribe: true, maxSessionSeconds: 6 });
    recorders[0].emit(new Blob(['body']));
    await vi.advanceTimersByTimeAsync(1000);
    expect(track.stop).toHaveBeenCalled();
    expect(onAudio).toHaveBeenCalledOnce();
  });

  it('bounds authorization to ten seconds and stops the microphone', async () => {
    vi.useFakeTimers();
    const { session, requestSession, track, onFailure } = setup();
    requestSession.mockImplementation(() => new Promise(() => {}));
    const starting = session.start({ transcribe: true });
    const assertion = expect(starting).rejects.toThrow(/authorization timed out/i);
    await vi.advanceTimersByTimeAsync(10000);
    await assertion;
    expect(track.stop).toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledOnce();
  });

  it('marks audio incomplete when recorder stop never acknowledges', async () => {
    vi.useFakeTimers();
    class SilentRecorder extends FakeRecorder {
      stop() { this.state = 'inactive'; }
    }
    const { session, onAudio, track } = setup({ MediaRecorderClass: SilentRecorder });
    await session.start();
    recorders[0].emit(new Blob(['body']));
    const stopping = session.stop();
    await vi.advanceTimersByTimeAsync(3000);
    await stopping;
    expect(onAudio.mock.lastCall[0].complete).toBe(false);
    expect(track.stop).toHaveBeenCalled();
  });
});

it('emits ordered archival chunks during capture, including the final stop chunk, without another provider request', async () => {
  const chunks = [];
  const f = setup({ onAudioChunk: c => chunks.push(c) }); await f.session.start();
  recorders[0].emit(new Blob([])); recorders[0].emit(new Blob(['first'])); recorders[0].emit(new Blob([])); recorders[0].emit(new Blob(['second']));
  expect(chunks.map(c => c.index)).toEqual([0, 1]); expect(f.onAudio).not.toHaveBeenCalled();
  await f.session.stop(); expect(chunks.map(c => c.index)).toEqual([0, 1, 2]);
  expect(await readBlob(new Blob(chunks.map(c => c.blob)))).toBe('firstsecondtail');
  expect(chunks.every(c => c.mimeType === 'audio/webm;codecs=opus')).toBe(true); expect(f.requestSession).not.toHaveBeenCalled();
});

// Test intent (review round 8, LIVE-COPY): the live recording page showed "Recording authorization failed."
// for every refused session, because the session discarded the reason. The session client's sentences are
// fixed copy it chose itself, so they pass through unchanged; a rejection that is not the client's own
// sentence (a network failure, an injected error with arbitrary text) keeps the general sentence.
describe('a refused transcription session on the live page', () => {
  const refusal = (status, body) => vi.fn(async () => ({ ok: false, status, text: async () => JSON.stringify(body) }));
  async function refused(fetcher) {
    vi.stubGlobal('fetch', fetcher);
    // The real session client: no requestSession is injected.
    const f = setup({ requestSession: undefined });
    const error = await f.session.start({ transcribe: true }).catch(value => value);
    return { ...f, error };
  }

  it.each([
    ['the shared budget is used up', 429, { code: 'budget_limit', error: 'server text' }, /shared budget for this Site has been reached\. No audio was sent for this attempt\./],
    ['the shared budget is paused', 503, { code: 'budget_invalid', error: 'server text' }, /shared transcription is paused/],
    ['other shared requests hold part of the budget', 429, { code: 'budget_busy', error: 'server text' }, /other shared requests in progress are holding part of the shared budget/],
    ['sign-in is required', 401, { code: 'sign_in', error: 'server text' }, /^Recording requires sign-in for this transcription test\.$/],
  ])('says why when %s', async (_name, status, body, sentence) => {
    const { error, onStage, onFailure, track } = await refused(refusal(status, body));
    expect(error.message).toMatch(sentence);
    expect(error.message).not.toMatch(/server text/);
    // The page shows the stage message and the failure message.
    expect(onStage.mock.lastCall[0]).toMatchObject({ stage: 'error', message: error.message });
    expect(onFailure.mock.lastCall[0].message).toBe(error.message);
    expect(track.stop).toHaveBeenCalled();
    expect(recorders).toHaveLength(0);
  });

  it('keeps the general sentence when the request itself fails', async () => {
    const { error, onStage } = await refused(vi.fn(async () => { throw new TypeError('fetch failed: private detail'); }));
    expect(error.message).toBe('Recording authorization failed.');
    expect(onStage.mock.lastCall[0]).toMatchObject({ stage: 'error', message: 'Recording authorization failed.' });
  });

  it('keeps the general sentence for a rejection that is not the session client\'s own sentence', async () => {
    for (const cause of [new Error('Recording provider leaked private words'), { fixedCopy: true, message: 'Recording looks marked but is not an error' }]) {
      const { session, onFailure } = setup({ requestSession: vi.fn(async () => { throw cause; }) });
      await expect(session.start({ transcribe: true })).rejects.toThrow(/^Recording authorization failed\.$/);
      expect(onFailure.mock.lastCall[0].message).toBe('Recording authorization failed.');
    }
  });

  // tests/intent/recording-says-its-limit.md
  describe('its limits', () => {
    const last = onStage => onStage.mock.lastCall[0];
    it.each([[false, 60, 60], [true, 60, 55], [true, 50, 45], [true, 300, 55]])('transcribe %s, %i s: says what is left, stops there, and says that the rest was not recorded', async (transcribe, maxSessionSeconds, seconds) => {
      vi.useFakeTimers();
      const { session, onStage, onAudio } = setup();
      expect(session.remainingMs()).toBeNull();
      await session.start({ transcribe, maxSessionSeconds });
      expect(session.remainingMs()).toBe(seconds * 1000);
      await vi.advanceTimersByTimeAsync((seconds - 10) * 1000);
      expect(session.remainingMs()).toBe(10000);
      await vi.advanceTimersByTimeAsync(9999); expect(last(onStage).stage).toBe('recording');
      await vi.advanceTimersByTimeAsync(1);
      expect(last(onStage)).toMatchObject({ stage: 'stopped', limit: 'time', message: 'Recording stopped at its time limit. Nothing after that was recorded.' });
      expect(onAudio.mock.lastCall[0].complete).toBe(true);
      expect(session.remainingMs()).toBe(0);
    });
    it('a stop by a person is not the limit, and what was left stays readable', async () => {
      vi.useFakeTimers();
      const { session, onStage } = setup();
      await session.start({ maxSessionSeconds: 60 });
      await vi.advanceTimersByTimeAsync(59000);
      const stopping = session.stop();
      await vi.advanceTimersByTimeAsync(120000); await stopping;
      expect(last(onStage)).toMatchObject({ stage: 'stopped', message: 'Recording complete.' });
      expect(last(onStage).limit).toBeUndefined();
      expect(session.remainingMs()).toBe(1000);
    });
    it('the size limit says so', async () => {
      const { session, onStage, onAudio } = setup();
      await session.start();
      recorders[0].emit(new Blob([new Uint8Array(2097152)]));
      recorders[0].emit(new Blob(['extra']));
      await vi.waitFor(() => expect(last(onStage).stage).toBe('stopped'));
      expect(last(onStage)).toMatchObject({ limit: 'size', message: 'Recording stopped at its size limit of 2 MiB. Nothing after that was recorded.' });
      expect(onAudio.mock.lastCall[0].complete).toBe(false);
    });
    it('what is left is the size, when the size would end it first', async () => {
      vi.useFakeTimers();
      const { session } = setup();
      await session.start({ maxSessionSeconds: 900 });
      recorders[0].emit(new Blob([new Uint8Array(1000000)]));
      await vi.advanceTimersByTimeAsync(4000);
      expect(session.remainingMs()).toBe(896000); // too early to know the rate
      await vi.advanceTimersByTimeAsync(96000);
      expect(session.remainingMs()).toBeCloseTo((2097152 - 1000000) / 10, -1);
      recorders[0].emit(new Blob([new Uint8Array(10)]));
      await vi.advanceTimersByTimeAsync(799990);
      expect(session.remainingMs()).toBe(10); // and the time, when that does
    });
    it('trouble with the provider while the limit stop is finished is said beside it', async () => {
      vi.useFakeTimers();
      class Unfinished extends FakeStream { async finish() { throw new Error('private words'); } }
      const { session, onStage } = setup({ StreamClass: Unfinished });
      await session.start({ transcribe: true, maxSessionSeconds: 60 });
      await vi.advanceTimersByTimeAsync(55000);
      expect(last(onStage)).toMatchObject({ stage: 'error', limit: 'time', message: 'Recording stopped at its time limit. Nothing after that was recorded. Live transcription ended before its last words; local audio is available.' });
    });
    it('trouble with the provider before it is not the limit', async () => {
      const { session, onStage } = setup();
      await session.start({ transcribe: true });
      streams[0].callbacks.onFailure(new Error('x'));
      await vi.waitFor(() => expect(last(onStage).stage).toBe('error'));
      expect(last(onStage)).toMatchObject({ message: 'Live transcription ended; local audio is available.' });
      expect(last(onStage).limit).toBeUndefined();
    });
    it('a last piece that is over the size, after a stop by a person, is not the limit', async () => {
      const { session, onStage } = setup();
      await session.start();
      recorders[0].emit(new Blob([new Uint8Array(2097152)]));
      await session.stop(); // the recorder's own last piece is over
      expect(last(onStage)).toMatchObject({ stage: 'stopped', message: 'Recording stopped; partial audio is available.' });
      expect(last(onStage).limit).toBeUndefined();
    });
    it('knows nothing of the time left of a recording before it', async () => {
      vi.useFakeTimers();
      const { session, devices } = setup();
      await session.start({ maxSessionSeconds: 10 }); await session.stop();
      devices.getUserMedia.mockImplementation(() => new Promise(() => {}));
      void session.start().catch(() => {}); await Promise.resolve();
      expect(session.remainingMs()).toBeNull(); session.cancel();
    });
    it('the provider\'s own cut, when our timer is late, is the limit; a connection lost after a sleep is not', async () => {
      for (const [clock, limit] of [[performance, 'time'], [Date, undefined]]) {
        const { session, onStage } = setup();
        await session.start({ transcribe: true, maxSessionSeconds: 60 });
        const now = clock.now(); vi.spyOn(clock, 'now').mockReturnValue(now + 600000);
        streams.at(-1).callbacks.onFailure(new Error('max_duration_reached')); vi.restoreAllMocks();
        await vi.waitFor(() => expect(last(onStage).stage).toBe('error'));
        expect(last(onStage).limit).toBe(limit);
        expect(last(onStage).message).toBe(limit ? 'Recording stopped at its time limit. Nothing after that was recorded. Live transcription ended before its last words; local audio is available.' : 'Live transcription ended; local audio is available.');
      }
    });
    it('a microphone that goes away is said beside the provider\'s trouble', async () => {
      class Unfinished extends FakeStream { async finish() { throw new Error('x'); } }
      const { session, onStage } = setup({ StreamClass: Unfinished });
      await session.start({ transcribe: true, maxSessionSeconds: 60 }); recorders[0].stop();
      await vi.waitFor(() => expect(last(onStage).stage).toBe('error'));
      expect(last(onStage).message).toBe('The microphone stopped, so the recording ended there. Live transcription ended; local audio is available.');
    });
    it('a microphone that goes away ends it there, and is not the limit', async () => {
      vi.useFakeTimers();
      const { session, onStage, onAudio } = setup();
      await session.start({ maxSessionSeconds: 60 });
      recorders[0].stop(); // what the browser does when the track ends
      await vi.advanceTimersByTimeAsync(120000);
      expect(last(onStage)).toMatchObject({ stage: 'stopped', message: 'The microphone stopped, so the recording ended there. What was recorded until then is kept.' });
      expect(last(onStage).limit).toBeUndefined();
      expect(onAudio).toHaveBeenCalledOnce(); expect(onAudio.mock.lastCall[0].complete).toBe(false);
      await session.start({ maxSessionSeconds: 60 }); await session.stop();
      expect(last(onStage).message).toBe('Recording complete.');
    });
    it('a computer that sleeps does not use up the time', async () => {
      const { session } = setup();
      await session.start({ maxSessionSeconds: 60 });
      const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 600000);
      expect(session.remainingMs()).toBeGreaterThan(59000); vi.restoreAllMocks(); await session.stop();
    });
    it('what is left while paused is the time: the size counts anew', async () => {
      vi.useFakeTimers();
      const { session } = setup();
      await session.start({ maxSessionSeconds: 300 });
      recorders[0].emit(new Blob([new Uint8Array(2000000)]));
      await vi.advanceTimersByTimeAsync(125000);
      expect(session.remainingMs()).toBeLessThan(10000);
      await session.stop(); expect(session.remainingMs()).toBe(175000);
    });
    it('supports a simulated 3,600-second personal-key session with scaled audio size limit', async () => {
      vi.useFakeTimers();
      const requestSession = vi.fn(async () => ({
        api_key: 'snx_temp_personal', expires_at: new Date(Date.now() + 60000).toISOString(),
        session_id: 'personal-hour-session', max_session_seconds: 3600,
      }));
      const { session, onStage } = setup({ requestSession });
      await session.start({ transcribe: true, maxSessionSeconds: 3600 });
      // Exceeding the 2 MiB shared cap does not prematurely stop a 1-hour personal session (24 MiB cap).
      recorders[0].emit(new Blob([new Uint8Array(3 * 1024 * 1024)]));
      expect(session.state).toBe('recording');
      expect(session.remainingMs()).toBeGreaterThan(3500_000);
      await vi.advanceTimersByTimeAsync(3595_000);
      expect(last(onStage)).toMatchObject({ stage: 'stopped', limit: 'time' });
    });
    it('a second recording starts without the limit of the first', async () => {
      vi.useFakeTimers();
      const { session, onStage } = setup();
      await session.start({ maxSessionSeconds: 10 }); await vi.advanceTimersByTimeAsync(10000);
      await session.start({ maxSessionSeconds: 10 }); expect(session.remainingMs()).toBe(10000);
      await session.stop();
      expect(last(onStage).message).toBe('Recording complete.');
    });
  });
});
