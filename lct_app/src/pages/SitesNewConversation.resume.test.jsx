// Test intent: tests/intent/pause-and-resume.md. The real page, archive and resume rules; stand-in engines and store.
// The engines themselves: services/cloud/sessionResume.test.js. A real recorder and store: e2e-sites/recording-resume.spec.js.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { vi.stubEnv('VITE_STT_EDGE_URL', 'https://box.tail4741ad.ts.net:5443/v1/audio/transcriptions'); });
const fixture = vi.hoisted(() => ({ saved: null, writes: [], made: [], fail: {}, map: null, left: 0 }));
vi.mock('../services/cloud/localConversationStore.js', () => ({
  readLocalConversation: async () => { const value = fixture.saved; await fixture.reading; return value; },
  saveLocalConversation: async (snapshot, chunks = []) => { if (fixture.refuse) throw new Error('full'); fixture.chunks.push(...chunks); fixture.writes.push(snapshot); fixture.saved = { ...fixture.saved, ...snapshot, revision: `r${fixture.writes.length}`, audio: fixture.saved?.audio ?? null }; return fixture.saved.revision; },
}));
vi.mock('../components/recording/RecordingConversationMap.jsx', async importOriginal => { const { default: Real } = await importOriginal(); return { default: props => { fixture.map = props; return fixture.realMap ? <Real {...props} /> : null; } }; });
vi.mock('../components/recording/ConversationServiceStatus.jsx', () => ({ default: ({ voice }) => { fixture.health.push(voice); return null; } }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => null }));
const engine = kind => class {
  constructor(options) { Object.assign(this, options, { kind, options, state: 'idle', calls: [] }); fixture.made.push(this); }
  resumeInfo() { return this.info || { v: 1, provider: kind === 'm5' ? 'm5_tailnet' : 'soniox', elapsedMs: 20_000, segment: 2, base: 0, gaps: 0, pending: this.pending || [], speakers: null }; }
  async start(options) {
    this.calls.push(['start', options]); this.state = 'microphone'; this.onStage({ stage: 'microphone', startedAt: 1 });
    if (fixture.prompt) { await fixture.prompt; return; }
    if (fixture.stopEarly) { this.state = 'cancelled'; this.onStage({ stage: 'cancelled', startedAt: 1 }); return; }
    if (fixture.fail[kind]) { this.state = 'error'; this.onStage({ stage: 'error', startedAt: 1 }); throw Object.assign(new Error(`${kind} failed`), { canTryNext: kind === 'm5' }); }
    this.state = 'recording'; this.onStage({ stage: 'recording', startedAt: 1 });
  }
  waitingParts() { return fixture.waiting; }
  async pause() { this.calls.push(['pause']); this.onStage({ stage: 'paused', startedAt: 1 }); }
  async stop() { this.calls.push(['stop']); if (this.state === 'microphone') { this.state = 'cancelled'; this.onStage({ stage: 'cancelled', startedAt: 1 }); return; } this.onStage({ stage: 'stopped', startedAt: 1 }); }
  leave() { this.calls.push(['leave']); return Promise.resolve(fixture.gone).then(() => { this.onAudioChunk({ segment: 9, index: 0, blob: new Blob(['late']), mimeType: 'audio/webm' }); this.onStage({ stage: 'paused', startedAt: 1 }); }); }
  cancel() { this.calls.push(['cancel']); }
  async fillSaved() { this.calls.push(['fill']); if (fixture.flaky) this.onFailure(Object.assign(new Error('flaky, retrying'), { recoverable: true })); await fixture.hold; if (fixture.fail.fill) throw new Error('cannot be reached'); this.pending = []; if (!fixture.silent) this.onTranscript({ finalTokens: [{ text: 'Filled.', startMs: 0, endMs: 1 }], partialTokens: [], finalText: 'Filled.', partialText: '' }); return 0; }
  async finishSaved(options) { if (kind === 'cloud') this.onTranscript({ finalTokens: [{ text: 'Words.', startMs: 0, endMs: 1 }], partialTokens: [], finalText: 'Words.', partialText: '' }); this.calls.push(['finish', { transcribe: options.transcribe }]); await fixture.hold; if (fixture.left && !await options.accept(fixture.left)) return false; this.state = 'stopped'; this.onStage({ stage: 'stopped', startedAt: 1 }); return true; }
};
vi.mock('../services/cloud/m5TailnetLiveSession.js', () => ({ M5TailnetLiveSession: class { constructor(o) { return new (engine('m5'))(o); } } }));
vi.mock('../services/cloud/cloudConversationSession.js', () => ({ CloudConversationSession: class { constructor(o) { return new (engine('cloud'))(o); } } }));
import SitesNewConversation from './SitesNewConversation.jsx';
import { rememberMapConsent } from '../services/cloud/mapConsent.js';
import { SitesRuntimeContext } from '../contexts/SitesRuntimeContext';

const ID = '00000000-0000-4000-8000-0000000000aa', BOX = 'm5_tailnet:https://box.tail4741ad.ts.net:5443';
const audio = () => { const segments = [1, 2].map(number => ({ number, blob: new Blob([`p${number}`]), mimeType: 'audio/webm', complete: true, chunks: 6 })); return { ...segments[1], segments, complete: true }; };
const record = (extra = {}, recording = {}, resume = {}) => ({ id: ID, revision: 'r0', updatedAt: 5, stage: 'paused', title: 't', map: null, segments: [{ number: 1 }, { number: 2 }], audio: audio(),
  recording: { id: ID, startedAt: 1, transcribe: true, retention: 'local', recipients: [BOX], ...recording },
  transcript: { finalText: 'Words.', finalTokens: [{ text: 'Words.', speaker: '1', startMs: 0, endMs: 2000 }], partialTokens: [], partialText: '' },
  resume: { v: 1, provider: 'm5_tailnet', elapsedMs: 12_000, segment: 2, base: 0, gaps: 0, pending: [], speakers: null, ...resume }, ...extra });
