// Test intent: lct_app/tests/intent/glance-detail-generation.md. All source is synthetic.
// The page during a coverage re-ask, with the real pipeline and the real live canvas: the first overview is
// usable while the re-ask runs, a cancel keeps it, and a replaced one leaves nothing behind. Also: the stop text
// and percentage at every point a run can stop, and a refused overview's streamed names.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { recordingThreadsFromGeneratedText } from '../services/cloud/openRouterGeneration.js';

const generate = vi.fn();
const runtime = { preferences: { guidance: '' } };
const routes = [{ backend: 'anthropic', model: 'claude-synthetic', key: 'synthetic' }];
vi.mock('../contexts/SitesRuntimeContext', () => ({ useSitesRuntime: () => runtime }));
vi.mock('../services/cloud/openRouterClient.js', async importOriginal => ({
  ...await importOriginal(),
  configuredMapRoutes: () => routes, getOrderedMapStatus: async () => ({ enabled: true, available: true }),
  generateOrderedRecordingMap: (...args) => generate(...args), MAP_PROVIDERS: { anthropic: { name: 'Claude', recipient: 'Anthropic' } },
}));
const epistemic = vi.fn(() => new Promise(() => {}));
vi.mock('../services/cloud/epistemicPipeline.js', () => ({ runEpistemicAnalysis: (...args) => epistemic(...args) }));
vi.mock('../components/recording/RecordingConversationMap.jsx', () => ({ default: () => null }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => <p>graph-view</p> })); // needs a ResizeObserver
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

const refusal = () => Object.assign(new Error('refused overview'), { status: 502, code: 'invalid_completion', validationStage: 'hierarchy', validationRule: 'parent_missing' });

