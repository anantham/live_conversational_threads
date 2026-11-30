// @vitest-environment jsdom
// Test intent: tests/intent/pause-and-resume.md. Both engines: leaving, reporting and going on. Synthetic audio only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudConversationSession } from './cloudConversationSession.js';
import { M5_FINALIZE_MS, M5TailnetLiveSession } from './m5TailnetLiveSession.js';

const health = { status: 'healthy', engine: 'stand-in' };
let recorders, tracks, uploads, answer, now;
class Recorder {
  static isTypeSupported() { return true; }
  constructor(stream, options) { this.mimeType = options?.mimeType || 'audio/webm'; this.state = 'inactive'; this.n = 0; recorders.push(this); }
  start(timeslice) { this.timeslice = timeslice; this.state = 'recording'; }
  hand(bytes = 'x') { this.ondataavailable?.({ data: new Blob([bytes], { type: this.mimeType }) }); }
  stop() { this.state = 'inactive'; queueMicrotask(() => { this.hand('last'); this.onstop?.(); }); }
}
const passage = number => ({ segments: [{ start: 0, end: 1, text: `Slice ${number}.`, speaker: '1' }], _session_tracked: true, _session_tracking_epoch: 'epoch-1' });
beforeEach(() => {
  recorders = []; tracks = []; uploads = []; now = 1_000_000; answer = async number => Response.json(passage(number));
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.stubGlobal('MediaRecorder', Recorder);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => { const track = { stop: vi.fn() }; tracks.push(track); return { getTracks: () => [track] }; } } });
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (options.method === 'GET') return Response.json(health);
    const file = options.body.get('file'), number = Number(/slice-(\d+)/.exec(file.name)[1]);
    uploads.push({ number, session: options.body.get('session_id') });
    return answer(number, options.signal);
  }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); };
const seen = () => ({ stages: [], audio: [], chunks: [], transcript: null, failures: [] });
const m5 = (log, extra = {}) => new M5TailnetLiveSession({ url: 'https://box.tail4741ad.ts.net/v1/audio/transcriptions', sliceMs: 600_000,
  onStage: v => log.stages.push(v), onAudio: v => log.audio.push(v), onAudioChunk: v => log.chunks.push(v), onTranscript: v => { log.transcript = v; }, onFailure: v => log.failures.push(v.message), ...extra });
const from = (extra = {}) => ({ provider: 'm5_tailnet', elapsedMs: 14_000, segment: 3, base: 0, gaps: 0, pending: [], speakers: { sessionId: 'before', epochs: ['epoch-0', 'epoch-1'] },
  segments: [1, 2, 3].map(number => ({ number, blob: new Blob([`part ${number}`]), mimeType: 'audio/webm', complete: true })),
  transcript: { finalTokens: [{ text: 'Slice 1.', speaker: '1', startMs: 0, endMs: 1000 }, { text: '\nSlice 2.', speaker: '1', startMs: 6000, endMs: 7000 }], partialTokens: [], finalText: '', partialText: '' }, ...extra });

