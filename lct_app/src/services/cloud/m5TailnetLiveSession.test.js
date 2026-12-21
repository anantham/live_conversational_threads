// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { M5_FINALIZE_MS, M5TailnetLiveSession } from './m5TailnetLiveSession.js';
import { UNATTRIBUTED_SPEAKER } from '../speakerDisplay.js';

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

  it('hands over each slice with its place in the recording, pauses not counted', async () => {
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) } });
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(Response.json({ status: 'healthy', segments: [] }))));
    const now = vi.spyOn(Date, 'now');
    const audio = [];
    const session = new M5TailnetLiveSession({ sliceMs: 60_000, onAudio: value => audio.push(value) });
    now.mockReturnValue(1_000_000); await session.start();
    now.mockReturnValue(1_004_000); await session.pause();
    now.mockReturnValue(1_090_000); await session.resume();
    now.mockReturnValue(1_093_500); await session.pause();
    now.mockReturnValue(1_200_000); await session.resume();
    now.mockReturnValue(1_201_000); await session.stop();
    expect(audio.at(-1).segments.map(({ number, offsetMs }) => [number, offsetMs])).toEqual([[1, 0], [2, 4000], [3, 7500]]);
    now.mockRestore();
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

  // Stop has a deadline (M5_FINALIZE_MS), so what a slice of speech without text does there has to be settled too:
  // - cut off by the deadline, it is one gap, not zero (dropped) and not two (counted again by its retry);
  // - it never takes the time of an upload that failed, whose audio the server has not answered at all.
  it('counts a slice of speech without text once when its retry is cut off by the Stop deadline', async () => {
    vi.useFakeTimers({ now: 8_000_000 });
    let calls = 0;
    const { session, events } = setup({ sliceTimeoutMs: 60_000, fetchImpl: u => {
      if (String(u).endsWith('/health')) return Promise.resolve(healthy());
      calls += 1;
      return calls === 1 ? Promise.resolve(Response.json({ text: '', segments: [], diarization: spoken([0.4, 3.1]) })) : new Promise(() => {});
    } });
    await session.start();
    void session.stop();
    await vi.advanceTimersByTimeAsync(M5_FINALIZE_MS + 1);
    expect(calls).toBe(2);
    expect(events.stages.at(-1)).toBe('stopped');
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 1 });
    expect(events.failures).toEqual([expect.stringMatching(/^One part of this recording could not be transcribed/)]);
    expect(events.metrics).toEqual([]); // never finished, so never counted as completed
  });

  it('retries failed uploads at Stop before slices of speech that came back without text', async () => {
    vi.useFakeTimers({ now: 9_000_000 });
    const sent = [];
    const { session, events } = setup({ sliceMs: 6000, fetchImpl: async (u, init) => {
      if (String(u).endsWith('/health')) return healthy();
      const name = init.body.get('file').name;
      const again = sent.includes(name);
      sent.push(name);
      if (again) return Response.json({ segments: [{ start: 0, end: 1, speaker: '1', text: 'Said.' }] });
      if (name.startsWith('slice-1.')) return Response.json({ text: '', segments: [], diarization: spoken([0.4, 3.1]) });
      if (name.startsWith('slice-2.')) return new Response('busy', { status: 503 });
      return Response.json({ segments: [{ start: 0, end: 1, speaker: '1', text: 'Third.' }] });
    } });
    await session.start();
    await vi.advanceTimersByTimeAsync(12_000);
    await session.stop();
    expect(sent.map(name => name.split('.')[0])).toEqual(['slice-1', 'slice-2', 'slice-3', 'slice-2', 'slice-1']);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 });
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

  // Test intent (slivers): Stop or Pause just after a 6 s cut leaves a slice of a fraction of a second.
  // FluidAudio refuses audio under 300 ms with HTTP 500, which was retried and reported as lost speech.
  // The server answers 200 for such a slice when its live-text engine is up (and may return a word from it),
  // so the refusal is met on an older server, or while that engine is down.
  // - A sliver is still uploaded, and words that come back for it are kept.
  // - Refused as too short, it is an answered slice without words: no retry, no message, no gap; audio kept.
  // - Stopped within about 50 ms, Chromium writes a file header and no sound, which the server refuses with 415
  //   whatever its engines. That counts the same way, for a slice of under a tenth of a second only.
  // - Only those refusals, and only for a slice that really was short: any other error on a sliver, and the
  //   same refusals for a slice of normal length (its audio did not survive), stay a retry and a gap.
  // - "Short" is the time recorded, up to the stop request, not up to the recorder's stop event, which a busy
  //   page delivers late. (Measured in Chromium: audio length = that time, less 0 to 60 ms.)
  const tooShort = () => Response.json(
    { error: 'transcription failed: Invalid audio data provided. Must be at least 300ms of 16kHz audio.' }, { status: 500 });
  const noAudio = () => Response.json({ error: 'the upload is not audio this server can decode' }, { status: 415 });
  const said = text => Response.json({ segments: [{ start: 0, end: 0.1, speaker: '1', text }] });
  const partsSent = fetchMock => transcriptionCalls(fetchMock).map(([, init]) => init.body.get('file').name.split('.')[0]);
  /** Answers each upload by slice and attempt: `answers` maps 'slice-N' to its replies, in order (the last repeats). */
  const answering = answers => {
    const tries = {};
    return async (u, init) => {
      if (String(u).endsWith('/health')) return healthy();
      const part = init.body.get('file').name.split('.')[0];
      const at = tries[part] ?? 0;
      tries[part] = at + 1;
      const replies = answers[part] ?? [() => said('Said.')];
      return replies[Math.min(at, replies.length - 1)]();
    };
  };

  it('does not retry or report a sliver at Stop that the server refuses as too short, and keeps its audio', async () => {
    vi.useFakeTimers({ now: 10_000_000 });
    const { session, events, fetchMock } = setup({ sliceMs: 6000, fetchImpl: answering({ 'slice-2': [tooShort] }) });
    await session.start();
    await vi.advanceTimersByTimeAsync(6000 + 140);
    await session.stop();
    expect(partsSent(fetchMock)).toEqual(['slice-1', 'slice-2']);
    expect(events.failures).toEqual([]);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 });
    expect(events.audio.at(-1).segments.map(segment => segment.number)).toEqual([1, 2]);
    expect(events.transcripts.at(-1).finalText).toBe('Said.');
    expect(events.metrics.map(m => m.chunksCompleted)).toEqual([1, 2]);
    expect(events.stages.at(-1)).toBe('stopped');
  });

  it('treats a sliver before Pause the same way, and records on after Resume', async () => {
    vi.useFakeTimers({ now: 11_000_000 });
    const { session, events, fetchMock } = setup({ sliceMs: 6000, fetchImpl: answering({ 'slice-1': [tooShort] }) });
    await session.start();
    await vi.advanceTimersByTimeAsync(140);
    await session.pause();
    await vi.advanceTimersByTimeAsync(0);
    expect(events.failures).toEqual([]);
    await session.resume();
    await vi.advanceTimersByTimeAsync(3000);
    await session.stop();
    expect(partsSent(fetchMock)).toEqual(['slice-1', 'slice-2']);
    expect(events.failures).toEqual([]);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 });
    expect(events.transcripts.at(-1).finalTokens.map(token => token.startMs)).toEqual([140]);
  });

  it('keeps the words the server finds in a sliver', async () => {
    const { session, events, fetchMock } = setup({ fetchImpl: answering({ 'slice-1': [() => said('to')] }) });
    await session.start(); await session.stop();
    expect(partsSent(fetchMock)).toEqual(['slice-1']);
    expect(events.transcripts.at(-1).finalText).toBe('to');
  });

  it('does not report a sliver that failed to upload and whose retry is refused as too short', async () => {
    const busy = () => new Response('busy', { status: 503 });
    const { session, events, fetchMock } = setup({ fetchImpl: answering({ 'slice-1': [busy, tooShort] }) });
    const failures = [];
    session.onFailure = failure => failures.push(failure);
    await session.start(); await session.stop();
    expect(partsSent(fetchMock)).toEqual(['slice-1', 'slice-1']);
    expect(failures.map(failure => failure.recoverable)).toEqual([true]); // marked as one the page may clear
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 });
  });

  it.each([
    ['another error', () => Response.json({ error: 'transcription failed: CoreML timeout' }, { status: 500 })],
    ['an invalid-audio error that says nothing of length', () => Response.json({ error: 'transcription failed: Invalid audio data provided.' }, { status: 500 })],
    ['an error without text', () => Response.json({ error: null }, { status: 500 })],
    ['an error that is not an object', () => Response.json(null, { status: 500 })],
    ['a reply that is not JSON', () => new Response('Must be at least 300ms of 16kHz audio.', { status: 502 })],
    ['a busy server', () => new Response('busy', { status: 503 })],
  ])('still retries and reports a sliver that gets %s', async (_label, answer) => {
    const { session, events, fetchMock } = setup({ fetchImpl: answering({ 'slice-1': [answer] }) });
    await session.start(); await session.stop();
    expect(partsSent(fetchMock)).toEqual(['slice-1', 'slice-1']);
    expect(events.failures[0]).toMatch(/returned HTTP 50[023]/);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 1 });
    expect(events.failures.at(-1)).toMatch(/^One part of this recording could not be transcribed/);
  });

  it.each([
    ['too short', tooShort, 499, 0], ['too short', tooShort, 500, 1], ['too short', tooShort, 6000, 1],
    ['not audio', noAudio, 99, 0], ['not audio', noAudio, 100, 1], ['not audio', noAudio, 499, 1], ['not audio', noAudio, 6000, 1],
  ])('refused as %s (%s), a slice of %i ms counts as %i gaps', async (_label, refusal, length, gaps) => {
    vi.useFakeTimers({ now: 12_000_000 });
    const { session, events, fetchMock } = setup({ sliceMs: 60_000, fetchImpl: answering({ 'slice-1': [refusal] }) });
    await session.start();
    await vi.advanceTimersByTimeAsync(length);
    await session.stop();
    expect(partsSent(fetchMock)).toHaveLength(gaps + 1);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: gaps });
    expect(events.failures).toEqual(gaps ? [
      expect.stringMatching(/returned HTTP (500|415)/),
      expect.stringMatching(/^One part of this recording could not be transcribed/),
    ] : []);
  });

  /** Delivers each recorder's stop event `late` ms after the stop request, as a busy page does. */
  function lateRecorder(late) {
    class LateRecorder extends FakeMediaRecorder {
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        setTimeout(() => {
          this.ondataavailable?.({ data: new Blob([new Uint8Array([1])], { type: 'audio/webm' }) });
          this.onstop?.();
        }, late);
      }
    }
    LateRecorder.isTypeSupported = () => true;
    vi.stubGlobal('MediaRecorder', LateRecorder);
  }

  it('measures a sliver up to the stop request, so a late stop event does not turn it into a gap', async () => {
    vi.useFakeTimers({ now: 13_000_000 });
    const { session, events, fetchMock } = setup({ sliceMs: 6000, fetchImpl: answering({ 'slice-2': [tooShort] }) });
    lateRecorder(900);
    await session.start();
    await vi.advanceTimersByTimeAsync(6000 + 900 + 140);
    const stopping = session.stop();
    await vi.advanceTimersByTimeAsync(900);
    await stopping;
    expect(partsSent(fetchMock)).toEqual(['slice-1', 'slice-2']);
    expect(events.failures).toEqual([]);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 });
    expect(events.metrics.at(-1).audioSeconds).toBe(8); // positions still run to the stop event: 6.9 s + 1.04 s
  });

  it('does not mistake a full slice for a sliver when Stop arrives while its stop event is still on the way', async () => {
    vi.useFakeTimers({ now: 14_000_000 });
    const { session, events, fetchMock } = setup({ sliceMs: 6000, fetchImpl: answering({ 'slice-1': [tooShort] }) });
    lateRecorder(900);
    await session.start();
    await vi.advanceTimersByTimeAsync(6000 + 100); // cut requested, not delivered
    const stopping = session.stop();
    await vi.advanceTimersByTimeAsync(900);
    await stopping;
    expect(partsSent(fetchMock)).toEqual(['slice-1', 'slice-1']);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 1 });
  });

  it('measures each slice on its own when one is still stopping as the next records', async () => {
    vi.useFakeTimers({ now: 15_000_000 });
    const { session, events, fetchMock } = setup({ sliceMs: 60_000, fetchImpl: answering({ 'slice-1': [tooShort], 'slice-2': [tooShort] }) });
    lateRecorder(5200); // longer than Pause waits
    await session.start();
    await vi.advanceTimersByTimeAsync(140);
    const pausing = session.pause();
    await vi.advanceTimersByTimeAsync(5000);
    await pausing;
    await session.resume();
    await vi.advanceTimersByTimeAsync(2000); // slice 1's stop event arrives during slice 2
    const { recordedMs } = [...session.untranscribed][0] ?? { recordedMs: 'answered' };
    expect(recordedMs).toBe('answered');
    expect(partsSent(fetchMock)).toEqual(['slice-1']);
    expect(events.failures).toEqual([]);
    session.cancel();
  });

  it('gives up on a refusal whose body never arrives, and reports the part, sliver or not', async () => {
    const { session, events } = setup({ sliceTimeoutMs: 30, fetchImpl: async (u, init) => String(u).endsWith('/health') ? healthy() : ({
      ok: false, status: 500,
      json: () => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))),
    }) });
    await session.start(); await session.stop();
    expect(events.failures[0]).toMatch(/did not answer within/);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 1 });
    expect(events.stages.at(-1)).toBe('stopped');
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

  // Review fix, 2026-11-29: the recording screen has no Cancel, so Stop must end in bounded time on this path too.
  it('ends Stop within the finalization deadline when the server hangs, keeping the audio and reporting each untranscribed part as a gap', async () => {
    vi.useFakeTimers({ now: 4_000_000 });
    const signals = [];
    let call = 0;
    const { session, events, fetchMock } = setup({ sliceMs: 6000, sliceTimeoutMs: 60_000, fetchImpl: (u, init) => {
      if (String(u).endsWith('/health')) return Promise.resolve(healthy());
      call += 1;
      signals.push(init.signal);
      if (call === 1) return Promise.resolve(Response.json({ segments: [{ start: 0, end: 1, speaker: 'SPEAKER_00', text: 'First.' }] }));
      if (call === 2) return Promise.resolve(new Response('busy', { status: 503 }));
      return new Promise(() => {}); // from slice 3 on the server never answers, and ignores the abort
    } });
    await session.start();
    await vi.advanceTimersByTimeAsync(18_000); // slices 1-3 recorded and sent; slice 4 is recording
    const stopping = session.stop().then(() => 'stopped');
    const outcome = Promise.race([stopping, new Promise(resolve => setTimeout(() => resolve('still finalizing'), M5_FINALIZE_MS + 1))]);
    await vi.advanceTimersByTimeAsync(M5_FINALIZE_MS - 1);
    expect(events.stages.at(-1)).toBe('finalizing'); // nothing ends it before the deadline
    await vi.advanceTimersByTimeAsync(2);
    expect(await outcome).toBe('stopped');
    expect(events.stages.at(-1)).toBe('stopped');
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 3 });
    expect(events.audio.at(-1).segments.map(segment => segment.number)).toEqual([1, 2, 3, 4]);
    expect(events.transcripts.at(-1).finalText).toBe('First.');
    expect(events.failures.at(-1)).toMatch(/^3 parts of this recording could not be transcribed/);
    expect(signals[2].aborted).toBe(true); // the hanging request is cancelled, not left open
    expect(fetchMock).toHaveBeenCalledTimes(4); // health and slices 1-3; slice 4 was never sent
  });

  it('finishes exactly as before when the server answers slowly but within the deadline', async () => {
    vi.useFakeTimers({ now: 5_000_000 });
    const answer = () => Response.json({ segments: [{ start: 0, end: 1, speaker: 'SPEAKER_00', text: 'Said.' }] });
    const { session, events } = setup({ sliceMs: 6000, sliceTimeoutMs: 60_000, fetchImpl: u => String(u).endsWith('/health')
      ? Promise.resolve(healthy()) : new Promise(resolve => setTimeout(() => resolve(answer()), 3000)) });
    await session.start();
    await vi.advanceTimersByTimeAsync(6000);
    const stopping = session.stop();
    await vi.advanceTimersByTimeAsync(6000); // two slices, answered 3 s apart, one after the other
    await stopping;
    expect(events.stages.at(-1)).toBe('stopped');
    expect(events.transcripts.at(-1).finalText).toBe('Said.\nSaid.');
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 });
    expect(events.failures).toEqual([]);
    await vi.advanceTimersByTimeAsync(M5_FINALIZE_MS); // the deadline then passes without effect
    expect(events.stages.filter(stage => stage === 'stopped')).toHaveLength(1);
    expect(events.failures).toEqual([]);
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 });
  });

  // Review fix, 2026-11-29 (seventh review): two properties of the Stop deadline that no test held.
  it('drops a reply that arrives after Stop gave up on it, so a part reported as a gap stays a gap', async () => {
    vi.useFakeTimers({ now: 6_000_000 });
    let release;
    const late = () => Response.json({ segments: [{ start: 0, end: 1, speaker: 'SPEAKER_00', text: 'Too late.' }] });
    const { session, events } = setup({ sliceTimeoutMs: 60_000, fetchImpl: u => String(u).endsWith('/health')
      ? Promise.resolve(healthy()) : new Promise(resolve => { release = () => resolve(late()); }) }); // ignores the abort
    await session.start();
    void session.stop();
    await vi.advanceTimersByTimeAsync(M5_FINALIZE_MS + 1);
    expect(events.stages.at(-1)).toBe('stopped');
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 1 });
    expect(events.failures.at(-1)).toMatch(/^One part of this recording could not be transcribed/);
    const reported = { stages: [...events.stages], audio: events.audio.length, failures: events.failures.length };
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(events.transcripts).toEqual([]);
    expect({ stages: events.stages, audio: events.audio.length, failures: events.failures.length }).toEqual(reported);
  });

  it('counts the deadline from Stop, so a recorder slow to hand over its last data does not extend it', async () => {
    vi.useFakeTimers({ now: 7_000_000 });
    class SlowRecorder {
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
      start() { this.state = 'recording'; }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1])], { type: 'audio/webm' }) });
        setTimeout(() => this.onstop?.(), 4000); // inside the 5 s the session allows a recorder
      }
    }
    SlowRecorder.isTypeSupported = () => true;
    const { session, events } = setup({ sliceTimeoutMs: 60_000, fetchImpl: u => String(u).endsWith('/health')
      ? Promise.resolve(healthy()) : new Promise(() => {}) }); // the server never answers
    vi.stubGlobal('MediaRecorder', SlowRecorder);
    await session.start();
    void session.stop();
    await vi.advanceTimersByTimeAsync(M5_FINALIZE_MS - 1);
    expect(events.stages.at(-1)).toBe('finalizing');
    await vi.advanceTimersByTimeAsync(2);
    expect(events.stages.at(-1)).toBe('stopped');
    expect(events.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 1 });
    expect(events.audio.at(-1).segments.map(segment => segment.number)).toEqual([1]);
  });
});