// How the first overview call ends: a reply, a refusal, or (null) not at all. answerSecond takes a reply or an error.
let host, root, answerSecond, firstOutcome;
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
  firstOutcome = () => reply(FIRST);
  generate.mockImplementation(async (_source, signal, _routes, _guidance, context) => {
    if (context.task === 'detail') return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    calls += 1;
    const streamed = (type, name) => context.onEvent?.({ type: 'node_discovered', semantic_type: type, node_name: name });
    if (calls === 1) {
      streamed('topic', 'First topic 0');
      if (firstOutcome) return firstOutcome();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    }
    streamed('topic', 'Streamed by second');
    return new Promise((resolve, reject) => {
      answerSecond = t => (t instanceof Error ? reject(t) : resolve(typeof t === 'string' ? reply(t) : t));
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
  });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

async function begin(transcript = parsed, setUp = async () => {}) {
  await act(async () => root.render(<MemoryRouter><MultiWindowPipelinePanel parsed={transcript} onBundleReady={bundles} /></MemoryRouter>));
  await tick(0);
  await setUp();
  act(() => host.querySelector('label input[type="checkbox"]').click());
  await act(async () => { button('Build map').click(); });
  await tick(100);
}
async function start() {
  await begin();
  expect(bundles, 'the first overview reached the page before the re-ask').toHaveBeenCalled();
}
const reask = () => tick(1_700);
const percent = () => text().match(/(\d+)%/)[1];
const cancel = async () => { await act(async () => { button('Cancel').click(); }); await tick(0); };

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
  await cancel();
  expect(bundles).toHaveBeenLastCalledWith(firstShown());
  expect(text()).toMatch(/First arc/);
  expect(text()).toMatch(/Pipeline cancelled\. The overview and any detailed topics are preserved/);
  expect(text()).toMatch(/Stopped while asking again about the turns the overview left out\. The overview is kept/);
  expect(percent()).toBe('10');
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

// Between the overview settling and the first detail call (a pacing wait) nothing has been detailed, but the overview is kept.
it.each([
  ['a complete first overview', () => { firstOutcome = () => reply(COVERING); }, async () => {}, /Second arc/],
  ['a second overview that replaced the first', () => {}, async () => { await reask(); await act(async () => answerSecond(COVERING)); await tick(0); }, /Second arc/],
  ['a first overview kept over a worse second', () => {}, async () => { await reask(); await act(async () => answerSecond(WORSE)); await tick(0); }, /First arc/],
  ['a first overview kept after its re-ask failed', () => {}, async () => { await reask(); await act(async () => answerSecond(new Error('provider down'))); await tick(0); }, /First arc/],
  ['an overview accepted after a refusal', () => { firstOutcome = () => { throw refusal(); }; }, async () => { await reask(); await act(async () => answerSecond(COVERING)); await tick(0); }, /Second arc/],
])('a cancel before the first detail call, with %s, says the overview is kept, at 10 percent', async (_what, before, until, arc) => {
  before();
  await begin();
  await until();
  expect(percent()).toBe('10');
  expect(text()).toMatch(/Overview ready \(claude-synthetic\)\. Preparing detail…/);
  const calls = generate.mock.calls.length;
  await cancel();
  expect(text()).toMatch(/Stopped before detail started\. The overview is kept\./);
  expect(text()).not.toMatch(/Stopped before the overview finished/);
  expect(percent()).toBe('10');
  expect(text()).toMatch(arc);
  expect(generate).toHaveBeenCalledTimes(calls);
  expect(generate.mock.calls.some(c => c[4].task === 'detail')).toBe(false);
});

it.each([
  ['in the first overview call', () => { firstOutcome = null; }, async () => {}],
  ['in the wait before a refused overview is asked again', () => { firstOutcome = () => { throw refusal(); }; }, async () => {}],
  ['while a refused overview is asked again', () => { firstOutcome = () => { throw refusal(); }; }, reask],
])('a cancel %s says the overview did not finish, at 0 percent', async (_when, before, until) => {
  before();
  await begin();
  await until();
  expect(percent()).toBe('0');
  await cancel();
  expect(text()).toMatch(/Stopped before the overview finished\./);
  expect(text()).not.toMatch(/overview is kept/i);
  expect(percent()).toBe('0');
  expect(bundles).not.toHaveBeenCalled();
});

it('says the overview did not finish, at 0%, when the run fails before its first call', async () => {
  await begin({ ...parsed, source: { ...source, finalTokens: null } });
  expect(generate).not.toHaveBeenCalled();
  expect(text()).toMatch(/Stopped before the overview finished\./);
  expect(percent()).toBe('0');
});

it('does not count the overview of an earlier run when a later run stops before its own', async () => {
  firstOutcome = () => reply(COVERING);
  await begin();
  await cancel();
  expect(text()).toMatch(/Stopped before detail started/);
  generate.mockImplementation((_source, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))));
  await act(async () => { button('Regenerate map').click(); });
  await tick(0);
  expect(percent()).toBe('0');
  await cancel();
  expect(text()).toMatch(/Stopped before the overview finished\./);
  expect(percent()).toBe('0');
});

it('a cancel in the first detail call counts topic groups, at 10%', async () => {
  firstOutcome = () => reply(COVERING);
  await begin();
  await reask();
  expect(generate.mock.calls.at(-1)[4].task).toBe('detail');
  await cancel();
  expect(text()).toMatch(/Stopped after 0 of 1 topic groups\. The overview is kept\./);
  expect(percent()).toBe('10');
});

it('says the overview did not finish, at 0%, when a refused overview is refused again', async () => {
  firstOutcome = () => { throw refusal(); };
  await begin();
  await reask();
  // What the re-ask streams is shown while it runs, and goes with it: the list and the live canvas both.
  expect(text()).toMatch(/Live nodes emerging \(1\)/);
  expect(text()).toMatch(/Streamed by second/);
  expect(host.querySelector('[data-testid="spatial-landscape"]')).not.toBeNull();
  await act(async () => answerSecond(refusal()));
  await tick(0);
  expect(text()).toMatch(/Stopped before the overview finished\./);
  expect(percent()).toBe('0');
  expect(text()).not.toMatch(/Streamed by second|Live nodes emerging/);
  expect(text()).toMatch(/Overview failed again after .*refused overview/);
  expect(host.querySelector('[data-testid="spatial-landscape"]')).toBeNull();
  expect(bundles).not.toHaveBeenCalled();
});

