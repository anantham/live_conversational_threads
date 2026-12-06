// @vitest-environment jsdom
// Test intent: tests/intent/map-view-download-audio.md. The real viewer, hook and handoff; a stub browser store.
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRecordingThreads } from '../services/cloud/recordingThreads.js';
import { stageGeneratedMap } from '../services/cloud/generatedMapHandoff.js';

const context = vi.hoisted(() => ({ state: null, params: {}, pathname: '/view', compact: false, store: null, navigate: null }));
vi.mock('react-router-dom', () => ({ useNavigate: () => context.navigate, useParams: () => context.params, useLocation: () => ({ pathname: context.pathname, search: '', state: context.state }), Link: 'a' }));
vi.mock('../services/dataProvider', () => ({ useDataProvider: () => ({ conversations: {} }) }));
vi.mock('../hooks/useMediaQuery', () => ({ COMPACT_VIEWER_QUERY: 'fixture-compact', useMediaQuery: () => context.compact }));
vi.mock('../services/threadsLibraryStore', () => ({ openThreadsArtifact: async bundle => ({ outcome: 'new', edited: false, record: { id: 'remembered', bundle } }), rememberThreadsArtifact: async () => ({ id: 'remembered' }), getThreadsLibraryRecord: async () => null, getThreadsLibraryRecordByDriveFileId: async () => null }));
vi.mock('../services/cloud/localConversationStore', () => ({ readLocalConversation: id => context.store(id) }));
vi.mock('../components/MinimalGraph', () => ({ default: () => <div data-testid="graph" /> }));
vi.mock('../components/MinimalLegend', () => ({ default: () => null }));
vi.mock('../components/NodeDetail', () => ({ default: () => null }));
vi.mock('../components/TimelineRibbon', () => ({ default: () => null }));
vi.mock('../components/threads/YouTubeSourcePanel', () => ({ default: () => null }));
import ThreadsViewer from './ThreadsViewer.jsx';

const ID = 'fixture-recording';
const bundle = createRecordingThreads({ recordingId: ID, startedAt: 1_790_000_000_000, complete: true,
  finalTokens: [{ text: 'Exact synthetic recorded words.', speaker: 'fixture-speaker', startMs: 1000, endMs: 2000 }],
  graph: { nodes: [{ id: 'fixture-moment', node_name: 'Synthetic generated moment', semantic_type: 'chunk', semantic_level: 1, source_ref: { utterance_ids: ['utterance-0001'] } }], edges: [] } }).bundle;
const part = (number, complete = true) => ({ number, mimeType: 'audio/webm', complete, blob: new Blob([`part ${number}`]) });
const saved = (segments, extra = {}) => ({ id: ID, stage: 'stopped', recording: { id: ID }, audio: { segments, complete: segments.every(s => s.complete) }, ...extra });
const fromAudio = () => ({ generatedMapId: stageGeneratedMap(bundle, { audio: true }), remember: false });

let root, host, created, revoked, downloads;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; window.__MG_DEBUG__ = false; window.history.replaceState(null, '', '/view'); localStorage.clear();
  Object.assign(context, { params: {}, pathname: '/view', compact: false, navigate: vi.fn(), store: vi.fn(async () => saved([part(1)])) });
  created = []; revoked = []; downloads = [];
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = blob => { created.push(blob); return `blob:${created.length}`; }; static revokeObjectURL = url => revoked.push(url); });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { downloads.push(this.download); });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No network request is allowed'); }));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
// jsdom's Blob cannot be read; browsers' can.
Blob.prototype.arrayBuffer ||= function () { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error); reader.readAsArrayBuffer(this); }); };
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const open = async (props = {}) => { await act(async () => root.render(<StrictMode><ThreadsViewer {...props} /></StrictMode>)); await settle(); };
const waitFor = async done => { for (let i = 0; i < 50 && !done(); i++) await act(async () => new Promise(resolve => setTimeout(resolve, 10))); };
const audioButtons = () => [...host.querySelectorAll('button')].map(b => b.textContent).filter(text => /audio/i.test(text));
const press = async text => { await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === text).click()); await settle(); };

it.each([false, true])('downloads a single part beside the map in every view (compact=%s)', async compact => {
  context.compact = compact; context.state = fromAudio(); await open();
  expect(host.textContent).toContain('Map copy · kept in this view · not saved');
  expect(host.textContent).toContain('Audio saved in this browser');
  const playback = created.length; // the player's own URL for a single complete part
  await press('Download audio');
  expect(created).toHaveLength(playback + 1);
  const url = `blob:${created.length}`;
  expect(downloads).toEqual([`recording-${ID}.webm`]); expect(fetch).not.toHaveBeenCalled();
  const views = new Set();
  for (let i = 0; i < 4; i++) {
    const toggle = host.querySelector('[aria-label^="Current view:"]'); views.add(toggle.getAttribute('aria-label').split('.')[0]);
    await act(async () => toggle.click()); await settle();
    expect(audioButtons()).toEqual(['Download audio']);
  }
  expect(views.size).toBeGreaterThanOrEqual(2);
  expect(revoked).not.toContain(url);
  await act(async () => root.unmount()); root = createRoot(host);
  expect(revoked.filter(value => value === url)).toHaveLength(1);
});

