// Test Intent: tests/intent/cloud-audio-import.md. Public form -> transcript/map -> archive/export outcomes.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const fixture = vi.hoisted(() => ({ sessions: [], writes: [], restored: null, fail: false, signedIn: false, uploads: [], holdUpload: false, badReceipt: false }));
vi.mock('../services/cloud/localConversationStore.js', () => ({
  readLocalConversation: async () => fixture.restored,
  readCachedAudioTranscript: async key => fixture.cachedFor?.(key) ?? null,
  saveLocalConversation: async (snapshot, chunks) => { if (fixture.noRoom && chunks.length) throw Object.assign(new Error('full'), { code: 'archive_quota' }); fixture.writes.push({ snapshot, chunks }); return 'revision-' + fixture.writes.length; },
}));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: ({ graphData }) => <div aria-label="Rendered graph">{graphData.map(node => <span key={node.id}>{node.node_name}</span>)}</div> }));
const { transcript } = vi.hoisted(() => ({ transcript: { finalText: 'Gardens need water.', partialText: '', partialTokens: [],
  finalTokens: [{ text: 'Gardens need water.', speaker: '1', startMs: 0, endMs: 500 }] } }));
// A controllable engine. It stands in for the M5 when the page has no provider settings, and for OpenAI when its
// key is 'stub'; every other engine here is the real one with a synthetic network.
const { StubEngine } = vi.hoisted(() => ({ StubEngine: class {
  static fixture = null;
  constructor(callbacks) { this.callbacks = callbacks; StubEngine.fixture.sessions.push(this); }
  async start({ file }) {
    if (StubEngine.fixture.holdDecode) {
      this.callbacks.onStage({ stage: 'preparing', message: 'Opening audio.' });
      await new Promise(resolve => { StubEngine.fixture.finishDecode = resolve; });
      if (this.cancelled) throw new DOMException('Aborted', 'AbortError');
    }
    this.callbacks.onStage({ stage: 'transcribing', message: 'Transcribing your audio.' });
    const mimeType = file.name.endsWith('m4a') ? 'audio/mp4' : file.name.endsWith('wav') ? 'audio/wav' : 'audio/mpeg';
    const blob = file.slice(0, file.size, mimeType);
    this.callbacks.onAudio({ blob, mimeType, complete: true, segments: [{ number: 1, blob, mimeType, complete: true }] });
    if (StubEngine.fixture.failAbort) throw new DOMException('Provider timed out', 'AbortError');
    if (StubEngine.fixture.fail) { this.callbacks.onStage({ stage: 'error', message: 'Provider refused' }); throw new Error('Provider refused'); }
    this.callbacks.onTranscript(transcript);
    if (StubEngine.fixture.holdTranscript) await new Promise(resolve => { StubEngine.fixture.finishTranscript = resolve; });
    if (this.cancelled) throw new DOMException('Aborted', 'AbortError');
    const words = StubEngine.fixture.liveTranscript || transcript;
    this.callbacks.onTranscript(words); this.callbacks.onStage({ stage: 'stopped', message: 'Transcript ready.' });
    return words;
  }
  cancel() { this.cancelled = true; this.callbacks.onStage({ stage: 'cancelled', message: 'Import stopped.' }); StubEngine.fixture.finishDecode?.(); }
} }));
StubEngine.fixture = fixture;
vi.mock('../services/cloud/m5TailnetFileSession.js', async importOriginal => { const real = await importOriginal();
  return { ...real, M5TailnetFileSession: function (options) { return fixture.stubM5 ? new StubEngine(options) : new real.M5TailnetFileSession(options); } }; });
vi.mock('../services/cloud/openAiFileSession.js', async importOriginal => { const real = await importOriginal();
  return { OpenAIFileSession: function (options) { return options.key === 'stub' ? new StubEngine(options) : new real.OpenAIFileSession(options); } }; });
// An import never opens a Soniox session, whatever else these tests do.
vi.mock('../services/cloud/AudioImportSession.js', () => ({ AudioImportSession: class { constructor() { fixture.sonioxImports += 1; } async start() { throw new Error('Soniox received an import'); } cancel() {} } }));
import { SitesRuntimeContext } from '../contexts/SitesRuntimeContext';
import SitesAudioImport from './SitesAudioImport.jsx';
import { createRecordingThreads } from '../services/cloud/recordingThreads.js';
import { DEFAULT_M5_TAILNET_URL } from '../services/cloud/m5TailnetFileSession.js';
import { SPEECH_PROVIDERS } from '../services/cloud/sitesProviderPreferences.js';
import { readSitesCostEntries } from '../services/cloud/sitesCostStore.js';
let root, container, posts, holdMap, finishMap, finishUpload;
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const mapped = source => createRecordingThreads({ ...source, graph: { metadata: { conversation_title: 'Garden plan' },
  nodes: [{ id: 'garden-moment', semantic_level: 1, semantic_type: 'chunk', node_name: 'Garden watering',
    source_ref: { utterance_ids: ['utterance-0001'] }, source_excerpt: 'Gardens need water.' }], edges: [] } }).bundle;
function savedImport(bytes = 'original synthetic audio') {
  const id = '00000000-0000-4000-8000-000000000002';
  const blob = new Blob([bytes], { type: 'audio/mpeg' });
  const recording = { id, startedAt: 1000, transcribe: true, retention: 'local', source: 'audio-import' };
  fixture.restored = { id, recording, title: 'Garden plan', stage: 'stopped', updatedAt: 1000, transcript,
    map: mapped({ recordingId: id, startedAt: 1000, finalTokens: transcript.finalTokens, complete: true }),
    segments: [{ number: 1, mimeType: 'audio/mpeg', complete: true, bytes: blob.size }],
    audio: { blob, mimeType: 'audio/mpeg', complete: true } };
  return '/import-audio?local=' + id;
}
const fileText = file => new Promise((resolve, reject) => {
  const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsText(file);
});
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  fixture.sessions = []; fixture.writes = []; fixture.restored = null; fixture.fail = false;
  fixture.signedIn = false; fixture.uploads = []; fixture.holdUpload = false; fixture.badReceipt = false;
  fixture.holdDecode = false; fixture.finishDecode = null; fixture.sessionHTML = false; fixture.storagePatch = {}; fixture.uploadStatus = 201;
  finishUpload = null; fixture.holdTranscript = false; fixture.liveTranscript = null; fixture.finishTranscript = null; fixture.mapFailure = false;
  fixture.m5Urls = []; fixture.failAbort = false; fixture.noRoom = false; fixture.sonioxImports = 0; fixture.lengthReads = 0; fixture.seconds = 60;
  vi.stubGlobal('Audio', class { addEventListener(type, listener) { if (type === 'loadedmetadata') this.loaded = listener; else this.failed = listener; } removeEventListener() {} removeAttribute() { this.src = ''; }
    load() { if (this.src) { fixture.lengthReads += 1; queueMicrotask(() => (fixture.seconds === null ? this.failed : this.loaded)?.()); } } get duration() { return fixture.seconds; } });
  posts = []; holdMap = false; finishMap = null; localStorage.clear();
  vi.stubGlobal('URL', class extends URL { static createObjectURL = () => 'blob:synthetic-import'; static revokeObjectURL() {} });
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (url === '/api/cloud/soniox/status') return response({ enabled: true, max_session_seconds: 300 });
    if (url === '/api/auth/session') return fixture.sessionHTML ? new Response('<!DOCTYPE html>', { headers: { 'content-type': 'text/html' } }) : response(fixture.signedIn ? { authenticated: true, user: { id: 'synthetic-owner' } } : { authenticated: false }, fixture.signedIn ? 200 : 401);
    if (url === '/api/cloud/files/status') return response({ enabled: true, configured: true, synthetic_only: false, visibility: 'private', limits: { maxFileBytes: 2 * 1024 * 1024 }, ...fixture.storagePatch });
    if (url === '/api/cloud/files' && options?.method === 'POST') {
      fixture.uploads.push(options);
      if (fixture.uploadStatus !== 201) return response({ code: 'storage_capacity', error: 'Synthetic storage limit reached.' }, fixture.uploadStatus);
      const receipt = response({ file: { id: '00000000-0000-4000-8000-000000000099', state: 'ready', visibility: 'private',
        filename: decodeURIComponent(options.headers['X-LCT-Filename']), byte_size: options.body.size,
        content_type: options.headers['Content-Type'] } }, 201);
      if (fixture.holdUpload) return new Promise(resolve => { finishUpload = () => resolve(receipt); });
      return fixture.badReceipt ? response({ file: { state: 'staging' } }, 201) : receipt;
    }
    if (String(url).includes('.ts.net')) { fixture.m5Urls.push(String(url)); return response({ error: 'busy' }, 503); }
    const backend = url.split('/')[3];
    if (url.endsWith('/status')) return response({ backend, enabled: true, available: true, configured: true, schema_ready: true, audience: 'public', model: 'synthetic-model', provider: 'synthetic-provider' });
    if (url.endsWith('/generate')) {
      const source = JSON.parse(options.body).source; posts.push({ url, source, signal: options.signal });
      if (fixture.mapFailure) return response({ code: 'provider_refused' }, 502);
      const result = response({ request_id: '00000000-0000-4000-8000-000000000001', artifact: mapped(source) });
      if (holdMap) return new Promise(resolve => { finishMap = () => resolve(result); });
      return result;
    }
    throw new Error('Unexpected network destination');
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  expect(fixture.sonioxImports).toBe(0);
  expect(fetch.mock.calls.filter(([path]) => String(path).includes('soniox'))).toEqual([]);
  await act(async () => root?.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});