// A re-ask that ended for another reason was not refused: its names stay, as a first call's do.
it.each([['a provider error', () => new Error('provider down')], ['a cut-off reply', () => Object.assign(refusal(), { stopReason: 'max_tokens' })]])(
  'keeps what the re-ask of a refused overview streamed when it ends in %s', async (_why, outcome) => {
    firstOutcome = () => { throw refusal(); };
    await begin();
    await reask();
    await act(async () => answerSecond(outcome()));
    await tick(0);
    expect(text()).toMatch(/Stopped before the overview finished\./);
    expect(text()).toMatch(/Streamed by second/);
  });

it('keeps what the re-ask of a refused overview streamed when it is cancelled', async () => {
  firstOutcome = () => { throw refusal(); };
  await begin();
  await reask();
  await cancel();
  expect(text()).toMatch(/Stopped before the overview finished\./);
  expect(text()).toMatch(/Streamed by second/);
});

// A refused overview is in no map, so what it streamed leaves the page at once: the list and the live canvas both.
it('drops the names a refused overview streamed, before and during its re-ask', async () => {
  let refuse;
  firstOutcome = () => new Promise((_, reject) => { refuse = () => reject(refusal()); });
  await begin();
  expect(text()).toMatch(/Live nodes emerging \(1\)/);
  expect(text()).toMatch(/First topic 0/);
  expect(host.querySelector('[data-testid="spatial-landscape"]')).not.toBeNull();
  await act(async () => refuse());
  await tick(0);
  // The re-ask has not started: it waits out the pacing gap.
  expect(generate).toHaveBeenCalledTimes(1);
  expect(text()).not.toMatch(/First topic 0|Live nodes emerging/);
  expect(host.querySelector('[data-testid="spatial-landscape"]')).toBeNull();
  expect(text()).toMatch(/Reading the whole conversation for its overview/);
  expect(percent()).toBe('0');
  await reask();
  expect(generate).toHaveBeenCalledTimes(2);
  expect(text()).toMatch(/Live nodes emerging \(1\)/);
  expect(text()).toMatch(/Streamed by second/);
  expect(text()).not.toMatch(/First topic 0/);
});

// A reply that is never used leaves nothing in the list: the page says the first overview is kept.
it('drops the names a coverage re-ask streamed when the run is cancelled during it', async () => {
  await start();
  await reask();
  expect(text()).toMatch(/Streamed by second/);
  await cancel();
  expect(text()).toMatch(/Stopped while asking again about the turns the overview left out\. The overview is kept/);
  expect(text()).not.toMatch(/Streamed by second|Live nodes emerging/);
  expect(text()).toMatch(/First arc/);
});

it('keeps the names of the first overview when the run is cancelled before its re-ask is sent', async () => {
  await start();
  await cancel();
  expect(generate).toHaveBeenCalledTimes(1);
  expect(text()).toMatch(/Live nodes emerging \(1\)/);
  expect(text()).toMatch(/First topic 0/);
});

// As on main: only the coverage re-ask's names are dropped. Whether these should go too is open in ISSUES.md (2026-11-29).
it('leaves the names of a cancelled first overview call in the list', async () => {
  firstOutcome = null;
  await begin();
  await cancel();
  expect(text()).toMatch(/Stopped before the overview finished\./);
  expect(text()).toMatch(/First topic 0/);
});

