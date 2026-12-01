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
    expect(session.resumeInfo()).toMatchObject({ v: 1, provider: 'm5_tailnet', elapsedMs: 2500, segment: 1, pending: [{ number: 1, offsetMs: 0, recordedMs: 2500 }] });
    await settle(); expect(uploads).toEqual([]);
  });
  it('a sliver left just after a cut is known to be one later: refused as too short, it is no part without words', async () => {
    const log = seen(), session = m5(log); await session.start(); now += 300; await session.leave();
    const [left] = session.resumeInfo().pending; expect(left).toEqual({ number: 1, offsetMs: 0, recordedMs: 300 });
    answer = async () => Response.json({ error: 'Audio must be at least 300ms long' }, { status: 400 });
    const later = m5(seen(), { resumeFrom: from({ segment: 1, segments: from().segments.slice(0, 1), pending: [left] }) });
    expect(await later.fillSaved()).toBe(0); expect(uploads).toHaveLength(1);
    const long = m5(seen(), { resumeFrom: from({ segment: 1, segments: from().segments.slice(0, 1), pending: [{ ...left, recordedMs: 4000 }] }) });
    expect(await long.fillSaved()).toBe(1); // a longer part refused the same way is a loss
  });
  it('gives up the upload that is running, which stays to be done', async () => {
    let signal; answer = (_, s) => { signal = s; return new Promise((_resolve, reject) => s.addEventListener('abort', () => reject(new Error('aborted')))); };
    const log = seen(), session = m5(log); await session.start(); await session.pause(); await settle();
    expect(uploads).toHaveLength(1);
    await session.leave(); expect(signal.aborted).toBe(true); await settle();
    expect(session.resumeInfo().pending).toEqual([{ number: 1, offsetMs: 0, recordedMs: 0 }]); expect(log.failures).toEqual([]);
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
    expect(session.resumeInfo()).toMatchObject({ elapsedMs: 4200, segment: 1, pending: [{ number: 1, offsetMs: 0, recordedMs: 4200 }] });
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
  it.each([['told not to send', { transcribe: false }], ['unreachable', {}]])('finishes %s when that is accepted: the parts are gaps, and that is said', async (what, options) => {
    if (what === 'unreachable') vi.stubGlobal('fetch', async () => { throw new TypeError('no'); });
    const log = seen(), session = m5(log, { resumeFrom: from({ pending }) }); await session.finishSaved(options);
    expect(uploads).toEqual([]); expect(log.audio.at(-1).transcriptGaps).toBe(2); expect(log.failures.at(-1)).toContain('2 parts'); expect(log.stages.at(-1).stage).toBe('stopped');
  });
});