// Review fixes, 2026-11-29 (seventh review, live speaker tracking). Synthetic replies with the fields the speech
// server sends (fluidaudio-stt main.swift), a fake recorder and a stubbed fetch; no server is contacted.
// Test intent:
// - With speakers asked for, a slice whose reply names nobody is marked as not identified, never 'Speaker 1',
//   which the panel shows exactly like the tracked speaker "1". A recording that did not ask keeps 'Speaker 1'.
// - The not-identified marker never takes a 'tracker-N:' or 'segment-N:' prefix: the dynamics view recognises
//   it by its exact id, so a prefixed marker would be counted as a person.
// - Speaker ids are kept across slices only for a reply that both says it is tracked and names its tracker.
//   Each tracker has its own prefix, and a tracker that returns gets the prefix it had.
// - The recording id goes out only with a diarization request, is the same for every slice and for a retry,
//   differs between recordings, and is left out when the browser cannot make one.
describe('M5TailnetLiveSession: speaker labels of a tracked recording', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const healthy = () => Response.json({ engine: 'fluidaudio-parakeet', status: 'healthy' });
  const BUSY = Symbol('HTTP 503');

  /** One reply as the server builds it. rows: [text, speaker?]; a row nobody was identified for has no `speaker`. */
  function reply(rows, { tracked = true, epoch = 'E1', diarized = true, at = 0 } = {}) {
    const segments = rows.map(([text, speaker], id) => ({ id, start: at + id * 2, end: at + id * 2 + 1.5, text, ...(speaker == null ? {} : { speaker }) }));
    const named = segments.filter(segment => segment.speaker != null);
    return {
      text: rows.map(([text]) => text).join(' '),
      segments,
      language: null,
      speakers: named.length ? [...new Set(named.map(segment => segment.speaker))].sort() : null,
      speaker_embeddings: null,
      diarization: named.length ? named.map(({ speaker, start, end }) => ({ speaker, start, end })) : null,
      embeddings: null,
      _engine: 'fluidaudio-parakeet',
      _model: 'synthetic',
      _elapsed_seconds: 0.1,
      _diarized: diarized,
      _session_tracked: tracked,
      _session_tracking_epoch: tracked ? epoch : null,
    };
  }

  /**
   * Records `slices` slices (pause and resume between them) and answers the POSTs with `replies`, in order.
   * The fake recorder ends a slice at once, so every slice sits at about 0 ms: `at` on each reply keeps the
   * passages in slice order.
   */
  async function record(replies, { slices = replies.length, ...options } = {}) {
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) } });
    let call = 0;
    const posts = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (String(url).endsWith('/health')) return healthy();
      posts.push(init.body);
      const next = replies[call++];
      return next === BUSY ? new Response('busy', { status: 503 }) : Response.json(next);
    }));
    const transcripts = [], audio = [];
    const session = new M5TailnetLiveSession({ sliceMs: 60_000, onTranscript: t => transcripts.push(t), onAudio: a => audio.push(a), ...options });
    await session.start();
    for (let slice = 1; slice < slices; slice += 1) { await session.pause(); await session.resume(); }
    await session.stop();
    return {
      speakers: (transcripts.at(-1)?.finalTokens ?? []).map(token => token.speaker),
      posts,
      fields: posts.map(body => [...body.keys()].sort()),
      ids: posts.map(body => body.get('session_id')),
      gaps: audio.at(-1)?.transcriptGaps,
    };
  }

  // FluidAudio keeps no diarization segment shorter than a second, so a slice holding only a short remark
  // comes back diarized and tracked with no speaker on any row.
  it('marks a slice the diarizer named nobody in as not identified, never as Speaker 1', async () => {
    const { speakers } = await record([
      reply([['I think the date should move.', '1']]),
      reply([['A week is fine.', '2']], { at: 10 }),
      reply([['Okay.']], { at: 20 }),
    ]);
    expect(speakers).toEqual(['1', '2', UNATTRIBUTED_SPEAKER]);
  });

  it('marks a slice that came back as text alone, with no timed passages, as not identified', async () => {
    const { speakers } = await record([
      reply([['I think the date should move.', '1']]),
      { ...reply([], { at: 10 }), text: 'Okay.' },
    ]);
    expect(speakers).toEqual(['1', UNATTRIBUTED_SPEAKER]);
  });

  // The server answers "without speakers" when its diarizer fails or cannot read the audio: _diarized false,
  // not tracked. Speakers were asked for and nobody was named, so this is not a 'Speaker 1' of that slice.
  it('marks a slice as not identified when the server answered without speakers although they were asked for', async () => {
    const { speakers } = await record([
      reply([['I think the date should move.', '1']]),
      reply([['A week is fine.']], { diarized: false, tracked: false, at: 10 }),
    ]);
    expect(speakers).toEqual(['1', UNATTRIBUTED_SPEAKER]);
  });

  it('keeps Speaker 1 per slice for a recording that did not ask for speakers', async () => {
    const plain = at => reply([['Said.']], { diarized: false, tracked: false, at });
    const { speakers } = await record([plain(0), plain(10)], { diarize: false });
    expect(speakers).toEqual(['segment-1:Speaker 1', 'segment-2:Speaker 1']);
  });

  it('keeps the not-identified marker unprefixed in the first tracker, after a tracker reset and without tracking', async () => {
    const { speakers } = await record([
      reply([['One.', '1'], ['Unknown one.']], { epoch: 'E1' }),
      reply([['Two.', '1'], ['Unknown two.']], { epoch: 'E2', at: 10 }),
      reply([['Three.', '1'], ['Unknown three.']], { tracked: false, at: 20 }),
    ]);
    expect(speakers).toEqual(['1', UNATTRIBUTED_SPEAKER, 'tracker-1:1', UNATTRIBUTED_SPEAKER, 'segment-3:1', UNATTRIBUTED_SPEAKER]);
  });

  it('gives each tracker its own prefix, and a tracker that returns the prefix it had', async () => {
    const { speakers } = await record([
      reply([['a', '1']], { epoch: 'E1' }),
      reply([['b', '1']], { epoch: 'E2', at: 10 }),
      reply([['c', '1']], { epoch: 'E3', at: 20 }),
      reply([['d', '1']], { epoch: 'E2', at: 30 }),
      reply([['e', '1']], { epoch: 'E1', at: 40 }),
    ]);
    expect(speakers).toEqual(['1', 'tracker-1:1', 'tracker-2:1', 'tracker-1:1', '1']);
  });

  // A reply that cannot be placed in a tracker keeps its labels to its slice, and does not use up the
  // unprefixed first tracker: the tracked reply after it is still the first.
  it.each([
    ['says it is tracked but names no tracker', { _session_tracking_epoch: undefined }],
    ['says it is tracked with a null tracker', { _session_tracking_epoch: null }],
    ['says it is tracked with an empty tracker name', { _session_tracking_epoch: '' }],
    ['says it is tracked with a tracker that is not text', { _session_tracking_epoch: 7 }],
    ['names a tracker but does not say it is tracked', { _session_tracked: false, _session_tracking_epoch: 'E0' }],
    ['names a tracker and says "true" as text, not as a flag', { _session_tracked: 'true', _session_tracking_epoch: 'E0' }],
  ])('keeps labels to their slice for a reply that %s', async (_case, fields) => {
    const { speakers } = await record([
      { ...reply([['a', '1']]), ...fields },
      reply([['b', '1']], { epoch: 'E1', at: 10 }),
    ]);
    expect(speakers).toEqual(['segment-1:1', '1']);
  });

  it('sends the recording id only with a diarization request', async () => {
    const plain = await record([reply([['a']], { diarized: false, tracked: false })], { diarize: false });
    expect(plain.fields).toEqual([['file', 'live_slice', 'response_format']]);
    const diarized = await record([reply([['a', '1']])]);
    expect(diarized.fields).toEqual([['diarize', 'file', 'live_slice', 'response_format', 'session_id']]);
    expect(diarized.ids[0]).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('requests only ECAPA for consented voice samples and keeps them tied to their tracked speaker', async () => {
    const onVoiceSamples = vi.fn();
    const sample = { embedding: [1, ...Array(191).fill(0)], solo_seconds: 5, cohesion: 0.8 };
    const bundle = { model_id: 'ecapa-tdnn-192', speakers: { 1: sample } };
    const { posts, speakers } = await record([
      reply([['Opening.', '1']], { epoch: 'initial' }),
      { ...reply([['After a restart.', '1']], { epoch: 'new', at: 10 }), speaker_voice_samples: bundle },
      { ...reply([['Untracked.', '1']], { tracked: false, at: 20 }), speaker_voice_samples: bundle },
    ], { onVoiceSamples });
    expect(posts.map(body => [body.get('include_voice_samples'), body.get('voice_sample_model')]))
      .toEqual(Array(3).fill(['true', 'ecapa-tdnn-192']));
    expect(speakers).toEqual(['1', 'tracker-1:1', 'segment-3:1']);
    expect(onVoiceSamples).toHaveBeenCalledExactlyOnceWith([{ ...sample, speaker: 'tracker-1:1', model_id: 'ecapa-tdnn-192' }]);
  });

  it('sends the same recording id when a failed slice is retried at Stop, and a different one for another recording', async () => {
    const first = await record([BUSY, reply([['Second slice.', '2']], { at: 10 }), reply([['First slice.', '1']])], { slices: 2 });
    expect(first.posts.map(body => body.get('file').name)).toEqual(['slice-1.webm', 'slice-2.webm', 'slice-1.webm']);
    expect(first.ids[0]).toMatch(/^[0-9a-f-]{36}$/i);
    expect(first.ids).toEqual([first.ids[0], first.ids[0], first.ids[0]]);
    expect(first.speakers).toEqual(['1', '2']);
    expect(first.gaps).toBe(0);
    const second = await record([reply([['Another recording.', '1']])]);
    expect(second.ids[0]).toMatch(/^[0-9a-f-]{36}$/i);
    expect(second.ids[0]).not.toBe(first.ids[0]);
  });

  // Without an id the server tracks nothing, so the labels stay per slice. A placeholder id would be worse:
  // every such browser would share one tracker on the server.
  it('sends no recording id when the browser cannot make one', async () => {
    vi.stubGlobal('crypto', {});
    const { fields, speakers } = await record([reply([['a', '1']], { tracked: false })]);
    expect(fields).toEqual([['diarize', 'file', 'live_slice', 'response_format']]);
    expect(speakers).toEqual(['segment-1:1']);
  });
});

