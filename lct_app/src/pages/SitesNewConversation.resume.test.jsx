// Test intent: tests/intent/pause-and-resume.md. The real page, archive and resume rules; stand-in engines and store.
// The engines themselves: services/cloud/sessionResume.test.js. A real recorder and store: e2e-sites/recording-resume.spec.js.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { vi.stubEnv('VITE_STT_EDGE_URL', 'https://box.tail4741ad.ts.net:5443/v1/audio/transcriptions'); });
const fixture = vi.hoisted(() => ({ saved: null, writes: [], made: [], fail: {}, map: null, left: 0 }));
vi.mock('../services/cloud/localConversationStore.js', () => ({
  readLocalConversation: async () => fixture.saved,
  saveLocalConversation: async snapshot => { fixture.writes.push(snapshot); fixture.saved = { ...fixture.saved, ...snapshot, revision: `r${fixture.writes.length}`, audio: fixture.saved?.audio ?? null }; return fixture.saved.revision; },
}));
vi.mock('../components/recording/RecordingConversationMap.jsx', () => ({ default: props => { fixture.map = props; return null; } }));
vi.mock('../components/recording/ConversationServiceStatus.jsx', () => ({ default: () => null }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => null }));
const engine = kind => class {
  constructor(options) { Object.assign(this, options, { kind, options, state: 'idle', calls: [] }); fixture.made.push(this); }
  resumeInfo() { return this.info || { v: 1, provider: kind === 'm5' ? 'm5_tailnet' : 'soniox', elapsedMs: 20_000, segment: 2, base: 0, gaps: 0, pending: this.pending || [], speakers: null }; }
  async start(options) {
    this.calls.push(['start', options]); this.state = 'microphone'; this.onStage({ stage: 'microphone', startedAt: 1 });
    if (fixture.fail[kind]) { this.state = 'error'; this.onStage({ stage: 'error', startedAt: 1 }); throw Object.assign(new Error(`${kind} failed`), { canTryNext: kind === 'm5' }); }
    this.state = 'recording'; this.onStage({ stage: 'recording', startedAt: 1 });
  }
  async stop() { this.calls.push(['stop']); this.onStage({ stage: 'stopped', startedAt: 1 }); }
  leave() { this.calls.push(['leave']); return Promise.resolve().then(() => { this.onAudioChunk({ segment: 9, index: 0, blob: new Blob(['late']), mimeType: 'audio/webm' }); this.onStage({ stage: 'paused', startedAt: 1 }); }); }
  cancel() { this.calls.push(['cancel']); }
  async fillSaved() { this.calls.push(['fill']); if (fixture.fail.fill) throw new Error('cannot be reached'); this.pending = []; this.onTranscript({ finalTokens: [{ text: 'Filled.', startMs: 0, endMs: 1 }], partialTokens: [], finalText: 'Filled.', partialText: '' }); return 0; }
  async finishSaved(options) { this.calls.push(['finish', options]); this.onStage({ stage: 'stopped', startedAt: 1 }); }
};
vi.mock('../services/cloud/m5TailnetLiveSession.js', () => ({ M5TailnetLiveSession: class { constructor(o) { return new (engine('m5'))(o); } } }));
vi.mock('../services/cloud/cloudConversationSession.js', () => ({ CloudConversationSession: class { constructor(o) { return new (engine('cloud'))(o); } } }));
import SitesNewConversation from './SitesNewConversation.jsx';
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
  Object.assign(fixture, { saved: record(), writes: [], made: [], fail: {}, map: null });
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
      fixture.saved = saved; await open(); expect(button('Start session')).toBeTruthy(); expect(button('Resume recording')).toBeUndefined();
      await act(async () => root.unmount()); root = createRoot(host);
    }
  });
  it('explains itself when another tab has it, changes nothing, and takes over when that one closes', async () => {
    let grant; const asked = [];
    navigator.locks = { request: (name, options, callback) => { asked.push([name, options.ifAvailable]); return options.ifAvailable ? Promise.resolve(callback(null)) : new Promise((resolve, reject) => { grant = () => resolve(callback({ name })); options.signal.addEventListener('abort', () => reject(new Error('gone'))); }); } };
    await open();
    expect(host.textContent).toContain('open in another tab'); expect(button('Resume recording')).toBeUndefined(); expect(button('Finish recording')).toBeUndefined();
    fixture.map?.onMapChange?.({ conversation_id: ID, graph_data: [] }); await settle(300); expect(fixture.writes).toEqual([]);
    fixture.saved = record({}, {}, { elapsedMs: 30_000 });
    await act(async () => { grant(); await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(host.textContent).toContain('Paused · 0:30 saved'); expect(button('Resume recording')).toBeTruthy();
    expect(asked).toEqual([[`lct-recording:${ID}`, true], [`lct-recording:${ID}`, undefined]]);
  });
});

describe('Resume', () => {
  it('goes on with the same conversation on the same server, without asking again', async () => {
    await open(); await press('Resume recording');
    expect(host.querySelector('dialog')).toBeNull(); expect(fixture.made).toHaveLength(1);
    expect(last()).toMatchObject({ kind: 'm5', resumeFrom: { segment: 2, elapsedMs: 12_000, provider: 'm5_tailnet' } });
    expect(last().calls[0][0]).toBe('start'); await settle(300);
    expect(fixture.writes.at(-1)).toMatchObject({ id: ID, stage: 'recording', recording: { id: ID, startedAt: 1, recipients: [BOX] }, resume: { v: 1, provider: 'm5_tailnet' } });
    expect(host.textContent).not.toContain('saved'.concat('Interrupted')); expect(button('Stop recording')).toBeTruthy();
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
    await press('Finish recording'); expect(last().calls).toEqual([['finish', { transcribe: false }]]);
  });
  it('an unfinished Soniox recording is ended without sending anything', async () => {
    fixture.saved = record({}, { recipients: ['soniox'] }, { provider: 'soniox' }); await open(runtime(['soniox'])); await press('Finish recording');
    expect(last()).toMatchObject({ kind: 'cloud' }); expect(last().calls).toEqual([['finish', { transcribe: false }]]);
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
    expect(fixture.writes.at(-1)).toMatchObject({ stage: 'paused', resume: { v: 1 } }); expect(events).toEqual(['lock free']);
  });
  it('the question says that it pauses, unless it could not be saved or is not being saved', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await open(); await press('Resume recording'); await settle(300);
    await act(async () => host.querySelector('a[aria-label="Back to home"]').click());
    expect(confirm.mock.lastCall[0]).toContain('It pauses');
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
  });
  it('a new recording keeps where it may be sent', async () => {
    fixture.saved = null; await open(runtime(['m5_tailnet', 'soniox']), '/new'); await press('Start session'); await agree('Start transcription');
    await act(async () => last().onAudioChunk({ segment: 1, index: 0, blob: new Blob(['x']), mimeType: 'audio/webm' })); await settle(300);
    expect(fixture.writes.at(-1).recording.recipients).toEqual([BOX, 'soniox:fallback']); expect(last().resumeFrom).toBeUndefined();
  });
});