describe('M5: finishing and filling, interrupted', () => {
  const pending = [{ number: 2, offsetMs: 6000 }, { number: 3, offsetMs: 12_000 }];
  const stuck = { probe: options => new Promise((_r, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')))), upload: (_n, s) => new Promise((_r, reject) => s.addEventListener('abort', () => reject(new Error('x')))) };
  it.each([['fill', 'probe'], ['fill', 'upload'], ['finish', 'probe'], ['finish', 'upload']])('leaving during the %s, at its %s, ends nothing, writes off nothing, and waits for it', async (what, at) => {
    const usual = fetch.getMockImplementation();
    if (at === 'probe') fetch.mockImplementation((url, options) => (options.method === 'GET' ? stuck.probe(options) : usual(url, options))); else answer = stuck.upload;
    const log = seen(), session = m5(log, { resumeFrom: from({ pending }) }), order = [], accept = vi.fn(() => true);
    const work = (what === 'fill' ? session.fillSaved() : session.finishSaved({ accept })).then(value => { order.push('work'); return value; }, () => order.push('work failed'));
    await settle(); await session.leave().then(() => order.push('left')); await work;
    expect(order).toEqual(['work', 'left']); expect(accept).not.toHaveBeenCalled();
    expect(log.stages.map(s => s.stage)).toEqual(what === 'fill' ? [] : ['finalizing']); expect(log.failures).toEqual([]); expect(log.audio).toEqual([]);
    expect(session.resumeInfo().pending).toEqual(pending); if (what === 'finish') expect(await work).toBe(false);
  });
  it.each([['unreachable', 2], ['half answered', 1]])('finishing while the server is %s asks about what is left, and "no" ends nothing', async (how, left) => {
    if (how === 'unreachable') vi.stubGlobal('fetch', async () => { throw new TypeError('no'); }); else answer = async number => (number === 2 ? Response.json(passage(2)) : new Response('', { status: 500 }));
    const log = seen(), session = m5(log, { resumeFrom: from({ pending }) }), accept = vi.fn(() => false);
    expect(await session.finishSaved({ accept })).toBe(false); expect(accept).toHaveBeenCalledWith(left);
    expect(log.stages.map(s => s.stage)).toEqual(['finalizing']); expect(session.resumeInfo().pending).toHaveLength(left);
  });
  it('asks nothing when everything was transcribed', async () => { const accept = vi.fn(); expect(await m5(seen(), { resumeFrom: from({ pending }) }).finishSaved({ accept })).toBe(true); expect(accept).not.toHaveBeenCalled(); });
  it('leaving while the question is open ends nothing, whatever the answer', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('no'); });
    let reply; const log = seen(), session = m5(log, { resumeFrom: from({ pending }) }), work = session.finishSaved({ accept: () => new Promise(resolve => { reply = resolve; }) });
    await settle(); const leaving = session.leave(); reply(true); await leaving;
    expect(await work).toBe(false); expect(log.stages.map(s => s.stage)).toEqual(['finalizing']);
  });
  it('a second fill or finish does nothing', async () => {
    const session = m5(seen(), { resumeFrom: from({ pending }) }), first = session.fillSaved();
    expect(await session.fillSaved()).toBeGreaterThan(0); expect(await session.finishSaved()).toBe(false); await first; expect(uploads.map(u => u.number)).toEqual([2, 3]);
  });
  it.each(['probe', 'upload', 'question'])('Stop pressed while a saved recording is being finished (%s) does not end it another way', async at => {
    let go; const gate = new Promise(resolve => { go = resolve; }), usual = fetch.getMockImplementation();
    if (at === 'probe') fetch.mockImplementation(async (url, options) => { if (options.method === 'GET') await gate; return usual(url, options); });
    else if (at === 'upload') answer = async number => { await gate; return Response.json(passage(number)); };
    else vi.stubGlobal('fetch', async () => { throw new TypeError('no'); });
    const log = seen(), session = m5(log, { resumeFrom: from({ pending }) }), accept = vi.fn(() => gate.then(() => false));
    const work = session.finishSaved({ accept }); await settle();
    const stop = session.stop(); await settle(); expect(log.stages.map(s => s.stage)).toEqual(['finalizing']);
    go(); await Promise.all([work, stop]);
    expect(log.stages.filter(s => s.stage === 'stopped')).toHaveLength(at === 'question' ? 0 : 1); expect(log.failures.join()).not.toContain('gaps');
    expect(session.resumeInfo().pending).toEqual(at === 'question' ? pending : []);
  });
  it('what is stored with a finished slice says that it has no words yet, so a crash right after the cut loses none', async () => {
    const reports = [], session = m5(seen(), { onAudio: () => reports.push(session.resumeInfo().pending.map(p => p.number)) });
    answer = () => new Promise(() => {}); await session.start(); recorders[0].stop(); await settle();
    expect(reports[0]).toEqual([1]); expect(session.resumeInfo().pending.map(p => p.number)).toEqual([1, 2]); session.cancel();
  });
  it('finishing makes another engine\'s unconfirmed words words, also when the parts hold none', async () => {
    answer = async () => Response.json({ segments: [] });
    const log = seen(); await m5(log, { resumeFrom: from({ provider: 'soniox', base: 2, pending }) }).finishSaved();
    expect(log.transcript.finalTokens).toHaveLength(2); expect(log.stages.at(-1).stage).toBe('stopped');
  });
  it('a slice that handed over nothing is not a part without words', async () => {
    const log = seen(), session = m5(log); await session.start(); recorders[0].hand = () => {}; await session.stop();
    expect(session.resumeInfo().pending).toEqual([]);
  });
  it('a failed part does not say that a recording continues', async () => {
    answer = async () => new Response('', { status: 500 }); const log = seen(); await m5(log, { resumeFrom: from({ pending }) }).fillSaved();
    expect(log.failures[0]).toContain('Trying this part once more'); expect(log.failures.join()).not.toContain('Recording continues');
  });
  it('the time to the first words is not counted from 1970', async () => {
    const metrics = []; await m5(seen(), { resumeFrom: from({ pending }), onMetrics: m => metrics.push(m) }).fillSaved(); expect(metrics[0].ttftMs).toBeLessThan(60_000);
  });
  it.each(['pausing', 'finalizing'])('a recorder that never ends does not keep leaving (%s) waiting for ever', async state => {
    vi.useFakeTimers(); vi.spyOn(Date, 'now').mockImplementation(() => now);
    const session = m5(seen()); await session.start(); recorders[0].stop = () => { recorders[0].state = 'inactive'; };
    void (state === 'pausing' ? session.pause() : session.stop()); await vi.advanceTimersByTimeAsync(1);
    const left = vi.fn(); void session.leave().then(left); await vi.advanceTimersByTimeAsync(5001); expect(left).toHaveBeenCalledTimes(1);
  });
  it('a recording that finished while the page was leaving stays finished', async () => {
    const log = seen(), session = m5(log); await session.start();
    let letGo; session.closeSlice = () => new Promise(resolve => { letGo = resolve; });
    const leaving = session.leave(); session.state = 'stopped'; letGo(); await leaving; expect(log.stages.at(-1).stage).toBe('recording');
  });
});