const runtime = (speech, extra = {}) => ({ credentialsReady: true, keys: {}, preferences: { speech, map: ['openrouter'], models: {}, guidance: '', mapChain: [], ...extra } });
let root, host, soniox;
const methods = Object.fromEntries(['showModal', 'close'].map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]));
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); soniox = true;
  Object.assign(fixture, { saved: record(), refuse: false, chunks: [], writes: [], made: [], fail: {}, map: null, waiting: 0, gone: null, realMap: false, hold: null, left: 0, reading: null, stopEarly: false, prompt: null, flaky: false, silent: false, health: [] });
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.open = false; } });
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:x'; static revokeObjectURL = () => {}; });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } }); vi.stubGlobal('MediaRecorder', class {});
  vi.stubGlobal('fetch', vi.fn(async path => new Response(JSON.stringify(path.includes('soniox/status') ? { enabled: soniox, max_session_seconds: 300 } : { enabled: false, configured: false }), { status: 200, headers: { 'content-type': 'application/json' } })));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  for (const [name, value] of Object.entries(methods)) if (value) Object.defineProperty(HTMLDialogElement.prototype, name, value); else delete HTMLDialogElement.prototype[name];
});
const settle = (ms = 0) => act(async () => new Promise(resolve => setTimeout(resolve, ms)));
async function open(value = runtime(['m5_tailnet']), path = `/new?local=${ID}`) {
  await act(async () => root.render(<SitesRuntimeContext.Provider value={value}><MemoryRouter initialEntries={[path]}><SitesNewConversation /></MemoryRouter></SitesRuntimeContext.Provider>));
  await settle(20); await settle(20);
}
const button = name => [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent) === name);
const press = async name => { await act(async () => button(name).click()); await settle(20); };
const agree = async name => { await act(async () => host.querySelector('dialog input[type=checkbox]').click()); await act(async () => [...host.querySelectorAll('dialog button')].find(b => b.textContent === name).click()); await settle(20); };
const last = () => fixture.made.at(-1);