describe('M5: leaving', () => {
  it('stores its audio every second', async () => { const session = m5(seen()); await session.start(); expect(recorders[0].timeslice).toBe(1000); session.cancel(); });
  it('turns the microphone off before anything else, hands over the last data, and reports paused', async () => {
    const log = seen(), session = m5(log); await session.start();
    recorders[0].hand(); now += 2500;
    const done = session.leave();
    expect(tracks[0].stop).toHaveBeenCalledTimes(1); expect(recorders[0].state).toBe('inactive');
    await done;
    expect(log.chunks.map(c => [c.segment, c.index])).toEqual([[1, 0], [1, 1]]);
    expect(log.stages.at(-1)).toMatchObject({ stage: 'paused', elapsedOffsetMs: 2500 });
    expect(session.resumeInfo()).toMatchObject({ v: 1, provider: 'm5_tailnet', elapsedMs: 2500, segment: 1, pending: [{ number: 1, offsetMs: 0 }] });
    await settle(); expect(uploads).toEqual([]);
  });
  it('gives up the upload that is running, which stays to be done', async () => {
    let signal; answer = (_, s) => { signal = s; return new Promise((_resolve, reject) => s.addEventListener('abort', () => reject(new Error('aborted')))); };
    const log = seen(), session = m5(log); await session.start(); await session.pause(); await settle();
    expect(uploads).toHaveLength(1);
    await session.leave(); expect(signal.aborted).toBe(true); await settle();
    expect(session.resumeInfo().pending).toEqual([{ number: 1, offsetMs: 0 }]); expect(log.failures).toEqual([]);
  });
  it('goes on in the same page, with what was not transcribed first', async () => {
    const log = seen(), session = m5(log); await session.start(); await session.leave();
    await session.resume(); await settle();
    expect(uploads.map(u => u.number)).toEqual([1]); expect(log.transcript.finalText).toBe('Slice 1.');
    await session.stop(); expect(uploads.map(u => u.number)).toEqual([1, 2]); expect(log.stages.at(-1).stage).toBe('stopped');
  });
  it('leaving while Stop is finishing keeps it paused, with nothing written off', async () => {
    answer = (_, s) => new Promise((_resolve, reject) => s.addEventListener('abort', () => reject(new Error('aborted'))));
    const log = seen(), session = m5(log); await session.start();
    const stopping = session.stop(); await settle(); await session.leave(); await stopping;
    expect(log.stages.at(-1).stage).toBe('paused'); expect(log.failures).toEqual([]);
    expect(session.resumeInfo().pending).toHaveLength(1);
    answer = async number => Response.json(passage(number));
    await session.stop(); expect(log.stages.at(-1).stage).toBe('stopped'); expect(log.transcript.finalText).toBe('Slice 1.');
  });
  it.each(['connecting', 'microphone'])('leaving while %s cancels: nothing was recorded', async when => {
    const log = seen(), session = m5(log);
    if (when === 'connecting') vi.stubGlobal('fetch', () => new Promise(() => {}));
    else navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
    void session.start(); await settle(); expect(session.state).toBe(when);
    await session.leave(); expect(log.stages.at(-1).stage).toBe('cancelled');
  });
  it('leaving a finished or cancelled recording changes nothing', async () => {
    const log = seen(), session = m5(log); await session.start(); await session.stop(); const stages = log.stages.length;
    await session.leave(); expect(log.stages).toHaveLength(stages); expect(session.state).toBe('stopped');
  });
  it('reports the slice being recorded as still to be done, and the time up to now', async () => {
    const session = m5(seen()); await session.start(); now += 4200;
    expect(session.resumeInfo()).toMatchObject({ elapsedMs: 4200, segment: 1, pending: [{ number: 1, offsetMs: 0 }] });
    await session.stop(); expect(session.resumeInfo()).toMatchObject({ elapsedMs: 4200, pending: [] });
  });
});

