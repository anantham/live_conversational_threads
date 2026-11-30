// Test intent (2026-11-29, #283 final review; synthetic data only). The real runner, with only the paid calls mocked:
// - A live-checks run that breaks on an unexpected error is not started again on settle; its error shows, the spinner stops.
// - Changing the checks, or turning one off and on again, tries the claims the broken run never reached, and only those.
// - Neither a crash message nor a refused analysis's message outlives the checks it was about.
// SitesNewConversation.liveChecks.test.jsx covers ordinary results and failures.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ restored: null, analyses: 0, analyse: null, checked: [], check: null }));
vi.mock('../components/recording/ConversationServiceStatus.jsx', () => ({ default: () => null }));
vi.mock('../services/cloud/localConversationStore.js', () => ({ readLocalConversation: async () => fixture.restored, saveLocalConversation: async () => {} }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => <div /> }));
vi.mock('../services/cloud/epistemicPipeline.js', () => ({ runEpistemicAnalysis: async args => { fixture.analyses += 1; return fixture.analyse(args); } }));
vi.mock('../services/cloud/openRouterClient.js', async importOriginal => ({
  ...(await importOriginal()),
  verifyFactualClaim: async text => { fixture.checked.push(text); return fixture.check(text); },
}));
// How far apart live checks start is tested in liveChecksAdmission.test.js; these tests do not wait for it.
vi.mock('../services/cloud/liveChecksAdmission.js', async importOriginal => ({ ...(await importOriginal()), liveChecksIntervalMs: () => 0 }));
import SitesNewConversation from './SitesNewConversation.jsx';
import { createRecordingThreads } from '../services/cloud/recordingThreads.js';
import { SitesRuntimeContext } from '../contexts/SitesRuntimeContext';

const id = 'synthetic-live-checks-crash';
const transcript = { finalText: 'Hello there.', partialText: '', finalTokens: [{ text: 'Hello there.', speaker: 'S1', startMs: 1250, endMs: 2250 }], partialTokens: [] };
const runtime = { credentialsReady: true, keys: { openrouter: 'synthetic-key' }, preferences: { speech: ['soniox'], map: ['openrouter'], models: {},
  mapChain: [{ backend: 'openrouter', model: 'synthetic/model' }], guidance: '', m5TailnetUrl: '' } };
const claim = n => `Synthetic claim ${n}.`;
// An error whose message cannot be read breaks out of the runner's own handling, so the backstop takes over.
const breaks = () => { throw Object.defineProperty(new Error(), 'message', { get() { throw new Error('synthetic crash'); } }); };
const supported = () => ({ factCheck: { status: 'supported', summary: 'synthetic' }, backend: 'openrouter', model: 'synthetic/model' });

let root, container;
beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  Object.assign(fixture, { analyses: 0, checked: [], check: supported, analyse: async ({ bundle }) => ({ bundle }) });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { bundle } = createRecordingThreads({ recordingId: id, startedAt: 1, finalTokens: transcript.finalTokens, complete: true,
    graph: { metadata: { conversation_title: 'Synthetic' }, nodes: [{ id: 'm', semantic_level: 1, semantic_type: 'chunk', node_name: 'Moment',
      source_ref: { utterance_ids: ['utterance-0001'] }, source_excerpt: 'Hello there.' }], edges: [] } });
  // Two checks run at once, so six claims leave four that a run broken by both never reaches.
  fixture.restored = { id, version: 1, recording: { id, startedAt: 1, transcribe: true, retention: 'local' }, transcript, audio: null, stage: 'stopped', updatedAt: 1, segments: [],
    map: { ...bundle, epistemic: { cruxes: [], normative_assumptions: [], factual_claims: [1, 2, 3, 4, 5, 6].map(n => ({ statement: claim(n) })) } } };
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:synthetic'; static revokeObjectURL = () => {}; });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } }); vi.stubGlobal('MediaRecorder', class {});
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ enabled: false, configured: false }), { status: 200 })));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  await act(async () => root.render(<MemoryRouter initialEntries={[`/new?local=${id}`]}><SitesRuntimeContext.Provider value={runtime}><SitesNewConversation /></SitesRuntimeContext.Provider></MemoryRouter>));
  // The tags are collapsed until asked for.
  await act(async () => bar().querySelector('button[aria-expanded]').click());
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const bar = () => container.querySelector('[aria-label="Live parallel checks"]');
async function toggle(name) {
  await act(async () => [...bar().querySelectorAll('button[aria-pressed]')].find(element => element.textContent.startsWith(name)).click());
  await act(async () => new Promise(resolve => setTimeout(resolve, 50)));
}
const pulsing = () => bar().querySelectorAll('[class*="animate-pulse"]').length;