describe('PCM capture and continuous archive', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  function pcmSession({ reply, connectFails = false } = {}) {
    const track = { stop: vi.fn() }, starts = [];
    const fetchMock = vi.fn(async (url, options) => String(url).endsWith('/health')
      ? Response.json({ status: 'healthy', engine: 'synthetic-engine' })
      : reply?.(options.body.get('file').name, options.signal) || Response.json({ segments: [] }));
    const processor = { connect: vi.fn(), disconnect: vi.fn() };
    const closed = vi.fn(async () => {});
    class Context {
      state = 'running';
      sampleRate = 16000;
      destination = {};
      createMediaStreamSource() { return { connect() { if (connectFails) throw new Error('Synthetic refusal'); }, disconnect: vi.fn() }; }
      createScriptProcessor() { return processor; }
      close = closed;
    }
    class Recorder extends FakeMediaRecorder {
      start(...args) { starts.push(args); super.start(); }
    }
    vi.stubGlobal('AudioContext', Context);
    vi.stubGlobal('MediaRecorder', Recorder);
    vi.stubGlobal('fetch', fetchMock);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [track] }) },
    });
    const onAudio = vi.fn(), onTranscript = vi.fn(), onMetrics = vi.fn(), onFailure = vi.fn();
    const session = new M5TailnetLiveSession({ onAudio, onTranscript, onMetrics, onFailure });
    const feed = seconds => processor.onaudioprocess?.({
      inputBuffer: { getChannelData: () => new Float32Array(seconds * 16000).fill(0.2) },
    });
    const uploads = () => fetchMock.mock.calls.slice(1).map(([, options]) => options.body);
    return { session, feed, uploads, starts, track, closed, onAudio, onTranscript, onMetrics, onFailure };
  }
  const segmentReply = (start, end, text) => Response.json({
    _engine: 'synthetic-live-engine', _session_tracked: true, _session_tracking_epoch: 'synthetic-epoch',
    segments: [{ start, end, text, speaker: '1' }],
  });

  it('uploads two independent WAV windows while starting the archive recorder only once', async () => {
    const f = pcmSession({ reply: name => name === 'window-1.wav' ? segmentReply(6.1, 6.8, 'I agree') : segmentReply(0.1, 2.3, 'I agree with that.') });
    await f.session.start();
    f.feed(7);
    await f.session.uploadQueue;
    expect(f.onTranscript).toHaveBeenLastCalledWith(expect.objectContaining({ finalText: '', partialText: 'I agree' }));
    f.feed(6);
    await f.session.stop();
    expect(f.starts).toEqual([[1000]]);
    expect(f.uploads().map(body => body.get('file').name)).toEqual(['window-1.wav', 'window-2.wav']);
    expect(f.uploads().every(body => body.get('file').size === 224044 && body.get('live_slice') === 'true')).toBe(true);
    expect(f.uploads()[0].get('session_id')).toBe(f.uploads()[1].get('session_id'));
    expect(f.onTranscript).toHaveBeenLastCalledWith(expect.objectContaining({ finalText: 'I agree with that.', partialText: '' }));
    expect(f.onMetrics).toHaveBeenLastCalledWith(expect.objectContaining({ engine: 'synthetic-live-engine', audioSeconds: 13 }));
    expect(f.onAudio).toHaveBeenLastCalledWith(expect.objectContaining({ complete: true, transcriptGaps: 0,
      segments: [expect.objectContaining({ mimeType: 'audio/webm;codecs=opus', blob: expect.objectContaining({ size: 4 }) })] }));
    expect(f.closed).toHaveBeenCalledOnce();
    expect(f.track.stop).toHaveBeenCalledOnce();
  });

  it('inserts older recovered captions at their capture time without losing the archive', async () => {
    let first = true;
    const f = pcmSession({ reply: name => {
      if (name !== 'window-1.wav') return segmentReply(1, 2, 'Later reply.');
      if (first) { first = false; return new Response(null, { status: 500 }); }
      return segmentReply(1, 2, 'Earlier passage.');
    } });
    await f.session.start();
    f.feed(13);
    await f.session.stop();
    expect(f.uploads().map(body => body.get('file').name)).toEqual(['window-1.wav', 'window-2.wav', 'window-1.wav']);
    expect(f.onTranscript).toHaveBeenLastCalledWith(expect.objectContaining({ finalText: 'Earlier passage.\nLater reply.' }));
    expect(f.onAudio).toHaveBeenLastCalledWith(expect.objectContaining({ complete: true, transcriptGaps: 0 }));
  });

  it('closes a refused PCM tap before starting the existing archive and uploads no WAV', async () => {
    const f = pcmSession({ connectFails: true });
    await f.session.start(); await f.session.stop();
    expect(f.starts).toEqual([[1000]]);
    expect(f.uploads().map(body => body.get('file').name)).toEqual(['slice-1.webm']);
    expect(f.closed).toHaveBeenCalledOnce();
  });

  it('bounds a blocked upload queue and keeps the archive when Stop gives up', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const f = pcmSession({ reply: (_name, signal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }) });
    await f.session.start();
    f.feed(67); // 11 windows; at most 8 PCM blobs may wait.
    await Promise.resolve();
    expect(f.session.untranscribed.size).toBe(8);
    const stop = f.session.stop();
    await vi.advanceTimersByTimeAsync(M5_FINALIZE_MS);
    await stop;
    expect(f.starts).toEqual([[1000]]);
    expect(f.uploads()).toHaveLength(1);
    expect(f.onAudio).toHaveBeenLastCalledWith(expect.objectContaining({ complete: true, transcriptGaps: 11 }));
    expect(f.track.stop).toHaveBeenCalledOnce();
  });
});

