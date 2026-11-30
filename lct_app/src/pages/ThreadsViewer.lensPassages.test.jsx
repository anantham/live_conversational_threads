// @vitest-environment jsdom
// Test intent (lct_app/tests/intent/lens-passages.md):
// - The lens pass (cruxes, claims, normative assumptions) sends the map's passages one for one, in order,
//   whatever its speakers are called. The reply cites passages by number, so two neighbours sent as one would
//   attach every later finding to the wrong words, and the wrong link would be saved with the map.
// - That holds when neighbours were given the same name, share an id, have no speaker, or are empty.
// - Speaker names and ids are not sent: the pass does not use them.
// The real viewer, pipeline and transcript builder run. Only the network call is replaced, by a stand-in that
// reads the passages it was sent and cites the one with the words it looks for. All content is synthetic.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRecordingThreads } from '../services/cloud/recordingThreads.js';
import { createRecordingTranscript } from '../services/cloud/recordingTranscript.js';
import { renameArtifactSpeaker } from '../services/youtubeMedia.js';

const context = vi.hoisted(() => ({ bundle: null }));
const spies = vi.hoisted(() => ({ remember: null, extract: null }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn(), useParams: () => ({}),
  useLocation: () => ({ pathname: '/view', search: '', state: { threadsBundle: context.bundle, remember: true, sourceName: 'fixture.threads' } }) }));
vi.mock('../contexts/SitesRuntimeContext', () => ({ useSitesRuntime: () => ({
  preferences: { map: ['anthropic'], models: { anthropic: 'claude-test' } }, keys: { anthropic: 'synthetic-map-key' } }) }));
vi.mock('../services/cloud/openRouterClient.js', async importOriginal => ({
  ...(await importOriginal()), extractEpistemicMap: (...args) => spies.extract(...args) }));
vi.mock('../services/dataProvider', () => ({ useDataProvider: () => ({ conversations: {} }) }));
vi.mock('../hooks/useMediaQuery', () => ({ COMPACT_VIEWER_QUERY: 'fixture-compact', useMediaQuery: () => false }));
vi.mock('../services/threadsLibraryStore', () => ({ rememberThreadsArtifact: (...args) => spies.remember(...args),
  getThreadsLibraryRecord: async () => null, getThreadsLibraryRecordByDriveFileId: () => null, listThreadsLibraryRecords: async () => [] }));
vi.mock('../services/cloud/qualityLedgerStore.js', () => ({ recordQualitySnapshot: () => {} }));
vi.mock('../components/threads/SpatialLandscapeCanvas', () => ({ default: ({ onRunEpistemic }) => <button type="button" onClick={() => onRunEpistemic()}>stub lenses</button> }));
vi.mock('../components/MinimalGraph', () => ({ default: () => null }));
vi.mock('../components/MinimalLegend', () => ({ default: () => null }));
vi.mock('../components/NodeDetail', () => ({ default: () => null }));
vi.mock('../components/TimelineRibbon', () => ({ default: () => null }));
import ThreadsViewer from './ThreadsViewer.jsx';

const WORDS = ['We start with the garden.', 'It is dry today.', 'The tap is broken.', 'Someone should fix it.', 'I can look on Friday.', 'The kettle is new.', 'It boils in a minute.', 'Then we have tea.'];
// One passage per six-second slice, as a recording without voice tracking makes them.
const recorded = { recordingId: 'fixture-lens-passages', startedAt: 1_790_000_000_000, complete: true,
  finalTokens: WORDS.map((text, i) => ({ text: (i ? '\n' : '') + text, speaker: `segment-${i + 1}:1`, startMs: i * 6000, endMs: i * 6000 + 5000 })) };
const ids = WORDS.map((_, i) => `utterance-${String(i + 1).padStart(4, '0')}`);
const made = () => createRecordingThreads({ ...recorded, graph: { edges: [], nodes: [{ id: 'talk', node_name: 'Talk', semantic_type: 'chunk', semantic_level: 1, source_ref: { utterance_ids: ids } }] } }).bundle;
const named = (bundle, ...slices) => slices.reduce((value, slice) => renameArtifactSpeaker(value, `segment-${slice}:1`, 'Priya'), bundle);
const edited = change => { const bundle = made(); return { ...bundle, utterances: bundle.utterances.map(change) }; };

let host, root, sent;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; sent = null;
  spies.remember = vi.fn(async () => ({ id: 'fixture-saved' }));
  spies.extract = vi.fn(async source => {
    sent = source;
    const passage = createRecordingTranscript(source).document.utterances.find(item => item.text.includes('kettle'));
    return { backend: 'anthropic', model: 'claude-test', epistemic: { cruxes: [], normative_assumptions: [],
      factual_claims: [{ id: 'claim-1', node_id: 'talk', note: 'The kettle is new.', provenance: 'stated', utterance_ids: [passage.id] }] } };
  });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No network request is expected'); }));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function runLenses(bundle) {
  context.bundle = bundle;
  await act(async () => root.render(<ThreadsViewer />));
  await act(async () => [...host.querySelectorAll('button')].find(node => node.textContent === 'stub lenses').click());
  await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
  return spies.remember.mock.calls.at(-1)[0];
}
const cited = saved => saved.epistemic.factual_claims[0].utterance_ids.map(id => saved.utterances.find(item => item.id === id)?.text.trim());

it.each([
  ['as recorded', () => made()],
  ['two neighbours given the same name', () => named(made(), 2, 3)],
  ['everyone given the same name', () => named(made(), 1, 2, 3, 4, 5, 6, 7, 8)],
  ['neighbours that share an id', () => edited(row => ({ ...row, speaker_id: Number(row.id.slice(-1)) < 5 ? 'a' : 'b' }))],
  ['passages without a speaker', () => edited(row => ({ ...row, speaker_id: null }))],
  ['an empty passage', () => edited((row, i) => (i === 2 ? { ...row, text: '  ' } : row))],
  ['an empty passage between two of one name', () => { const bundle = named(made(), 2, 3, 4); return { ...bundle, utterances: bundle.utterances.map((row, i) => (i === 2 ? { ...row, text: '' } : row)) }; }],
])('attaches a finding to the words it was found in: %s', async (_name, bundle) => {
  const saved = await runLenses(bundle());
  expect(cited(saved)).toEqual(['The kettle is new.']);
  const passages = createRecordingTranscript(sent).document.utterances;
  expect(passages.map(item => item.id)).toEqual(saved.utterances.map(item => item.id));
  expect(passages.map(item => item.text.trim())).toEqual(saved.utterances.map(item => item.text.trim()));
});

it('sends no speaker name and no speaker id', async () => {
  await runLenses(named(made(), 2, 5));
  expect(JSON.stringify(sent)).not.toMatch(/Priya|segment-\d+:/);
});

it('keeps each passage\'s time', async () => {
  const saved = await runLenses(named(made(), 2, 3));
  const passages = createRecordingTranscript(sent).document.utterances;
  expect(passages.map(item => [item.timestamp_start, item.timestamp_end])).toEqual(saved.utterances.map(item => [item.timestamp_start, item.timestamp_end]));
});
