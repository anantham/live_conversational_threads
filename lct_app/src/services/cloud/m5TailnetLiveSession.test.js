// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { M5TailnetLiveSession } from './m5TailnetLiveSession.js';

class FakeMediaRecorder {
  constructor(_stream, opts = {}) {
    this.mimeType = opts.mimeType || 'audio/webm';
    this.state = 'inactive';
  }
  start() { this.state = 'recording'; }
  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType }) });
    this.onstop?.();
  }
}
FakeMediaRecorder.isTypeSupported = () => true;

describe('M5TailnetLiveSession', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uploads recorded audio slices to M5 Tailnet STT and emits transcript + live telemetry', async () => {
    const trackStop = vi.fn();
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: trackStop }] }) },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ engine: 'fluidaudio-parakeet', status: 'healthy' }))
      .mockResolvedValueOnce(Response.json({
        segments: [{ start: 0.2, end: 1.5, speaker: 'SPEAKER_00', text: 'Hello from M5 live.' }],
      }));
    vi.stubGlobal('fetch', fetchMock);

    const transcripts = [];
    const metrics = [];
    const stages = [];
    const session = new M5TailnetLiveSession({
      sliceMs: 60_000,
      onStage: s => stages.push(s.stage),
      onTranscript: t => transcripts.push(t),
      onMetrics: m => metrics.push(m),
      onAudio: vi.fn(),
      onFailure: vi.fn(),
    });

    await session.start();
    await session.stop();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(transcripts.at(-1)?.finalText).toBe('Hello from M5 live.');
    expect(metrics.at(-1)).toMatchObject({
      provider: 'm5_tailnet',
      chunksCompleted: 1,
      costUsd: 0,
    });
    expect(typeof metrics.at(-1)?.ttftMs).toBe('number');
    expect(typeof metrics.at(-1)?.lastLatencyMs).toBe('number');
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(stages).toContain('stopped');
  });

  it('fails fast on /health without opening the microphone when M5 is unreachable', async () => {
    const getUserMedia = vi.fn();
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')));
    const onFailure = vi.fn();
    const session = new M5TailnetLiveSession({ onFailure });
    await expect(session.start()).rejects.toThrow(/CORS|Tailscale|reach/i);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('releases the microphone on pause and reopens it on resume', async () => {
    const trackStop = vi.fn();
    const stream = { getTracks: () => [{ stop: trackStop }] };
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(Response.json({ status: 'healthy', segments: [] }))));
    const opened = [];
    const session = new M5TailnetLiveSession({ sliceMs: 60_000, onMicStream: value => opened.push(value) });
    await session.start();
    expect(opened).toEqual([stream]);
    await session.pause();
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(opened).toEqual([stream, null]);
    await session.resume();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(opened).toEqual([stream, null, stream]);
    await session.stop();
    expect(opened).toEqual([stream, null, stream, null]);
  });

  it('reports the open microphone for a level display, and reports it closed on stop and on cancel', async () => {
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    const stream = { getTracks: () => [{ stop: vi.fn() }] };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue(stream) } });
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(Response.json({ status: 'healthy', segments: [] }))));
    const opened = [];
    const session = new M5TailnetLiveSession({ sliceMs: 60_000, onMicStream: value => opened.push(value) });
    await session.start();
    expect(opened).toEqual([stream]);
    await session.stop();
    expect(opened).toEqual([stream, null]);

    const cancelled = [];
    const second = new M5TailnetLiveSession({ sliceMs: 60_000, onMicStream: value => cancelled.push(value) });
    await second.start();
    second.cancel();
    expect(cancelled).toEqual([stream, null]);
  });

  // Test intent: repeat a provider speaker ID across slices, then reset the provider tracker.
  // Verify the recording ID survives pause/resume and the reused speaker ID stays distinct.
  it('keeps speaker labels across slices and isolates labels after the server tracker resets', async () => {
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) },
    });
    const tracked = (epoch, text, start) => Response.json({
      _session_tracked: true,
      _session_tracking_epoch: epoch,
      segments: [{ start, end: start + 1, speaker: '1', text }],
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ engine: 'fluidaudio-parakeet', status: 'healthy' }))
      .mockResolvedValueOnce(tracked('original', 'First slice.', 0.1))
      .mockResolvedValueOnce(tracked('original', 'Same tracker.', 0.2))
      .mockResolvedValueOnce(tracked('reset', 'Different tracker.', 0.3));
    vi.stubGlobal('fetch', fetchMock);
    const transcripts = [];
    const session = new M5TailnetLiveSession({
      sliceMs: 60_000,
      onTranscript: t => transcripts.push(t),
    });
    await session.start();
    await session.pause();
    await session.resume();
    await session.pause();
    await session.resume();
    await session.stop();

    const sessionIds = fetchMock.mock.calls.slice(1).map(([, options]) => options.body.get('session_id'));
    expect(sessionIds[0]).toMatch(/^[0-9a-f-]{36}$/i);
    expect(sessionIds).toEqual([sessionIds[0], sessionIds[0], sessionIds[0]]);
    expect(transcripts.at(-1)?.finalTokens.map(token => token.speaker)).toEqual(['1', '1', 'tracker-1:1']);
  });
});