describe('opening', () => {
  it('shows what is saved, offers Resume and Finish, opens no microphone and writes nothing', async () => {
    await open(); await settle(300);
    expect(host.textContent).toContain('Paused · 0:12 saved'); expect(host.textContent).not.toContain('Interrupted');
    expect(button('Resume recording').disabled).toBe(false); expect(button('Finish recording')).toBeTruthy(); expect(button('Start session')).toBeUndefined();
    expect(fixture.made).toEqual([]); expect(fixture.writes).toEqual([]); expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });
  it.each([
    ['interrupted', record({ stage: 'recording' }), ['Interrupted · 0:12 saved', 'up to about a second']],
    ['older', record({ stage: 'cancelled', resume: undefined }), ['Interrupted · 0:03 saved', 'up to about six seconds']],
    ['with parts without words', record({}, {}, { pending: [{ number: 2, offsetMs: 6000 }] }), ['One part was saved without words.']],
    ['with a silent end on the other engine', record({ stage: 'recording' }, {}, { provider: 'soniox' }), ['The last 0:10 of the saved audio may have no words']],
    ['with gaps that stay', record({}, {}, { gaps: 2 }), ['2 parts stay without words.']],
  ])('says it: %s', async (_, saved, texts) => {
    fixture.saved = saved; await open();
    for (const text of texts) expect(host.textContent).toContain(text);
  });
  it('a paused recording on the other engine does not warn about its end', async () => {
    fixture.saved = record({}, {}, { provider: 'soniox' }); await open(); expect(host.textContent).not.toContain('may have no words');
  });
  it('a finished recording, and one that is no recording, offer Start', async () => {
    for (const saved of [record({ stage: 'stopped' }), record({ audio: null, segments: [] })]) {
      fixture.saved = saved; await open(); expect(button('Start session')).toBeTruthy(); expect(fixture.map?.saving ?? false).toBe(false); expect(button('Resume recording')).toBeUndefined();
      await act(async () => root.unmount()); root = createRoot(host);
    }
  });
  it('explains itself when another tab has it, changes nothing, and takes over when that one closes', async () => {
    let grant; const asked = [];
    navigator.locks = { request: (name, options, callback) => { asked.push([name, options.ifAvailable]); return options.ifAvailable ? Promise.resolve(callback(null)) : new Promise((resolve, reject) => { grant = () => resolve(callback({ name })); options.signal.addEventListener('abort', () => reject(new Error('gone'))); }); } };
    await open();
    expect(host.textContent).toContain('open in another tab'); expect(button('Resume recording')).toBeUndefined(); expect(button('Finish recording')).toBeUndefined();
    expect(fixture.map.saving).toBe(true); // no map can be made here, because it could not be kept
    fixture.map.onMapChange({ conversation_id: ID, graph_data: [] }); await settle(300); expect(fixture.writes).toEqual([]);
    fixture.saved = record({}, {}, { elapsedMs: 30_000 });
    await act(async () => { grant(); await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(host.textContent).toContain('Paused · 0:30 saved'); expect(button('Resume recording')).toBeTruthy();
    expect(asked).toEqual([[`lct-recording:${ID}`, true], [`lct-recording:${ID}`, undefined]]);
  });
  it('taking over counts the map attempts that were already used', async () => {
    let grant; fixture.realMap = true; fixture.saved = record({ mapAttempts: 5 });
    navigator.locks = { request: (name, options, callback) => (options.ifAvailable ? Promise.resolve(callback(null)) : new Promise((resolve, reject) => { grant = () => resolve(callback({ name })); options.signal.addEventListener('abort', () => reject(new Error('gone'))); })) };
    await open(); await act(async () => { grant(); await new Promise(resolve => setTimeout(resolve, 20)); }); await settle(50);
    expect(host.textContent).toContain('5 attempts used'); await settle(300); expect(fixture.writes).toEqual([]);
  });
});

describe('Resume', () => {
  it('goes on with the same conversation on the same server, without asking again', async () => {
    await open(); await press('Resume recording');
    expect(host.querySelector('dialog')).toBeNull(); expect(fixture.made).toHaveLength(1);
    expect(last()).toMatchObject({ kind: 'm5', resumeFrom: { segment: 2, elapsedMs: 12_000, provider: 'm5_tailnet' } });
    expect(last().calls[0][0]).toBe('start'); await settle(300);
    expect(fixture.writes.at(-1)).toMatchObject({ id: ID, stage: 'recording', recording: { id: ID, startedAt: 1, recipients: [BOX] }, resume: { v: 1, provider: 'm5_tailnet', elapsedMs: 20_000 } });
    expect(host.textContent).not.toContain('Paused ·'); expect(button('Stop recording')).toBeTruthy();
  });
  it('keeps using Soniox for a Soniox recording even where the M5 is first, and passes the limit on', async () => {
    fixture.saved = record({}, { recipients: ['soniox'] }, { provider: 'soniox' });
    await open(runtime(['m5_tailnet', 'soniox'])); await press('Resume recording');
    expect(host.querySelector('dialog')).toBeNull(); expect(last().kind).toBe('cloud');
    expect(last().calls[0][1]).toMatchObject({ transcribe: true, maxSessionSeconds: 300 }); expect(last().resumeFrom.elapsedMs).toBe(12_000);
  });
  it.each([
    ['the M5 at another address', record(), runtime(['m5_tailnet'], { m5TailnetUrl: 'https://other.tail4741ad.ts.net/v1/audio/transcriptions' }), 'other.tail4741ad.ts.net'],
    ['another provider', record(), runtime(['soniox']), 'Audio goes to Soniox'],
    ['a recording whose destination was never kept', record({}, { recipients: undefined }), runtime(['m5_tailnet']), 'box.tail4741ad.ts.net'],
  ])('asks first for %s, even when this browser agreed to it before', async (_, saved, value, shown) => {
    localStorage.setItem('lct.recording_consent.v1', JSON.stringify({ version: 1, recipients: [BOX, 'soniox', 'm5_tailnet:https://other.tail4741ad.ts.net'], agreedAt: 1 }));
    fixture.saved = saved; await open(value); await press('Resume recording');
    expect(host.querySelector('dialog').textContent).toContain(shown); expect(fixture.made).toEqual([]); expect(fixture.writes).toEqual([]);
    await agree('Resume recording');
    expect(fixture.made).toHaveLength(1); await settle(300);
    expect(fixture.writes.at(-1).recording.recipients).toEqual(expect.arrayContaining(saved.recording.recipients || []));
    expect(fixture.writes.at(-1).recording.recipients.length).toBeGreaterThan((saved.recording.recipients || []).length);
  });
  it('uses Soniox as a fallback only when that was agreed to for this recording', async () => {
    fixture.fail = { m5: true };
    await open(runtime(['m5_tailnet', 'soniox'])); await press('Resume recording');
    expect(fixture.made.map(m => m.kind)).toEqual(['m5']); expect(host.textContent).toContain('m5 failed');
    await act(async () => root.unmount()); root = createRoot(host); fixture.made = []; fixture.saved = record({}, { recipients: [BOX, 'soniox:fallback'] });
    await open(runtime(['m5_tailnet', 'soniox'])); await press('Resume recording');
    expect(fixture.made.map(m => m.kind)).toEqual(['m5', 'cloud']); expect(last().resumeFrom.segment).toBe(2);
  });
  it('that fails leaves the recording paused as it was, and can be tried again', async () => {
    fixture.fail = { m5: true }; await open(); await press('Resume recording'); await settle(300);
    expect(host.textContent).toContain('m5 failed'); expect(host.textContent).toContain('Paused · 0:12 saved');
    expect(fixture.writes.map(w => w.stage)).not.toContain('error'); expect(fixture.writes.map(w => w.stage)).not.toContain('microphone');
    fixture.fail = {}; await press('Resume recording'); expect(fixture.made).toHaveLength(2); expect(last().state).toBe('recording'); expect(host.textContent).not.toContain('m5 failed');
  });
  it('refuses when the stored copy changed since, before any microphone', async () => {
    await open(); fixture.saved = { ...fixture.saved, revision: 'someone-else' };
    await press('Resume recording');
    expect(fixture.made).toEqual([]); expect(host.textContent).toContain('changed in another tab');
  });
  it('reads the store again: a part that appeared since is counted', async () => {
    await open(); fixture.saved = { ...fixture.saved, audio: { ...audio(), segments: [...audio().segments, { ...audio().segments[1], number: 7 }] } };
    await press('Resume recording'); expect(last().resumeFrom.segment).toBe(7);
  });
  it('an audio-only recording goes on without asking and without a destination', async () => {
    fixture.saved = record({}, { transcribe: false, recipients: [] }, { provider: null });
    await open(runtime(['soniox'])); await press('Resume recording');
    expect(host.querySelector('dialog')).toBeNull(); expect(last().calls[0][1]).toEqual({ transcribe: false, maxSessionSeconds: 300 });
  });
  it('says why when transcription is closed, and starts nothing', async () => {
    soniox = false; fixture.saved = record({}, { recipients: ['soniox'] }, { provider: 'soniox' });
    await open(runtime(['soniox'])); await press('Resume recording');
    expect(fixture.made).toEqual([]); expect(host.textContent).toContain('Transcription is not available now'); expect(host.textContent).toContain('Paused · 0:12 saved');
  });
  it.each(['Finish recording', 'Transcribe now'])('%s pressed while Resume is still reading does nothing: one session, one microphone', async other => {
    let read; fixture.saved = record({}, {}, { pending: [{ number: 2, offsetMs: 6000 }] }); await open();
    fixture.reading = new Promise(resolve => { read = resolve; });
    const second = button(other);
    await press('Resume recording'); await act(async () => second.click());
    await act(async () => { read(); }); await settle(20);
    expect(fixture.made).toHaveLength(1); expect(last().calls.map(c => c[0])).toEqual(['start']);
  });
  it('stopped before it recorded, it is paused as before', async () => {
    fixture.stopEarly = true; await open(); await press('Resume recording');
    expect(host.textContent).toContain('Paused · 0:12 saved'); expect(button('Finish recording')).toBeTruthy();
    fixture.stopEarly = false; await press('Resume recording'); expect(last().state).toBe('recording');
  });
  it('Stop while the microphone is still asked for: paused as before, at once, and it can be tried again', async () => {
    let answer; fixture.prompt = new Promise(resolve => { answer = resolve; });
    await open(); await press('Resume recording'); expect(host.textContent).not.toContain('Paused ·');
    await press('Stop recording');
    expect(host.textContent).toContain('Paused · 0:12 saved'); expect(button('Finish recording')).toBeTruthy(); expect(button('Start session')).toBeUndefined();
    await settle(300); expect(fixture.writes.map(w => w.stage)).not.toContain('cancelled');
    fixture.prompt = null; await press('Resume recording'); expect(fixture.made).toHaveLength(2); expect(last().state).toBe('recording');
    answer(); await settle(20); expect(last().state).toBe('recording'); expect(button('Stop recording')).toBeTruthy();
  });
  it.each(['Finish recording', 'Transcribe now'])('a first Resume that ends late unlocks nothing: %s cannot start beside the second', async other => {
    let first, read; fixture.prompt = new Promise(resolve => { first = resolve; }); fixture.saved = record({}, {}, { pending: [{ number: 2, offsetMs: 6000 }] });
    await open(); await press('Resume recording'); await press('Stop recording');
    fixture.prompt = null; fixture.reading = new Promise(resolve => { read = resolve; });
    await press('Resume recording'); await act(async () => { first(); }); await settle(20);
    await act(async () => button(other)?.click()); await act(async () => { read(); }); await settle(40);
    expect(fixture.made).toHaveLength(2); expect(last().calls.map(c => c[0])).toEqual(['start']); expect(last().state).toBe('recording');
    await act(async () => root.unmount()); root = createRoot(host); expect(last().calls.at(-1)).toEqual(['leave']);
  });
  it('Stop before it records asks nothing and records nothing', async () => {
    const confirm = vi.spyOn(window, 'confirm'); fixture.waiting = 1; fixture.prompt = new Promise(() => {});
    await open(); await press('Resume recording'); await press('Stop recording');
    expect(confirm).not.toHaveBeenCalled(); expect(last().calls.at(-1)).toEqual(['stop']); expect(host.textContent).toContain('Paused · 0:12 saved');
  });
  it('after the fallback records, the saved view is gone', async () => {
    fixture.fail = { m5: true }; fixture.saved = record({}, { recipients: [BOX, 'soniox:fallback'] });
    await open(runtime(['m5_tailnet', 'soniox'])); await press('Resume recording');
    expect(last()).toMatchObject({ kind: 'cloud', state: 'recording' }); expect(host.textContent).not.toContain('Paused ·');
    await press('Stop recording'); expect(button('Start session')).toBeTruthy(); expect(host.textContent).not.toContain('Paused ·');
  });
  it('does not record on top of a save that failed: it is tried again first', async () => {
    fixture.saved = record({}, {}, { pending: [{ number: 2, offsetMs: 6000 }] }); await open();
    fixture.refuse = true; await press('Transcribe now'); await settle(300); fixture.made = [];
    await press('Resume recording'); expect(fixture.made).toEqual([]); expect(host.textContent).toContain('could not be saved in this browser, so nothing was started');
    fixture.refuse = false; await press('Resume recording'); await settle(20);
    expect(last()).toMatchObject({ kind: 'm5', resumeFrom: { pending: [] } }); expect(fixture.writes.at(-1).transcript.finalText).toBe('Filled.');
  });
  it('Stop asks when it would make earlier parts final; "no" pauses', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true); fixture.waiting = 1;
    await open(); await press('Resume recording'); await press('Stop recording');
    expect(confirm.mock.calls[0][0]).toContain('without words for one part'); expect(last().calls.at(-1)).toEqual(['pause']);
    await press('Stop recording'); expect(last().calls.at(-1)).toEqual(['stop']);
  });
  it('a press of Resume is not carried on by a page that was hidden while it asked whether the M5 answers', async () => {
    let reply; const speech = { automatic: true, checkForStart: () => new Promise(resolve => { reply = resolve; }), check: async () => {}, watch: () => () => {} };
    const { SpeechDefaultContext } = await import('../contexts/SpeechDefaultContext.js');
    await act(async () => root.render(<SpeechDefaultContext.Provider value={speech}><SitesRuntimeContext.Provider value={runtime(['m5_tailnet'])}><MemoryRouter initialEntries={[`/new?local=${ID}`]}><SitesNewConversation /></MemoryRouter></SitesRuntimeContext.Provider></SpeechDefaultContext.Provider>));
    await settle(40); await press('Resume recording'); await act(async () => window.dispatchEvent(new Event('pagehide'))); await act(async () => { reply(); }); await settle(40);
    expect(fixture.made).toEqual([]);
    await press('Resume recording'); await act(async () => { reply(); }); await settle(40); expect(fixture.made).toHaveLength(1);
  });
  it('on the fallback says which earlier parts still have no words', async () => {
    fixture.fail = { m5: true }; fixture.saved = record({}, { recipients: [BOX, 'soniox:fallback'] }, { pending: [{ number: 2, offsetMs: 6000 }] });
    await open(runtime(['m5_tailnet', 'soniox'])); await press('Resume recording');
    expect(last().kind).toBe('cloud'); expect(host.textContent).toContain('One earlier part has no words yet');
  });
  it('with the real map panel, opening stores nothing and the attempts are not reset', async () => {
    fixture.realMap = true; fixture.saved = record({ mapAttempts: 5 }); await open(); await settle(400);
    expect(fixture.writes).toEqual([]); expect(host.textContent).toContain('5 attempts used');
  });
  it('what is stored with the recording is kept by a later save', async () => {
    fixture.saved = record({ mapAttempts: 4 }); await open();
    await act(async () => fixture.map.onMapChange({ conversation_id: ID, graph_data: [] })); await settle(300);
    expect(fixture.writes.at(-1)).toMatchObject({ mapAttempts: 4, resume: { v: 1, segment: 2 } });
  });
  it('map attempts go on counting, and opening does not store them', async () => {
    fixture.saved = record({ mapAttempts: 5 }); await open();
    expect(fixture.map.usedAttempts).toBe(5);
    await act(async () => fixture.map.onAttemptsChange(5)); await settle(300); expect(fixture.writes).toEqual([]);
    await act(async () => fixture.map.onAttemptsChange(6)); await settle(300); expect(fixture.writes.at(-1).mapAttempts).toBe(6);
  });
});