const button = name => [...container.querySelectorAll('button')].find(value => (value.getAttribute('aria-label') || value.textContent) === name);
const click = async name => { await act(async () => button(name).click()); };
async function mount(path = '/import-audio', runtime = null) {
  fixture.stubM5 = runtime === null;
  await act(async () => root.render(<MemoryRouter initialEntries={[path]}><SitesRuntimeContext.Provider value={runtime}>
    <SitesAudioImport />
  </SitesRuntimeContext.Provider></MemoryRouter>));
}
async function choose(name = 'garden.mp3') {
  const file = new File(['original synthetic audio'], name);
  await act(async () => {
    const input = container.querySelector('#audio-import-file');
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => {}); // the file's length is read
  return file;
}
async function permit() { await act(async () => container.querySelector('form input[type=checkbox]').click()); }
async function flushArchive() { await act(async () => new Promise(resolve => setTimeout(resolve, 250))); }

describe('cloud audio import page', () => {
  it('protects an active import and allows departure after an empty cancellation', async () => {
    fixture.holdDecode = true;
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await mount(); await choose(); await permit();
    await act(async () => container.querySelector('button[type=submit]').click());
    const activeUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(activeUnload);
    expect(activeUnload.defaultPrevented).toBe(true);
    await click('Stop processing');
    const settledUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(settledUnload);
    expect(settledUnload.defaultPrevented).toBe(false);
    await act(async () => container.querySelector('[aria-label="Back to home"]').click());
    expect(confirm).not.toHaveBeenCalled();
  });

  it('lets a signed-in user explicitly save original audio, exact transcript and map without automatic cloud writes', async () => {
    fixture.signedIn = true;
    await mount(savedImport());
    expect(fixture.uploads).toHaveLength(0); expect(posts).toHaveLength(0); expect(fixture.sessions).toHaveLength(0);
    await click('Files & export');
    expect(button('Save audio privately')?.disabled).toBe(false);
    await click('Save audio privately');
    expect(container.textContent).toContain('Audio saved to your private cloud files.');
    expect(fixture.uploads).toHaveLength(1);
    expect(await fileText(fixture.uploads[0].body)).toBe('original synthetic audio');
    expect(fixture.uploads[0].headers['X-LCT-Storage-Write']).toBe('1');
    await click('Save transcript privately');
    const exported = JSON.parse(await fileText(fixture.uploads[1].body));
    expect(exported.recording_id).toBe(fixture.restored.id);
    expect(exported.full_transcript).toBe(transcript.finalText);
    await click('AI map'); await click('Save map privately');
    const map = JSON.parse(await fileText(fixture.uploads[2].body));
    expect(map.conversation_id).toBe(fixture.restored.id); expect(map.full_transcript).toBe(transcript.finalText);
    expect(map.graph_data[0].source_ref.utterance_ids).toEqual(['utterance-0001']);
    expect(fixture.restored.recording.retention).toBe('local');
    expect(posts).toHaveLength(0);
    expect(fetch.mock.calls.some(([url, options]) => url.includes('/public') && options?.method === 'POST')).toBe(false);
  });
  it('rechecks sign-in before sending a private copy and preserves downloads after expiry', async () => {
    fixture.signedIn = true; await mount(savedImport()); await click('Files & export');
    expect(button('Save audio privately')?.disabled).toBe(false);
    fixture.signedIn = false; await click('Save audio privately');
    expect(fixture.uploads).toHaveLength(0);
    expect(container.textContent).toContain('Sign in');
    expect(container.querySelector('a[download$=".mp3"]')).toBeTruthy();
  });
  it('refuses an over-limit private audio copy locally without changing the local archive', async () => {
    fixture.signedIn = true; await mount(savedImport(new Uint8Array(2 * 1024 * 1024 + 1))); await click('Files & export');
    await click('Save audio privately');
    expect(fixture.uploads).toHaveLength(0); expect(container.textContent).toContain('2.0 MiB');
    expect(fixture.restored.audio.blob.size).toBe(2 * 1024 * 1024 + 1);
  });
  it('does not claim an uncertain private receipt succeeded or retry it', async () => {
    fixture.signedIn = true; fixture.badReceipt = true; await mount(savedImport()); await click('Files & export');
    await click('Save audio privately');
    expect(fixture.uploads).toHaveLength(1);
    expect(container.textContent).toContain('Check Private files before retrying');
    expect(container.textContent).not.toContain('Audio saved to your private cloud files.');
  });
  it('cancels a private upload, ignores a late receipt, and retains the playable local source', async () => {
    fixture.signedIn = true; fixture.holdUpload = true; await mount(savedImport()); await click('Files & export');
    await click('Save audio privately'); expect(fixture.uploads).toHaveLength(1);
    expect(button('Save transcript privately').disabled).toBe(true);
    await click('Save transcript privately'); expect(fixture.uploads).toHaveLength(1);
    const unload = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    await click('Cancel'); await act(async () => finishUpload());
    expect(fixture.uploads[0].signal.aborted).toBe(true);
    expect(container.textContent).not.toContain('Audio saved to your private cloud files.');
    expect(container.textContent).toContain('Check Private files before retrying');
    expect(container.querySelector('audio')).toBeTruthy(); expect(fixture.uploads).toHaveLength(1);
  });
  it('keeps an unreadable account unknown and enables private saving only after explicit successful recheck', async () => {
    fixture.signedIn = true; fixture.sessionHTML = true;
    await mount(savedImport()); await click('Files & export');
    expect(container.textContent).toContain('Private cloud saving is unavailable');
    expect(button('Save audio privately')).toBeUndefined();
    fixture.sessionHTML = false; await click('Check private saving');
    expect(button('Save audio privately')?.disabled).toBe(false);
    expect(fixture.uploads).toHaveLength(0); expect(posts).toHaveLength(0);
  });
  it.each([{ visibility: 'public' }, { synthetic_only: true }, { enabled: false }, { limits: { maxFileBytes: 0 } }])('does not offer private writes for unready or contradictory storage %j', async patch => {
    fixture.signedIn = true; fixture.storagePatch = patch;
    await mount(savedImport()); await click('Files & export');
    expect(button('Save audio privately')).toBeUndefined();
    expect(fixture.uploads).toHaveLength(0);
    expect(container.querySelector('a[download$=".mp3"]')).toBeTruthy();
  });
  it('preserves local files and displays a server quota refusal without retrying', async () => {
    fixture.signedIn = true; fixture.uploadStatus = 507;
    await mount(savedImport()); await click('Files & export'); await click('Save audio privately');
    expect(fixture.uploads).toHaveLength(1); expect(container.textContent).toContain('Synthetic storage limit reached');
    expect(container.textContent).not.toContain('Audio saved to your private cloud files.');
    expect(container.querySelector('audio')).toBeTruthy();
  });
  it('bounds a stalled private upload and never treats a late acknowledgement as success', async () => {
    vi.useFakeTimers(); fixture.signedIn = true; fixture.holdUpload = true;
    await mount(savedImport()); await click('Files & export'); await click('Save audio privately');
    await act(async () => vi.advanceTimersByTimeAsync(30001));
    expect(fixture.uploads[0].signal.aborted).toBe(true);
    expect(container.textContent).toContain('Check Private files before retrying');
    await act(async () => finishUpload());
    expect(container.textContent).not.toContain('Audio saved to your private cloud files.');
    expect(fixture.uploads).toHaveLength(1);
  });
  it('does not send files before consent and saves original audio, exact source and one generated map locally', async () => {
    await mount(); const file = await choose();
    expect(button('Create transcript & threads').disabled).toBe(true);
    expect(fixture.sessions).toHaveLength(0); expect(posts).toHaveLength(0);
    await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(posts).toHaveLength(1); expect(posts[0].url).toBe('/api/cloud/openrouter/generate');
    expect(posts[0].source.finalTokens).toEqual(transcript.finalTokens);
    const saved = fixture.writes.at(-1).snapshot;
    expect(saved.recording.retention).toBe('local'); expect(saved.recording.source).toBe('audio-import');
    expect(saved.transcript.finalText).toBe('Gardens need water.');
    expect(saved.map.full_transcript).toBe('Gardens need water.'); expect(saved.map.conversation_id).toBe(saved.id);
    const chunk = fixture.writes.flatMap(write => write.chunks)[0];
    expect(chunk.recordingId).toBe(saved.id); expect(chunk.blob.size).toBe(file.size); expect(chunk.mimeType).toBe('audio/mpeg');
    expect(container.textContent).toContain('Garden watering');
    await click('Files & export');
    expect(container.querySelector('a[download$=".mp3"]')).toBeTruthy();
    expect(container.querySelector('audio').getAttribute('src')).toBe('blob:synthetic-import');
    expect(container.textContent).not.toContain('Save audio privately');
    expect(fetch.mock.calls.filter(([url, options]) => /cloud\/files|public/.test(url) && options?.method === 'POST')).toHaveLength(0);
  });
  it.each([['gemini', 'Google Gemini through Google AI Studio'], ['anthropic', 'Anthropic (Claude)']])('honors %s selection and ephemeral mode without conversation writes', async (backend, recipient) => {
    localStorage.setItem('lct.conversation_retention.v1', 'ephemeral');
    await mount(); await choose('garden.m4a');
    await permit();
    await act(async () => { const select = container.querySelector('#import-provider'); select.value = backend; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(container.querySelector('form input[type=checkbox]').checked).toBe(false);
    expect(container.textContent).toContain('my M5 Tailnet speech server for transcription and its transcript to ' + recipient);
    expect(button('Create transcript & threads').disabled).toBe(true);
    await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(posts).toHaveLength(1); expect(posts[0].url).toBe(`/api/cloud/${backend}/generate`); expect(fixture.writes).toHaveLength(0);
    await click('Files & export'); expect(container.querySelector('a[download$=".m4a"]')).toBeTruthy();
  });
  it('preserves the original file on provider refusal and never requests a map or retries automatically', async () => {
    fixture.fail = true; await mount(); const file = await choose('garden.wav'); await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(container.textContent).toContain('Provider refused'); expect(fixture.sessions).toHaveLength(1); expect(posts).toHaveLength(0);
    expect(fixture.writes.flatMap(write => write.chunks)[0].blob.size).toBe(file.size);
    await click('Files & export'); expect(container.querySelector('a[download$=".wav"]')).toBeTruthy();
    expect(container.querySelector('#recording-transcript-json')).toBeNull();
  });
  it('cancels map waiting and ignores a late completion while keeping the transcript and original file', async () => {
    holdMap = true; await mount(); await choose(); await permit(); await click('Create transcript & threads');
    expect(posts).toHaveLength(1); expect(button('Stop processing')).toBeTruthy();
    await click('Stop processing'); await flushArchive(); await act(async () => finishMap());
    expect(posts).toHaveLength(1); expect(container.textContent).toContain('Stopped waiting for threads.');
    expect(fixture.writes.at(-1).snapshot.transcript.finalText).toBe('Gardens need water.');
    expect(fixture.writes.at(-1).snapshot.map).toBeNull();
  });
  it('reopens local audio, transcript and map without any provider POST', async () => {
    const id = '00000000-0000-4000-8000-000000000002';
    const recording = { id, startedAt: 1000, transcribe: true, retention: 'local', source: 'audio-import' };
    const blob = new Blob(['original synthetic audio'], { type: 'audio/mp4' });
    fixture.restored = { id, recording, stage: 'stopped', title: 'Garden plan', transcript, map: mapped({ recordingId: id, startedAt: 1000, finalTokens: transcript.finalTokens, complete: true }),
      updatedAt: 1000, segments: [{ number: 1, mimeType: 'audio/mp4', complete: true, bytes: blob.size }],
      audio: { blob, mimeType: 'audio/mp4', complete: true, segments: [{ number: 1, blob, mimeType: 'audio/mp4', complete: true }] } };
    await mount('/import-audio?local=' + id);
    expect(container.textContent).toContain('Opened from this device.'); expect(container.textContent).toContain('Garden watering');
    expect(fixture.sessions).toHaveLength(0); expect(posts).toHaveLength(0);
    await click('Files & export'); expect(container.querySelector('a[download$=".m4a"]')).toBeTruthy();
  });
});

// Intent: nothing that loads later may erase a missing browser-local file explanation.
it('keeps a missing local import error visible after provider readiness finishes', async () => {
  await mount('/import-audio?local=00000000-0000-4000-8000-000000000003');
  expect(container.textContent).toContain('This import is not saved in this browser.');
  expect(fixture.sessions).toHaveLength(0); expect(posts).toHaveLength(0);
});

// Intent: reopening a completed transcript without a map must not promise pending generation.
it('accurately describes a restored transcript when no map was saved', async () => {
  const id='00000000-0000-4000-8000-000000000004';
  fixture.restored={id,recording:{id,startedAt:1000,retention:'local',source:'audio-import'},stage:'stopped',title:'Synthetic',transcript,map:null,segments:[],updatedAt:1000,audio:null};
  await mount('/import-audio?local='+id);
  expect(container.textContent).toContain('No thread map is saved');
  expect(container.textContent).not.toContain('Threads appear after your transcript is ready.');
  expect(posts).toHaveLength(0); expect(fixture.sessions).toHaveLength(0);
});


// Live intent: render real public map results while a streamed import remains unfinished;
// completion never duplicates or retries live attempts, cancellation ignores late output.
async function enableLive() {
  await click('AI map');
  await act(async () => [...container.querySelectorAll('label')].find(label => label.textContent.includes('I have permission to send these finalized words')).querySelector('input').click());
  await act(async () => container.querySelector('input[aria-label="Update map while I speak"]').click());
}
it('updates the visible map twice during input and does not add an implicit completion request', async () => {
  vi.useFakeTimers(); fixture.holdTranscript = true;
  await mount(); await choose(); await permit(); await click('Create transcript & threads');
  expect(posts).toHaveLength(0); expect(container.textContent).toContain('Transcribing your audio.');
  await enableLive(); await click('Generate conversation map');
  expect(posts).toHaveLength(1); expect(posts[0].source.complete).toBe(false);
  expect(container.querySelector('[aria-label="Rendered graph"]').textContent).toContain('Garden watering');
  const later = { ...transcript, finalTokens: [...transcript.finalTokens, { text: ' We should grow vegetables for the community and share the harvest. '.repeat(3), speaker: '2', startMs: 1000, endMs: 1500 }] };
  later.finalText = later.finalTokens.map(token => token.text).join('');
  await act(async () => fixture.sessions[0].callbacks.onTranscript(later)); fixture.liveTranscript = later;
  await act(async () => vi.advanceTimersByTimeAsync(45001));
  expect(posts).toHaveLength(2); expect(posts[1].source.complete).toBe(false);
  expect(posts[1].source.finalTokens).toEqual(later.finalTokens);
  expect(container.textContent).toContain('Transcribing your audio.');
  await act(async () => container.querySelector('input[aria-label="Update map while I speak"]').click());
  await act(async () => fixture.finishTranscript());
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(posts).toHaveLength(2);
  expect(fixture.writes.at(-1).snapshot.transcript.finalText).toBe(later.finalText);
  expect(fixture.writes.at(-1).snapshot.map.full_transcript).toBe(later.finalText);
  expect(fixture.uploads).toHaveLength(0);
});
it('does not retry a refused live request when the import finishes', async () => {
  fixture.holdTranscript = true; fixture.mapFailure = true;
  await mount(); await choose(); await permit(); await click('Create transcript & threads');
  await enableLive(); await click('Generate conversation map');
  expect(posts).toHaveLength(1); expect(container.textContent).toContain('provider refused');
  expect(container.querySelector('[aria-label="AI map · Needs attention"]')).toBeTruthy();
  expect(container.querySelector('input[aria-label="Update map while I speak"]').checked).toBe(false);
  await act(async () => fixture.finishTranscript()); await flushArchive();
  expect(posts).toHaveLength(1); expect(fixture.writes.at(-1).snapshot.map).toBeNull();
  expect(fixture.writes.at(-1).snapshot.transcript.finalText).toBe(transcript.finalText);
});
it('stops the audio stream and map wait together, retaining confirmed words and ignoring late output', async () => {
  fixture.holdTranscript = true; holdMap = true;
  await mount(); await choose(); await permit(); await click('Create transcript & threads');
  await enableLive(); await click('Generate conversation map');
  expect(posts).toHaveLength(1);
  await click('Stop processing');
  expect(fixture.sessions[0].cancelled).toBe(true); expect(posts[0].signal.aborted).toBe(true);
  await act(async () => { finishMap(); fixture.finishTranscript(); }); await flushArchive();
  expect(fixture.writes.at(-1).snapshot.map).toBeNull(); expect(posts).toHaveLength(1);
  expect(fixture.writes.at(-1).snapshot.transcript.finalText).toBe(transcript.finalText);
  expect(fixture.writes.flatMap(write => write.chunks)[0].blob.size).toBeGreaterThan(0);
});


it('keeps a late partial map honest after the transcript completes, without replacing the full transcript', async () => {
  fixture.holdTranscript = true; holdMap = true;
  await mount(); await choose(); await permit(); await click('Create transcript & threads');
  await enableLive(); await click('Generate conversation map');
  fixture.liveTranscript = { ...transcript, finalText: transcript.finalText + ' More confirmed words.',
    finalTokens: [...transcript.finalTokens, { text: ' More confirmed words.', speaker: '2', startMs: 1000, endMs: 2000 }] };
  await act(async () => fixture.finishTranscript());
  expect(posts).toHaveLength(1); expect(posts[0].source.complete).toBe(false);
  await act(async () => finishMap()); await flushArchive();
  const saved = fixture.writes.at(-1).snapshot;
  expect(saved.transcript.finalText).toBe(fixture.liveTranscript.finalText);
  expect(saved.map.full_transcript).toBe(transcript.finalText);
  expect(saved.map.transcription_complete).toBe(false);
  expect(container.textContent).toContain('The map covers an earlier snapshot.');
  expect(posts).toHaveLength(1);
});
it('uses the existing automatic cadence to catch up with the completed transcript without an immediate extra call', async () => {
  vi.useFakeTimers(); fixture.holdTranscript = true;
  await mount(); await choose(); await permit(); await click('Create transcript & threads');
  await enableLive(); await click('Generate conversation map');
  fixture.liveTranscript = { ...transcript, finalText: transcript.finalText + ' More confirmed words.',
    finalTokens: [...transcript.finalTokens, { text: ' More confirmed words.', speaker: '2', startMs: 1000, endMs: 2000 }] };
  await act(async () => fixture.finishTranscript());
  await act(async () => vi.advanceTimersByTimeAsync(1000)); expect(posts).toHaveLength(1);
  await act(async () => vi.advanceTimersByTimeAsync(45001));
  expect(posts).toHaveLength(2); expect(posts[1].source.complete).toBe(true);
  expect(posts[1].source.finalTokens).toEqual(fixture.liveTranscript.finalTokens);
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(fixture.writes.at(-1).snapshot.map.transcription_complete).toBe(true);
  expect(fixture.writes.at(-1).snapshot.map.full_transcript).toBe(fixture.liveTranscript.finalText);
  await act(async () => vi.advanceTimersByTimeAsync(90000)); expect(posts).toHaveLength(2);
});


it.each([401, 502])('honors the speech provider order after OpenAI HTTP %i and passes Settings guidance to the map', async status => {
  withOpenRouterAudio(async () => response({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ segments: [{ start: 0, end: 2, speaker: 'Speaker 1', text: 'Gardens need water.' }] }) } }] }));
  const oldFetch = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => path === 'https://api.openai.com/v1/audio/transcriptions'
    ? new Response('do not expose this', { status }) : oldFetch(path, options));
  await mount('/import-audio', { preferences: { speech: ['openai', 'soniox', 'openrouter'], map: ['anthropic'],
    models: { anthropic: 'claude-test' }, guidance: 'Surface changes of mind.' },
    keys: { openai: 'synthetic-audio-key', openrouter: 'synthetic-openrouter-key', anthropic: 'synthetic-map-key' } });
  expect(container.textContent).toContain('Transcription OpenAI → OpenRouter Audio');
  await choose(); await permit(); await click('Create transcript & threads');
  expect(fetch.mock.calls.filter(([path]) => path === 'https://api.openai.com/v1/audio/transcriptions'), container.textContent).toHaveLength(1);
  await flushArchive();
  const second = fetch.mock.calls.filter(([path]) => path === OPENROUTER_AUDIO_URL);
  if (status === 401) {
    expect(second).toHaveLength(1);
    expect(posts).toEqual([expect.objectContaining({
      routes: [{ backend: 'anthropic', key: 'synthetic-map-key', model: 'claude-test' }],
      guidance: 'Surface changes of mind.',
    })]);
  } else {
    expect(second).toHaveLength(0);
    expect(posts).toHaveLength(0);
    expect(container.textContent).toContain('OpenAI did not complete transcription (HTTP 502).');
    expect(container.textContent).not.toContain('do not expose this');
  }
});

