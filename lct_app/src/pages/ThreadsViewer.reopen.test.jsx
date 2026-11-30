// @vitest-environment jsdom
// Test intent: tests/intent/reopen-keeps-edited-copy.md. The real viewer with a stand-in library; the real library and
// browser: tests/e2e-sites/reopen-keeps-copy.spec.js.
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const context = vi.hoisted(() => ({ state: null, search: '', params: {}, lib: {}, drive: null, calls: [] }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => { context.state = null; }, useParams: () => context.params, useLocation: () => ({ pathname: '/view', search: context.search, state: context.state }), Link: 'a' }));
vi.mock('../services/dataProvider', () => ({ useDataProvider: () => ({ conversations: {} }) }));
vi.mock('../hooks/useMediaQuery', () => ({ COMPACT_VIEWER_QUERY: 'x', useMediaQuery: () => false }));
vi.mock('../services/threadsLibraryStore', () => Object.fromEntries(['openThreadsArtifact', 'rememberThreadsArtifact', 'keepSavedArtifact', 'saveArtifactBeside', 'replaceSavedArtifact', 'saveUnopenedArtifact', 'getThreadsLibraryRecord', 'getThreadsLibraryRecordByDriveFileId']
  .map(name => [name, (...args) => { context.calls.push([name, ...args]); return context.lib[name](...args); }])));
vi.mock('../components/threads/SpatialLandscapeCanvas', () => ({ default: ({ bundle, nodes, onAddReaction, overflowMenu }) => <div>{overflowMenu}<h2>{bundle.conversation_title}</h2><button type="button" onClick={() => onAddReaction({ nodeId: nodes[0].id, kind: 'revisit' })}>react</button></div> }));
for (const name of ['MinimalGraph', 'MinimalLegend', 'NodeDetail', 'TimelineRibbon']) vi.doMock(`../components/${name}`, () => ({ default: () => null }));
vi.mock('../components/threads/YouTubeSourcePanel', () => ({ default: () => null }));
vi.mock('../components/threads/DriveThreadsGate', () => ({ default: ({ onArtifact }) => { context.drive = onArtifact; return <p>Drive gate</p>; } }));
import ThreadsViewer from './ThreadsViewer.jsx';

const map = (title, id = 'garden') => ({ format: 'lct.threads', format_version: 2, conversation_id: id, conversation_title: title, graph_data: [{ id: 'm', semantic_level: 1, semantic_type: 'chunk', node_name: 'Moment' }], edges: [], edge_schema: { version: 1, directed: true, endpoint_space: 'graph_data.id' }, utterances: [{ id: 'u', text: 'x', speaker_id: 'S' }] });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const record = (title, id = 'garden') => ({ id, title, bundle: map(title) });
let host, root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; window.__MG_DEBUG__ = false;
  Object.assign(context, { state: { threadsBundle: map('From the file'), sourceName: 'garden.threads' }, search: '', params: {}, drive: null, calls: [], lib: {
    openThreadsArtifact: async bundle => ({ outcome: 'new', edited: false, record: { id: 'garden', title: 't', bundle } }), rememberThreadsArtifact: async (bundle, o) => ({ id: o.recordId, bundle }),
    keepSavedArtifact: async id => record('Mine, as it is now', id), saveArtifactBeside: async bundle => ({ id: 'garden~2', title: 't', bundle }), replaceSavedArtifact: async (bundle, o) => ({ id: o.recordId, title: 't', bundle }),
    saveUnopenedArtifact: async bundle => ({ id: 'garden~3', bundle }), getThreadsLibraryRecord: async () => null, getThreadsLibraryRecordByDriveFileId: async () => null } });
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  window.history.replaceState(null, '', '/view');
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });
const render = () => act(async () => root.render(<StrictMode><ThreadsViewer /></StrictMode>));
const settle = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
const press = async name => { await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent.startsWith(name)).click()); await settle(); };
const title = () => host.querySelector('h2')?.textContent;
const calls = name => context.calls.filter(([called]) => called === name);
const different = (extra = {}) => { context.lib.openThreadsArtifact = async () => ({ outcome: 'different', edited: true, record: record('Mine'), ...extra }); };