describe('M5: whose words are whose', () => {
  const words = speakers => ({ finalTokens: speakers.map((speaker, i) => ({ text: `w${i}`, speaker, startMs: i, endMs: i + 1 })), partialTokens: [], finalText: '', partialText: '' });
  it.each([[['1', '2'], 'tracker-1:1'], [['1', 'tracker-2:1'], 'tracker-3:1'], [['segment-1:1'], 'tracker-1:1']])('without a known tracker, "1" is never the "1" of earlier words %j', async (speakers, expected) => {
    const log = seen(), session = m5(log, { resumeFrom: from({ speakers: null, base: speakers.length, transcript: words(speakers) }) }); await session.start(); await session.stop();
    expect(log.transcript.finalTokens.at(-1).speaker).toBe(expected);
    const again = m5(seen(), { resumeFrom: from({ speakers: session.resumeInfo().speakers, transcript: log.transcript, base: speakers.length }) });
    expect([...again.trackingEpochs.values()]).toEqual([...session.trackingEpochs.values()]);
  });
  it('with no earlier words, the first tracker keeps its plain labels', async () => {
    const log = seen(), session = m5(log, { resumeFrom: from({ speakers: null, transcript: words([]) }) }); await session.start(); await session.stop();
    expect(log.transcript.finalTokens.at(-1).speaker).toBe('1');
  });
  it('a line that already starts on its own line gets no empty one before it', async () => {
    const tokens = [{ text: 'A.', speaker: '1', startMs: 0, endMs: 1 }, { text: '\nC.', speaker: '1', startMs: 30_000, endMs: 31_000 }];
    const log = seen(); await m5(log, { resumeFrom: from({ base: 2, pending: [{ number: 2, offsetMs: 6000 }], transcript: { finalTokens: tokens, partialTokens: [], finalText: '', partialText: '' } }) }).fillSaved();
    expect(log.transcript.finalText).toBe('A.\nSlice 2.\nC.');
  });
  it('M5, then the other engine, then M5 keeps the M5\'s tracker', async () => {
    const cloud = new CloudConversationSession({ SessionClass: class {}, resumeFrom: from() });
    const session = m5(seen(), { resumeFrom: from({ speakers: cloud.resumeInfo().speakers }) }); await session.start(); await session.stop();
    expect(uploads[0].session).toBe('before');
  });
  it('puts a late slice in its place among another engine\'s words, without changing them', async () => {
    const base = [{ text: 'Be', speaker: 'a', startMs: 0, endMs: 10 }, { text: 'fore.', speaker: 'a', startMs: 10, endMs: 20 }, { text: '\n', speaker: null, startMs: null, endMs: null }, { text: 'After.', speaker: 'segment-4:a', startMs: 20_000, endMs: 21_000 }];
    const log = seen(), session = m5(log, { resumeFrom: from({ base: 4, pending: [{ number: 2, offsetMs: 6000 }], transcript: { finalTokens: base, partialTokens: [], finalText: '', partialText: '' } }) });
    await session.fillSaved();
    expect(log.transcript.finalText).toBe('Before.\nSlice 2.\nAfter.');
    for (const token of base) expect(log.transcript.finalTokens).toContainEqual(token);
    expect(log.transcript.finalTokens.map(t => t.startMs).filter(v => v !== null)).toEqual([0, 10, 6000, 20_000]);
    expect(session.resumeInfo().base).toBe(log.transcript.finalTokens.length); // and nothing is moved by the next session
  });
  it('several passages among another engine\'s words make no empty lines, and later sessions change nothing', async () => {
    answer = async () => Response.json({ segments: [{ start: 0, end: 1, text: 'P1.', speaker: '1' }, { start: 2, end: 3, text: 'P2.', speaker: '1' }] });
    const tokens = [{ text: 'Slice 1.', speaker: '1', startMs: 0, endMs: 1000 }, { text: '\n', speaker: null, startMs: null, endMs: null }, { text: 'Hel', speaker: 'a', startMs: 30_000, endMs: 30_100 }, { text: 'lo', speaker: 'a', startMs: 30_100, endMs: 30_200 }];
    const log = seen(), session = m5(log, { resumeFrom: from({ base: 4, pending: [{ number: 2, offsetMs: 6000 }], transcript: { finalTokens: tokens, partialTokens: [], finalText: '', partialText: '' } }) });
    await session.fillSaved(); expect(log.transcript.finalText).toBe('Slice 1.\nP1.\nP2.\nHello');
    const info = session.resumeInfo(), again = m5(seen(), { resumeFrom: from({ base: info.base, transcript: log.transcript }) });
    expect(again.merged()).toEqual(log.transcript.finalTokens);
  });
  it('a passage before everything another engine said starts the text', async () => {
    const tokens = [{ text: 'Later.', speaker: 'a', startMs: 30_000, endMs: 31_000 }];
    const log = seen(); await m5(log, { resumeFrom: from({ base: 1, pending: [{ number: 1, offsetMs: 0 }], transcript: { finalTokens: tokens, partialTokens: [], finalText: '', partialText: '' } }) }).fillSaved();
    expect(log.transcript.finalText).toBe('Slice 1.\nLater.');
  });
  it('filling another engine\'s recording does not make it the M5\'s; recording on it does', async () => {
    const options = { provider: 'soniox', pending: [{ number: 2, offsetMs: 6000 }] };
    const filled = m5(seen(), { resumeFrom: from(options) }); await filled.fillSaved(); expect(filled.resumeInfo().provider).toBe('soniox');
    const recorded = m5(seen(), { resumeFrom: from(options) }); await recorded.start(); expect(recorded.resumeInfo().provider).toBe('m5_tailnet'); recorded.cancel();
    expect(m5(seen()).resumeInfo().provider).toBe('m5_tailnet');
  });
  it('carries the other engine\'s counted time through', async () => { const session = m5(seen(), { resumeFrom: from({ countedMs: 7000 }) }); expect(session.resumeInfo().countedMs).toBe(7000); });
});