it('says out loud when the tailnet provider fails and the audio goes to the next provider instead', async () => {
  const oldFetch = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => {
    if (path === '/api/cloud/map/status') return response({ available: true, personal: true, providers: {} });
    if (path === '/api/cloud/map/generate') {
      const input = JSON.parse(options.body); posts.push(input);
      return response({ request_id: '00000000-0000-4000-8000-000000000001', backend: 'anthropic', model: 'claude-test', artifact: mapped(input.source) });
    }
    return oldFetch(path, options);
  });
  // An old live-recording link stored another machine on the same tailnet. File imports ignore it and
  // use the address Settings shows: the build default, because Settings is empty here.
  const stale = new URL(DEFAULT_M5_TAILNET_URL); stale.hostname = 'another-machine.' + stale.hostname.split('.').slice(1).join('.');
  localStorage.setItem('lct_stt_edge_url', stale.href);
  await mount('/import-audio', { preferences: { speech: ['m5_tailnet', 'openai'], map: ['anthropic'], models: { anthropic: 'claude-test' }, guidance: '' },
    keys: { openai: 'stub', anthropic: 'synthetic-map-key' } });
  const m5 = SPEECH_PROVIDERS.m5_tailnet.name, next = SPEECH_PROVIDERS.openai.name;
  expect(container.textContent).toContain(`${m5} → ${next}`);
  await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
  expect(fixture.m5Urls).toEqual([new URL('/health', DEFAULT_M5_TAILNET_URL).href]);
  expect(fixture.sessions).toHaveLength(1);
  const notice = [...container.querySelectorAll('[role=status]')].map(node => node.textContent).find(text => text.includes('could not transcribe this file'));
  expect(notice).toBe(`${m5} could not transcribe this file (M5 Tailnet STT is still loading its models. Your audio was not sent to it). `
    + `It was transcribed by ${next} instead, the next provider in the order you agreed to.`);
  expect(container.textContent).toContain('Garden watering');
});