it('drops the names a coverage re-ask streamed when the run stops there for any other reason, and says why', async () => {
  await start();
  await reask();
  expect(text()).toMatch(/Streamed by second/);
  // A reply the pipeline cannot read at all: no bundle in it.
  await act(async () => answerSecond({ backend: 'anthropic', model: 'claude-synthetic' }));
  await tick(0);
  expect(text()).toMatch(/Stopped while asking again about the turns the overview left out\. The overview is kept/);
  expect(text()).not.toMatch(/Streamed by second|Live nodes emerging|Pipeline cancelled/);
  expect(host.querySelector('[role="alert"]').textContent).not.toBe('');
  expect(text()).toMatch(/First arc/);
});

it.each([['cancelled', new DOMException('Aborted', 'AbortError')], ['failed', new Error('provider down')]])(
  'keeps the names of a detail run that was %s, and those of the overview it was built on', async (how, error) => {
    let stop;
    const overviewOnly = generate.getMockImplementation();
    generate.mockImplementation((...args) => {
      if (args[4].task !== 'detail') return overviewOnly(...args);
      args[4].onEvent({ type: 'node_discovered', semantic_type: 'idea', node_name: 'Streamed by detail' });
      return new Promise((_, reject) => { stop = () => reject(error); args[1].addEventListener('abort', stop); });
    });
    await start();
    await reask();
    await act(async () => answerSecond(COVERING));
    await reask();
    expect(text()).toMatch(/Streamed by detail/);
    if (how === 'cancelled') await cancel(); else { await act(async () => stop()); await tick(0); }
    expect(text()).toMatch(/Stopped after 0 of 1 topic groups/);
    expect(text()).toMatch(/Live nodes emerging \(2\)/);
    expect(text()).toMatch(/Streamed by second/);
    expect(text()).toMatch(/Streamed by detail/);
  });

const lateFirst = async pick => {
  let answer;
  firstOutcome = () => new Promise(resolve => { answer = () => resolve(reply(COVERING)); });
  await begin(parsed, pick);
  return async () => { await act(async () => answer()); await tick(0); };
};

it('shows no overview for a first reply of an overview-only run that arrives after the cancel', async () => {
  const answer = await lateFirst(() => choose('none'));
  await cancel();
  await answer();
  expect(text()).toMatch(/Stopped before the overview finished\./);
  expect(text()).not.toMatch(/Second arc|Overview ready|overview is kept/i);
  expect(percent()).toBe('0');
  expect(bundles).not.toHaveBeenCalled();
  expect(text()).not.toMatch(/audit-panel|publish-panel/);
});

it.each(['all', 'core'])('keeps a first overview that arrives after the cancel as the stopped run\'s partial map (detail: %s)', async detail => {
  const answer = await lateFirst(() => choose(detail));
  await cancel();
  await answer();
  expect(text()).toMatch(/Stopped before detail started\. The overview is kept\./);
  expect(text()).toMatch(/Second arc/);
  expect(text()).toMatch(/Overview ready/);
  expect(text()).toMatch(/Pipeline cancelled\. The overview and any detailed topics are preserved/);
  expect(percent()).toBe('10');
  expect(bundles).toHaveBeenCalledTimes(1);
  expect(text()).toMatch(/First topic 0/); // the names that reply streamed are its own
  // The run is over: nothing more is sent, also once the pacing gap has passed.
  expect(button('Cancel')).toBeUndefined();
  await reask();
  expect(generate).toHaveBeenCalledTimes(1);
  expect(epistemic).not.toHaveBeenCalled();
});

// Leaving the page cancels the run too. Another transcript may be open by then, and this map is not its map.
it('gives the page no map for an overview that arrives after the panel is gone', async () => {
  const answer = await lateFirst(() => choose('all'));
  act(() => root.render(null));
  await answer();
  expect(bundles).not.toHaveBeenCalled();
});