describe('M5: going on', () => {
  it('continues part numbers, times, speakers and words, and never repeats a stored number', async () => {
    const log = seen(), session = m5(log, { resumeFrom: from() }); await session.start();
    expect(log.stages.at(-1)).toMatchObject({ stage: 'recording', elapsedOffsetMs: 14_000 });
    recorders[0].hand(); now += 3000; await session.stop();
    expect(log.chunks.every(c => c.segment === 4)).toBe(true);
    expect(log.audio.at(-1).segments.map(s => s.number)).toEqual([1, 2, 3, 4]); expect(log.audio.at(-1).complete).toBe(true);
    expect(uploads).toEqual([{ number: 4, session: 'before' }]);
    expect(log.transcript.finalTokens.map(t => [t.text, t.startMs, t.speaker])).toEqual([['Slice 1.', 0, '1'], ['\nSlice 2.', 6000, '1'], ['\nSlice 4.', 14_000, 'tracker-1:1']]);
    expect(session.resumeInfo()).toMatchObject({ elapsedMs: 17_000, segment: 4, speakers: { sessionId: 'before', epochs: ['epoch-0', 'epoch-1'] } });
  });
  it('a tracker the server started again never takes an earlier person\'s id', async () => {
    answer = async number => Response.json({ ...passage(number), _session_tracking_epoch: 'epoch-new' });
    const log = seen(), session = m5(log, { resumeFrom: from() }); await session.start(); await session.stop();
    expect(log.transcript.finalTokens.at(-1).speaker).toBe('tracker-2:1');
  });
  it('without earlier speakers, its own session and labels are used', async () => {
    const session = m5(seen(), { resumeFrom: from({ speakers: null }) }); await session.start(); await session.stop();
    expect(uploads[0].session).toBeTruthy(); expect(uploads[0].session).not.toBe('before');
  });
  it('transcribes what has no words first, and puts it in its place', async () => {
    const log = seen(), transcript = { finalTokens: [{ text: 'Slice 1.', speaker: '1', startMs: 0, endMs: 1000 }, { text: '\nSlice 3.', speaker: '1', startMs: 12_000, endMs: 13_000 }], partialTokens: [], finalText: '', partialText: '' };
    const session = m5(log, { resumeFrom: from({ transcript, pending: [{ number: 2, offsetMs: 6000 }] }) });
    await session.start(); await session.stop();
    expect(uploads.map(u => u.number)).toEqual([2, 4]);
    expect(log.transcript.finalText).toBe('Slice 1.\nSlice 2.\nSlice 3.\nSlice 4.');
  });
  it('leaves another engine\'s words exactly as they are', async () => {
    const tokens = [{ text: 'A', speaker: 'a', startMs: 5, endMs: 6 }, { text: 'ble', speaker: 'a', startMs: 6, endMs: 7 }, { text: '\n', speaker: null, startMs: null, endMs: null }, { text: 'be', speaker: 'b', startMs: 4, endMs: 5 }];
    const log = seen(), session = m5(log, { resumeFrom: from({ base: 4, transcript: { finalTokens: tokens, partialTokens: [], finalText: '', partialText: '' } }) });
    await session.start(); await session.stop();
    expect(log.transcript.finalTokens.slice(0, 4)).toEqual(tokens); expect(log.transcript.finalText).toBe('Able\nbe\nSlice 4.');
    expect(session.resumeInfo().base).toBe(4);
  });
  it('a part that was cut short keeps the recording partial', async () => {
    const segments = from().segments; segments[2].complete = false;
    const log = seen(), session = m5(log, { resumeFrom: from({ segments }) }); await session.start(); await session.stop();
    expect(log.audio.at(-1)).toMatchObject({ complete: false }); expect(log.failures).toEqual([]);
  });
  it('earlier gaps stay gaps', async () => {
    const log = seen(), session = m5(log, { resumeFrom: from({ gaps: 2 }) }); await session.start(); await session.stop();
    expect(log.audio.at(-1).transcriptGaps).toBe(2); expect(log.failures.at(-1)).toContain('2 parts');
    expect(session.resumeInfo().gaps).toBe(2);
  });
  it('a part whose audio is gone is not waited for', async () => {
    const session = m5(seen(), { resumeFrom: from({ pending: [{ number: 9, offsetMs: 1 }] }) });
    expect(session.resumeInfo().pending).toEqual([]);
  });
});