it('replaces "Trying the next provider" with the outcome when the next provider fails too', async () => {
  fixture.fail = true;
  const oldFetch = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => {
    if (path === '/api/cloud/map/status') return response({ available: true, personal: true, providers: {} });
    return oldFetch(path, options);
  });
  await mount('/import-audio', { preferences: { speech: ['m5_tailnet', 'openai'], map: ['anthropic'], models: { anthropic: 'claude-test' }, guidance: '' },
    keys: { openai: 'stub', anthropic: 'synthetic-map-key' } });
  const m5 = SPEECH_PROVIDERS.m5_tailnet.name, next = SPEECH_PROVIDERS.openai.name;
  await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
  const notice = [...container.querySelectorAll('[role=status]')].map(node => node.textContent).find(text => text.includes('could not transcribe'));
  expect(notice).toBe(`${m5} could not transcribe this file (M5 Tailnet STT is still loading its models. Your audio was not sent to it). `
    + `${next} was tried next and could not transcribe it either.`);
  expect(notice).not.toContain('Trying');
  expect(container.querySelector('[role=alert]').textContent).toContain('Provider refused');

});

it('replaces "Trying the next provider" when the import is stopped while that provider runs', async () => {
  fixture.holdDecode = true;
  const oldFetch = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => {
    if (path === '/api/cloud/map/status') return response({ available: true, personal: true, providers: {} });
    return oldFetch(path, options);
  });
  await mount('/import-audio', { preferences: { speech: ['m5_tailnet', 'openai'], map: ['anthropic'], models: { anthropic: 'claude-test' }, guidance: '' },
    keys: { openai: 'stub', anthropic: 'synthetic-map-key' } });
  const m5 = SPEECH_PROVIDERS.m5_tailnet.name, next = SPEECH_PROVIDERS.openai.name;
  const notice = () => [...container.querySelectorAll('[role=status]')].map(node => node.textContent).find(text => text.includes('could not transcribe'));
  await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
  // The second provider is running, and the notice says so.
  expect(fixture.sessions).toHaveLength(1);
  expect(notice()).toContain(`Trying ${next} next`);
  await click('Stop processing'); await flushArchive();
  expect(notice()).toBe(`${m5} could not transcribe this file (M5 Tailnet STT is still loading its models. Your audio was not sent to it). `
    + `The import was stopped before ${next} finished, so it may have received part or all of the audio.`);
  expect(container.querySelector('[role=alert]')).toBeNull();
});

