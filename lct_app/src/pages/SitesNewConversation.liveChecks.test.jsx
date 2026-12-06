// Test intent (synthetic data only):
// - A check turned on while a live-checks run is in flight still runs once that run settles, whether its
//   analysis succeeds or fails, and a failed paid analysis is not retried on its own.
// - A failed analysis stays visible while a facts-only run verifies the claims already on the map.
// - Each case runs with and without act(): without it, React may render the run's own map update before
//   the run is cleared, so the page must decide again when the run settles rather than rely on that order.
// The analysis and claim checks are mocked here, so these cases live apart from SitesNewConversation.test.jsx.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ sessions: [], restored: null, epistemic: [], verify: [], saved: [] }));
// The same peripheral stand-ins as SitesNewConversation.test.jsx.
vi.mock('../components/recording/ConversationServiceStatus.jsx', () => ({ default: () => <div aria-label="Service status" /> }));
vi.mock('../services/cloud/localConversationStore.js', () => ({ readLocalConversation: async () => fixture.restored, saveLocalConversation: async record => { fixture.saved.push(record); } }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: ({ graphData }) => <div aria-label="Rendered graph">{graphData.map(n => <span key={n.id}>{n.node_name}</span>)}</div> }));
vi.mock('../services/cloud/recordingSession.js', () => ({ RecordingSession: class {
  constructor(callbacks) { this.callbacks = callbacks; fixture.sessions.push(this); }
  async start() {}
  async stop() {}
  cancel() {}
} }));
// The paid calls: the test settles each analysis itself and records each claim sent for checking.
vi.mock('../services/cloud/epistemicPipeline.js', () => ({
  runEpistemicAnalysis: args => new Promise((resolve, reject) => { fixture.epistemic.push({ args, resolve, reject }); }),
}));
vi.mock('../services/cloud/openRouterClient.js', async importOriginal => ({
  ...(await importOriginal()),
  verifyFactualClaim: async text => { fixture.verify.push(text); return { factCheck: { status: 'supported', summary: 'synthetic' }, backend: 'openrouter', model: 'fixture/model' }; },
}));
// How far apart live checks start is tested in liveChecksAdmission.test.js; these tests do not wait for it.
vi.mock('../services/cloud/liveChecksAdmission.js', async importOriginal => ({ ...(await importOriginal()), liveChecksIntervalMs: () => 0 }));
import SitesNewConversation from './SitesNewConversation.jsx';
import { createRecordingThreads } from '../services/cloud/recordingThreads.js';
import { SitesRuntimeContext } from '../contexts/SitesRuntimeContext';

const restoredId = 'synthetic-restored';
const transcript = {
  finalText: 'Hello there. Again.', partialText: '', partialTokens: [],
  finalTokens: [
    { text: 'Hello there.', speaker: 'S1', startMs: 1250, endMs: 2250 },
    { text: ' Again.', speaker: 'S2', startMs: 2500, endMs: 3000 },
  ],
};
// A personal key and a map route make the live checks available.
const runtime = { credentialsReady: true, keys: { openrouter: 'synthetic-key' }, preferences: { speech: ['soniox'], map: ['openrouter'], models: {},
  mapChain: [{ backend: 'openrouter', model: 'fixture/model' }], guidance: '', m5TailnetUrl: '' } };
const claims = n => Array.from({ length: n }, (_, i) => ({ statement: `Synthetic claim ${i + 1}.` }));
const dialogMethods = Object.fromEntries(['showModal', 'close'].map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]));
let root, container;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; fixture.sessions = []; fixture.epistemic = []; fixture.verify = []; fixture.saved = [];
  localStorage.clear();
  // A conversation saved on this device: its transcript is no longer growing, and its map has 2 unverified claims.
  const bundle = createRecordingThreads({ recordingId: restoredId, startedAt: 1, finalTokens: transcript.finalTokens, complete: true, graph: { metadata: { conversation_title: 'Synthetic' }, nodes: [
    { id: 'synthetic-moment', semantic_level: 1, semantic_type: 'chunk', node_name: 'Synthetic moment', source_ref: { utterance_ids: ['utterance-0001'] }, source_excerpt: 'Hello there.' },
  ], edges: [] } }).bundle;
  bundle.epistemic = { factual_claims: claims(2), cruxes: [], normative_assumptions: [], analyzed_at: '2026-01-01T00:00:00.000Z' };
  fixture.restored = { id: restoredId, version: 1, recording: { id: restoredId, startedAt: 1, transcribe: true, retention: 'local' }, transcript, map: bundle, audio: null, stage: 'stopped', updatedAt: 1, segments: [] };
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: vi.fn(function () { this.open = true; }) });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: vi.fn(function () { this.open = false; }) });
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:synthetic-audio'; static revokeObjectURL = () => {}; });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } }); vi.stubGlobal('MediaRecorder', class {});
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ enabled: false, configured: false }), { status: 200 })));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  if (root) await act(async () => root.unmount()); container?.remove();
  for (const [name, descriptor] of Object.entries(dialogMethods)) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
    else delete HTMLDialogElement.prototype[name];
  }
  vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers();
});

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const pill = name => [...container.querySelectorAll('[aria-label="Live parallel checks"] button')].find(element => (element.getAttribute('aria-label') || element.textContent).startsWith(name));
function page(useAct) {
  const settle = ms => (useAct ? act(async () => wait(ms)) : wait(ms));
  return {
    settle,
    click: async name => { if (useAct) await act(async () => pill(name).click()); else { pill(name).click(); await wait(20); } },
    mount: async () => {
      globalThis.IS_REACT_ACT_ENVIRONMENT = useAct;
      const tree = <MemoryRouter initialEntries={[`/new?local=${restoredId}`]}><SitesRuntimeContext.Provider value={runtime}><SitesNewConversation /></SitesRuntimeContext.Provider></MemoryRouter>;
      if (useAct) await act(async () => root.render(tree)); else root.render(tree);
      await settle(50);
      // The tags are collapsed until asked for.
      expect(pill('Contradictions')).toBeUndefined();
      if (useAct) await act(async () => pill('Checks').click()); else { pill('Checks').click(); await wait(20); }
    },
    settleAfter: async fn => { if (useAct) await act(async () => fn()); else fn(); await settle(100); },
  };
}