describe('Finish and Transcribe now', () => {
  const pending = { pending: [{ number: 2, offsetMs: 6000 }] };
  it('fills the gap on the same server and stays paused', async () => {
    fixture.saved = record({}, {}, pending); await open(); await press('Transcribe now'); await settle(300);
    expect(last().calls).toEqual([['fill']]); expect(host.textContent).toContain('Filled.'); expect(host.textContent).not.toContain('without words');
    expect(fixture.writes.at(-1)).toMatchObject({ stage: 'paused', resume: { pending: [] } }); expect(button('Resume recording')).toBeTruthy();
  });
  it('a failed fill is said and changes nothing', async () => {
    fixture.fail = { fill: true }; fixture.saved = record({}, {}, pending); await open(); await press('Transcribe now');
    expect(host.textContent).toContain('cannot be reached'); expect(host.textContent).toContain('One part was saved without words.');
  });
  it('after Transcribe now, Resume goes on; and an error that a retry repaired does not stay', async () => {
    fixture.flaky = true; fixture.saved = record({}, {}, pending); await open(); await press('Transcribe now'); await settle(20);
    expect(host.textContent).not.toContain('flaky'); await press('Resume recording'); expect(last().calls[0][0]).toBe('start'); expect(last().resumeFrom.pending).toEqual([]);
  });
  it('says nothing about a provider that nothing was sent to, and no time since 1970', async () => {
    fixture.saved = record({}, { recipients: ['soniox'] }, { provider: 'soniox' }); await open(runtime(['soniox'])); await press('Finish recording');
    expect(fixture.health.filter(Boolean)).toEqual([]);
    await act(async () => root.unmount()); root = createRoot(host); fixture.health = []; fixture.saved = record({}, {}, pending); await open(); await press('Transcribe now');
    expect(fixture.health.filter(Boolean).at(-1).detail).toMatch(/First words received in \d\.\d s/);
  });
  it('a part that held no words is done all the same', async () => {
    fixture.silent = true; fixture.saved = record({}, {}, pending); await open(); await press('Transcribe now'); await settle(300);
    expect(fixture.writes.at(-1).resume.pending).toEqual([]); expect(host.textContent).not.toContain('without words');
  });
  it('an upload that failed and was repaired at Stop leaves no error', async () => {
    await open(); await press('Resume recording'); await act(async () => last().onFailure(Object.assign(new Error('flaky, retrying'), { recoverable: true })));
    expect(host.textContent).toContain('flaky'); await press('Stop recording'); expect(host.textContent).not.toContain('flaky');
  });
  it('after Finish, Start begins a new conversation', async () => {
    await open(); await press('Finish recording'); await settle(300); await press('Start session'); if (host.querySelector('dialog')) await agree('Start transcription');
    expect(last().calls[0][0]).toBe('start'); expect(last().resumeFrom).toBeUndefined();
  });
  it('while it is being finished, Stop cannot be pressed', async () => {
    let done; fixture.hold = new Promise(resolve => { done = resolve; }); fixture.saved = record({}, {}, pending); await open(); await press('Finish recording');
    await act(async () => last().onStage({ stage: 'finalizing', startedAt: 1 })); expect(button('Stop recording').disabled).toBe(true);
    done(); await settle(20); expect(button('Start session')).toBeTruthy();
  });
  it('Finish can be done without sending: refusing the new destination offers it', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    fixture.saved = record({}, {}, pending); await open(runtime(['m5_tailnet'], { m5TailnetUrl: 'https://other.tail4741ad.ts.net/v1/audio/transcriptions' }));
    const cancel = async () => { await act(async () => [...host.querySelectorAll('dialog button')].find(b => b.textContent === 'Cancel').click()); await settle(20); };
    await press('Finish recording'); await cancel(); expect(confirm).toHaveBeenCalledTimes(1); expect(fixture.made).toEqual([]);
    await press('Finish recording'); await cancel(); expect(last().calls).toEqual([['finish', { transcribe: false }]]);
    expect(host.querySelector('dialog')).toBeNull();
  });
  it('refusing the new destination for Resume or Transcribe asks nothing more', async () => {
    const confirm = vi.spyOn(window, 'confirm'); fixture.saved = record({}, {}, pending); await open(runtime(['m5_tailnet'], { m5TailnetUrl: 'https://other.tail4741ad.ts.net/v1/audio/transcriptions' }));
    for (const name of ['Transcribe now', 'Resume recording']) { await press(name); await act(async () => [...host.querySelectorAll('dialog button')].find(b => b.textContent === 'Cancel').click()); }
    expect(confirm).not.toHaveBeenCalled(); expect(fixture.made).toEqual([]);
  });
  it('Finish that leaves parts without words asks, and "no" leaves it paused', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true); fixture.left = 2;
    fixture.saved = record({}, {}, pending); await open(); await press('Finish recording'); await settle(20);
    expect(confirm.mock.calls[0][0]).toContain('without words for 2 parts'); expect(host.textContent).toContain('Paused · 0:12 saved'); expect(fixture.writes.map(w => w.stage)).not.toContain('stopped');
    await press('Finish recording'); await settle(300); expect(fixture.writes.at(-1).stage).toBe('stopped');
  });
  it('a finished recording with parts without words is not called complete when it is opened again', async () => {
    fixture.saved = record({ stage: 'stopped' }, {}, pending); await open(); expect(fixture.map.source.complete).toBe(false);
    await act(async () => root.unmount()); root = createRoot(host); fixture.saved = record({ stage: 'stopped' }); await open(); expect(fixture.map.source.complete).toBe(true);
  });
  it('asks before sending the parts anywhere else', async () => {
    fixture.saved = record({}, {}, pending); await open(runtime(['m5_tailnet'], { m5TailnetUrl: 'https://other.tail4741ad.ts.net/v1/audio/transcriptions' }));
    await press('Transcribe now'); expect(fixture.made).toEqual([]); expect(host.querySelector('dialog').textContent).toContain('other.tail4741ad.ts.net');
    await agree('Transcribe'); expect(last().calls).toEqual([['fill']]);
  });
  it('Finish transcribes first; without missing words it just ends', async () => {
    fixture.saved = record({}, {}, pending); await open(); await press('Finish recording'); await settle(300);
    expect(last()).toMatchObject({ kind: 'm5' }); expect(last().calls).toEqual([['finish', { transcribe: true }]]); expect(fixture.writes.at(-1).stage).toBe('stopped');
    expect(button('Start session')).toBeTruthy(); expect(host.textContent).not.toContain('Paused ·');
    await act(async () => root.unmount()); root = createRoot(host); fixture.saved = record();
    await open(); await press('Finish recording'); expect(last().calls).toEqual([['finish', { transcribe: false }]]);
  });
  it('Finish without a server asks, and "no" changes nothing', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    fixture.saved = record({}, {}, pending); await open(runtime(['soniox']));
    await press('Finish recording'); expect(confirm.mock.calls[0][0]).toContain('without words for one part'); expect(fixture.made).toEqual([]);
    fixture.left = 1; await press('Finish recording'); expect(last().calls).toEqual([['finish', { transcribe: false }]]); expect(confirm).toHaveBeenCalledTimes(2); // asked once each time
  });
  it('an unfinished Soniox recording is ended without sending anything', async () => {
    fixture.saved = record({}, { recipients: ['soniox'] }, { provider: 'soniox' }); await open(runtime(['soniox'])); await press('Finish recording');
    expect(last()).toMatchObject({ kind: 'cloud' }); expect(last().calls).toEqual([['finish', { transcribe: true }]]); expect(button('Start session')).toBeTruthy();
  });
});