it('reports a provider\'s own abort as a failure, not as the user stopping the import', async () => {
  fixture.failAbort = true;
  const oldFetch = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => {
    if (path === '/api/cloud/map/status') return response({ available: true, personal: true, providers: {} });
    return oldFetch(path, options);
  });
  await mount('/import-audio', { preferences: { speech: ['m5_tailnet', 'openai'], map: ['anthropic'], models: { anthropic: 'claude-test' }, guidance: '' },
    keys: { openai: 'stub', anthropic: 'synthetic-map-key' } });
  const next = SPEECH_PROVIDERS.openai.name;
  await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
  const notice = [...container.querySelectorAll('[role=status]')].map(node => node.textContent).find(text => text.includes('could not transcribe'));
  expect(notice).toContain(`${next} was tried next and could not transcribe it either.`);
  expect(notice).not.toContain('stopped');
});

// 2026-11-30, owner's ruling: uploaded files never go to Soniox, and the limit is 4 hours (tests/intent/cloud-audio-import.md).
const MIB = 1024 * 1024;
const speechRuntime = (speech, keys = {}) => ({ preferences: { speech, map: ['anthropic'], models: { anthropic: 'claude-test' }, guidance: '' }, keys: { anthropic: 'synthetic-map-key', ...keys } });
async function chooseLarge({ seconds, bytes, name = 'long.mp3' }) {
  fixture.seconds = seconds;
  const file = new File(['synthetic audio'], name, { type: name.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg' });
  Object.defineProperty(file, 'size', { value: bytes });
  file.arrayBuffer = vi.fn(async () => { throw new Error('read into memory'); });
  await act(async () => { const input = container.querySelector('#audio-import-file'); Object.defineProperty(input, 'files', { configurable: true, value: [file] }); input.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => {});
  return file;
}
const importOrder = () => [...container.querySelectorAll('p')].map(node => node.textContent).find(text => text.startsWith('Transcription '));
const submit = () => container.querySelector('button[type=submit]');
describe('imports without Soniox, up to 4 hours', () => {
  beforeEach(() => { withM5(async path => path.endsWith('/health') ? response({ status: 'healthy', engine: 'fluidaudio-parakeet' }) : response({ segments: [{ start: 0, end: 1, speaker: '1', text: 'Gardens need water.' }] })); });

  // afterEach also checks, for every test in this file, that nothing went to Soniox.
  it.each([
    ['nothing saved', undefined, {}, 'M5 Tailnet STT'],
    ['an empty order', [], {}, 'M5 Tailnet STT'],
    ['Soniox alone', ['soniox'], {}, 'M5 Tailnet STT'],
    ['Soniox alone with a personal Soniox key', ['soniox'], { soniox: 'synthetic' }, 'M5 Tailnet STT'],
    ['Soniox first', ['soniox', 'm5_tailnet'], { soniox: 'synthetic' }, 'M5 Tailnet STT'],
    ['Soniox as the fallback', ['m5_tailnet', 'soniox'], { soniox: 'synthetic' }, 'M5 Tailnet STT'],
    ['Soniox before an engine with no key', ['soniox', 'openai'], { soniox: 'synthetic' }, 'M5 Tailnet STT'],
    ['Soniox between two engines', ['openai', 'soniox', 'm5_tailnet'], { openai: 'stub', soniox: 'synthetic' }, 'OpenAI → M5 Tailnet STT'],
  ])('never sends a file to Soniox: %s', async (_, speech, keys, names) => {
    await mount('/import-audio', speechRuntime(speech, keys));
    expect(importOrder()).toBe('Transcription ' + names);
    expect(consentText()).not.toContain('Soniox');
    await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(container.textContent).toContain('Gardens need water.');
  });

  it('does not fall back to Soniox when every engine fails, and shows each failure', async () => {
    fixture.fail = true;
    withM5(async () => { throw new TypeError('Failed to fetch'); });
    await mount('/import-audio', speechRuntime(['m5_tailnet', 'openai', 'soniox'], { openai: 'stub', soniox: 'synthetic' }));
    await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(container.textContent).toContain('M5 Tailnet STT could not transcribe this file (M5 Tailnet STT did not answer this browser.');
    expect(container.textContent).toContain('Provider refused');
  });

  it.each([['longer than 300 s', 301, 5 * MIB], ['over 20 MiB', 200, 20 * MIB + 1], ['4 hours to the second', 14_400, 400 * MIB], ['as large as the M5 takes', 7200, 512 * MIB - 65_536], ['of unknown length', null, 100 * MIB], ['that reports a length it cannot have', 134_218, 5 * MIB], ['that reports no end', Infinity, 5 * MIB], ['that reports no length', 0, 5 * MIB]])('sends a file %s to the M5 without reading it into memory', async (_, seconds, bytes) => {
    await mount('/import-audio', speechRuntime(['soniox']));
    const file = await chooseLarge({ seconds, bytes });
    expect(container.querySelector('form [role=alert]')).toBeNull();
    await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(m5Calls('/v1/audio/transcriptions')).toHaveLength(1);
    if (bytes > 64 * MIB) expect(file.arrayBuffer).not.toHaveBeenCalled();
    expect(fixture.lengthReads).toBe(1); // the wait uses the length read when the file was chosen
    expect(container.textContent).toContain('Gardens need water.');
  });

  it.each([['over 4 hours', 14_400.5, 100 * MIB, 'takes up to 4 h of audio, and this file is 4 h 1 s long'], ['over 512 MiB', 3600, 512 * MIB + 1, 'no larger than 512 MiB. Split it, or save it as MP3 or M4A'], ['too large with the form around it', 3600, 512 * MIB, 'takes files up to 512 MiB']])('refuses a file %s before anything is sent, and says the limit', async (_, seconds, bytes, words) => {
    await mount('/import-audio', speechRuntime(['soniox']));
    await chooseLarge({ seconds, bytes });
    expect(container.querySelector('form [role=alert]').textContent).toContain(words);
    await permit();
    expect(submit().disabled).toBe(true);
    await act(async () => container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(m5Calls('/health')).toHaveLength(0);
    expect(container.querySelector('form')).toBeTruthy(); // no conversation was begun
  });

  it('leaves out an engine that cannot take the file, says why, and asks for permission for the others only', async () => {
    await mount('/import-audio', speechRuntime(['openai', 'm5_tailnet'], { openai: 'stub' }));
    expect(consentText()).toContain('send this audio to OpenAI, my M5 Tailnet speech server');
    await permit();
    await chooseLarge({ seconds: 3600, bytes: 30 * MIB });
    expect(container.querySelector('form input[type=checkbox]').checked).toBe(false);
    expect(container.textContent).toContain('Not used for this file: OpenAI takes files up to 25 MB (23.8 MiB), and this one is 30 MiB.');
    expect(consentText()).toContain('send this audio to my M5 Tailnet speech server for transcription');
    await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(fixture.sessions).toHaveLength(0);
    expect(m5Calls('/v1/audio/transcriptions')).toHaveLength(1);
    expect(container.textContent).toContain('Not used for this file: OpenAI');
  });

  it('refuses, with what to do, when the only engine cannot take the file, and adds no engine that was not chosen', async () => {
    await mount('/import-audio', speechRuntime(['openai'], { openai: 'stub' }));
    await chooseLarge({ seconds: 3600, bytes: 10 * MIB });
    expect(container.querySelector('form [role=alert]').textContent).toContain('OpenAI takes up to 23 min 20 s of audio, and this file is 1 h long. Turn on M5 Tailnet STT in Settings');
    await permit();
    expect(submit().disabled).toBe(true);
    expect(m5Calls('/health')).toHaveLength(0);
  });

  it('tells someone with no Tailscale and no key that nothing is set up here, without a Soniox error', async () => {
    withM5(async () => { throw new TypeError('Failed to fetch'); });
    await mount('/import-audio', speechRuntime(['soniox']));
    await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
    const alert = [...container.querySelectorAll('[role=alert]')].map(node => node.textContent).find(text => text.includes('No other engine'));
    expect(alert).toContain('M5 Tailnet STT did not answer this browser.');
    expect(alert).toContain('add an OpenAI, Gemini or OpenRouter key under Speech-to-text in Settings and turn that engine on.');
    expect(container.textContent).not.toMatch(/Soniox|shared limit|300 seconds/);
  });

  it('does not say nothing else is set up when the M5 took the file and then failed', async () => {
    withM5(async path => path.endsWith('/health') ? response({ status: 'healthy' }) : response({ error: 'x' }, 500));
    await mount('/import-audio', speechRuntime(['m5_tailnet']));
    await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(container.textContent).toContain('HTTP 500');
    expect(container.textContent).not.toContain('No other engine');
  });

  it('does not say nothing else is set up when another engine was tried first', async () => {
    fixture.fail = true; withM5(async () => { throw new TypeError('Failed to fetch'); });
    const old = fetch.getMockImplementation();
    fetch.mockImplementation(async (path, options) => path === 'https://api.openai.com/v1/audio/transcriptions' ? new Response('x', { status: 429 }) : old(path, options));
    await mount('/import-audio', speechRuntime(['openai', 'm5_tailnet'], { openai: 'synthetic' }));
    await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(container.textContent).toContain('OpenAI could not transcribe this file');
    expect(container.textContent).toContain('M5 Tailnet STT did not answer this browser.');
    expect(container.textContent).not.toContain('No other engine');
  });

  it('names the engine to turn on when its key is saved but it is not in the order', async () => {
    withM5(async () => { throw new TypeError('Failed to fetch'); });
    await mount('/import-audio', speechRuntime(['soniox'], { gemini: 'synthetic' }));
    await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(container.textContent).toContain('M5 Tailnet STT did not answer this browser.');
    expect(container.textContent).toContain('turn on Gemini under Speech-to-text in Settings (the key is already saved here).');
  });

  it('says a saved key could not be opened, since its engine is then missing from the list', async () => {
    await mount('/import-audio', { ...speechRuntime(['gemini']), credentialError: 'A saved provider key could not be opened. Replace it in Settings.' });
    expect(importOrder()).toBe('Transcription M5 Tailnet STT');
    expect(container.textContent).toContain('could not be opened. Replace it in Settings. Engines that need it are not in the list above.');
  });

  it('says on the page when the original could not be saved, offers to try again, and says so again when reopened', async () => {
    fixture.noRoom = true;
    await mount('/import-audio', speechRuntime(['m5_tailnet'])); await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
    const visible = () => [...container.querySelectorAll('[role=status]')].filter(node => !node.closest('[hidden]')).map(node => node.textContent).join(' | ');
    expect(visible()).toContain('The original audio could not be saved in this browser: keep your file.');
    expect(fixture.writes.at(-1).snapshot.transcript.finalText).toBe('Gardens need water.');
    const saved = fixture.writes.at(-1).snapshot;
    fixture.noRoom = false; await click('Retry browser saving'); await flushArchive();
    expect(fixture.writes.flatMap(write => write.chunks)).toHaveLength(1);
    expect(visible()).not.toContain('could not be saved');
    fixture.restored = { ...saved, audio: null };
    await act(async () => root.unmount()); root = createRoot(container);
    await mount('/import-audio?local=' + saved.id, speechRuntime(['m5_tailnet']));
    expect(visible()).toContain('Your own file is the only copy.');
  });

  it('says when a transcript ends long before the file does, and does not keep it for the next import of the file', async () => {
    vi.stubGlobal('indexedDB', {}); fixture.cachedFor = null;
    await mount('/import-audio', speechRuntime(['m5_tailnet'])); fixture.seconds = 3600;
    const file = await chooseLarge({ seconds: 3600, bytes: 10 * MIB }); file.arrayBuffer = async () => new ArrayBuffer(8);
    await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(container.textContent).toContain('The transcript ends at 1 s of 1 h.');
    expect(fixture.writes.at(-1).snapshot.audioCacheKey).toBeUndefined();
  });

  it('hands a file OpenAI refused on to the next engine, with the limit OpenAI has', async () => {
    const old = fetch.getMockImplementation();
    fetch.mockImplementation(async (path, options) => path === 'https://api.openai.com/v1/audio/transcriptions' ? new Response('x', { status: 400 }) : old(path, options));
    await mount('/import-audio', speechRuntime(['openai', 'm5_tailnet'], { openai: 'synthetic' }));
    await chooseLarge({ seconds: null, bytes: 10 * MIB }); await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(container.textContent).toContain('OpenAI takes files up to 25 MB (23.8 MiB) and about 23 min 20 s of audio');
    expect(m5Calls('/v1/audio/transcriptions')).toHaveLength(1);
  });

  describe('permission', () => {
    const ticked = () => container.querySelector('form input[type=checkbox]').checked;
    it('falls when another file is chosen, even for the same engines', async () => {
      await mount('/import-audio', speechRuntime(['m5_tailnet'])); await choose(); await permit();
      expect(ticked()).toBe(true);
      await choose('another.mp3');
      expect(ticked()).toBe(false);
    });
    it('falls when the length, once read, takes an engine out of the list', async () => {
      let answer;
      vi.stubGlobal('Audio', class { addEventListener(type, listener) { if (type === 'loadedmetadata') answer = listener; } removeEventListener() {} removeAttribute() {} load() {} get duration() { return 3600; } });
      await mount('/import-audio', speechRuntime(['openai', 'm5_tailnet'], { openai: 'stub' }));
      await chooseLarge({ seconds: 3600, bytes: 10 * MIB }); await permit();
      expect(ticked()).toBe(true);
      await act(async () => { answer(); }); await act(async () => {});
      expect(ticked()).toBe(false);
      expect(submit().disabled).toBe(true);
    });
    it('falls when the settings change underneath it, as they do when a key is added', async () => {
      await mount('/import-audio', speechRuntime(['m5_tailnet'])); await choose(); await permit();
      await mount('/import-audio', speechRuntime(['m5_tailnet']));
      expect(ticked()).toBe(false);
    });
    it('cannot be used while the saved keys are being read', async () => {
      await mount('/import-audio', { ...speechRuntime(['openai'], {}), credentialsReady: false });
      expect(container.textContent).toContain('Reading your saved keys');
      expect(importOrder()).toBe('Transcription …');
      expect(consentText()).toContain('the engines in your order');
      await choose(); await permit();
      expect(submit().disabled).toBe(true);
    });
  });

  it('adds the M5 in front for a link that asks for it, and names it', async () => {
    await mount('/import-audio?edge=1', speechRuntime(['openai'], { openai: 'stub' }));
    expect(importOrder()).toBe('Transcription M5 Tailnet STT → OpenAI');
    expect(consentText()).toContain('send this audio to my M5 Tailnet speech server, OpenAI');
  });

  it('repeats what was left out when every other engine fails too', async () => {
    withM5(async () => { throw new TypeError('Failed to fetch'); });
    await mount('/import-audio', speechRuntime(['openai', 'm5_tailnet', 'gemini'], { openai: 'stub', gemini: 'synthetic' }));
    await chooseLarge({ seconds: 3000, bytes: 10 * MIB }); await permit(); await click('Create transcript & threads'); await flushArchive();
    const notice = [...container.querySelectorAll('[role=status]')].map(node => node.textContent).find(text => text.includes('could not transcribe'));
    expect(notice).toContain('Not used for this file: OpenAI takes up to 23 min 20 s of audio');
    expect(notice).toContain('M5 Tailnet STT could not transcribe this file');
  });

  it('ignores the length of a file that was replaced while it was being read', async () => {
    const answers = [];
    vi.stubGlobal('Audio', class { addEventListener(type, listener) { if (type === 'loadedmetadata') answers.push({ listener, audio: this }); } removeEventListener() {} removeAttribute() {} load() {} get duration() { return this.seconds; } });
    await mount('/import-audio', speechRuntime(['m5_tailnet']));
    await choose('first.mp3'); await choose('second.mp3');
    answers[1].audio.seconds = 60; await act(async () => { answers[1].listener(); }); await act(async () => {});
    answers[0].audio.seconds = 20_000; await act(async () => { answers[0].listener(); }); await act(async () => {});
    await permit();
    expect(submit().disabled).toBe(false);
    expect(container.querySelector('form [role=alert]')).toBeNull();
  });

  it('offers to re-transcribe only a file whose transcript can be reused', async () => {
    await mount('/import-audio', speechRuntime(['m5_tailnet']));
    await chooseLarge({ seconds: 60, bytes: 64 * MIB });
    expect(container.textContent).toContain('Re-transcribe');
    await chooseLarge({ seconds: 60, bytes: 64 * MIB + 1 });
    expect(container.textContent).not.toContain('Re-transcribe');
  });

  it('prepares a voice sample only after opt-in and keeps it out of the archive', async () => {
    const oldFetch = fetch;
    const upload = vi.fn();
    const health = new URL('/health', DEFAULT_M5_TAILNET_URL).href;
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
      if (url === health) return response({ status: 'healthy', engine: 'fluidaudio-parakeet' });
      if (url !== DEFAULT_M5_TAILNET_URL) return oldFetch(url, options);
      upload(options.body);
      return response({
        segments: [{ start: 0, end: 6, speaker: '1', text: 'Gardens need water.' }],
        speaker_voice_samples: { model_id: 'ecapa-tdnn-192', speakers: {
          1: { embedding: [1, ...Array(191).fill(0)], solo_seconds: 5, cohesion: 0.8 },
        } },
      });
    }));
    await mount('/import-audio', speechRuntime(['m5_tailnet']));
    await choose(); await permit();
    const consent = [...container.querySelectorAll('label')].find(label => label.textContent.includes('permission to prepare voice samples'));
    await act(async () => consent.querySelector('input').click());
    await act(async () => submit().click());
    await flushArchive();
    expect(upload.mock.calls[0][0].get('include_voice_samples')).toBe('true');
    expect(upload.mock.calls[0][0].get('voice_sample_model')).toBe('ecapa-tdnn-192');
    expect(container.textContent).toContain('Voice profiles');
    expect(fixture.writes.some(({ snapshot }) => snapshot.transcript?.finalTokens?.length)).toBe(true);
    expect(JSON.stringify(fixture.writes)).not.toContain('ecapa-tdnn-192');
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/api/voice/'))).toBe(false);
  });

  it('reads only what it needs before Start, and waits for it', async () => {
    let answer;
    vi.stubGlobal('Audio', class { addEventListener(type, listener) { if (type === 'loadedmetadata') answer = listener; } removeEventListener() {} removeAttribute() {} load() {} get duration() { return 60; } });
    await mount('/import-audio', speechRuntime(['m5_tailnet'])); await choose(); await permit();
    expect(container.textContent).toContain('Reading the file’s length on this device');
    expect(submit().disabled).toBe(true);
    await act(async () => { answer(); }); await act(async () => {});
    expect(submit().disabled).toBe(false);
    expect(m5Calls('/health')).toHaveLength(0);
  });

  it('reuses a transcript Soniox made before the change, which sends nothing anywhere', async () => {
    const { audioCacheKey } = await import('../services/cloud/audioTranscriptCache.js');
    vi.stubGlobal('indexedDB', {});
    fixture.cachedFor = key => (key.includes(':soniox:') ? transcript : null);
    expect(audioCacheKey({ sha256: 'x', provider: 'soniox' })).toBe('x:soniox:d1');
    await mount('/import-audio', speechRuntime(['m5_tailnet'])); await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
    expect(container.textContent).toContain('Loaded cached Soniox transcript');
    expect(m5Calls('/health')).toHaveLength(0);
    fixture.cachedFor = null;
  });
});

const m5 = 'https://adityas-macbook-pro.tail4741ad.ts.net:5443';
const m5Runtime = { preferences: { speech: ['m5_tailnet', 'openai'], map: ['anthropic'], models: { anthropic: 'claude-test' } },
  keys: { openai: 'stub', anthropic: 'synthetic-map-key' } };
function withM5(handler) {
  const oldFetch = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => {
    if (typeof path === 'string' && path.startsWith(m5)) return handler(path, options);
    if (path === '/api/cloud/map/status') return response({ available: true, personal: true, providers: {} });
    if (path === '/api/cloud/map/generate') {
      const input = JSON.parse(options.body);
      return response({ request_id: '00000000-0000-4000-8000-000000000001', backend: 'anthropic', model: 'claude-test', artifact: mapped(input.source) });
    }
    return oldFetch(path, options);
  });
}
const m5Calls = suffix => fetch.mock.calls.filter(([path]) => path === m5 + suffix);

