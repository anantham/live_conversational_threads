// @vitest-environment jsdom
// Test intent: tests/intent/reopen-keeps-edited-copy.md. The real viewer with a stand-in library; the real library and
// browser: tests/e2e-sites/reopen-keeps-copy.spec.js.
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const context = vi.hoisted(() => ({ state: null, search: '', params: {}, lib: {}, drive: null, calls: [], saves: [] }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => { context.state = null; }, useParams: () => context.params, useLocation: () => ({ pathname: '/view', search: context.search, state: context.state }), Link: 'a' }));
vi.mock('../services/dataProvider', () => ({ useDataProvider: () => ({ conversations: {} }) }));
vi.mock('../hooks/useMediaQuery', () => ({ COMPACT_VIEWER_QUERY: 'x', useMediaQuery: () => false }));
vi.mock('../services/threadsLibraryStore', () => Object.fromEntries(['openThreadsArtifact', 'rememberThreadsArtifact', 'keepSavedArtifact', 'saveArtifactBeside', 'replaceSavedArtifact', 'getThreadsLibraryRecord', 'getThreadsLibraryRecordByDriveFileId']
  .map(name => [name, (...args) => { context.calls.push([name, ...args]); return context.lib[name](...args); }])));
vi.mock('../components/threads/SpatialLandscapeCanvas', () => ({ default: ({ bundle, nodes, onAddReaction, overflowMenu }) => <div>{overflowMenu}<h2>{bundle.conversation_title}</h2><button type="button" onClick={() => onAddReaction({ nodeId: nodes[0].id, kind: 'revisit' })}>react</button></div> }));
for (const name of ['MinimalGraph', 'MinimalLegend', 'NodeDetail', 'TimelineRibbon']) vi.doMock(`../components/${name}`, () => ({ default: () => null }));
vi.mock('../components/threads/YouTubeSourcePanel', () => ({ default: () => null }));
vi.mock('../components/threads/DriveThreadsGate', () => ({ default: ({ onArtifact }) => { context.drive = onArtifact; return <p>Drive gate</p>; } }));
import { artifactFingerprint, validateThreadsArtifact } from '../services/threadsArtifact';
import ThreadsViewer from './ThreadsViewer.jsx';

