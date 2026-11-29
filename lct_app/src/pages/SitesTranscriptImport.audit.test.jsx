// Test intent: the import page and the real audit panel together (no mocked panel between them).
// - A decision made while an audit runs is kept when the audit's findings arrive; only new findings are added.
// - Two decisions made before a render are both kept.
// - An audit that answers after it was cancelled changes nothing.
// - An audit that answers just as the panel leaves the page changes nothing either.
// All content is synthetic.
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const pipeline = vi.fn(), runAudit = vi.fn();
const runtime = { preferences: { guidance: '' } };
const routes = [{ backend: 'anthropic', model: 'claude-synthetic' }, { backend: 'gemini', model: 'gemini-synthetic' }];
vi.mock('../contexts/SitesRuntimeContext', () => ({ useSitesRuntime: () => runtime }));
vi.mock('../services/cloud/openRouterClient.js', async importOriginal => ({ ...(await importOriginal()),
  configuredMapRoutes: () => routes,
  getOrderedMapStatus: async () => ({ enabled: true, available: true }),
  MAP_PROVIDERS: { anthropic: { name: 'Claude', recipient: 'Anthropic' }, gemini: { name: 'Gemini', recipient: 'Google' } },
}));
vi.mock('../services/cloud/glanceDetailPipeline.js', async importOriginal => ({ ...(await importOriginal()), runGlanceDetailPipeline: (...args) => pipeline(...args) }));
vi.mock('../services/cloud/epistemicPipeline.js', () => ({ runEpistemicAnalysis: () => new Promise(() => {}) }));
vi.mock('../services/cloud/mapAudit.js', async importOriginal => ({ ...(await importOriginal()), runMapAudit: (...args) => runAudit(...args) }));
vi.mock('../components/recording/RecordingConversationMap.jsx', () => ({ default: () => null }));
vi.mock('../components/recording/LiveConversationGraph.jsx', () => ({ default: () => null }));
vi.mock('../components/publish/PublishLinkPanel.jsx', () => ({ default: () => null }));
vi.mock('../services/cloud/pdfTranscriptReader.js', () => ({ readTranscriptFile: vi.fn() }));
const { MultiWindowPipelinePanel } = await import('./SitesTranscriptImport.jsx');

const parsed = { title: 'Garden plan', source: { recordingId: 'synthetic' }, turns: [{ text: 'One.' }],
  wordCount: 1, speakers: ['Speaker'], invitedEmails: [], mediaRefs: [], durationMs: 2000 };
const pending = id => ({ id, source: 'audit', kind: 'missed', note: `Finding ${id}.`, utterance_ids: ['utterance-0001'], decision: 'pending' });
const map = { id: 'map-1', built_by: [{ backend: 'anthropic', model: 'claude-synthetic' }], audit_signals: [pending('s1'), pending('s2')],
  utterances: [{ id: 'utterance-0001', timestamp_start: 0, timestamp_end: 2 }],
  graph_data: [{ id: 'topic', semantic_level: 3, semantic_type: 'topic', salience: 'core', node_name: 'Garden', source_ref: { utterance_ids: ['utterance-0001'] } }] };
let host, root, ready, answer, started;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const buttons = text => [...host.querySelectorAll('button')].filter(b => b.textContent.trim() === text);
const decisions = () => ready.mock.calls.at(-1)[0].audit_signals.map(s => [s.id, s.decision]);

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  ready = vi.fn();
  pipeline.mockReset().mockResolvedValue({ bundle: map });
  runAudit.mockReset().mockImplementation(args => { started = args; return new Promise(resolve => { answer = resolve; }); });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<MemoryRouter><MultiWindowPipelinePanel parsed={parsed} onBundleReady={ready} /></MemoryRouter>));
  await flush();
  act(() => host.querySelector('label input[type="checkbox"]').click());
  await act(async () => buttons('Build map')[0].click());
  await flush();
  act(() => [...host.querySelectorAll('section[aria-label="Map audit"] input[type="checkbox"]')][0].click());
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const startAudit = async () => { await act(async () => buttons('Run audit')[0].click()); expect(runAudit).toHaveBeenCalledTimes(1); };
// runMapAudit returns the map it started from plus its new findings.
const finish = () => act(async () => { answer({ ...started.bundle, audit_signals: [...started.bundle.audit_signals, pending('s3')] }); });

it('keeps decisions made while an audit runs, and adds only its new findings', async () => {
  await startAudit();
  act(() => buttons('Accept')[0].click());
  act(() => buttons('Dismiss')[0].click());
  await finish();
  expect(decisions()).toEqual([['s1', 'accepted'], ['s2', 'dismissed'], ['s3', 'pending']]);
});

it('keeps an undone decision undone when the audit lands', async () => {
  act(() => buttons('Accept')[0].click());
  await startAudit();
  act(() => buttons('undo')[0].click());
  await finish();
  expect(decisions()).toEqual([['s1', 'pending'], ['s2', 'pending'], ['s3', 'pending']]);
});

// Each second click is handled with the buttons from before the first one, so it must use the latest map.
it.each([
  ['Accept', () => [buttons('Accept')[0], buttons('Accept')[1]], ['accepted', 'accepted']],
  ['Dismiss', () => [buttons('Accept')[0], buttons('Dismiss')[1]], ['accepted', 'dismissed']],
])('keeps both decisions made before a render when the second is %s', (_name, pick, expected) => {
  const [first, second] = pick();
  act(() => { first.click(); second.click(); });
  expect(decisions().map(([, decision]) => decision)).toEqual(expected);
});

it('keeps a decision made just before an undo, with no render between them', () => {
  act(() => buttons('Accept')[0].click());
  const undo = buttons('undo')[0], accept = buttons('Accept')[0];
  act(() => { accept.click(); undo.click(); });
  expect(decisions()).toEqual([['s1', 'pending'], ['s2', 'accepted']]);
});

it('changes nothing when a cancelled audit answers anyway', async () => {
  await startAudit();
  act(() => buttons('Cancel').at(-1).click());
  const before = ready.mock.calls.length;
  await finish();
  expect(ready.mock.calls).toHaveLength(before);
  expect(host.textContent).toContain('Audit cancelled. The map is unchanged.');
});

// A page that is slow to appear: React then yields between committing it and running passive cleanups.
const SlowPage = () => {
  useLayoutEffect(() => { const start = performance.now(); while (performance.now() - start < 40); }, []);
  return <p>Another page</p>;
};

it('changes nothing when an audit answers between the panel leaving the page and its cleanup effects', async () => {
  await startAudit();
  const before = ready.mock.calls.length;
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  const removed = new Promise(resolve => {
    const observer = new MutationObserver(() => {
      if (host.querySelector('section[aria-label="Map audit"]')) return;
      observer.disconnect(); answer({ ...started.bundle, audit_signals: [pending('s3')] }); resolve();
    });
    observer.observe(host, { childList: true, subtree: true });
  });
  // jsdom leaves window.event set to the last click, and React runs a click's cleanups at once.
  vi.stubGlobal('event', undefined);
  root.render(<SlowPage />);
  await removed;
  await new Promise(resolve => setTimeout(resolve, 20));
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  expect(ready.mock.calls).toHaveLength(before);
});