describe('M5: without a microphone', () => {
  const pending = [{ number: 2, offsetMs: 6000 }, { number: 3, offsetMs: 12_000 }];
  it('fills the gaps, stays paused, and opens no microphone', async () => {
    const log = seen(), session = m5(log, { resumeFrom: from({ pending }) });
    expect(await session.fillSaved()).toBe(0);
    expect(uploads.map(u => u.number)).toEqual([2, 3]); expect(tracks).toEqual([]); expect(log.stages).toEqual([]);
    expect(session.resumeInfo().pending).toEqual([]);
  });
  it('says when the server cannot be reached, and keeps the list', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('no'); });
    const session = m5(seen(), { resumeFrom: from({ pending }) });
    await expect(session.fillSaved()).rejects.toThrow(/M5 Tailnet STT/); expect(session.resumeInfo().pending).toEqual(pending);
  });
  it('retries a failed part once, and reports what is left', async () => {
    const tries = {}; answer = async number => { tries[number] = (tries[number] || 0) + 1; return number === 2 ? Response.json(passage(2)) : new Response('', { status: 500 }); };
    const session = m5(seen(), { resumeFrom: from({ pending }) });
    expect(await session.fillSaved()).toBe(1); expect(tries).toEqual({ 2: 1, 3: 2 }); expect(session.resumeInfo().pending).toEqual([{ number: 3, offsetMs: 12_000 }]);
  });
  it('a server that hangs is given up in bounded time', async () => {
    vi.useFakeTimers(); vi.spyOn(Date, 'now').mockImplementation(() => now);
    answer = () => new Promise(() => {});
    const session = m5(seen(), { resumeFrom: from({ pending }) }); let left; void session.fillSaved().then(v => { left = v; });
    await vi.advanceTimersByTimeAsync(M5_FINALIZE_MS + 5999); expect(left).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2); expect(left).toBe(2);
  });
  it('leaving while filling stops the uploads and changes no stage', async () => {
    let signal; answer = (_, s) => { signal = s; return new Promise((_r, reject) => s.addEventListener('abort', () => reject(new Error('x')))); };
    const log = seen(), session = m5(log, { resumeFrom: from({ pending }) }); const filling = session.fillSaved(); await settle();
    await session.leave(); expect(signal.aborted).toBe(true); expect(log.stages).toEqual([]); expect(await filling).toBe(2);
  });
  it('finishes: words first, then stopped', async () => {
    const log = seen(), session = m5(log, { resumeFrom: from({ pending }) }); await session.finishSaved();
    expect(log.stages.map(s => s.stage)).toEqual(['finalizing', 'stopped']); expect(uploads.map(u => u.number)).toEqual([2, 3]);
    expect(log.audio.at(-1)).toMatchObject({ complete: true, transcriptGaps: 0 }); expect(tracks).toEqual([]);
  });
  it.each([['told not to send', { transcribe: false }], ['unreachable', {}]])('finishes %s: the parts are gaps, and that is said', async (what, options) => {
    if (what === 'unreachable') vi.stubGlobal('fetch', async () => { throw new TypeError('no'); });
    const log = seen(), session = m5(log, { resumeFrom: from({ pending }) }); await session.finishSaved(options);
    expect(uploads).toEqual([]); expect(log.audio.at(-1).transcriptGaps).toBe(2); expect(log.failures.at(-1)).toContain('2 parts'); expect(log.stages.at(-1).stage).toBe('stopped');
  });
});