it('leaves M5 Tailnet STT at once when its health check fails, sends it no audio, and says why it moved on', async () => {
  withM5(async () => { throw new TypeError('Failed to fetch'); });
  await mount('/import-audio', m5Runtime);
  expect(container.textContent).toContain('M5 Tailnet STT → OpenAI');
  await choose('garden.wav'); await permit(); await click('Create transcript & threads'); await flushArchive();
  expect(m5Calls('/health')).toHaveLength(1);
  expect(m5Calls('/v1/audio/transcriptions')).toHaveLength(0);
  expect(fixture.sessions).toHaveLength(1);
  expect(container.textContent).toContain('M5 Tailnet STT did not answer this browser.');
  expect(container.textContent).toContain('It was transcribed by OpenAI instead');
  expect(container.textContent).toContain('Gardens need water.');
});

it('shows when the M5 wait ends and moves to the next provider when asked', async () => {
  // Ten minutes of audio in 6 MiB: one minute, a tenth of its length, and 12 s to upload it.
  vi.stubGlobal('Audio', class {
    addEventListener(type, listener) { if (type === 'loadedmetadata') this.loaded = listener; }
    removeEventListener() {}
    removeAttribute() { this.src = ''; }
    load() { if (this.src) queueMicrotask(() => this.loaded?.()); }
    get duration() { return 600; }
  });
  let upload;
  withM5(async (path, options) => path.endsWith('/health')
    ? response({ status: 'healthy', engine: 'fluidaudio-parakeet' })
    : new Promise((resolve, reject) => {
        upload = options.signal;
        options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }));
  await mount('/import-audio', m5Runtime);
  await chooseLarge({ seconds: 600, bytes: 6 * MIB, name: 'garden.wav' }); await permit(); await click('Create transcript & threads');
  await act(async () => new Promise(resolve => setTimeout(resolve, 50)));
  expect(container.textContent).toMatch(/Transcribing your audio on M5 Tailnet STT\. · \d+ s elapsed · Falls back to OpenAI in (132|131) s/);
  expect(fixture.sessions).toHaveLength(0);
  await click('Use OpenAI now'); await flushArchive();
  expect(upload.aborted).toBe(true);
  expect(fixture.sessions).toHaveLength(1);
  expect(container.textContent).toContain('Skipped M5 Tailnet STT). It was transcribed by OpenAI instead');
  expect(button('Use OpenAI now')).toBeUndefined();
  expect(container.textContent).toContain('Gardens need water.');
});