describe('the other engine', () => {
  function cloud(extra = {}) {
    const inner = [], log = seen();
    class Session { constructor(callbacks) { this.callbacks = callbacks; this.end = how => this.callbacks.onStage({ stage: 'stopped', startedAt: now, ...how }); this.stop = vi.fn(async () => { this.callbacks.onAudio({ blob: new Blob(['a']), mimeType: 'audio/webm', complete: true }); this.callbacks.onStage({ stage: 'stopped', startedAt: now }); }); this.cancel = vi.fn(() => this.callbacks.onStage({ stage: 'cancelled', startedAt: now })); inner.push(this); }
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
  it('unconfirmed words of a resumed part are a new line from the start, and no line is ever empty', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox', elapsedMs: 0, countedMs: 0 }) }); await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
    const say = (final, partial) => f.inner.at(-1).callbacks.onTranscript({ finalTokens: final, partialTokens: partial, partialText: '' });
    say([], []); expect(f.log.transcript.finalText).toBe('Slice 1.\nSlice 2.');
    say([], [{ text: 'Un', speaker: '1', startMs: 0, endMs: 1 }]); expect(f.log.transcript.finalText).toBe('Slice 1.\nSlice 2.\n');
    await f.session.pause(); await f.session.resume();
    say([{ text: 'Sure.', speaker: '1', startMs: 0, endMs: 1 }], []); expect(f.log.transcript.finalText).toBe('Slice 1.\nSlice 2.\nSure.');
  });
  it('with no time left it refuses and ends nothing', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox', elapsedMs: 50_000, countedMs: 50_000 }) });
    await expect(f.session.start({ transcribe: true, maxSessionSeconds: 60 })).rejects.toThrow('duration limit');
    expect(f.inner).toEqual([]); expect(f.log.stages).toEqual([]);
  });
  it('counts only its own time: twenty minutes on the M5 leave all of it', async () => {
    const f = cloud({ resumeFrom: from({ elapsedMs: 1_200_000, countedMs: 0 }) }); await f.session.start({ transcribe: true, maxSessionSeconds: 300 });
    expect(f.inner[0].options.maxSessionSeconds).toBe(300); now += 100_000; await f.session.pause();
    expect(f.session.resumeInfo()).toMatchObject({ elapsedMs: 1_300_000, countedMs: 100_000 });
    f.inner.length = 0; await f.session.resume(); expect(f.inner[0].options.maxSessionSeconds).toBe(200);
  });
  it('a limit reached in the middle of a live conversation still ends it, as before', async () => {
    const f = cloud(); await f.session.start({ transcribe: true, maxSessionSeconds: 60 }); now += 50_000; await f.session.pause(); await f.session.resume();
    expect(f.log.stages.at(-1)).toMatchObject({ stage: 'stopped' });
  });
  it('keeps what the M5 never transcribed, and who its speakers were, for a later session on it; at Stop it is said', async () => {
    const f = cloud({ resumeFrom: from({ gaps: 1, pending: [{ number: 3, offsetMs: 1 }] }), onFailure: failure => f.log.failures.push(failure.message) });
    await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
    expect(f.session.resumeInfo()).toMatchObject({ gaps: 1, pending: [{ number: 3, offsetMs: 1 }], speakers: { sessionId: 'before', epochs: ['epoch-0', 'epoch-1'] } });
    await f.session.stop();
    expect(f.log.audio.at(-1).transcriptGaps).toBe(2); expect(f.log.failures).toEqual([expect.stringContaining('2 parts')]);
  });
  it('a recording without gaps reports none', async () => { const f = cloud(); await f.session.start({ transcribe: true, maxSessionSeconds: 60 }); await f.session.stop(); expect(f.log.audio.at(-1)).not.toHaveProperty('transcriptGaps'); });
  it('Finish ends it without a microphone or a request', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox' }) }); await f.session.finishSaved({ transcribe: true });
    expect(f.inner).toEqual([]); expect(f.log.stages.map(s => s.stage)).toEqual(['stopped']); expect(f.log.failures).toEqual([]); expect(f.log.audio.at(-1)).toMatchObject({ complete: true });
    expect(f.session.resumeInfo().provider).toBe('soniox');
  });
  it('at its time limit it pauses while earlier parts can still get their words, and Resume refuses instead of ending it', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox', elapsedMs: 0, countedMs: 0, pending: [{ number: 3, offsetMs: 1 }] }), onFailure: failure => f.log.failures.push(failure.message) });
    await f.session.start({ transcribe: true, maxSessionSeconds: 60 }); expect(f.session.waitingParts()).toBe(1);
    now += 55_000; f.inner[0].end({ limit: 'time', message: 'Recording stopped at its time limit. Nothing after that was recorded.' });
    expect(f.log.stages.at(-1)).toMatchObject({ stage: 'paused', limit: 'time', message: 'Recording stopped at its time limit. Nothing after that was recorded. It is paused, so that earlier parts can still get their words.' }); expect(f.log.failures).toEqual([]);
    await expect(f.session.resume()).rejects.toThrow('duration limit'); expect(f.log.stages.at(-1).stage).toBe('paused');
    await f.session.stop(); expect(f.log.stages.at(-1).stage).toBe('stopped'); expect(f.log.failures).toHaveLength(1);
  });
  it('a microphone that goes away with such parts left is said, and is no time limit', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox', elapsedMs: 0, countedMs: 0, pending: [{ number: 3, offsetMs: 1 }] }) });
    await f.session.start({ transcribe: true, maxSessionSeconds: 60 }); f.inner[0].end({ message: 'The microphone stopped, so the recording ended there. What was recorded until then is kept.' });
    expect(f.log.stages.at(-1).limit).toBeUndefined(); expect(f.log.stages.at(-1)).toMatchObject({ stage: 'paused', message: expect.stringMatching(/^The microphone stopped.*It is paused, so that earlier parts/) });
  });
  it('Pause with such parts is still a pause, and Stop a stop', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox', elapsedMs: 0, countedMs: 0, pending: [{ number: 3, offsetMs: 1 }] }) }); await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
    await f.session.pause(); expect(f.log.stages.at(-1).message).toContain('Resume to continue'); await f.session.resume();
    await f.session.stop(); expect(f.log.stages.at(-1).stage).toBe('stopped');
  });
  it('a resumed conversation that reaches its limit later ends like any other', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox', elapsedMs: 5000, countedMs: 5000 }) }); await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
    now += 45_000; await f.session.pause(); await f.session.resume(); expect(f.log.stages.at(-1).stage).toBe('stopped');
  });
  it('parts without words alone make the transcript incomplete', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox', elapsedMs: 0, countedMs: 0, pending: [{ number: 3, offsetMs: 1 }] }) }); await f.session.start({ transcribe: true, maxSessionSeconds: 60 });
    await f.session.pause(); expect(f.log.audio.at(-1).transcriptGaps).toBe(1);
  });
  it('without such parts the time limit ends it, as before', async () => {
    const f = cloud(); await f.session.start({ transcribe: true, maxSessionSeconds: 60 }); await f.inner[0].stop(); expect(f.log.stages.at(-1).stage).toBe('stopped');
  });
  it('finishing makes unconfirmed words words', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox' }) }); await f.session.finishSaved({ transcribe: true });
    expect(f.log.transcript.finalTokens).toHaveLength(2);
  });
  it('Finish with parts without words asks, and "no" ends nothing', async () => {
    const f = cloud({ resumeFrom: from({ provider: 'soniox', pending: [{ number: 3, offsetMs: 1 }] }) }), accept = vi.fn(() => false);
    expect(await f.session.finishSaved({ transcribe: true, accept })).toBe(false); expect(accept).toHaveBeenCalledWith(1); expect(f.log.stages).toEqual([]);
    expect(await f.session.finishSaved({ transcribe: true, accept: () => true })).toBe(true);
  });
  it('leaving while the microphone is asked for again leaves the recording paused, not cancelled', async () => {
    const f = cloud(); await f.session.start({ transcribe: true, maxSessionSeconds: 60 }); await f.session.pause();
    f.session.SessionClass = class { constructor(c) { this.callbacks = c; this.cancel = vi.fn(() => this.callbacks.onStage({ stage: 'cancelled', startedAt: now })); f.inner.push(this); } async start() { this.callbacks.onStage({ stage: 'microphone', startedAt: now }); return new Promise(() => {}); } };
    void f.session.resume(); await settle(); await f.session.leave();
    expect(f.inner.at(-1).cancel).toHaveBeenCalledTimes(1); expect(f.log.stages.at(-1).stage).toBe('paused');
  });
  it('leaving before it records cancels, and a paused or finished one is left as it is', async () => {
    const f = cloud(); await f.session.leave(); expect(f.log.stages).toEqual([]);
    const g = cloud(); g.session.state = 'connecting'; g.session.current = { cancel: vi.fn() }; await g.session.leave(); expect(g.session.current.cancel).toHaveBeenCalledTimes(1);
    const h = cloud(); await h.session.start({ transcribe: true, maxSessionSeconds: 60 }); await h.session.pause(); const n = h.log.stages.length; await h.session.leave(); expect(h.log.stages).toHaveLength(n);
  });
});
