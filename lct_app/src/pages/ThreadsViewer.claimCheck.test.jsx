// @vitest-environment jsdom
// Test intent:
// - An external claim check merges its result onto the map as it is when the check finishes, so an edit
//   made while it ran (here a reaction) is kept on screen and in the saved copy.
// - The edit is kept even when it happens in the same tick as the result arrives (no render in between).
// - The edit is also kept when it happens after the result arrives but before a render (the test checks
//   that no render happened in between, so it cannot pass by accident).
// - A check that finishes after the viewer has closed is dropped: it is not saved.
// - Opening another file while a check runs cancels it, and a late answer never lands on the next map
//   (which here has a claim with the same id): nothing is shown, saved or announced.
// - A claim that cannot be told apart from another is never sent, and the reader is told why.
// - A save that finishes after another map was opened (or none) never changes what that map says about
//   itself, for opening, reactions, flags, boundary edits and speaker names; if it fails, the loss is still reported.
// - A claim check whose save fails says so in a visible alert, not only inside the closed options menu.
// The landscape canvas is replaced by buttons that call the viewer's own handlers; all content is synthetic.
import { act, StrictMode, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRecordingThreads } from '../services/cloud/recordingThreads.js';
import { buildThreadsLibraryRecord } from '../services/threadsArtifact';

const context = vi.hoisted(() => ({ bundle: null, params: {}, record: null }));
const spies = vi.hoisted(() => ({ given: [], remember: null, verify: null, lenses: null }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn(), useParams: () => context.params,
  useLocation: () => ({ pathname: '/view', search: '', state: { threadsBundle: context.bundle, remember: true, sourceName: 'fixture.threads' } }) }));
vi.mock('../contexts/SitesRuntimeContext', () => ({ useSitesRuntime: () => ({
  preferences: { map: ['anthropic'], models: { anthropic: 'claude-test' } }, keys: { anthropic: 'synthetic-map-key' } }) }));
vi.mock('../services/cloud/openRouterClient.js', async importOriginal => ({
  ...(await importOriginal()), verifyFactualClaim: (...args) => spies.verify(...args) }));
vi.mock('../services/cloud/epistemicPipeline.js', () => ({ runEpistemicAnalysis: (...args) => spies.lenses(...args) }));
vi.mock('../services/dataProvider', () => ({ useDataProvider: () => ({ conversations: {} }) }));
vi.mock('../hooks/useMediaQuery', () => ({ COMPACT_VIEWER_QUERY: 'fixture-compact', useMediaQuery: () => false }));
vi.mock('../services/threadsLibraryStore', () => ({ rememberThreadsArtifact: (bundle, options) => {
    spies.given.push(typeof options === 'function' ? options() : options); // what it would give if its write ran now
    return spies.remember(bundle, options);
  },
  getThreadsLibraryRecord: async () => context.record, getThreadsLibraryRecordByDriveFileId: () => null, listThreadsLibraryRecords: async () => [] }));
vi.mock('../services/cloud/qualityLedgerStore.js', () => ({ recordQualitySnapshot: () => {} }));
vi.mock('../components/threads/SpatialLandscapeCanvas', () => ({ default: ({ bundle, nodes, onAddReaction, onVerifyClaim, onFlagNode, onBoundaryCorrection, onOpenVisit, onRunEpistemic, overflowMenu }) => (
  <div>
    {overflowMenu}
    <button type="button" onClick={() => onVerifyClaim('claim-1', 'The garden needs water.')}>stub verify</button>
    <button type="button" onClick={() => onAddReaction({ nodeId: nodes[0].id, kind: 'revisit' })}>stub react</button>
    <button type="button" onClick={() => onOpenVisit({ utteranceId: 'utterance-0001' })}>stub source</button>
    <button type="button" onClick={() => onRunEpistemic()}>stub lenses</button>
    <button type="button" onClick={() => onFlagNode(nodes[0].id, 'misfiled')}>stub flag</button>
    <button type="button" onClick={() => onBoundaryCorrection({ kind: 'split', sourceNodeId: 'garden', splitUtteranceId: 'utterance-0002' })}>stub split</button>
    <output aria-label="reactions">{(bundle.reaction_markers || []).length}</output>
    <output aria-label="evidence">{bundle.epistemic?.factual_claims?.[0]?.external_evidence?.status || 'none'}</output>
  </div>) }));