const map = (title, id = 'garden') => ({ format: 'lct.threads', format_version: 2, conversation_id: id, conversation_title: title, graph_data: [{ id: 'm', semantic_level: 1, semantic_type: 'chunk', node_name: 'Moment' }], edges: [], edge_schema: { version: 1, directed: true, endpoint_space: 'graph_data.id' }, utterances: [{ id: 'u', text: 'x', speaker_id: 'S' }] });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const record = (title, id = 'garden') => ({ id, title, bundle: map(title) });
let host, root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; window.__MG_DEBUG__ = false;
  Object.assign(context, { state: { threadsBundle: map('From the file'), sourceName: 'garden.threads' }, search: '', params: {}, drive: null, calls: [], saves: [], lib: {
    openThreadsArtifact: async bundle => ({ outcome: 'new', edited: false, record: { id: 'garden', title: 't', bundle } }), rememberThreadsArtifact: async (bundle, o) => { const given = o(); context.saves.push(given); return { id: given.of?.id || 'garden~3', bundle }; },
    keepSavedArtifact: async id => record('Mine, as it is now', id), saveArtifactBeside: async bundle => ({ id: 'garden~2', title: 't', bundle }), replaceSavedArtifact: async (bundle, o) => ({ id: o.asked.id, title: 't', bundle }),
    getThreadsLibraryRecord: async () => null, getThreadsLibraryRecordByDriveFileId: async () => null } });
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
  const edit = async () => { await press('react'); return context.saves.at(-1).of.id; };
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
it('a library that does not answer: the map is shown and said not to be saved, and its edits go beside, then to their copy', async () => {
  vi.useFakeTimers(); context.lib.openThreadsArtifact = () => new Promise(() => {});
  await render(); await act(async () => vi.advanceTimersByTimeAsync(7999)); expect(title()).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(1)); expect(title()).toBe('From the file'); expect(host.textContent).toContain('Open, but not saved');
  await press('react'); await press('react');
  expect(context.saves[0]).toMatchObject({ sourceName: 'garden.threads', unopened: { conversation_title: 'From the file' } }); expect(context.saves[0].of).toBeUndefined();
  expect(context.saves[1]).toMatchObject({ of: { id: 'garden~3' }, fallbackSource: { sourceName: 'garden.threads' } }); expect(context.saves[1].unopened).toBeUndefined();
});
it('where a save goes is decided when its turn comes: an answer that came after all gives the map its copy', async () => {
  vi.useFakeTimers(); const answer = deferred(); context.lib.openThreadsArtifact = () => answer.promise;
  let turn; context.lib.rememberThreadsArtifact = (bundle, o) => new Promise(resolve => { turn = () => { context.saves.push(o()); resolve({ id: 'garden', bundle }); }; });
  await render(); await act(async () => vi.advanceTimersByTimeAsync(8000)); await press('react');
  await act(async () => answer.resolve({ outcome: 'new', edited: false, record: record('From the file') })); await act(async () => turn());
  expect(context.saves[0].of.id).toBe('garden'); expect(context.saves[0].unopened).toBeUndefined();
});
it.each(['kept', 'different'])('a late answer that is another version (%s) is not the copy of the map that is shown', async outcome => {
  vi.useFakeTimers(); const answer = deferred(); context.lib.openThreadsArtifact = () => answer.promise;
  await render(); await act(async () => vi.advanceTimersByTimeAsync(8000));
  await act(async () => answer.resolve({ outcome, edited: true, record: record('Mine') })); await press('react');
  expect(context.saves[0].of).toBeUndefined(); expect(title()).toBe('From the file'); expect(host.querySelector('[role="dialog"]')).toBeNull();
});
it('says "with your changes" only of a changed copy, in the line and in the question', async () => {
  for (const [edited, line, question] of [[true, 'This is your saved copy, with your changes.', 'It has your changes; the file does not.'], [false, 'This is your saved copy. The file you opened is another version of it.', 'The file is another version of it.']]) {
    const mine = record('Mine'); mine.opened = edited ? 'other' : artifactFingerprint(validateThreadsArtifact(mine.bundle));
    context.lib.openThreadsArtifact = async () => ({ outcome: 'kept', edited, record: mine });
    await render(); await settle(); expect(host.textContent).toContain(line);
    await press('Use the file instead'); expect(host.querySelector('[role="dialog"]').textContent).toContain(question);
    await act(async () => root.unmount()); root = createRoot(host);
  }
});
it('"Use the file instead" and back keeps what is on the screen', async () => {
  context.lib.openThreadsArtifact = async () => ({ outcome: 'kept', edited: true, record: record('Mine') });
  await render(); await settle(); await press('react'); await press('Use the file instead'); await press('Open my copy');
  expect(title()).toBe('Mine'); expect(calls('keepSavedArtifact')).toEqual([]);
  await press('Use the file instead'); vi.spyOn(window, 'confirm').mockReturnValue(true); await press('Replace my copy');
  expect(calls('replaceSavedArtifact')[0][2].asked.bundle.reaction_markers).toHaveLength(1); // the copy as it is on the screen
});
it('an edit that could not be saved is not dropped for the file', async () => {
  context.lib.openThreadsArtifact = async () => ({ outcome: 'kept', edited: true, record: record('Mine') });
  const save = context.lib.rememberThreadsArtifact; context.lib.rememberThreadsArtifact = async () => { throw new Error('full'); };
  await render(); await settle(); await press('react'); await press('Use the file instead');
  expect(host.querySelector('[role="dialog"]')).toBeNull(); expect(host.textContent).toContain('Your last change is not saved on this device. Download the map first');
  context.lib.rememberThreadsArtifact = save; await press('react'); await press('Use the file instead');
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
});
it('a save that fails while the question is open keeps the file from taking the place of the map', async () => {
  context.lib.openThreadsArtifact = async () => ({ outcome: 'kept', edited: true, record: record('Mine') });
  const save = deferred(); context.lib.rememberThreadsArtifact = () => save.promise;
  await render(); await settle(); await press('react'); await press('Use the file instead'); await press('Keep both');
  expect(calls('saveArtifactBeside')).toEqual([]);
  await act(async () => save.reject(new Error('full'))); await settle();
  expect(calls('saveArtifactBeside')).toEqual([]); expect(host.querySelector('[role="alert"]').textContent).toContain('your last change is not saved');
  await press('Open my copy'); expect(title()).toBe('Mine');
});
it('after a refused Replace, "Open my copy" opens the copy that is named', async () => {
  context.lib.openThreadsArtifact = async () => ({ outcome: 'kept', edited: true, record: record('Mine') });
  context.lib.replaceSavedArtifact = async () => { throw Object.assign(new Error('changed'), { record: record('Theirs') }); };
  context.lib.keepSavedArtifact = async () => record('Theirs'); vi.spyOn(window, 'confirm').mockReturnValue(true);
  await render(); await settle(); await press('Use the file instead'); await press('Replace my copy');
  expect(host.querySelector('[role="dialog"]').textContent).toContain('Theirs'); await press('Open my copy'); expect(title()).toBe('Theirs');
});
it('a copy that changed while the question was open is asked about again, as changed', async () => {
  different({ edited: false }); context.lib.replaceSavedArtifact = vi.fn().mockRejectedValueOnce(Object.assign(new Error('changed'), { record: record('Mine, newer') })).mockImplementation(async (bundle, o) => ({ id: o.asked.id, title: 't', bundle }));
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  await render(); await settle(); await press('Replace my copy');
  expect(confirm.mock.lastCall[0]).not.toContain('Your changes in it will be lost');
  expect(host.querySelector('[role="dialog"]').textContent).toContain('Mine, newer'); expect(host.querySelector('[role="alert"]').textContent).toContain('nothing was changed');
  await press('Replace my copy');
  expect(confirm.mock.lastCall[0]).toContain('Your changes in it will be lost'); expect(calls('replaceSavedArtifact')[1][2].asked.bundle.conversation_title).toBe('Mine, newer'); expect(title()).toBe('From the file');
});
it('a file still being opened does not appear over a public copy, or over a saved map that is gone', async () => {
  for (const params of [{ publicId: 'p' }, { artifactId: 'gone' }]) {
    const answer = deferred(); context.lib.openThreadsArtifact = () => answer.promise; context.params = {}; context.state = { threadsBundle: map('From the file'), sourceName: 'x' };
    await render(); context.state = null; context.params = params; await render(); await settle();
    await act(async () => answer.resolve({ outcome: 'new', edited: false, record: record('Private') })); await settle();
    expect(host.textContent).not.toContain('Private');
    await act(async () => root.unmount()); root = createRoot(host);
  }
});
it('a refresh from Drive is a question too, and the saved copy is not shown over it', async () => {
  context.state = null; context.search = '?driveFile=abc'; window.history.replaceState(null, '', '/view?driveFile=abc');
  context.lib.getThreadsLibraryRecordByDriveFileId = async () => record('Mine'); different();
  await render(); await settle(); expect(title()).toBe('Mine');
  await press('Refresh from Drive');
  await act(async () => context.drive(map('From Drive'), { sourceName: 'Drive', driveFileId: 'abc' })); await settle();
  expect(host.querySelector('[role="dialog"]')).not.toBeNull(); await press('Keep both'); await settle();
  expect(title()).toBe('From Drive');
});
it('after "Open another file", a visit to the Drive link shows the saved copy again', async () => {
  context.state = null; context.search = '?driveFile=abc'; window.history.replaceState(null, '', '/view?driveFile=abc');
  await render(); await settle();
  await act(async () => context.drive(map('From Drive'), { sourceName: 'Drive', driveFileId: 'abc' })); await settle(); expect(title()).toBe('From Drive');
  context.search = ''; await press('Open another file'); await render(); await settle();
  context.lib.getThreadsLibraryRecordByDriveFileId = async () => record('Saved from Drive'); context.search = '?driveFile=abc'; await render(); await settle();
  expect(title()).toBe('Saved from Drive');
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

it('after a map from Drive, another Drive link and another file have their own saved copies', async () => {
  context.state = null; context.search = '?driveFile=abc'; window.history.replaceState(null, '', '/view?driveFile=abc');
  await render(); await settle();
  await act(async () => context.drive(map('From Drive'), { sourceName: 'Drive', driveFileId: 'abc' })); await settle(); expect(title()).toBe('From Drive');
  context.lib.getThreadsLibraryRecordByDriveFileId = async fileId => record(`Saved ${fileId}`);
  context.search = '?driveFile=def'; await render(); await settle(); expect(title()).toBe('Saved def');
});
it('says "with your changes" after "Open my copy" when another tab changed it while the question was open', async () => {
  different({ edited: false, record: { ...record('Mine'), opened: artifactFingerprint(validateThreadsArtifact(map('Mine'))) } });
  context.lib.keepSavedArtifact = async () => ({ ...record('Mine, changed there'), opened: artifactFingerprint(validateThreadsArtifact(map('Mine'))) });
  await render(); await settle(); await press('Open my copy'); expect(host.textContent).toContain('This is your saved copy, with your changes.');
});
it('a copy that another tab replaced, unchanged since, is not called changed when the question comes again', async () => {
  const theirs = record('Theirs'); theirs.opened = artifactFingerprint(validateThreadsArtifact(theirs.bundle));
  different({ edited: true }); context.lib.replaceSavedArtifact = async () => { throw Object.assign(new Error('changed'), { record: theirs }); }; vi.spyOn(window, 'confirm').mockReturnValue(true);
  await render(); await settle(); await press('Replace my copy');
  expect(host.querySelector('[role="dialog"]').textContent).toContain('Theirs'); expect(host.querySelector('[role="dialog"]').textContent).not.toContain('may have changes of yours');
});
it('an error of an earlier try is gone when the question is opened again', async () => {
  context.lib.openThreadsArtifact = async () => ({ outcome: 'kept', edited: true, record: record('Mine') });
  context.lib.saveArtifactBeside = async () => { throw new Error('full'); };
  await render(); await settle(); await press('Use the file instead'); await press('Keep both'); expect(host.querySelector('[role="alert"]').textContent).toContain('full');
  await press('Open my copy'); await press('Use the file instead'); expect(host.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
});
it('a question about one Drive file does not stay under the address of another, and the first is found again', async () => {
  context.state = null; context.search = '?driveFile=abc'; window.history.replaceState(null, '', '/view?driveFile=abc'); different();
  await render(); await settle();
  await act(async () => context.drive(map('From Drive'), { sourceName: 'Drive', driveFileId: 'abc' })); await settle();
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  context.search = '?driveFile=def'; await render(); await settle();
  expect(host.querySelector('[role="dialog"]')).toBeNull(); expect(host.textContent).toContain('Drive gate');
  context.lib.getThreadsLibraryRecordByDriveFileId = async fileId => record(`Saved ${fileId}`);
  context.search = '?driveFile=abc'; await render(); await settle(); expect(title()).toBe('Saved abc');
});
