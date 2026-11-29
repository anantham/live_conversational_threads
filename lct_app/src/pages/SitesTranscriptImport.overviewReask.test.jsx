// Test intent: lct_app/tests/intent/glance-detail-generation.md. All source is synthetic.
// The page during a coverage re-ask, with the real pipeline and the real live canvas: the first overview is
// usable while the re-ask runs, a cancel keeps it, and a replaced one leaves nothing behind.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { recordingThreadsFromGeneratedText } from '../services/cloud/openRouterGeneration.js';

const generate = vi.fn();
const runtime = { preferences: { guidance: '' } };
const routes = [{ backend: 'anthropic', model: 'claude-synthetic', key: 'synthetic' }];
vi.mock('../contexts/SitesRuntimeContext', () => ({ useSitesRuntime: () => runtime }));
vi.mock('../services/cloud/openRouterClient.js', () => ({
  configuredMapRoutes: () => routes, getOrderedMapStatus: async () => ({ enabled: true, available: true }),
  generateOrderedRecordingMap: (...args) => generate(...args), MAP_PROVIDERS: { anthropic: { name: 'Claude', recipient: 'Anthropic' } },
}));
const epistemic = vi.fn(() => new Promise(() => {}));
vi.mock('../services/cloud/epistemicPipeline.js', () => ({ runEpistemicAnalysis: (...args) => epistemic(...args) }));
vi.mock('../components/recording/RecordingConversationMap.jsx', () => ({ default: () => null }));
vi.mock('../components/audit/MapAuditPanel.jsx', () => ({ default: () => <p>audit-panel</p> }));
vi.mock('../components/publish/PublishLinkPanel.jsx', () => ({ default: () => <p>publish-panel</p> }));
vi.mock('../services/cloud/pdfTranscriptReader.js', () => ({ readTranscriptFile: vi.fn() }));
const { MultiWindowPipelinePanel } = await import('./SitesTranscriptImport.jsx');

const source = { recordingId: 'synthetic-page', startedAt: Date.UTC(2026, 10, 29), complete: true,
  finalTokens: ['Welcome.', 'The sea.', 'Boats.'].map((text, i) => ({ text: (i ? '\n' : '') + text, speaker: `S${i}`, startMs: i * 60_000, endMs: i * 60_000 + 50_000 })) };
const parsed = { title: 'Sea show', source, turns: [{}, {}, {}], wordCount: 4, speakers: ['S0'], invitedEmails: [], mediaRefs: [], durationMs: 170_000 };
const u = n => `utterance-000${n}`;
// An overview with one arc over one topic per [from, to] range; `name` marks which reply a label came from.
const overview = (name, ranges) => JSON.stringify({ hierarchy_format: 'skeleton-ranges-v1', glossary: [], edges: [], conversation_threads: [],
  metadata: { conversation_title: 'Sea show', executive_summary: 'x' }, nodes: [
    ...ranges.map(([from, to], i) => ({ id: `${name}${i}`, semantic_level: 3, semantic_type: 'topic', node_name: `${name} topic ${i}`, summary: 's', salience: 'core',
      source_ranges: [{ from: u(from), to: u(to) }], parent_id: { semantic_level: 5, id: `${name}arc` }, secondary_parent_ids: [] })),
    { id: `${name}arc`, semantic_level: 5, semantic_type: 'arc', node_name: `${name} arc`, summary: 's', salience: 'core', source_ranges: [], parent_id: null, secondary_parent_ids: [] }] });
const reply = text => ({ ...recordingThreadsFromGeneratedText(source, text, { task: 'skeleton' }), backend: 'anthropic', model: 'claude-synthetic' });
const FIRST = overview('First', [[2, 2], [3, 3]]), COVERING = overview('Second', [[1, 1], [2, 3]]), WORSE = overview('Worse', [[3, 3]]);