vi.mock('../components/MinimalGraph', () => ({ default: () => null }));
vi.mock('../components/MinimalLegend', () => ({ default: () => null }));
vi.mock('../components/NodeDetail', () => ({ default: () => null }));
vi.mock('../components/TimelineRibbon', () => ({ default: () => null }));
const sourceStub = ({ onRenameSpeaker }) => <button type="button" onClick={() => onRenameSpeaker('fixture-a', 'Renamed')}>stub rename</button>;
vi.mock('../components/threads/YouTubeSourcePanel', () => ({ default: props => sourceStub(props) }));
vi.mock('../components/threads/TextSourcePanel', () => ({ default: props => sourceStub(props) }));
import ThreadsViewerPage from './ThreadsViewer.jsx';
import LostSaveAlert from '../components/threads/LostSaveAlert.jsx';
import { dismissLostSaves } from '../services/lostSaveNotices.js';
// As in main.jsx: the notice sits beside the page, so it outlives the viewer.
const ThreadsViewer = () => <><ThreadsViewerPage /><LostSaveAlert /></>;

const source = { recordingId: 'fixture-claim-check', startedAt: 1_790_000_000_000, complete: true,
  finalTokens: [{ text: 'The garden needs water.', speaker: 'fixture-a', startMs: 1000, endMs: 2000 },
    { text: ' It is dry today.', speaker: 'fixture-b', startMs: 2000, endMs: 3000 }] };
const graph = { nodes: [{ id: 'garden', node_name: 'Garden', semantic_type: 'chunk', semantic_level: 1,
  source_ref: { utterance_ids: ['utterance-0001', 'utterance-0002'] } }], edges: [] };
const factCheck = { status: 'supported', note: 'Plants need water.', sources: [] };

let host, root;
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  spies.given = [];
  spies.remember = vi.fn(async () => ({ id: 'fixture-saved' }));
  context.params = {}; context.record = null;
  spies.verify = vi.fn();
  spies.lenses = vi.fn();
  dismissLostSaves();
  context.bundle = { ...createRecordingThreads({ ...source, graph }).bundle, conversation_title: 'First map',
    epistemic: { cruxes: [], normative_assumptions: [], factual_claims: [{ id: 'claim-1', node_id: 'garden', note: 'The garden needs water.' }] } };
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No network request is expected'); }));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const click = label => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === label).click());
const shown = label => host.querySelector(`[aria-label="${label}"]`).textContent;

it('keeps a reaction made while a claim check runs, on screen and in the saved copy', async () => {
  const check = deferred();
  spies.verify.mockImplementation(() => check.promise);
  await act(async () => root.render(<ThreadsViewer />));
  await click('stub verify');
  // The reaction and the result land with no render between them.
  await act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent === 'stub react').click();
    check.resolve({ factCheck, backend: 'anthropic', model: 'claude-test' });
  });
  expect(shown('evidence')).toBe('supported');
  expect(shown('reactions')).toBe('1');
  const saved = spies.remember.mock.calls.at(-1)[0];
  expect(saved.reaction_markers).toHaveLength(1);
  expect(saved.epistemic.factual_claims[0].external_evidence).toMatchObject({ status: 'supported', claim_sent: 'The garden needs water.' });
  expect(host.textContent).toContain('External claim check saved');
});

// 2026-11-29 (fourth review, N3): filed in the local cost ledger under the map's conversation, the key the epistemic pass uses.
it('files a claim check under the open map\'s conversation, sending only the claim', async () => {
  spies.verify.mockResolvedValue({ factCheck, backend: 'anthropic', model: 'claude-test' });
  await act(async () => root.render(<ThreadsViewer />));
  await click('stub verify');
  const [claim, , , options] = spies.verify.mock.calls[0];
  expect(claim).toBe('The garden needs water.');
  expect(options).toEqual({ conversationId: String(context.bundle.conversation_id).slice(0, 80) });
  expect(options.conversationId).toBeTruthy();
});