// Review fixes, 2026-11-27 (two Claude Opus reviews of 1f900d2e). Synthetic audio and a fake recorder only.
describe('M5TailnetLiveSession: endings, races and failures', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  const healthy = () => Response.json({ engine: 'fluidaudio-parakeet', status: 'healthy' });
  const track = () => ({ stop: vi.fn(), addEventListener: vi.fn() });
  const streamOf = t => ({ getTracks: () => [t], getAudioTracks: () => [t] });
  function setup({ fetchImpl, getUserMedia, url, diarize, sliceMs = 60_000, sliceTimeoutMs = 1000 } = {}) {
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    const tracks = [];
    const gum = getUserMedia || vi.fn(async () => { const t = track(); tracks.push(t); return streamOf(t); });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: gum } });
    const fetchMock = vi.fn(fetchImpl || (async u => String(u).endsWith('/health') ? healthy() : Response.json({ segments: [] })));
    vi.stubGlobal('fetch', fetchMock);
    const events = { stages: [], chunks: [], failures: [], transcripts: [], audio: [], metrics: [] };
    const session = new M5TailnetLiveSession({ url, diarize, sliceMs, sliceTimeoutMs, onMetrics: m => events.metrics.push(m),
      onStage: s => events.stages.push(s.stage), onAudioChunk: c => events.chunks.push(c), onFailure: f => events.failures.push(f.message),
      onTranscript: t => events.transcripts.push(t), onAudio: a => events.audio.push(a) });
    return { session, events, fetchMock, gum, tracks };
  }

  it('ends with an error stage when the server cannot be reached, so the page is not left recording', async () => {
    const { session, events, gum } = setup({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
    await expect(session.start()).rejects.toMatchObject({ canTryNext: true, reason: 'health' });
    expect(events.stages).toEqual(['connecting', 'error']);
    expect(gum).not.toHaveBeenCalled();
    await session.stop(); session.cancel();
    expect(events.stages).toEqual(['connecting', 'error']);
  });

  it('ends with an error stage when the microphone is refused, and does not offer the next provider', async () => {
    const { session, events } = setup({ getUserMedia: vi.fn(async () => { throw new Error('Permission denied'); }) });
    const failure = await session.start().catch(error => error);
    expect(failure).toMatchObject({ reason: 'microphone' });
    expect(failure.canTryNext).toBeUndefined();
    expect(events.stages).toEqual(['connecting', 'microphone', 'error']);
  });

  it('never opens the microphone after Stop during the health check', async () => {
    let release;
    const { session, events, gum } = setup({ fetchImpl: () => new Promise(resolve => { release = () => resolve(healthy()); }) });
    const starting = session.start();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await session.stop(); release(); await starting;
    expect(gum).not.toHaveBeenCalled();
    expect(events.stages).toEqual(['connecting', 'cancelled']);
  });

  it('closes a microphone granted after Stop, and never claims to be recording', async () => {
    let grant;
    const { session, events } = setup({ getUserMedia: vi.fn(() => new Promise(resolve => { grant = resolve; })) });
    const starting = session.start();
    await vi.waitFor(() => expect(grant).toBeTypeOf('function'));
    await session.stop();
    const late = track(); grant(streamOf(late)); await starting;
    expect(late.stop).toHaveBeenCalled();
    expect(events.stages).not.toContain('recording');
  });

  it('opens one microphone when Resume is pressed twice', async () => {
    const { session, gum, tracks } = setup();
    await session.start(); await session.pause();
    await Promise.all([session.resume(), session.resume()]);
    expect(gum).toHaveBeenCalledTimes(2);
    await session.stop();
    expect(tracks.every(t => t.stop.mock.calls.length > 0)).toBe(true);
  });

  it('hands each chunk over with its slice number and index, as the browser store requires', async () => {
    const { session, events } = setup();
    await session.start(); await session.stop();
    expect(events.chunks[0]).toMatchObject({ segment: 1, index: 0, mimeType: expect.any(String) });
    expect(events.chunks[0].blob).toBeInstanceOf(Blob);
  });

  it('gives up on a stalled slice, keeps going, and retries it at Stop', async () => {
    let transcriptionCalls = 0;
    const { session, events } = setup({ sliceTimeoutMs: 30, fetchImpl: (u, init) => {
      if (String(u).endsWith('/health')) return Promise.resolve(healthy());
      transcriptionCalls += 1;
      if (transcriptionCalls === 1) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
      return Promise.resolve(Response.json({ segments: [{ start: 0, end: 1, speaker: 'SPEAKER_00', text: 'Recovered.' }] }));
    } });
    await session.start(); await session.stop();
    expect(events.failures[0]).toMatch(/did not answer within/);
    expect(events.transcripts.at(-1).finalText).toBe('Recovered.');
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 });
    expect(events.stages.at(-1)).toBe('stopped');
  });

  it('reports a part that still fails at Stop as a gap in the transcript', async () => {
    const { session, events } = setup({ fetchImpl: async u => String(u).endsWith('/health') ? healthy() : new Response('busy', { status: 503 }) });
    await session.start(); await session.stop();
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 1 });
    expect(events.failures.at(-1)).toMatch(/could not be transcribed/);
  });

  // Test intent (speech without text): the speech server can answer 200 with no text for a slice in
  // which its diarizer heard people talking. That used to vanish from the transcript without a trace.
  // - Such a slice is retried at Stop, without interrupting the recording, and its words are kept if
  //   the retry returns them.
  // - If the retry is empty too, the recording reports a gap, as it does for a failed upload.
  // - A slice with no speech, or only a blip of it, is neither retried nor reported.
  // - Every upload tells the server it is a live slice.
  const spoken = (...intervals) => intervals.map(([start, end]) => ({ speaker: '1', start, end }));
  const transcriptionCalls = fetchMock => fetchMock.mock.calls.filter(([u]) => !String(u).endsWith('/health'));

  it('retries a slice that held speech but came back without text, and keeps the words the retry returns', async () => {
    let calls = 0;
    const { session, events, fetchMock } = setup({ fetchImpl: async u => {
      if (String(u).endsWith('/health')) return healthy();
      calls += 1;
      return calls === 1
        ? Response.json({ text: '', segments: [], diarization: spoken([0.4, 3.1]) })
        : Response.json({ segments: [{ start: 0.4, end: 3.1, speaker: '1', text: 'Heard on the second try.' }] });
    } });
    await session.start(); await session.stop();
    expect(transcriptionCalls(fetchMock)).toHaveLength(2);
    expect(events.transcripts.at(-1).finalText).toBe('Heard on the second try.');
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 });
    expect(events.failures).toEqual([]);
    // One slice was recorded, so one is reported complete, however many requests it took.
    expect(events.metrics.map(m => m.chunksCompleted)).toEqual([1]);
  });

  it('reports a gap when a slice that held speech is still without text after the retry', async () => {
    const { session, events, fetchMock } = setup({ fetchImpl: async u => String(u).endsWith('/health')
      ? healthy()
      // Two overlapping speakers: 2.5 s of speech in all, not 4.5 s.
      : Response.json({ text: '', segments: [], diarization: spoken([0.5, 2.5], [1.0, 3.0]) }) });
    await session.start(); await session.stop();
    expect(transcriptionCalls(fetchMock)).toHaveLength(2);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 1 });
    expect(events.failures).toHaveLength(1);
    expect(events.failures[0]).toMatch(/could not be transcribed/);
    expect(events.stages.at(-1)).toBe('stopped');
  });

  it('still reports the gap when the retry comes back empty and without the diarization that showed speech', async () => {
    let calls = 0;
    const { session, events, fetchMock } = setup({ fetchImpl: async u => {
      if (String(u).endsWith('/health')) return healthy();
      calls += 1;
      return Response.json({ text: '', segments: [], diarization: calls === 1 ? spoken([0.4, 3.1]) : null });
    } });
    await session.start(); await session.stop();
    expect(transcriptionCalls(fetchMock)).toHaveLength(2);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 1 });
    expect(events.failures).toHaveLength(1);
    expect(events.failures[0]).toMatch(/could not be transcribed/);
  });

  it('does not call an upload that failed and then came back quiet a gap', async () => {
    let calls = 0;
    const { session, events } = setup({ fetchImpl: async u => {
      if (String(u).endsWith('/health')) return healthy();
      calls += 1;
      return calls === 1 ? new Response('busy', { status: 503 }) : Response.json({ text: '', segments: [], diarization: null });
    } });
    await session.start(); await session.stop();
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 });
  });

  it.each([
    ['no diarization at all', undefined],
    ['an empty diarization', []],
    ['a short blip of speech', spoken([1.0, 1.6])],
    ['overlapping blips that add up to less than two seconds', spoken([1.0, 2.2], [1.1, 2.3])],
    ['intervals without usable times', [{ speaker: '1', start: null, end: 4 }, { speaker: '1', start: 3, end: 1 }]],
  ])('does not retry or report an empty slice with %s', async (_label, diarization) => {
    const { session, events, fetchMock } = setup({ fetchImpl: async u => String(u).endsWith('/health')
      ? healthy()
      : Response.json({ text: '', segments: [], diarization }) });
    await session.start(); await session.stop();
    expect(transcriptionCalls(fetchMock)).toHaveLength(1);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 });
    expect(events.failures).toEqual([]);
  });

  it('marks every upload as a live slice, with or without speaker labels', async () => {
    for (const diarize of [true, false]) {
      // The first reply is empty with speech in it, so the slice goes out twice: once live, once at Stop.
      const { session, fetchMock } = setup({ diarize, fetchImpl: async u => String(u).endsWith('/health')
        ? healthy()
        : Response.json({ text: '', segments: [], diarization: diarize ? spoken([0, 3]) : null }) });
      await session.start(); await session.stop();
      const uploads = transcriptionCalls(fetchMock);
      expect(uploads).toHaveLength(diarize ? 2 : 1);
      for (const [, init] of uploads) {
        expect(init.body.get('live_slice')).toBe('true');
        expect(init.body.get('diarize')).toBe(diarize ? 'true' : null);
      }
    }
  });

  it('refuses an address that is not allowed instead of using the default host', async () => {
    const { session, fetchMock } = setup({ url: 'http://node.tailnet.ts.net:5443/v1/audio/transcriptions' });
    await expect(session.start()).rejects.toMatchObject({ reason: 'health' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('places each slice at its position in the recording and keeps speaker labels to their slice', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    let call = 0;
    const replies = [
      { segments: [{ start: 0.5, end: 1, speaker: 'SPEAKER_00', text: 'First.' }] },
      { segments: [{ start: 0.2, end: 0.8, speaker: 'SPEAKER_00', text: 'Second.' }] },
    ];
    const { session, events } = setup({ sliceMs: 6000, fetchImpl: async u => String(u).endsWith('/health') ? healthy() : Response.json(replies[call++]) });
    await session.start();
    await vi.advanceTimersByTimeAsync(6000);
    await session.stop();
    expect(events.transcripts.at(-1).finalTokens.map(({ text, speaker, startMs }) => ({ text, speaker, startMs }))).toEqual([
      { text: 'First.', speaker: 'segment-1:SPEAKER_00', startMs: 500 },
      { text: '\nSecond.', speaker: 'segment-2:SPEAKER_00', startMs: 6200 },
    ]);
  });

  it('leaves a finished recording finished when cancel arrives afterwards', async () => {
    const { session, events } = setup();
    await session.start(); await session.stop(); session.cancel();
    expect(events.stages.at(-1)).toBe('stopped');
  });

  it('ignores a recorder that stops only after the recording has finished, and starts no second recorder', async () => {
    vi.useFakeTimers({ now: 2_000_000 });
    const started = [];
    class LateRecorder {
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; started.push(this); }
      start() { this.state = 'recording'; }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        // The data arrives at once; the stop event only seven seconds later.
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1])], { type: 'audio/webm' }) });
        setTimeout(() => this.onstop?.(), 7000);
      }
    }
    LateRecorder.isTypeSupported = () => true;
    const { session, events } = setup();
    vi.stubGlobal('MediaRecorder', LateRecorder);
    await session.start();
    const stopping = session.stop();
    await vi.advanceTimersByTimeAsync(5100);
    await stopping;
    expect(events.stages.at(-1)).toBe('stopped');
    await vi.advanceTimersByTimeAsync(3000);
    expect(events.audio.filter(audio => audio.complete === false)).toEqual([]);
    expect(started).toHaveLength(1);
  });

  it('does not let a slow stop from before a pause start a second recorder after Resume', async () => {
    vi.useFakeTimers({ now: 3_000_000 });
    const started = [];
    class LateRecorder {
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; started.push(this); }
      start() { this.state = 'recording'; }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1])], { type: 'audio/webm' }) });
        setTimeout(() => this.onstop?.(), 7000);
      }
    }
    LateRecorder.isTypeSupported = () => true;
    const { session } = setup();
    vi.stubGlobal('MediaRecorder', LateRecorder);
    await session.start();
    const pausing = session.pause();
    await vi.advanceTimersByTimeAsync(5100);
    await pausing;
    await session.resume();
    expect(started).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(3000); // the first recorder's stop event arrives now
    expect(started).toHaveLength(2);
    session.cancel();
  });

  it('marks a slice failure as recoverable, since the slice is retried at Stop', async () => {
    const failures = [];
    const { session } = setup({ fetchImpl: async u => String(u).endsWith('/health') ? healthy() : new Response('busy', { status: 503 }) });
    session.onFailure = failure => failures.push(failure);
    await session.start(); await session.stop();
    expect(failures[0].recoverable).toBe(true);
    expect(failures.at(-1).recoverable).toBeUndefined(); // the gap report at the end is not recoverable
  });
});
