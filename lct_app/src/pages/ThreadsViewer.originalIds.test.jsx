// @vitest-environment jsdom
// Test intent:
// - The map page may draw other words for a speaker than the id the map holds. Everything that leaves the page
//   still comes from the original map: what is saved, renamed, downloaded, published, flagged, reacted to,
//   corrected, recorded about quality, and handed to the lens pass and the claim check.
// - This holds for maps saved on this device, unsaved, public and private maps, and in each place that names speakers.
// - Naming a speaker changes that id only. The map that was opened is never changed in place.
// Each expectation compares whole maps, so one replaced, blanked or added field fails it.
// The landscape is replaced by buttons that call the page's own handlers; the source panels, the naming list and
// the phone cards are real. All content is synthetic.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stageGeneratedMap } from '../services/cloud/generatedMapHandoff.js';
import { preparePublicFile } from '../services/publicThreads.js';
import { renameArtifactSpeaker } from '../services/youtubeMedia.js';

const PUBLIC_ID = '00000000-0000-4000-8000-000000000001';
const context = vi.hoisted(() => ({ params: {}, state: null, compact: false }));
const spies = vi.hoisted(() => ({ remember: null, quality: null, lenses: null, verify: null }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {}, useParams: () => context.params,
  useLocation: () => ({ pathname: '/view', search: '', state: context.state }), Link: 'a' }));
vi.mock('../contexts/SitesRuntimeContext', () => ({ useSitesRuntime: () => ({
  preferences: { map: ['anthropic'], models: { anthropic: 'claude-test' } }, keys: { anthropic: 'synthetic-map-key' } }) }));
vi.mock('../services/cloud/openRouterClient.js', async importOriginal => ({
  ...(await importOriginal()), verifyFactualClaim: (...args) => spies.verify(...args) }));
vi.mock('../services/cloud/epistemicPipeline.js', () => ({ runEpistemicAnalysis: (...args) => spies.lenses(...args) }));
vi.mock('../services/dataProvider', () => ({ useDataProvider: () => ({ conversations: {} }) }));
vi.mock('../hooks/useMediaQuery', () => ({ COMPACT_VIEWER_QUERY: 'fixture-compact', useMediaQuery: query => query === 'fixture-compact' && context.compact }));
vi.mock('../services/cloud/localConversationStore', () => ({ readLocalConversation: async () => null }));
// Opening stores the map too (openThreadsArtifact), so it counts as a save here.
vi.mock('../services/threadsLibraryStore', () => ({ openThreadsArtifact: async (bundle, options) => ({ outcome: 'new', edited: false, record: { ...await spies.remember(bundle, options), bundle } }), rememberThreadsArtifact: (...args) => spies.remember(...args),
  getThreadsLibraryRecord: async () => null, getThreadsLibraryRecordByDriveFileId: async () => null, listThreadsLibraryRecords: async () => [] }));
vi.mock('../services/cloud/qualityLedgerStore.js', () => ({ recordQualitySnapshot: (...args) => spies.quality(...args) }));
vi.mock('../components/threads/SpatialLandscapeCanvas', () => ({ default: ({ nodes, overflowMenu, onAddReaction, onFlagNode, onBoundaryCorrection, onRunEpistemic, onVerifyClaim }) => (
  <div>
    {overflowMenu}
    <button type="button" onClick={() => onAddReaction({ nodeId: nodes[0].id, utteranceId: 'utterance-0001', kind: 'revisit' })}>stub react</button>
    <button type="button" onClick={() => onFlagNode(nodes[0].id, 'misfiled')}>stub flag</button>
    <button type="button" onClick={() => onBoundaryCorrection({ kind: 'merge', sourceNodeId: nodes[1].id, targetNodeId: nodes[0].id })}>stub merge</button>
    <button type="button" onClick={() => onBoundaryCorrection({ kind: 'split', sourceNodeId: nodes[0].id, splitUtteranceId: 'utterance-0002' })}>stub split</button>
    <button type="button" onClick={() => onRunEpistemic()}>stub lenses</button>
    <button type="button" onClick={() => onVerifyClaim('claim-1', 'The garden needs water.')}>stub verify</button>
  </div>) }));