it('says so when a finished claim check cannot be saved', async () => {
  spies.verify.mockResolvedValue({ factCheck, backend: 'anthropic', model: 'claude-test' });
  await act(async () => root.render(<ThreadsViewer />));
  spies.remember.mockRejectedValueOnce(new Error('Synthetic storage failure'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await click('stub verify');
  await act(async () => { await Promise.resolve(); });
  expect(shown('evidence')).toBe('supported');
  expect(host.querySelector('[role="alert"]').textContent).toContain('The claim check is shown here but could not be saved.');
});

it('keeps a claim result when a reaction is made after it arrives but before the screen re-renders', async () => {
  const check = deferred();
  spies.verify.mockImplementation(() => check.promise);
  await act(async () => root.render(<ThreadsViewer />));
  await click('stub verify');
  // This button holds the handlers from the last render, from before the result arrived.
  const react = [...host.querySelectorAll('button')].find(b => b.textContent === 'stub react');
  // Opening the map already saved it; the claim result's save is the next one.
  const savesBefore = spies.remember.mock.calls.length;
  await act(async () => {
    check.resolve({ factCheck, backend: 'anthropic', model: 'claude-test' });
    // Let only promise callbacks run, until the result has been applied (saving starts right after).
    for (let i = 0; i < 20 && spies.remember.mock.calls.length === savesBefore; i += 1) await Promise.resolve();
    // The precondition this test depends on: the result is applied, but nothing has re-rendered.
    expect(spies.remember).toHaveBeenCalledTimes(savesBefore + 1);
    expect(spies.remember.mock.calls.at(-1)[0].epistemic.factual_claims[0].external_evidence).toBeTruthy();
    expect(shown('evidence')).toBe('none');
    react.click();
  });
  expect(shown('evidence')).toBe('supported');
  expect(shown('reactions')).toBe('1');
  const saved = spies.remember.mock.calls.at(-1)[0];
  expect(saved.reaction_markers).toHaveLength(1);
  expect(saved.epistemic.factual_claims[0].external_evidence).toMatchObject({ status: 'supported' });
});

it('drops a claim check that finishes after the viewer has closed', async () => {
  const check = deferred();
  spies.verify.mockImplementation(() => check.promise);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await act(async () => root.render(<ThreadsViewer />));
  await click('stub verify');
  const { 1: signal } = spies.verify.mock.calls[0];
  await act(async () => root.unmount());
  expect(signal.aborted).toBe(true);
  await act(async () => {
    check.resolve({ factCheck, backend: 'anthropic', model: 'claude-test' });
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
  // Opening the map saved it once; the late result must not be saved on top.
  expect(spies.remember.mock.calls.some(([saved]) => saved.epistemic?.factual_claims?.[0]?.external_evidence)).toBe(false);
  // afterEach unmounts again; give it a fresh root so that is harmless.
  root = createRoot(host);
});

it('drops a claim check from a map that is no longer open, even when another map has the same claim', async () => {
  const check = deferred();
  // A request that ignores the abort and still answers.
  spies.verify.mockImplementation(() => check.promise);
  await act(async () => root.render(<ThreadsViewer />));
  await click('stub verify');
  const { 1: signal } = spies.verify.mock.calls[0];
  await click('Open another file');
  expect(signal.aborted).toBe(true);
  const other = { ...context.bundle, conversation_id: 'fixture-other-map', conversation_title: 'Other map' };
  await act(async () => {
    const input = host.querySelector('input[type="file"]');
    const file = new File([JSON.stringify(other)], 'other.threads');
    file.text ||= async () => JSON.stringify(other); // jsdom's File has no text()
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // Reading the file is asynchronous; wait for the other map to be shown.
  for (let i = 0; i < 50 && !host.querySelector('[aria-label="evidence"]'); i += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  if (!host.querySelector('[aria-label="evidence"]')) throw new Error(`Other map not shown: ${host.textContent.slice(0, 300)}`);
  expect(shown('evidence')).toBe('none');
  await act(async () => { check.resolve({ factCheck, backend: 'anthropic', model: 'claude-test' }); await Promise.resolve(); });
  expect(shown('evidence')).toBe('none');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(spies.remember.mock.calls.some(([saved]) => saved.epistemic?.factual_claims?.[0]?.external_evidence)).toBe(false);
});

const openOther = async (title = 'Other map', id = 'fixture-other-map') => {
  await click('Open another file');
  const other = { ...context.bundle, conversation_id: id, conversation_title: title };
  await act(async () => {
    const input = host.querySelector('input[type="file"]');
    const file = new File([JSON.stringify(other)], 'other.threads');
    file.text = async () => JSON.stringify(other);
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  for (let i = 0; i < 50 && !host.querySelector('[aria-label="evidence"]'); i += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  expect(host.querySelector('[aria-label="evidence"]')).not.toBeNull();
};
const failing = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
// Each entry leaves one save in flight on the first map.
const saves = [['opening', null], ['a reaction', 'stub react'], ['a flag', 'stub flag'], ['a boundary edit', 'stub split'], ['a speaker name', 'stub rename']];
const startSave = async (label) => {
  const save = failing();
  if (label) await act(async () => root.render(<ThreadsViewer />));
  if (label === 'stub rename') await click('stub source');
  const before = spies.remember.mock.calls.length;
  spies.remember.mockImplementationOnce(() => save.promise);
  if (label) await click(label); else await act(async () => root.render(<ThreadsViewer />));
  expect(spies.remember.mock.calls.length).toBe(before + 1);
  return save;
};

it.each(saves)('never shows the late save of %s on the map opened next', async (_name, label) => {
  const save = await startSave(label);
  // The next map's own save is still running, so the status must keep saying so.
  spies.remember.mockImplementation(() => new Promise(() => {}));
  await openOther();
  const shownBefore = host.textContent;
  await act(async () => save.resolve({ id: 'fixture-first-saved' }));
  expect(host.textContent).toBe(shownBefore);
});

it.each(saves)('reports a failed late save of %s without changing the next map\'s own status', async (_name, label) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const save = await startSave(label);
  await openOther();
  expect(host.textContent).toContain('Saved on this device');
  await act(async () => save.reject(new Error('Synthetic storage failure')));
  expect(host.textContent).toContain('Saved on this device');
  const alerts = [...host.querySelectorAll('[role="alert"]')].map(node => node.textContent);
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toContain(`“First map”`);
  expect(alerts[0]).toContain('failed after you left it');
  await click('Dismiss');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('reports a failed late save when no map is open', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const save = await startSave('stub react');
  await click('Open another file');
  await act(async () => save.reject(new Error('Synthetic storage failure')));
  expect(host.querySelector('[role="alert"]').textContent).toContain('failed after you left it');
});

it('attaches evidence only to the claim whose text was sent when a saved map has two with the same id', async () => {
  context.bundle.epistemic.factual_claims.unshift({ id: 'claim-1', node_id: 'garden', note: 'The shed is locked.' });
  spies.verify.mockResolvedValue({ factCheck, backend: 'anthropic', model: 'claude-test' });
  await act(async () => root.render(<ThreadsViewer />));
  await click('stub verify');
  const saved = spies.remember.mock.calls.at(-1)[0].epistemic.factual_claims;
  expect(saved.map(c => [c.note, c.external_evidence?.status])).toEqual([['The shed is locked.', undefined], ['The garden needs water.', 'supported']]);
});

it('sends nothing when two claims cannot be told apart', async () => {
  context.bundle.epistemic.factual_claims.push({ ...context.bundle.epistemic.factual_claims[0] });
  await act(async () => root.render(<ThreadsViewer />));
  await click('stub verify');
  expect(spies.verify).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]').textContent).toContain('Nothing was sent');
});

it('reports the opening save as this map\'s own under StrictMode, which runs cleanups once on mount', async () => {
  const save = failing();
  spies.remember.mockImplementation(() => save.promise);
  await act(async () => root.render(<StrictMode><ThreadsViewer /></StrictMode>));
  expect(spies.remember).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('Saving on this device');
  await act(async () => save.resolve({ id: 'fixture-saved' }));
  expect(host.textContent).toContain('Saved on this device');
});

it('reports a failed opening save under StrictMode on the map itself, not as lost', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  spies.remember.mockRejectedValue(new Error('Synthetic storage failure'));
  await act(async () => root.render(<StrictMode><ThreadsViewer /></StrictMode>));
  const alerts = [...host.querySelectorAll('[role="alert"]')].map(node => node.textContent);
  expect(alerts).toEqual(['Open, but not saved: Synthetic storage failure']);
});

it('keeps the newest save\'s status when an older save of the same map finishes after it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const opening = await startSave(null);
  const reaction = failing();
  spies.remember.mockImplementationOnce(() => reaction.promise);
  await click('stub react');
  await act(async () => reaction.reject(new Error('Synthetic storage failure')));
  await act(async () => opening.resolve({ id: 'fixture-saved' }));
  expect(host.querySelector('[role="alert"]').textContent).toContain('Reaction added here but could not be saved.');
});

it('does not report an older save as lost when a newer save of that map holds its change', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const first = await startSave('stub react');
  await click('stub react');
  await openOther();
  await act(async () => first.reject(new Error('Synthetic storage failure')));
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('keeps the notice for every map whose late save failed, until it is dismissed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const first = await startSave('stub react');
  await openOther();
  const second = failing();
  spies.remember.mockImplementationOnce(() => second.promise);
  await click('stub react');
  await click('Open another file');
  await act(async () => first.reject(new Error('Synthetic storage failure')));
  await act(async () => second.reject(new Error('Synthetic storage failure')));
  const text = host.querySelector('[role="alert"]').textContent;
  expect(text).toContain('“First map”');
  expect(text).toContain('“Other map”');
});

it('reports a save that fails after the viewer was left', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const save = await startSave('stub react');
  await act(async () => root.render(<LostSaveAlert />));
  await act(async () => save.reject(new Error('Synthetic storage failure')));
  expect(host.querySelector('[role="alert"]').textContent).toContain('“First map”');
});

it('keeps one notice for each map, even when two have the same title', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const first = await startSave('stub react');
  await openOther('First map');
  const second = failing();
  spies.remember.mockImplementationOnce(() => second.promise);
  await click('stub react');
  await click('Open another file');
  await act(async () => first.reject(new Error('Synthetic storage failure')));
  await act(async () => second.reject(new Error('Synthetic storage failure')));
  expect(host.querySelectorAll('[role="alert"] p')).toHaveLength(2);
});

// Reopening the same conversation from a copy without the edit saves a map that lacks it, so that save must
// not silence the failure, and the notice must not say the copy is gone.
it('keeps the notice, and says only what it proves, when the same conversation is reopened and saved', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const save = await startSave('stub react');
  await openOther('First map', context.bundle.conversation_id);
  expect(host.textContent).toContain('Saved on this device');
  expect(shown('reactions')).toBe('0');
  await act(async () => save.reject(new Error('Synthetic storage failure')));
  const text = host.querySelector('[role="alert"] p').textContent;
  expect(text).toBe('A save of “First map” failed after you left it. Its copy on this device may be missing, or may lack what you last changed.');
});

const alerts = () => [...host.querySelectorAll('[role="alert"]')].map(node => node.textContent);
// Each outcome of a claim check that is not a result, after an edit of the same map could not be saved.
it.each([
  ['a claim that is refused', 'Nothing was sent', () => { context.bundle.epistemic.factual_claims.push({ ...context.bundle.epistemic.factual_claims[0] }); }],
  ['a check that fails', 'External claim check could not finish', () => spies.verify.mockRejectedValue(new Error('Synthetic refusal'))],
])('keeps the unsaved-edit warning when %s is reported', async (_name, message, arrange) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  arrange();
  await act(async () => root.render(<ThreadsViewer />));
  spies.remember.mockRejectedValueOnce(new Error('Synthetic storage failure'));
  await click('stub react');
  await click('stub verify');
  expect(alerts().some(text => text.includes('Reaction added here but could not be saved. Download the map'))).toBe(true);
  expect(alerts().some(text => text.includes(message))).toBe(true);
});

it('keeps the refusal when a save that was running finishes, and clears it with the map', async () => {
  context.bundle.epistemic.factual_claims.push({ ...context.bundle.epistemic.factual_claims[0] });
  const save = await startSave('stub react');
  await click('stub verify');
  await act(async () => save.resolve({ id: 'fixture-saved' }));
  expect(alerts().some(text => text.includes('Nothing was sent'))).toBe(true);
  await openOther();
  expect(alerts()).toEqual([]);
});

it('clears an earlier claim-check message when a check works', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  spies.verify.mockRejectedValueOnce(new Error('Synthetic refusal')).mockResolvedValue({ factCheck, backend: 'anthropic', model: 'claude-test' });
  await act(async () => root.render(<ThreadsViewer />));
  await click('stub verify');
  expect(alerts().some(text => text.includes('could not finish'))).toBe(true);
  await click('stub verify');
  expect(alerts()).toEqual([]);
});

// A page that is slow to appear: React then yields between committing it and running passive cleanups.
const SlowPage = () => {
  useLayoutEffect(() => { const start = performance.now(); while (performance.now() - start < 40); }, []);
  return <p>Another page</p>;
};

it('reports a save that fails between the viewer leaving the page and its cleanup effects', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const save = await startSave('stub react');
  // Outside act, React commits the removal in one task and runs passive cleanups in a later one. A
  // mutation observer runs right after the commit, before them.
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  const removed = new Promise(resolve => {
    const observer = new MutationObserver(() => { if (!host.querySelector('[aria-label="evidence"]')) { observer.disconnect(); save.reject(new Error('Synthetic storage failure')); resolve(); } });
    observer.observe(host, { childList: true, subtree: true });
  });
  // jsdom leaves window.event set to the last click, and React runs a click's cleanups at once.
  vi.stubGlobal('event', undefined);
  root.render(<><SlowPage /><LostSaveAlert /></>);
  await removed;
  await new Promise(resolve => setTimeout(resolve, 20));
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  expect(host.querySelector('[role="alert"]')?.textContent || '').toContain('“First map”');
});

it('clears a refusal when the lenses are run again, and keeps it when that run fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  context.bundle.epistemic.factual_claims.push({ ...context.bundle.epistemic.factual_claims[0] });
  const lenses = { cruxes: [], normative_assumptions: [], factual_claims: [{ id: 'claim-1', node_id: 'garden', note: 'The garden needs water.' }], analyzed_at: '2026-11-29T11:00:00Z' };
  spies.lenses.mockRejectedValueOnce(new Error('Synthetic refusal')).mockResolvedValue({ epistemic: lenses });
  await act(async () => root.render(<ThreadsViewer />));
  await click('stub verify');
  await click('stub lenses');
  expect(alerts().some(text => text.includes('Nothing was sent'))).toBe(true);
  await click('stub lenses');
  expect(spies.lenses).toHaveBeenCalledTimes(2);
  expect(alerts().some(text => text.includes('Nothing was sent'))).toBe(false);
});