describe('leaving', () => {
  it('pauses a recording that is saved here: what arrives after the page is gone is stored, and the lock goes last', async () => {
    const events = [];
    navigator.locks = { request: (name, options, callback) => Promise.resolve(callback({ name })).then(() => events.push('lock free')) };
    await open(); await press('Resume recording'); await settle(300); fixture.writes.length = 0;
    const session = last();
    await act(async () => root.unmount()); root = createRoot(host); await settle(50);
    expect(session.calls.at(-1)).toEqual(['leave']); expect(session.calls.map(c => c[0])).not.toContain('cancel');
    expect(fixture.writes.at(-1)).toMatchObject({ stage: 'paused', resume: { v: 1 } }); expect(fixture.chunks.map(c => [c.segment, c.recordingId])).toEqual([[9, ID]]); expect(events).toEqual(['lock free']);
  });
  it('a recorder that is slow to hand over its last data keeps the lock until it has', async () => {
    const events = []; let done; fixture.gone = new Promise(resolve => { done = resolve; });
    navigator.locks = { request: (_n, _o, callback) => Promise.resolve(callback({})).then(() => events.push('lock free')) };
    await open(); await press('Resume recording'); await act(async () => root.unmount()); root = createRoot(host); await settle(50);
    expect(events).toEqual([]); done(); await settle(50); expect(events).toEqual(['lock free']); expect(fixture.chunks).toHaveLength(1);
  });
  it('the question says that it pauses only while it records and is being saved', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await open(); await press('Resume recording'); await settle(300);
    await act(async () => host.querySelector('a[aria-label="Back to home"]').click());
    expect(confirm.mock.lastCall[0]).toContain('It pauses');
    await act(async () => last().onStage({ stage: 'finalizing', startedAt: 1 }));
    await act(async () => host.querySelector('a[aria-label="Back to home"]').click());
    expect(confirm.mock.lastCall[0]).not.toContain('It pauses');
    await act(async () => last().onStage({ stage: 'recording', startedAt: 1 }));
    fixture.refuse = true; await settle(300);
    await act(async () => host.querySelector('a[aria-label="Back to home"]').click());
    expect(confirm.mock.lastCall[0]).toContain('Unsaved copies will be lost'); fixture.refuse = false;
  });
  it('a paused recording opened from this browser is left without a question', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await open(); await act(async () => host.querySelector('a[aria-label="Back to home"]').click());
    expect(confirm).not.toHaveBeenCalled();
  });
  it('with saving off it is cancelled, warned about as lost, and nothing is stored', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    localStorage.setItem('lct.conversation_retention.v1', 'ephemeral'); fixture.saved = null;
    await open(runtime(['m5_tailnet']), '/new'); await press('Start session'); await agree('Start transcription');
    await act(async () => host.querySelector('a[aria-label="Back to home"]').click());
    expect(confirm.mock.lastCall[0]).toContain('Unsaved copies will be lost'); const session = last();
    await act(async () => root.unmount()); root = createRoot(host); await settle(50);
    expect(session.calls.at(-1)).toEqual(['cancel']); expect(fixture.writes).toEqual([]);
  });
  it('a reload or closed tab pauses too; with saving off it does nothing', async () => {
    await open(); await press('Resume recording');
    await act(async () => window.dispatchEvent(new Event('pagehide'))); expect(last().calls.at(-1)).toEqual(['leave']);
    await act(async () => root.unmount()); root = createRoot(host); fixture.made = []; fixture.saved = null;
    localStorage.setItem('lct.conversation_retention.v1', 'ephemeral');
    await open(runtime(['m5_tailnet']), '/new'); await press('Start session'); if (host.querySelector('dialog')) await agree('Start transcription');
    await act(async () => window.dispatchEvent(new Event('pagehide'))); expect(last().calls.map(c => c[0])).toEqual(['start']);
  });
  it('a page hidden while Resume is still reading never opens the microphone when it comes back', async () => {
    let read; await open(); fixture.reading = new Promise(resolve => { read = resolve; });
    await press('Resume recording'); await act(async () => window.dispatchEvent(new Event('pagehide')));
    await act(async () => { read(); }); await settle(20); expect(fixture.made).toEqual([]);
    fixture.reading = null; await press('Resume recording'); expect(fixture.made).toHaveLength(1); // a new press still works
  });
  it.each([['Transcribe now', 'fill'], ['Finish recording', 'finish']])('%s in progress: the lock goes only when it has ended and its result is stored', async (name, what) => {
    const events = []; let done; fixture.hold = new Promise(resolve => { done = resolve; });
    navigator.locks = { request: (_name, _options, callback) => Promise.resolve(callback({})).then(() => events.push('lock free')) };
    fixture.saved = record({}, {}, { pending: [{ number: 2, offsetMs: 6000 }] }); await open(); await press(name);
    expect(last().calls[0][0]).toBe(what); last().leave = () => Promise.resolve();
    await act(async () => root.unmount()); root = createRoot(host); await settle(50); expect(events).toEqual([]);
    const writes = fixture.writes.length; done(); await settle(50);
    expect(events).toEqual(['lock free']); expect(fixture.writes.length).toBeGreaterThan(writes);
  });
  it('a new recording keeps where it may be sent', async () => {
    fixture.saved = null; await open(runtime(['m5_tailnet', 'soniox']), '/new'); await press('Start session'); await agree('Start transcription');
    await act(async () => last().onAudioChunk({ segment: 1, index: 0, blob: new Blob(['x']), mimeType: 'audio/webm' })); await settle(300);
    expect(fixture.writes.at(-1).recording.recipients).toEqual([BOX, 'soniox:fallback']); expect(last().resumeFrom).toBeUndefined();
  });
});