it('offers several parts, which playback refuses, as one press, and says the recording is partial', async () => {
  context.store = vi.fn(async () => saved([part(1), part(2, false)])); context.state = fromAudio(); await open();
  const before = created.length;
  await press('Download partial audio'); await waitFor(() => downloads.length);
  // These stand-ins are not WebM, so they come whole in a zip, and the bar says why.
  expect(downloads).toEqual([`recording-${ID}.zip`]); expect(created).toHaveLength(before + 1);
  expect(host.textContent).toContain('could not be joined');
});

it('a recording that was still going when it was saved is partial although each stored part is complete', async () => {
  context.store = vi.fn(async () => saved([part(1)], { stage: 'recording' })); context.state = fromAudio(); await open();
  expect(audioButtons()).toEqual(['Download partial audio']);
});

it.each([['nothing saved', async () => null], ['no audio saved', async () => ({ ...saved([]), audio: null })]])('says so and has no link with %s', async (_, store) => {
  context.store = store; context.state = fromAudio(); await open();
  expect(host.textContent).toContain('No audio saved in this browser'); expect(audioButtons()).toEqual([]);
});

it('a store that cannot be read is not "no audio"', async () => {
  context.store = vi.fn(async () => { throw new Error('blocked'); }); context.state = fromAudio(); await open();
  expect(host.textContent).toContain('Could not check for audio saved in this browser'); expect(host.textContent).not.toContain('No audio saved');
  context.store = vi.fn(async () => saved([part(1)])); await press('Check again');
  expect(audioButtons()).toEqual(['Download audio']);
});

it('a map made from text says nothing about audio, even when the store holds some under its id', async () => {
  context.state = { generatedMapId: stageGeneratedMap(bundle), remember: false }; await open();
  expect(host.textContent).toContain('Map copy · kept in this view · not saved');
  expect(audioButtons()).toEqual([]); expect(host.textContent).not.toMatch(/audio saved/i);
});

it.each([
  ['a public copy', { params: { publicId: '00000000-0000-4000-8000-000000000001' }, pathname: '/public/x' }, {}],
  ['a private-cloud copy', { pathname: '/private-files' }, { privateBundle: bundle, onPrivateClose: () => {} }],
])('never in %s, even with the router state of a generated map and the same conversation id', async (_, where, props) => {
  Object.assign(context, where, { state: fromAudio() });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => structuredClone(bundle) })));
  await open(props);
  expect(host.textContent).toMatch(/Public copy|Private cloud copy/);
  expect(audioButtons()).toEqual([]); expect(host.textContent).not.toMatch(/audio saved/i);
});

it('never for a map passed directly, or opened from the library or a file', async () => {
  context.state = { threadsBundle: bundle, remember: false }; await open();
  expect(audioButtons()).toEqual([]); expect(host.textContent).not.toMatch(/audio saved/i);
  await act(async () => root.unmount()); root = createRoot(host);
  context.state = { threadsBundle: bundle, sourceName: 'fixture.threads' }; await open();
  expect(audioButtons()).toEqual([]); expect(host.textContent).not.toMatch(/audio saved/i);
});

const choose = async () => {
  const input = host.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: [Object.assign(new File(['x'], 'fixture.threads'), { text: async () => JSON.stringify(bundle) })] });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  await waitFor(() => host.textContent.includes('Synthetic generated moment')); await settle();
  expect(host.textContent).toContain('Synthetic generated moment');
};
it.each([
  ['opened after it', async () => { await choose(); }],
  ['opened after it, then browser Back', async generated => { await choose(); context.state = generated; await open(); }],
  ['opened after it and browser Back', async generated => { context.state = generated; await open(); await choose(); }],
])('never for another file with the same id %s', async (_, go) => {
  const generated = fromAudio(); context.state = generated; await open(); expect(audioButtons()).toEqual(['Download audio']);
  context.navigate.mockImplementation(() => { context.state = null; });
  await press('Open another file'); await open();
  context.store.mockClear();
  await go(generated);
  expect(audioButtons()).toEqual([]); expect(host.textContent).not.toMatch(/audio saved/i);
  expect(context.store).toHaveBeenCalledTimes(1); // playback's own read; the download does not read at all
});