// A whole run: the first overview covers every turn, and its one detail call is answered by the returned function.
const detailText = (src, topics) => JSON.stringify({ hierarchy_format: 'detail-ranges-v1', edges: [], boundary_notes: [], nodes: [
  ...topics.map(t => ({ id: `${t.id}-idea`, semantic_level: 2, semantic_type: 'idea', node_name: t.node_name, summary: '', source_range: null,
    parent_id: { semantic_level: 3, id: t.id }, secondary_parent_ids: [] })),
  ...src.finalTokens.map((_, i) => ({ id: `c${i}`, semantic_level: 1, semantic_type: 'chunk', node_name: `Chunk ${i}`, summary: '', source_range: { from: u(i + 1), to: u(i + 1) },
    parent_id: { semantic_level: 2, id: `${topics[Math.min(i, topics.length - 1)].id}-idea` }, secondary_parent_ids: [] }))] });
async function wholeRun() {
  let answer;
  const overviewCall = generate.getMockImplementation();
  generate.mockImplementation((src, signal, r, guidance, context) => (context.task !== 'detail' ? overviewCall(src, signal, r, guidance, context)
    : new Promise(resolve => { answer = () => resolve({ ...recordingThreadsFromGeneratedText(src, detailText(src, context.topics), context), backend: 'anthropic', model: 'claude-synthetic' }); })));
  firstOutcome = () => reply(COVERING);
  await begin();
  await reask();
  bundles.mockClear();
  return async () => { await act(async () => answer()); await tick(0); };
}
const detailed = bundle => bundle.graph_data.some(n => n.semantic_level === 1);

it('gives the page the finished map: with the last detail, when done, and as the result', async () => {
  const answer = await wholeRun();
  await answer();
  expect(bundles.mock.calls.map(([bundle]) => detailed(bundle))).toEqual([true, true, true]);
  expect(epistemic).toHaveBeenCalledTimes(1);
});

// The panel can go between any two of those three. Nothing may reach the page after that, the result included.
it.each([1, 2])('gives the page nothing more when the panel goes as map %i of 3 arrives', async when => {
  const answer = await wholeRun();
  bundles.mockImplementation(() => { if (bundles.mock.calls.length === when) root.unmount(); });
  await answer();
  expect(bundles).toHaveBeenCalledTimes(when);
  expect(epistemic).not.toHaveBeenCalled();
});

it('gives the page no finished map when the last detail is answered after the panel is gone', async () => {
  const answer = await wholeRun();
  act(() => root.render(null));
  await answer();
  expect(bundles).not.toHaveBeenCalled();
});

// Only a replacement starts the canvas afresh. The first overview takes over the canvas that streamed names opened.
it('keeps the view chosen on the canvas while names stream when the first overview arrives', async () => {
  let answer;
  firstOutcome = () => new Promise(resolve => { answer = () => resolve(reply(COVERING)); });
  await begin();
  expect(text()).toMatch(/First topic 0/);
  act(() => button('Graph view').click());
  expect(text()).toMatch(/graph-view/);
  await act(async () => answer());
  await tick(0);
  expect(bundles).toHaveBeenCalled();
  expect(text()).toMatch(/graph-view/);
  expect(host.querySelector('[data-testid="spatial-landscape"]')).toBeNull();
});

// The consent sentence, in full: what a run may send, before it can be started.
const SENTENCE = 'I have permission to send these 3 transcript turns to Anthropic: the whole transcript for the overview, and again if the first reply is rejected or leaves turns out';
const FALLBACK = ' If a provider refuses a request, the same content may go to another model or to the next provider listed.';
const DETAIL_SENTENCE = `${SENTENCE}, then the turns of each topic group for detail, then the whole transcript once more with the finished map for the cruxes, claims and assumptions lenses.${FALLBACK}`;
const consentText = () => host.querySelector('input[type="checkbox"]').closest('label').textContent.trim().replace(/\s+/g, ' ');
const choose = value => act(async () => {
  const select = host.querySelector('select');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
});

it.each([['all', DETAIL_SENTENCE], ['core', DETAIL_SENTENCE], ['none', `${SENTENCE}.${FALLBACK}`]])(
  'says before a run that the transcript may be sent again and to whom, and waits for consent (detail: %s)', async (detail, sentence) => {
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