describe.each([['act', true], ['no-act', false]])('Sites live checks on a saved conversation (%s)', (_label, useAct) => {
  it('verifies the claims on the map when fact checks were turned on during a failing fallacy-only analysis', async () => {
    const view = page(useAct);
    await view.mount();
    await view.click('Contradictions');
    await view.click('Fact-check');
    expect(fixture.epistemic).toHaveLength(1);
    await view.settleAfter(() => fixture.epistemic[0].reject(new Error('synthetic provider refused')));
    await view.settle(300);
    expect(fixture.verify).toEqual(['Synthetic claim 1.', 'Synthetic claim 2.']);
    expect(fixture.epistemic).toHaveLength(1); // the failed paid analysis is not retried on its own
    expect(pill('Fact-check').textContent).toBe('Fact-check· 2');
    expect(container.textContent).toContain('synthetic provider refused');
  });

  it('verifies the new claims when fact checks were turned on during a fallacy-only analysis that succeeds', async () => {
    const view = page(useAct);
    await view.mount();
    await view.click('Contradictions');
    await view.click('Fact-check');
    const { args, resolve } = fixture.epistemic[0];
    await view.settleAfter(() => resolve({ bundle: { ...args.bundle, epistemic: { factual_claims: claims(3), cruxes: [], normative_assumptions: [], analyzed_at: '2026-01-02T00:00:00.000Z' } } }));
    await view.settle(300);
    expect(fixture.verify).toEqual(['Synthetic claim 1.', 'Synthetic claim 2.', 'Synthetic claim 3.']);
    expect(fixture.epistemic).toHaveLength(1);
  });

  it('pins with Alt+P while the tags are collapsed, and removing the pin takes its mark off the transcript', async () => {
    const view = page(useAct);
    await view.mount();
    await view.click('Hide checks'); // collapsed again
    await view.settleAfter(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', altKey: true })));
    expect(container.textContent).toContain('Pinned · Still open');
    await view.click('Checks; 1 pin');
    await view.click('Pins (1 open)');
    await view.click('Remove pin');
    expect(container.textContent).not.toContain('Pinned ·');
    expect(pill('Pins')).toBeUndefined();
  });

  const pinned = async (view, change) => {
    change();
    await view.mount();
    await view.settleAfter(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', altKey: true })));
    await view.click('Pins (1 open)');
    return container.querySelector('[aria-label="Pinned thoughts"] li p').textContent;
  };
  it.each([
    ['the readable form of the id', () => {}, 'Speaker S2:'],
    ['the name given to them', () => { fixture.restored.speakerNames = { S2: 'Mirela' }; }, 'Mirela:'],
    ['the label the provider gave', () => { fixture.restored.transcript = { ...transcript, finalTokens: transcript.finalTokens.map(t => (t.speaker === 'S2' ? { ...t, displaySpeaker: 'Voice two' } : t)) }; }, 'Voice two:'],
  ])('shows the speaker of a pin by %s', async (_how, change, shown) => {
    expect(await pinned(page(useAct), change)).toBe(`${shown}“Again.”`);
  });

  it('shows a name given after the pin was made, in the list of pins too', async () => {
    const view = page(useAct);
    await pinned(view, () => {});
    const label = [...container.querySelectorAll('[aria-label="Live transcript"] button')].find(b => b.textContent === 'Speaker S2');
    await view.settleAfter(() => label.click());
    const field = container.querySelector('[aria-label="Live transcript"] input');
    await view.settleAfter(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Mirela');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await view.settleAfter(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(container.querySelector('[aria-label="Pinned thoughts"] li p').textContent).toBe('Mirela:“Again.”');
  });

  it('keeps the checks button when the transcript is minimized, and opens downward when it fills the screen', async () => {
    const view = page(useAct);
    await view.mount();
    const box = () => container.querySelector('[aria-label="Live parallel checks"] > div').className;
    const press = label => view.settleAfter(() => container.querySelector(`[aria-label="${label}"]`).click());
    expect(box()).toMatch(/bottom-full/);
    await press('Full screen transcript');
    expect(box()).toMatch(/top-full/);
    await press('Collapse transcript');
    expect(pill('Hide checks and pins')).toBeDefined();
    expect(box()).toMatch(/bottom-full/);
  });

  // The map of a recording in progress is marked complete once the recording is: what Stop does.
  it('keeps the findings on the page and on the device when the map is completed', async () => {
    const view = page(useAct);
    fixture.restored.audio = { complete: true, segments: [] };
    fixture.restored.map = { ...fixture.restored.map, transcription_complete: false, epistemic: { ...fixture.restored.map.epistemic, factual_claims: [{ ...claims(1)[0], external_verification: { status: 'supported' } }] }, audit_signals: [{ id: 'synthetic-signal' }] };
    await view.mount();
    await view.settle(300);
    const { map } = fixture.saved.at(-1);
    expect(map.transcription_complete).toBe(true);
    expect(map.epistemic.factual_claims[0].external_verification.status).toBe('supported');
    expect(map.audit_signals).toEqual([{ id: 'synthetic-signal' }]);
    expect(pill('Fact-check').textContent).toBe('Fact-check· 1');
    // The download is made from the same map.
    expect(JSON.parse(container.querySelector('#recording-map-json').value).epistemic).toEqual(map.epistemic);
    expect(fixture.epistemic).toHaveLength(0); // and nothing was paid for again
  });

  it('analyses a regenerated map again, and gives its claims the checks already paid for', async () => {
    const regenerated = createRecordingThreads({ recordingId: restoredId, startedAt: 1, finalTokens: transcript.finalTokens, complete: false, graph: { metadata: { conversation_title: 'Synthetic' }, nodes: [
      { id: 'synthetic-moment', semantic_level: 1, semantic_type: 'chunk', node_name: 'Another moment', source_ref: { utterance_ids: ['utterance-0001'] }, source_excerpt: 'Hello there.' }], edges: [] } }).bundle;
    const json = value => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
    vi.stubGlobal('fetch', vi.fn(async path => (path === '/api/cloud/map/status' ? json({ available: true, personal: true, audience: 'public', providers: {} })
      : path === '/api/cloud/map/generate' ? json({ request_id: '00000000-0000-4000-8000-000000000001', backend: 'openrouter', model: 'fixture/model', artifact: regenerated })
        : json({ enabled: false, configured: false }))));
    const view = page(useAct), analysis = { cruxes: [], normative_assumptions: [], analyzed_at: '2026-01-02T00:00:00.000Z' };
    await view.mount();
    await view.click('Contradictions');
    await view.click('Fact-check');
    const answer = n => view.settleAfter(() => fixture.epistemic[n].resolve({ bundle: { ...fixture.epistemic[n].args.bundle, epistemic: { ...analysis, factual_claims: claims(2) } } }));
    await answer(0);
    await view.settle(200);
    expect(fixture.verify).toHaveLength(2);
    // A finished recording asks for each map (tests/intent/map-words-permission.md): without the tick nothing is sent.
    const generate = [...container.querySelectorAll('button')].find(b => b.textContent === 'Generate another map');
    expect(generate.disabled).toBe(true);
    await view.settleAfter(() => [...container.querySelectorAll('label')].find(l => l.textContent.includes('I have permission')).querySelector('input').click());
    await view.settleAfter(() => generate.click());
    await view.settle(200);
    expect(fixture.epistemic).toHaveLength(2);
    expect(fixture.epistemic[1].args.bundle.graph_data[0].node_name).toBe('Another moment');
    await answer(1);
    await view.settle(200);
    expect(fixture.verify).toHaveLength(2); // not paid for twice
    expect(pill('Fact-check').textContent).toBe('Fact-check· 2');
    expect(fixture.epistemic).toHaveLength(2); // and it settles
  });

  it('does not retry or fact-check after a failing fallacy-only analysis while only fallacy checks are on', async () => {
    const view = page(useAct);
    await view.mount();
    await view.click('Contradictions');
    await view.settleAfter(() => fixture.epistemic[0].reject(new Error('synthetic provider refused')));
    await view.settle(300);
    expect(fixture.epistemic).toHaveLength(1);
    expect(fixture.verify).toHaveLength(0);
    expect(container.textContent).toContain('synthetic provider refused');
    await view.click('Assumptions'); // still a fallacy check: what is wanted has not changed
    await view.settle(100);
    expect(fixture.epistemic).toHaveLength(1);
    // A change of checks after the failure retries it (how a user retries once recording has stopped).
    await view.click('Fact-check');
    await view.settle(100);
    expect(fixture.epistemic).toHaveLength(2);
    // Only a facts-only run keeps the old failure on screen; a fresh attempt at the analysis clears it.
    expect(container.textContent).not.toContain('synthetic provider refused');
  });
});