vi.mock('../components/MinimalGraph', () => ({ default: () => null }));
vi.mock('../components/MinimalLegend', () => ({ default: () => null }));
vi.mock('../components/NodeDetail', () => ({ default: () => null }));
vi.mock('../components/TimelineRibbon', () => ({ default: () => null }));
import ThreadsViewer from './ThreadsViewer.jsx';

// Every kind of internal id a map can hold. The passage of nobody comes last, so the voices keep their place in
// the naming list whether or not nobody is listed.
const CODE = 'a1b2c3d4e5f6a7b8c9d0';
const IDS = ['segment-1:1', 'segment-2:1', 'tracker-1:1', '1', 'SPEAKER_00', CODE, 'segment-3:Speaker not identified'];
const WORDS = ['The garden needs water.', 'It is dry today.', 'The tap is broken.', 'Someone should fix it.', 'I can look on Friday.', 'Then we have tea.', 'Goodbye.'];
const passageId = index => `utterance-${String(index + 1).padStart(4, '0')}`;
const node = (id, name, rows) => ({ id, node_name: name, semantic_type: 'chunk', semantic_level: 1, summary: `${name} in short.`,
  speaker_id: IDS[rows[0]], speaker_display: IDS[rows[0]], speaker_source: 'diarization', source_excerpt: WORDS[rows[0]],
  timestamp_start: rows[0] * 6, source_ref: { utterance_ids: rows.map(passageId) },
  source_turns: rows.map(index => ({ speaker_id: IDS[index], text: WORDS[index] })) });
const map = extra => ({ format: 'lct.threads', format_version: 2, conversation_id: 'fixture-original-ids', conversation_title: 'Garden talk',
  edges: [], edge_schema: { version: 1, directed: true, endpoint_space: 'graph_data.id' },
  graph_data: [node('garden', 'Garden', [0, 1, 2]), node('tools', 'Tools', [3, 4, 5, 6])],
  utterances: IDS.map((id, index) => ({ id: passageId(index), speaker_id: id, speaker_name: id, speaker_display: id, speaker_source: 'diarization',
    text: WORDS[index], timestamp_start: index * 6, timestamp_end: index * 6 + 5 })),
  diarization: IDS.map((speaker, index) => ({ speaker, start: index * 6, end: index * 6 + 5 })),
  epistemic: { analyzed_at: '2026-12-01T00:00:00.000Z', cruxes: [], normative_assumptions: [],
    factual_claims: [{ id: 'claim-1', node_id: 'garden', note: 'The garden needs water.', utterance_ids: ['utterance-0001'] }] },
  ...extra });
const withVideo = () => map({ media_refs: [{ provider: 'youtube', video_id: 'abcdefghijk', view_url: 'https://www.youtube.com/watch?v=abcdefghijk', time_unit: 'seconds' }] });

let host, root, opened, untouched, files;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; window.__MG_DEBUG__ = false; localStorage.clear();
  Object.assign(context, { params: {}, state: null, compact: false });
  spies.remember = vi.fn(async () => ({ id: 'fixture-saved' }));
  spies.quality = vi.fn(); spies.lenses = vi.fn(); spies.verify = vi.fn();
  files = [];
  const NativeURL = globalThis.URL, blobs = [];
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = blob => `blob:${blobs.push(blob)}`; static revokeObjectURL = () => {}; });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { files.push({ name: this.download, blob: blobs[Number(this.getAttribute('href').slice(5)) - 1] }); });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No network request is expected'); }));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  expect(opened).toEqual(untouched); // the map that was handed to the page is never changed in place
});