it('shows nothing of a file until the library has answered, and asks it once', async () => {
  const answer = deferred(); context.lib.openThreadsArtifact = () => answer.promise;
  await render(); expect(title()).toBeUndefined(); expect(host.textContent).toContain('Loading');
  await act(async () => answer.resolve({ outcome: 'kept', edited: true, record: record('Mine') })); await settle();
  expect(title()).toBe('Mine'); expect(calls('openThreadsArtifact')).toHaveLength(1);
});
it('an answer that comes after another map was opened, or the page was left, shows nothing', async () => {
  const answer = deferred(); context.lib.openThreadsArtifact = () => answer.promise;
  await render(); context.state = null; context.params = { artifactId: 'other' }; context.lib.getThreadsLibraryRecord = async () => record('Other', 'other');
  await render(); await settle(); expect(title()).toBe('Other');
  await act(async () => answer.resolve({ outcome: 'different', edited: true, record: record('Mine') })); await settle();
  expect(title()).toBe('Other'); expect(host.querySelector('[role="dialog"]')).toBeNull();
});
it('edits go to the copy that is shown: the opened one, the kept one, the second one, the one from the library', async () => {
  const edit = async () => { await press('react'); return calls('rememberThreadsArtifact').at(-1)[2].recordId; };
  await render(); await settle(); expect(await edit()).toBe('garden');
  for (const [name, id] of [['Open my copy', 'garden'], ['Keep both', 'garden~2']]) {
    await act(async () => root.unmount()); root = createRoot(host); different(); await render(); await settle(); await press(name); expect(await edit()).toBe(id);
  }
  await act(async () => root.unmount()); root = createRoot(host); context.state = null; context.params = { artifactId: 'garden~2' }; context.lib.getThreadsLibraryRecord = async () => record('Second', 'garden~2');
  await render(); await settle(); expect(await edit()).toBe('garden~2');
});
it('asks, and writes nothing until the answer', async () => {
  different(); await render(); await settle();
  expect(host.querySelector('[role="dialog"]').textContent).toContain('Mine'); expect(title()).toBeUndefined();
  expect(context.calls.map(([name]) => name)).toEqual(['openThreadsArtifact']);
});
it('a choice that fails says so, changes nothing, and can be tried again', async () => {
  different(); context.lib.saveArtifactBeside = vi.fn().mockRejectedValueOnce(new Error('full')).mockResolvedValue({ id: 'garden~2', title: 't', bundle: map('File') });
  await render(); await settle(); await press('Keep both');
  expect(host.querySelector('[role="alert"]').textContent).toContain('nothing was changed: full'); expect(title()).toBeUndefined();
  await press('Keep both'); expect(title()).toBe('File');
});
it('two presses of one answer carry it out once', async () => {
  const work = deferred(); different(); context.lib.saveArtifactBeside = () => work.promise; await render(); await settle();
  await press('Keep both'); await press('Keep both'); expect(calls('saveArtifactBeside')).toHaveLength(1);
  await act(async () => work.resolve({ id: 'garden~2', title: 't', bundle: map('File') }));
});
it('a library that does not answer: the map is shown and said not to be saved, and edits of it go beside, once', async () => {
  vi.useFakeTimers(); context.lib.openThreadsArtifact = () => new Promise(() => {});
  await render(); await act(async () => vi.advanceTimersByTimeAsync(7999)); expect(title()).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(1)); expect(title()).toBe('From the file'); expect(host.textContent).toContain('Open, but not saved');
  const first = deferred(); context.lib.saveUnopenedArtifact = () => first.promise;
  await press('react'); await press('react'); expect(calls('saveUnopenedArtifact')).toHaveLength(1); expect(calls('rememberThreadsArtifact')).toEqual([]);
  await act(async () => first.resolve({ id: 'garden~3' })); await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(calls('saveUnopenedArtifact')).toHaveLength(1); expect(calls('rememberThreadsArtifact').map(c => c[2].recordId)).toEqual(['garden~3']);
});
it('an answer that comes after all gives the map its copy', async () => {
  vi.useFakeTimers(); const answer = deferred(); context.lib.openThreadsArtifact = () => answer.promise;
  await render(); await act(async () => vi.advanceTimersByTimeAsync(8000));
  await act(async () => answer.resolve({ outcome: 'same', edited: false, record: record('From the file') })); await press('react');
  expect(calls('rememberThreadsArtifact')[0][2].recordId).toBe('garden'); expect(calls('saveUnopenedArtifact')).toEqual([]);
});
it('what Drive gives is a question too, and the saved copy is not shown over it', async () => {
  context.state = null; context.search = '?driveFile=abc'; window.history.replaceState(null, '', '/view?driveFile=abc');
  await render(); await settle(); different(); context.lib.getThreadsLibraryRecordByDriveFileId = async () => record('Mine');
  await act(async () => context.drive(map('From Drive'), { sourceName: 'Drive', driveFileId: 'abc' })); await settle();
  expect(host.querySelector('[role="dialog"]')).not.toBeNull(); await press('Keep both');
  expect(title()).toBe('From Drive'); expect(calls('saveArtifactBeside')[0][2]).toMatchObject({ driveFileId: 'abc' });
});
it('"Open another file" drops the question and the note', async () => {
  context.lib.openThreadsArtifact = async () => ({ outcome: 'kept', edited: true, record: record('Mine') });
  await render(); await settle(); expect(host.textContent).toContain('This is your saved copy'); await press('Open another file'); await render(); await settle();
  expect(host.textContent).not.toContain('This is your saved copy'); expect(host.querySelector('[role="dialog"]')).toBeNull();
});
it('a file that is no map says why and asks the library nothing', async () => {
  context.state = { threadsBundle: { nope: true }, sourceName: 'x' }; await render(); await settle();
  expect(context.calls).toEqual([]); expect(host.textContent).not.toContain('Loading');
});