// The opening save is the only one given the file name and Drive link. Until a save that carries them is stored, an
// edit's save stands in for it and gives them as the opening does. After that they are only a fallback, for a copy
// that was removed meanwhile: another tab may have stored newer ones. Another map must not inherit them.
/** What a save gives, asked when its write runs, as the library asks it. */
const given = options => (typeof options === 'function' ? options() : options);
const lastGiven = () => spies.given.at(-1);
/** The library, with the real rules for what a record holds. `stored.record` is what is on the device. */
function realRecords() {
  const stored = { record: null };
  spies.remember = vi.fn(async (bundle, options) => {
    stored.record = buildThreadsLibraryRecord(bundle, { ...given(options), existing: stored.record });
    return stored.record;
  });
  return stored;
}
const origin = ({ sourceName, driveFileId }) => ({ sourceName, driveFileId });

it('keeps a file name and Drive link stored by another tab when the map is edited here', async () => {
  const stored = realRecords();
  await act(async () => root.render(<ThreadsViewer />));
  expect(origin(stored.record)).toEqual({ sourceName: 'fixture.threads', driveFileId: undefined });
  // Another tab opens the same map from a renamed file on Drive.
  stored.record = { ...stored.record, sourceName: 'renamed.threads', driveFileId: 'newer-drive-file' };
  for (const edit of ['stub react', 'stub flag', 'stub split']) {
    await click(edit);
    expect(origin(stored.record), edit).toEqual({ sourceName: 'renamed.threads', driveFileId: 'newer-drive-file' });
  }
});