describe('M5TailnetLiveSession Malayalam / Manglish via M5 TalkMap Bridge', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [{}],
    [{ ok: true, engines: {} }],
    [{ ok: true, engines: { sravaani: { languages: ['ml'] } } }],
    [{ ok: true, engines: { sravaani: { ready: false } } }],
  ])('does not send Malayalam audio when SraVaani readiness is %j', async status => {
    vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } });
    const fetchSpy = vi.fn(async () => Response.json(status));
    vi.stubGlobal('fetch', fetchSpy);
    const session = new M5TailnetLiveSession({ url: 'https://adityas-macbook-pro.tail4741ad.ts.net:5449/api/v1/stt/transcriptions?language=ml', token: 'tok', language: 'ml' });
    await expect(session.start()).rejects.toThrow(/not ready/i);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('probes /api/v1/stt/status with Bearer auth and fails closed on 401', async () => {
    vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } });
    const bridgeSttUrl = 'https://adityas-macbook-pro.tail4741ad.ts.net:5449/api/v1/stt/transcriptions?language=ml';
    const seen = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      seen.push({ url: String(url), auth: init?.headers?.Authorization });
      return new Response('Unauthorized', { status: 401 });
    }));
    const session = new M5TailnetLiveSession({ url: bridgeSttUrl, token: 'bad-token', language: 'ml' });
    await expect(session.start()).rejects.toThrow(/M5 Bridge token is required/i);
    expect(seen).toEqual([
      { url: 'https://adityas-macbook-pro.tail4741ad.ts.net:5449/api/v1/stt/status', auth: 'Bearer bad-token' },
    ]);
  });

  it('refuses an untrusted host in Malayalam bridge STT mode without calling fetch', async () => {
    vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const session = new M5TailnetLiveSession({
      url: 'https://attacker.tailEVIL.ts.net:5449/api/v1/stt/transcriptions?language=ml',
      token: 'tok',
      language: 'ml',
    });
    await expect(session.start()).rejects.toThrow(/configured tailnet/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