it('ignores an M5 address supplied by a link, so a crafted URL cannot redirect the audio or the saved token', async () => {
  const attacker = 'https://attacker.tail9999.ts.net';
  withM5(async path => path.endsWith('/health')
    ? response({ engine: 'fluidaudio-parakeet', status: 'healthy' })
    : response({ segments: [{ start: 0, end: 1, speaker: 'SPEAKER_00', text: 'Gardens need water.' }] }));
  await mount(`/import-audio?edge=1&edge_url=${encodeURIComponent(`${attacker}/v1/audio/transcriptions`)}`,
    { ...m5Runtime, keys: { ...m5Runtime.keys, m5_tailnet: 'synthetic-m5-token' } });
  await choose('garden.wav'); await permit(); await click('Create transcript & threads'); await flushArchive();
  expect(fetch.mock.calls.filter(([path]) => typeof path === 'string' && path.startsWith(attacker))).toHaveLength(0);
  // The saved token goes to the configured host's health check and nowhere else.
  expect(m5Calls('/health')).toHaveLength(1);
  expect(m5Calls('/health')[0][1].headers.Authorization).toBe('Bearer synthetic-m5-token');
});

// OpenRouter Audio runs for real here (only its network reply is synthetic); OpenAI is the stub engine above.
const OPENROUTER_AUDIO_URL = 'https://openrouter.ai/api/v1/chat/completions';
const openRouterRuntime = (speech = ['openrouter', 'openai']) => ({
  preferences: { speech, map: ['anthropic'], models: { anthropic: 'claude-test' }, guidance: '' },
  keys: { openrouter: 'synthetic-openrouter-key', openai: 'stub', anthropic: 'synthetic-map-key' },
});
function withOpenRouterAudio(reply) {
  const oldFetch = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => {
    if (path === OPENROUTER_AUDIO_URL) return reply(options);
    if (path === '/api/cloud/map/status') return response({ available: true, personal: true, providers: {} });
    if (path === '/api/cloud/map/generate') {
      const input = JSON.parse(options.body); posts.push(input);
      return response({ request_id: '00000000-0000-4000-8000-000000000001', backend: 'anthropic', model: 'claude-test', artifact: mapped(input.source) });
    }
    return oldFetch(path, options);
  });
}
const ledger = provider => readSitesCostEntries().filter(entry => entry.provider === provider)
  .map(({ kind, model, outcome, errorCode }) => ({ kind, model, outcome, errorCode }));