it('gives the file name back when an edit saves a map that was removed meanwhile', async () => {
  const stored = realRecords();
  await act(async () => root.render(<ThreadsViewer />));
  await click('stub react');
  stored.record = null;
  await click('stub react');
  expect(stored.record.sourceName).toBe('fixture.threads');
});

it('saves the source of a map with each edit until one save of it is stored, and not with the next map', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const opening = await startSave(null);
  const source = spies.given[0];
  expect(source.sourceName).toBe('fixture.threads');
  await click('stub react');
  expect(lastGiven()).toEqual(source);
  await act(async () => opening.reject(new Error('Synthetic storage failure')));
  expect(alerts()).toEqual([]);
  // The edit's save was stored and carried it, so from here it is only a fallback.
  await click('stub react');
  expect(lastGiven()).toEqual({ fallbackSource: source });
  await openOther();
  const other = lastGiven();
  expect(other.sourceName).toBe('other.threads');
  await click('stub react');
  expect(lastGiven()).toEqual({ fallbackSource: other });
});

it('keeps giving the source after a save that failed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const opening = await startSave(null);
  const source = spies.given[0];
  await act(async () => opening.reject(new Error('Synthetic storage failure')));
  await click('stub react');
  expect(lastGiven()).toEqual(source);
});

it('counts the opening save as stored even when a newer edit is still being saved', async () => {
  const opening = await startSave(null);
  const source = spies.given[0], edit = deferred();
  spies.remember.mockImplementationOnce(() => edit.promise);
  await click('stub react');
  await act(async () => opening.resolve({ id: 'fixture-saved' }));
  await click('stub react');
  expect(lastGiven()).toEqual({ fallbackSource: source });
  await act(async () => edit.resolve({ id: 'fixture-saved' }));
});