describe('the other engine', () => {
  function cloud(extra = {}) {
    const inner = [], log = seen();
    class Session { constructor(callbacks) { this.callbacks = callbacks; this.stop = vi.fn(async () => { this.callbacks.onAudio({ blob: new Blob(['a']), mimeType: 'audio/webm', complete: true }); this.callbacks.onStage({ stage: 'stopped', startedAt: now }); }); this.cancel = vi.fn(() => this.callbacks.onStage({ stage: 'cancelled', startedAt: now })); inner.push(this); }
      async start(options) { this.options = options; this.callbacks.onStage({ stage: 'recording', startedAt: now }); } }
    return { inner, log, session: new CloudConversationSession({ SessionClass: Session, onStage: v => log.stages.push(v), onAudio: v => log.audio.push(v), onAudioChunk: v => log.chunks.push(v), onTranscript: v => { log.transcript = v; }, ...extra }) };
  }
  const words = text => ({ finalTokens: [{ text, speaker: '1', startMs: 100, endMs: 500 }], partialTokens: [], partialText: '' });
  it('leaving pauses, and reports the time used, also in the middle of a part', async () => {
    const f = cloud(); await f.session.start({ transcribe: true, maxSessionSeconds: 60 }); now += 7000;
    expect(f.session.resumeInfo()).toMatchObject({ provider: 'soniox', elapsedMs: 7000, segment: 1, pending: [] });
    await f.session.leave();
    expect(f.inner[0].stop).toHaveBeenCalledTimes(1); expect(f.log.stages.at(-1).stage).toBe('paused');
    expect(f.session.resumeInfo().elapsedMs).toBe(7000);
  });
  it('audio only names no engine', async () => { const f = cloud(); await f.session.start({ transcribe: false, maxSessionSeconds: 60 }); expect(f.session.resumeInfo().provider).toBeNull(); });
  it('goes on with the next part, the earlier words, names of its own, and only the time that is left', async () => {
    const before = [{ text: 'Before.', speaker: '1', startMs: 0, endMs: 20_000 }];
    const f = cloud({ resumeFrom: from({ provider: 'soniox', elapsedMs: 20_000, segment: 2, pending: [], segments: from().segments.slice(0, 2), transcript: { finalTokens: before, partialTokens: [], finalText: '', partialText: '' } }) });
    await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
    expect(f.inner[0].options.maxSessionSeconds).toBe(40);
    f.inner[0].callbacks.onAudioChunk({ index: 0, blob: new Blob(['x']) }); expect(f.log.chunks[0].segment).toBe(3);
    f.inner[0].callbacks.onTranscript(words('After.'));
    expect(f.log.transcript.finalTokens.map(t => [t.text, t.speaker, t.startMs])).toEqual([['Before.', '1', 0], ['\n', null, null], ['After.', 'segment-3:1', 20_100]]);
    await f.session.stop(); expect(f.log.audio.at(-1).segments.map(s => s.number)).toEqual([1, 2, 3]);
    expect(f.session.resumeInfo()).toMatchObject({ segment: 3, base: 3, elapsedMs: 20_000 });
  });
  it('with no time left it ends without opening the microphone', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox', elapsedMs: 50_000 }) }); await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
    expect(f.inner).toEqual([]); expect(f.log.stages.at(-1)).toMatchObject({ stage: 'stopped' });
  });
  it('slices the M5 never transcribed are gaps here, and earlier gaps stay', async () => {
    const f = cloud({ resumeFrom: from({ gaps: 1, pending: [{ number: 3, offsetMs: 1 }] }) }); await f.session.start({ transcribe: true, maxSessionSeconds: 60 }); await f.session.stop();
    expect(f.log.audio.at(-1).transcriptGaps).toBe(2); expect(f.session.resumeInfo().gaps).toBe(2);
  });
  it('a recording without gaps reports none', async () => { const f = cloud(); await f.session.start({ transcribe: true, maxSessionSeconds: 60 }); await f.session.stop(); expect(f.log.audio.at(-1)).not.toHaveProperty('transcriptGaps'); });
  it('Finish ends it without a microphone or a request', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox' }) }); await f.session.finishSaved({ transcribe: true });
    expect(f.inner).toEqual([]); expect(f.log.stages.map(s => s.stage)).toEqual(['stopped']); expect(f.log.audio.at(-1)).toMatchObject({ complete: true });
    expect(f.session.resumeInfo().provider).toBe('soniox');
  });
  it('leaving before it records cancels, and a paused or finished one is left as it is', async () => {
    const f = cloud(); await f.session.leave(); expect(f.log.stages).toEqual([]);
    const g = cloud(); g.session.state = 'connecting'; g.session.current = { cancel: vi.fn() }; await g.session.leave(); expect(g.session.current.cancel).toHaveBeenCalledTimes(1);
    const h = cloud(); await h.session.start({ transcribe: true, maxSessionSeconds: 60 }); await h.session.pause(); const n = h.log.stages.length; await h.session.leave(); expect(h.log.stages).toHaveLength(n);
  });
});