let host, root, answerSecond;
const text = () => host.textContent.replace(/\s+/g, ' ');
const button = label => [...host.querySelectorAll('button')].find(b => b.textContent.includes(label));
const tick = ms => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const bundles = vi.fn();
const firstShown = () => bundles.mock.calls[0][0];

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  bundles.mockReset(); epistemic.mockClear(); generate.mockReset();
  let calls = 0;
  generate.mockImplementation(async (_source, signal, _routes, _guidance, context) => {
    if (context.task === 'detail') return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    calls += 1;
    const streamed = (type, name) => context.onEvent?.({ type: 'node_discovered', semantic_type: type, node_name: name });
    if (calls === 1) { streamed('topic', 'First topic 0'); return reply(FIRST); }
    streamed('topic', 'Streamed by second');
    return new Promise((resolve, reject) => {
      answerSecond = t => resolve(reply(t));
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
  });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

async function start() {
  await act(async () => root.render(<MemoryRouter><MultiWindowPipelinePanel parsed={parsed} onBundleReady={bundles} /></MemoryRouter>));
  await tick(0);
  act(() => host.querySelector('label input[type="checkbox"]').click());
  await act(async () => { button('Build map').click(); });
  await tick(100);
  expect(bundles, 'the first overview reached the page before the re-ask').toHaveBeenCalled();
}
const reask = () => tick(1_700);
const percent = () => text().match(/(\d+)%/)[1];

it('shows the first overview while the re-ask waits and runs, and starts nothing on it', async () => {
  await start();
  expect(generate).toHaveBeenCalledTimes(1);
  expect(firstShown().graph_data.some(n => n.generated_gap)).toBe(true);
  expect(text()).toMatch(/First arc/);
  expect(text()).toMatch(/Overview ready.*asking once more about the turns it left out/i);
  expect(percent()).toBe('10');
  await reask();
  expect(generate).toHaveBeenCalledTimes(2);
  expect(text()).toMatch(/First arc/);
  expect(text()).toMatch(/Overview ready.*asking once more about the turns it left out/i);
  expect(percent()).toBe('10');
  expect(text()).not.toMatch(/audit-panel|publish-panel/);
  expect(epistemic).not.toHaveBeenCalled();
});

it.each([['before', async () => {}], ['during', reask]])('a cancel %s the re-ask call keeps the first overview and says so', async (_when, until) => {
  await start();
  await until();
  await act(async () => { button('Cancel').click(); });
  await tick(0);
  expect(bundles).toHaveBeenLastCalledWith(firstShown());
  expect(text()).toMatch(/First arc/);
  expect(text()).toMatch(/Pipeline cancelled\. The overview and any detailed topics are preserved/);
  expect(text()).toMatch(/The overview is kept/);
  expect(text()).not.toMatch(/Stopped before the overview finished|publish-panel/);
  expect(epistemic).not.toHaveBeenCalled();
});

it('ends on the second overview with nothing of the first left, even when drilled into it', async () => {
  await start();
  act(() => [...host.querySelectorAll('button,[role=button]')].find(b => /First arc/.test(b.textContent)).click());
  expect(text()).toMatch(/First topic 0/);
  await reask();
  await act(async () => answerSecond(COVERING));
  await tick(0);
  expect(text()).toMatch(/Second arc/);
  expect(text()).not.toMatch(/First (arc|topic)|No nodes at this level/);
  expect(bundles.mock.calls.at(-1)[0].graph_data.some(n => n.node_name.startsWith('First'))).toBe(false);
});

it('keeps the first overview in place, without flicker, when the second is no better', async () => {
  await start();
  act(() => [...host.querySelectorAll('button,[role=button]')].find(b => /First arc/.test(b.textContent)).click());
  const canvas = host.querySelector('[data-testid="spatial-landscape"]');
  await reask();
  await act(async () => answerSecond(WORSE));
  await tick(0);
  expect(host.querySelector('[data-testid="spatial-landscape"]')).toBe(canvas);
  expect(text()).toMatch(/First topic 0/);
  expect(text()).not.toMatch(/Streamed by second|asking once more about the turns/);
  expect(text()).toMatch(/Overview ready \(claude-synthetic\)\. Preparing detail…/);
  expect(percent()).toBe('10');
  expect(new Set(bundles.mock.calls.map(c => c[0])).size).toBe(1);
  expect((text().match(/Overview ready \(\d+ skeleton nodes/g) || [])).toHaveLength(1);
});

// The consent sentence, in full: what a run may send, before it can be started.
const SENTENCE = 'I have permission to send these 3 transcript turns to Anthropic: the whole transcript for the overview, and a second time if the first reply is refused or leaves turns out';
const DETAIL_SENTENCE = `${SENTENCE}, then the turns of each topic group for detail, then the whole transcript once more with the finished map for the cruxes, claims and assumptions lenses.`;
const consentText = () => host.querySelector('input[type="checkbox"]').closest('label').textContent.trim().replace(/\s+/g, ' ');
const choose = value => act(async () => {
  const select = host.querySelector('select');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
});

it.each([['all', DETAIL_SENTENCE], ['core', DETAIL_SENTENCE], ['none', `${SENTENCE}.`]])(
  'says before a run that the transcript may be sent a second time, and waits for consent (detail: %s)', async (detail, sentence) => {
    await act(async () => root.render(<MemoryRouter><MultiWindowPipelinePanel parsed={parsed} onBundleReady={bundles} /></MemoryRouter>));
    await tick(0);
    if (detail !== 'all') await choose(detail);
    expect(consentText()).toBe(sentence);
    expect(button('Build map').disabled).toBe(true);
    await act(async () => { button('Build map').click(); });
    await tick(100);
    expect(generate).not.toHaveBeenCalled();
    act(() => host.querySelector('label input[type="checkbox"]').click());
    expect(button('Build map').disabled).toBe(false);
    await act(async () => { button('Build map').click(); });
    await tick(0);
    expect(generate).toHaveBeenCalledTimes(1);
  });