const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
async function open(bundle, mode = 'saved') {
  opened = bundle; untouched = structuredClone(bundle);
  if (mode === 'saved') context.state = { threadsBundle: bundle, remember: true, sourceName: 'fixture.threads' };
  if (mode === 'unsaved') context.state = { generatedMapId: stageGeneratedMap(bundle), remember: false };
  if (mode === 'public') { context.params = { publicId: PUBLIC_ID }; fetch.mockResolvedValue({ ok: true, json: async () => bundle }); }
  await act(async () => root.render(<ThreadsViewer {...(mode === 'private' ? { privateBundle: bundle, onPrivateClose: () => {} } : {})} />));
  await settle();
}
async function press(label) {
  const button = [...host.querySelectorAll('button')].find(item => item.textContent === label);
  if (!button) throw new Error(`No button "${label}"`);
  await act(async () => button.click());
  await settle();
}
// `choose(select)` picks the voice in the naming list; without it the list stays on its first voice.
async function nameSpeaker(name, choose) {
  const select = host.querySelector('[aria-label="Speaker to name"]');
  if (choose) await act(async () => { choose(select); select.dispatchEvent(new Event('change', { bubbles: true })); });
  const input = host.querySelector('[aria-label="Speaker name"]');
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => input.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await settle();
}
const voice = index => select => { select.selectedIndex = index; };
const lastSaved = () => spies.remember.mock.calls.at(-1)[0];
// jsdom's Blob has no text(); browsers' has.
const text = blob => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error); reader.readAsText(blob); });
const lastFile = async () => ({ name: files.at(-1).name, text: await text(files.at(-1).blob) });

it('saves the map exactly as it was opened', async () => {
  await open(map());
  expect(spies.remember).toHaveBeenCalledTimes(1);
  expect(lastSaved()).toEqual(untouched);
});

describe.each([
  ['the text source', () => map(), false, ['Open source']],
  ['the video source', withVideo, false, ['Open source']],
  ['the phone cards', withVideo, true, ['Cards']],
])('naming speakers in %s', (_place, bundle, compact, steps) => {
  it('changes exactly the chosen voices, in the saved map and in the reviewed file', async () => {
    context.compact = compact;
    await open(bundle());
    for (const step of steps) await press(step);
    await nameSpeaker('Priya', voice(0));
    expect(lastSaved()).toEqual(renameArtifactSpeaker(untouched, 'segment-1:1', 'Priya'));
    await nameSpeaker('Ravi', voice(4));
    const expected = renameArtifactSpeaker(renameArtifactSpeaker(untouched, 'segment-1:1', 'Priya'), 'SPEAKER_00', 'Ravi');
    expect(lastSaved()).toEqual(expected);
    await press('Download reviewed .threads');
    const file = await lastFile();
    expect(file.name).toBe('reviewed-conversation.threads');
    expect(JSON.parse(file.text)).toEqual(expected);
  });
});

// Needs the new naming list: the old one turns a numeric id into text and then names the first voice instead.
it('names a voice whose stored id is a number', async () => {
  const bundle = map();
  bundle.utterances.forEach((row, index) => { row.speaker_id = index + 1; });
  await open(bundle);
  await press('Open source');
  await nameSpeaker('Ravi', voice(1));
  expect(lastSaved()).toEqual(renameArtifactSpeaker(untouched, 2, 'Ravi'));
});

describe.each(['saved', 'unsaved', 'public', 'private'])('a %s map', mode => {
  it('is downloaded as a .threads file as it is held, before and after naming someone', async () => {
    await open(map(), mode);
    const buttons = mode === 'unsaved' ? ['Download .threads', 'Download map'] : ['Download .threads'];
    for (const button of buttons) {
      await press(button);
      const file = await lastFile();
      expect(file.name).toMatch(/\.threads$/);
      expect(JSON.parse(file.text)).toEqual(untouched);
    }
    await press('Open source');
    await nameSpeaker('Priya', voice(1));
    await press('Download .threads');
    expect(JSON.parse((await lastFile()).text)).toEqual(renameArtifactSpeaker(untouched, 'segment-2:1', 'Priya'));
    expect(spies.remember).toHaveBeenCalledTimes(mode === 'saved' ? 2 : 0);
  });
});