it('decides when the write runs, so an edit queued behind the opening save does not put back an old file name', async () => {
  const stored = { record: null }, queue = [];
  // The library's queue, by hand: a write runs, and asks what to give, only when its turn comes.
  spies.remember = vi.fn((bundle, options) => new Promise(resolve => queue.push(() => {
    stored.record = buildThreadsLibraryRecord(bundle, { ...given(options), existing: stored.record });
    resolve(stored.record);
  })));
  const write = () => act(async () => queue.shift()());
  await act(async () => root.render(<ThreadsViewer />));
  await click('stub react'); // asked for while the opening save is still waiting
  await write();
  stored.record = { ...stored.record, sourceName: 'renamed.threads' };
  await write();
  expect(stored.record.sourceName).toBe('renamed.threads');
  expect(stored.record.bundle.reaction_markers).toHaveLength(1);
});

it('a save stored after its map was left does not count as a save of the map now shown', async () => {
  const opening = await startSave(null);
  const pending = deferred();
  spies.remember.mockImplementation(() => pending.promise); // the next map's opening save stays open
  await openOther();
  const other = lastGiven();
  await act(async () => opening.resolve({ id: 'fixture-saved' }));
  await click('stub react');
  expect(lastGiven()).toEqual(other);
  await act(async () => pending.resolve({ id: 'other-saved' }));
});

it('does not give a saved map the source of the map opened before it', async () => {
  await act(async () => root.render(<ThreadsViewer />));
  context.params = { artifactId: 'saved-1' };
  context.record = { id: 'saved-1', sourceName: 'saved.threads', bundle: { ...context.bundle, conversation_id: 'fixture-saved', conversation_title: 'Saved map' } };
  await act(async () => root.render(<ThreadsViewer />));
  await act(async () => { await Promise.resolve(); });
  await click('stub react');
  const [saved] = spies.remember.mock.calls.at(-1), source = lastGiven();
  expect(saved.conversation_id).toBe('fixture-saved');
  expect(source?.sourceName).toBeUndefined();
  expect(source?.fallbackSource?.sourceName).toBeUndefined();
});