// tests/intent/map-words-permission.md (repository root): words go to a map provider only after a yes, on a resume as well.
describe('the answer about maps, across a resume', () => {
  const ownKeys = (...backends) => ({ ...runtime(['m5_tailnet']), keys: Object.fromEntries(backends.map(b => [b, 'synthetic'])), preferences: { ...runtime(['m5_tailnet']).preferences, map: backends, mapChain: backends.map(backend => ({ backend, model: 'm' })) } });
  const set = (...backends) => JSON.stringify(backends);
  const long = 'We talk about a synthetic garden, then about a reading group, and then about who would look after both of them through the summer months.';
  const sent = () => fetch.mock.calls.filter(([path]) => path === '/api/cloud/map/generate').length;
  async function resumed(mapAnswer, value = ownKeys('anthropic')) {
    fixture.realMap = true; fixture.saved = record({}, mapAnswer ? { mapAnswer } : {});
    const answer = fetch.getMockImplementation();
    fetch.mockImplementation(async (path, options) => (path === '/api/cloud/map/status' ? new Response(JSON.stringify({ available: true, personal: true, personal_available: true, audience: 'public', providers: { openrouter: { enabled: true, model: 'fixture/model', provider: 'Fixture', fallback_models: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      : path === '/api/cloud/map/generate' ? new Promise(() => {}) : answer(path, options)));
    await open(value); for (let i = 0; i < 25; i++) await settle(50);
    expect(sent()).toBe(0); // opening never sends
    await press('Resume recording');
    await act(async () => last().onTranscript({ finalText: long, partialText: '', partialTokens: [], finalTokens: [{ text: long, speaker: '1', startMs: 0, endMs: 4000 }] }));
    for (let i = 0; i < 40; i++) await settle(50);
    return sent();
  }
  it('control: a yes of this recording that still stands sends', async () => {
    rememberMapConsent(['anthropic'], true);
    expect(await resumed({ recipientSet: set('anthropic'), yes: true })).toBe(1);
  }, 15_000);
  it.each([
    ['a no at Start, and a yes to others or later', { recipientSet: set('anthropic'), yes: false }, ['anthropic'], true],
    ['a yes at Start that was withdrawn since', { recipientSet: set('anthropic'), yes: true }, ['anthropic'], false],
    ['a yes at Start to other recipients than there are now', { recipientSet: set('gemini'), yes: true }, ['anthropic'], true],
    ['a recording from before this was asked', null, ['anthropic'], true],
  ])('sends nothing after %s', async (_, mapAnswer, asked, yes) => {
    rememberMapConsent(asked, yes);
    expect(await resumed(mapAnswer)).toBe(0);
  }, 15_000);
  it('keeps the answer with a new recording', async () => {
    rememberMapConsent(['anthropic'], true); fixture.saved = null;
    await open(ownKeys('anthropic'), '/new'); await press('Start session'); await agree('Start transcription');
    await act(async () => last().onAudioChunk({ segment: 1, index: 0, blob: new Blob(['x']), mimeType: 'audio/webm' })); await settle(300);
    expect(fixture.writes.at(-1).recording.mapAnswer).toEqual({ recipientSet: set('anthropic'), yes: true });
  });
});
describe('the limit, across a pause', () => {
  it('a pause that the limit made says so in the footer, and shows no time that is left', async () => {
    fixture.saved = record({}, { recipients: ['soniox'] }, { provider: 'soniox' }); await open(runtime(['soniox'])); await press('Resume recording');
    last().remainingMs = () => 0;
    await act(async () => last().onStage({ stage: 'paused', limit: 'time', startedAt: 1, message: 'Recording stopped at its time limit. It is paused.' }));
    const footer = host.querySelector('footer').textContent;
    expect(footer).toContain('Recording stopped at its time limit. It is paused.'); expect(footer).not.toContain('0:00 left');
  });
  it('an ordinary pause shows the time that is left', async () => {
    fixture.saved = record({}, { recipients: ['soniox'] }, { provider: 'soniox' }); await open(runtime(['soniox'])); await press('Resume recording');
    last().remainingMs = () => 200_000; await press('Pause recording');
    expect(host.querySelector('footer').textContent).toContain('3:20 left');
  });
});

it('resumes saved Malayalam through the same bridge even after the default language changes', async () => {
  const bridge = 'https://box.tail4741ad.ts.net:5449';
  fixture.saved = record({}, { sttLanguage: 'ml', recipients: ['m5_tailnet:' + bridge] });
  const value = runtime(['m5_tailnet'], { talkMapBridgeUrl: bridge });
  value.keys = { talkmap_bridge: 'synthetic-bridge', m5_tailnet: 'wrong-token' };
  await open(value);
  await press('Resume recording');
  expect(last()).toMatchObject({ language: 'ml', url: bridge + '/api/v1/stt/transcriptions?language=ml', token: 'synthetic-bridge' });
  await settle(300);
  expect(fixture.writes.at(-1).recording.sttLanguage).toBe('ml');
  expect(JSON.stringify(fixture.writes)).not.toContain('synthetic-bridge');
});

it('asks before resuming Malayalam to a new bridge and sends nothing on refusal', async () => {
  const bridge = 'https://other.tail4741ad.ts.net:5449';
  fixture.saved = record({}, { sttLanguage: 'ml', recipients: [BOX] });
  await open(runtime(['m5_tailnet'], { talkMapBridgeUrl: bridge }));
  await press('Resume recording');
  expect(host.querySelector('dialog').textContent).toContain('other.tail4741ad.ts.net:5449');
  expect(fixture.made).toEqual([]);
});

// A new mount has no export receipts. A saved, finished recording cannot issue another POST.
it('keeps Send and Retry unavailable after opening complete local audio without a map, even when paired', async () => {
  const bridge = 'https://box.tail4741ad.ts.net:5449';
  fixture.saved = record({ stage: 'stopped' });
  const value = runtime(['m5_tailnet'], { talkMapBridgeUrl: bridge });
  value.keys = { talkmap_bridge: 'synthetic-bridge' };
  await open(value);
  expect(button('Start session')).toBeTruthy();
  expect(button('Resume recording')).toBeUndefined();
  expect(host.querySelector('section[aria-label="Shared M5 Library"]')).toBeNull();
  expect(fetch.mock.calls.some(([url]) => String(url).startsWith(bridge))).toBe(false);
});