// OpenRouter is a router: its ledger row names the model that received the recording, not "openrouter" again.
const OPENROUTER_AUDIO_MODEL = 'google/gemini-2.5-flash';

// 2026-11-29 review (ORA-9): the cost ledger recorded every OpenRouter failure as 'stt_failed', so a bad key, a rate
// limit and a timeout could not be told apart afterwards.
it('records why OpenRouter Audio failed in the cost ledger and gives the file to the next provider', async () => {
  withOpenRouterAudio(async () => new Response('synthetic provider text', { status: 429 }));
  await mount('/import-audio', openRouterRuntime());
  await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
  expect(fetch.mock.calls.filter(([path]) => path === OPENROUTER_AUDIO_URL)).toHaveLength(1);
  expect(ledger('openrouter')).toEqual([{ kind: 'stt', model: OPENROUTER_AUDIO_MODEL, outcome: 'error', errorCode: 'http' }]);
  // Every other speech provider's row is recorded as before.
  expect(ledger('openai')).toEqual([{ kind: 'stt', model: 'openai', outcome: 'ok', errorCode: undefined }]);
  expect(fixture.sessions).toHaveLength(1);
  const notice = [...container.querySelectorAll('[role=status]')].map(node => node.textContent).find(text => text.includes('could not transcribe this file'));
  expect(notice).toBe('OpenRouter Audio could not transcribe this file (OpenRouter audio transcription returned HTTP 429. Your original audio is preserved). '
    + 'It was transcribed by OpenAI instead, the next provider in the order you agreed to.');
  expect(container.textContent).not.toContain('synthetic provider text');
});

// 2026-11-29 review: a speaker label longer than the transcript file allows (128 characters) made OpenRouter Audio
// report success and the page then fail: "Invalid recording transcript", no transcript file and no threads.
it('finishes an OpenRouter Audio import whose reply carries an over-long speaker label', async () => {
  const speaker = 'Speaker 1 ' + 'x'.repeat(190);
  withOpenRouterAudio(async () => response({ choices: [{ finish_reason: 'stop', message: { role: 'assistant',
    content: JSON.stringify({ segments: [{ start: 0, end: 2, speaker, text: 'Gardens need water.' }] }) } }] }));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await mount('/import-audio', openRouterRuntime(['openrouter']));
  await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
  expect([...container.querySelectorAll('[role=alert]')].map(node => node.textContent)).toEqual([]);
  expect(ledger('openrouter')).toEqual([{ kind: 'stt', model: OPENROUTER_AUDIO_MODEL, outcome: 'ok', errorCode: undefined }]);
  expect(posts.map(post => post.source.finalTokens)).toEqual([
    [{ text: 'Gardens need water.', speaker: speaker.slice(0, 128), startMs: 0, endMs: 2000 }]]);
  expect(container.textContent).toContain('Garden watering');
});

// 2026-11-29 review (ORA-2): the consent said "the listed transcription providers". With OpenRouter Audio the
// recording goes to OpenRouter and on to Google, which runs the model, and neither was named. The consent now
// names every party that may receive the audio, in the order they are tried.
const consentText = () => container.querySelector('form input[type=checkbox]').closest('label').textContent;

it('names OpenRouter and the model host it passes the audio to in the import consent', async () => {
  await mount('/import-audio', openRouterRuntime(['openrouter', 'soniox', 'openai']));
  expect(consentText()).toContain('send this audio to OpenRouter (which passes it to Google to run Gemini 2.5 Flash), OpenAI for transcription and its transcript to Anthropic (Claude) in the configured order');
  expect(consentText()).not.toContain('the listed transcription providers');
});

it('names only the engines in the order', async () => {
  await mount('/import-audio', openRouterRuntime(['openai']));
  expect(consentText()).toContain('send this audio to OpenAI for transcription and its transcript to Anthropic (Claude) in the configured order');
  expect(consentText()).not.toMatch(/OpenRouter|Google|M5|Soniox/);
});

it('names a recipient for every speech provider that can be in the order', async () => {
  const runtime = openRouterRuntime(Object.keys(SPEECH_PROVIDERS));
  runtime.keys = { ...runtime.keys, openai: 'synthetic-openai-key', gemini: 'synthetic-gemini-key' };
  await mount('/import-audio', runtime);
  expect(consentText()).toContain('send this audio to OpenAI, Google Gemini through Google AI Studio, '
    + 'OpenRouter (which passes it to Google to run Gemini 2.5 Flash), my M5 Tailnet speech server for transcription');
});

// The change above is for OpenRouter Audio alone. Gemini also has a model of its own; its row still reads 'gemini'.
it('leaves the ledger row of a provider that is not a router as it was', async () => {
  const oldFetch = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => {
    if (String(path).startsWith('https://generativelanguage.googleapis.com/')) {
      return response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({
        segments: [{ start: 0, end: 2, speaker: 'Speaker 1', text: 'Gardens need water.' }] }) }] } }] });
    }
    if (path === '/api/cloud/map/status') return response({ available: true, personal: true, providers: {} });
    if (path === '/api/cloud/map/generate') {
      const input = JSON.parse(options.body);
      return response({ request_id: '00000000-0000-4000-8000-000000000001', backend: 'anthropic', model: 'claude-test', artifact: mapped(input.source) });
    }
    return oldFetch(path, options);
  });
  await mount('/import-audio', { preferences: { speech: ['gemini'], map: ['anthropic'], models: { anthropic: 'claude-test' }, guidance: '' },
    keys: { gemini: 'synthetic-gemini-key', anthropic: 'synthetic-map-key' } });
  await choose(); await permit(); await click('Create transcript & threads'); await flushArchive();
  expect(ledger('gemini')).toEqual([{ kind: 'stt', model: 'gemini', outcome: 'ok', errorCode: undefined }]);
});