it('does not start a broken run again, and says what stopped it', async () => {
  fixture.check = breaks;
  await toggle('Fact-check');
  expect(fixture.checked).toEqual([claim(1), claim(2)]);
  expect(bar().textContent).toContain('synthetic crash');
  expect(pulsing()).toBe(0);
});

it('checks only what the broken run never reached when the user turns the check off and on', async () => {
  fixture.check = breaks;
  await toggle('Fact-check');
  fixture.check = supported;
  await toggle('Fact-check');
  expect(bar().textContent).not.toContain('synthetic crash');
  await toggle('Fact-check');
  expect(fixture.checked).toEqual([1, 2, 3, 4, 5, 6].map(claim));
});

it('tries again after off and on even while another check stays on', async () => {
  await toggle('Contradictions');
  expect(fixture.analyses).toBe(1);
  fixture.check = breaks;
  await toggle('Fact-check');
  expect(bar().textContent).toContain('synthetic crash');
  fixture.check = supported;
  await toggle('Fact-check'); // nothing left to run: the old message must go by itself
  expect(bar().textContent).not.toContain('synthetic crash');
  await toggle('Fact-check');
  expect(fixture.checked).toEqual([1, 2, 3, 4, 5, 6].map(claim));
  expect(fixture.analyses).toBe(1); // the finished analysis is not paid for again
});

it('drops a refused analysis and its message when that check is turned off', async () => {
  fixture.analyse = async () => { throw new Error('synthetic refusal'); };
  await toggle('Contradictions');
  expect(bar().textContent).toContain('synthetic refusal');
  await toggle('Contradictions');
  expect(bar().textContent).not.toContain('synthetic refusal');
  await toggle('Fact-check');
  expect(fixture.checked).toHaveLength(6);
  expect(bar().textContent).not.toContain('synthetic refusal');
});

it('does not show a refused analysis beside fact checks once only fact checks are wanted', async () => {
  fixture.analyse = async () => { throw new Error('synthetic refusal'); };
  fixture.check = breaks;
  await toggle('Contradictions');
  await toggle('Fact-check');
  expect(fixture.checked).toEqual([claim(1), claim(2)]);
  fixture.check = supported;
  await toggle('Contradictions');
  expect(fixture.checked).toEqual([1, 2, 3, 4, 5, 6].map(claim));
  expect(bar().textContent).not.toContain('synthetic');
});

// A run stopped by the user gives its claims back only when its last call ends, after the page has already decided.
function holdChecks() {
  const held = [];
  fixture.check = () => new Promise(resolve => held.push(() => resolve(supported())));
  return async () => { fixture.check = supported; await act(async () => { held.splice(0).forEach(release => release()); await new Promise(resolve => setTimeout(resolve, 50)); }); };
}

it.each([['another check is turned off', ['Contradictions']], ['fact checks are turned off and on', ['Fact-check', 'Fact-check']]])(
  'still checks every claim when %s while checks are in flight', async (_label, toggles) => {
    fixture.analyse = async () => { throw new Error('synthetic refusal'); };
    await toggle('Contradictions');
    fixture.analyse = async ({ bundle }) => ({ bundle });
    const release = holdChecks();
    await toggle('Fact-check'); // one run: the analysis again, then the claims
    expect(fixture.checked).toEqual([claim(1), claim(2)]);
    for (const name of toggles) await toggle(name);
    await release();
    expect([...new Set(fixture.checked)]).toEqual([1, 2, 3, 4, 5, 6].map(claim));
    expect(fixture.analyses).toBe(2);
    expect(pulsing()).toBe(0);
  });

it('starts nothing when every check is off by the time a stopped run ends', async () => {
  const release = holdChecks();
  await toggle('Fact-check');
  await toggle('Fact-check');
  await release();
  expect(fixture.checked).toEqual([claim(1), claim(2)]);
});

it('drops a refused analysis carried onto a fact-check run when that check is turned off during it', async () => {
  let refuse;
  fixture.analyse = () => new Promise((_, reject) => { refuse = () => reject(new Error('synthetic refusal')); });
  const release = holdChecks();
  await toggle('Contradictions');
  await toggle('Fact-check'); // waits for the analysis, so the claims get a run of their own that carries its refusal
  await act(async () => { refuse(); await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(fixture.checked).toEqual([claim(1), claim(2)]);
  expect(bar().textContent).toContain('synthetic refusal');
  await toggle('Contradictions');
  expect(bar().textContent).not.toContain('synthetic refusal');
  await release();
  expect(bar().textContent).not.toContain('synthetic refusal');
  expect([...new Set(fixture.checked)]).toEqual([1, 2, 3, 4, 5, 6].map(claim));
});