it('publishes the downloaded file with the original ids', async () => {
  await open(map());
  await press('Download .threads');
  const file = await lastFile();
  const { payload } = await preparePublicFile({ name: file.name, size: file.text.length, text: async () => file.text });
  expect(JSON.parse(payload)).toEqual(untouched);
});

// The rules say no file changes, so the text transcript keeps what it printed before.
it('writes the text transcript with the ids the map holds', async () => {
  await open(map());
  await press('Download transcript');
  const file = await lastFile();
  expect(file.name).toBe('Garden-talk-transcript.txt');
  expect(file.text.split('\n').filter(line => line.startsWith('['))).toEqual([
    '[segment-1:1] The garden needs water.', '[1] Someone should fix it.']);
});

it.each([
  ['a reaction', 'stub react', 'reaction_markers', [expect.objectContaining({ node_id: 'garden', utterance_id: 'utterance-0001', kind: 'revisit' })]],
  ['a flag', 'stub flag', 'audit_signals', [expect.objectContaining({ source: 'user', kind: 'misfiled', node_id: 'garden' })]],
])('saves %s and nothing else', async (_name, button, field, added) => {
  await open(map());
  await press(button);
  expect(lastSaved()).toEqual({ ...untouched, [field]: added });
  expect(spies.quality.mock.calls).toEqual([[lastSaved()]]);
});

it.each([
  ['merge', 'stub merge', ['segment-1:1']],
  ['split', 'stub split', ['segment-1:1', 'segment-1:1', '1']],
])('keeps the original ids through a %s', async (kind, button, nodeSpeakers) => {
  await open(map());
  await press(button);
  const saved = lastSaved();
  expect(saved.boundary_corrections).toEqual([expect.objectContaining({ kind })]);
  expect(saved.utterances).toEqual(untouched.utterances);
  expect(saved.diarization).toEqual(untouched.diarization);
  expect(saved.graph_data.map(item => [item.speaker_id, item.speaker_display, item.speaker_source]))
    .toEqual(nodeSpeakers.map(id => [id, id, 'diarization']));
  saved.graph_data.forEach(item => expect(untouched.graph_data.map(({ source_turns: turns }) => turns)).toContainEqual(item.source_turns));
  expect(saved).not.toHaveProperty('all_voices_shown');
  expect(spies.quality.mock.calls).toEqual([[saved]]);
});

it('hands the original map to the lens pass and adds only the findings to it', async () => {
  const epistemic = { analyzed_at: '2026-12-01T01:00:00.000Z', cruxes: [], factual_claims: [], normative_assumptions: [] };
  spies.lenses.mockResolvedValue({ epistemic });
  await open(map());
  await press('stub lenses');
  const { bundle } = spies.lenses.mock.calls[0][0];
  expect(bundle).toEqual(untouched);
  expect(lastSaved()).toEqual({ ...untouched, epistemic });
});

it('sends only the claim to the claim check and adds only the evidence to the map', async () => {
  spies.verify.mockResolvedValue({ factCheck: { status: 'supported', note: 'Plants need water.', sources: [] }, backend: 'anthropic', model: 'claude-test' });
  await open(map());
  await press('stub verify');
  const [claim, , , options] = spies.verify.mock.calls[0];
  expect([claim, options]).toEqual(['The garden needs water.', { conversationId: 'fixture-original-ids' }]);
  const saved = lastSaved();
  const [{ external_evidence: evidence, ...saidClaim }] = saved.epistemic.factual_claims;
  expect(evidence).toMatchObject({ status: 'supported', claim_sent: 'The garden needs water.' });
  expect({ ...saved, epistemic: { ...saved.epistemic, factual_claims: [saidClaim] } }).toEqual(untouched);
});
