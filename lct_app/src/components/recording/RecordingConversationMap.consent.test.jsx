// Test intent (review fixes, 2026-11-27):
// - Changed 2026-12-01 (tests/intent/map-words-permission.md): with personal keys on every route nothing is sent before a
//   yes to the recipients. After one, live updates start by themselves, once. The box can be unticked, which stops everything.
// - A chain that includes a site-key route is not "personal": it needs the tick box, as a site key always has.
// - A failed automatic update switches automatic updates off, and they stay off.
// - A map opened from this device counts as covering its own transcript.
// Synthetic words and keys only; the provider is a fetch stub.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RecordingConversationMap from './RecordingConversationMap.jsx';
import { readMapConsent, rememberMapConsent } from '../../services/cloud/mapConsent.js';
import { SitesRuntimeContext } from '../../contexts/SitesRuntimeContext';
import { createRecordingThreads } from '../../services/cloud/recordingThreads.js';

const words = ' We discuss a synthetic community garden, then a reading group, then the decisions needed to make both work. More source words accumulate while recording continues.';
const source = (extra = '') => ({ recordingId: '00000000-0000-4000-8000-0000000000aa', startedAt: 1, complete: false, finalTokens: [
  { text: 'Hello there.', speaker: 'S1', startMs: 0, endMs: 900 },
  { text: words + extra, speaker: 'S2', startMs: 1000, endMs: 9000 },
] });
const mapped = input => createRecordingThreads({ ...input, graph: { metadata: { conversation_title: 'Synthetic map' }, nodes: [
  { id: 'synthetic-moment', semantic_level: 1, semantic_type: 'chunk', node_name: 'Synthetic moment',
    source_ref: { utterance_ids: ['utterance-0001'] }, source_excerpt: 'Hello there.' }], edges: [] } }).bundle;
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const personal = { credentialsReady: true, keys: { anthropic: 'synthetic-anthropic-key' },
  preferences: { map: ['anthropic'], models: {}, guidance: '', mapChain: [{ backend: 'anthropic', model: 'claude-test' }] } };
const mixed = { ...personal, preferences: { ...personal.preferences, mapChain: [{ backend: 'anthropic', model: 'claude-test' }, { backend: 'openrouter', model: '' }] } };

let root, container, generate, schedule;
const generateCalls = () => fetch.mock.calls.filter(([path]) => path === '/api/cloud/map/generate');
const box = label => [...container.querySelectorAll('label')].find(el => el.textContent.includes(label)).querySelector('input');
const permission = () => box('I have permission');
const automatic = () => box('Update map while I speak');
const tick = ms => act(async () => vi.advanceTimersByTimeAsync(ms));
// Fake timers from the start: automatic updates begin at mount, and their clock must be the one the test drives.
async function mount(runtime, props = {}) {
  await act(async () => root.render(<SitesRuntimeContext.Provider value={runtime}><MemoryRouter>
    <RecordingConversationMap source={source()} saving={false} liveActive onPrivateSave={() => {}} onGeneratingChange={() => {}}
      onScheduleChange={value => { schedule = value; }} {...props} />
  </MemoryRouter></SitesRuntimeContext.Provider>));
  await tick(50);
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); schedule = undefined;
  vi.useFakeTimers();
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:synthetic-map'; static revokeObjectURL = () => {}; });
  generate = vi.fn(async input => json({ request_id: '00000000-0000-4000-8000-000000000001', backend: 'anthropic', model: 'claude-test', artifact: mapped(input.source) }));
  vi.stubGlobal('fetch', vi.fn(async (path, options) => path === '/api/cloud/map/status'
    ? json({ available: true, personal: true, providers: { openrouter: { enabled: true, model: 'fixture/model', provider: 'Fixture' } } })
    : path === '/api/cloud/map/generate' ? generate(JSON.parse(options.body)) : json({}, 404)));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('live map permission and automatic updates', () => {
  beforeEach(() => rememberMapConsent(['anthropic'], true));

  it('after a yes, starts automatic updates once when every route uses a personal key', async () => {
    await mount(personal);
    expect(permission().checked).toBe(true);
    expect(automatic().checked).toBe(true);
    await tick(1500);
    expect(generateCalls()).toHaveLength(1);
    expect(generate.mock.calls[0][0].routes.map(route => route.backend)).toEqual(['anthropic']);
  });

  it('lets the permission box be unticked, which stops automatic updates for good', async () => {
    generate.mockImplementation(() => new Promise(() => {}));
    await mount(personal);
    await act(async () => permission().click());
    expect(permission().checked).toBe(false);
    expect(automatic().checked).toBe(false);
    expect(automatic().disabled).toBe(true);
    await tick(120_000);
    expect(generateCalls()).toHaveLength(0);
    expect(schedule.state).toBe('needs-consent');
    // Ticking it again is the user's own decision and works as before.
    await act(async () => permission().click());
    expect(permission().checked).toBe(true);
    expect(automatic().checked).toBe(false);
  });

  it('does not assume permission when the chain includes a site-key route', async () => {
    await mount(mixed);
    expect(permission().checked).toBe(false);
    expect(automatic().checked).toBe(false);
    await tick(120_000);
    expect(generateCalls()).toHaveLength(0);
    expect(schedule).toMatchObject({ state: 'needs-consent', maxAttempts: 6, intervalMs: 45_000 });
  });

  it('keeps automatic updates off after one fails, so a failing provider is not retried every interval', async () => {
    generate.mockImplementation(async () => json({ error: 'synthetic refusal' }, 429));
    await mount(personal);
    await tick(1500);
    expect(generateCalls()).toHaveLength(1);
    expect(automatic().checked).toBe(false);
    await act(async () => root.render(<SitesRuntimeContext.Provider value={personal}><MemoryRouter>
      <RecordingConversationMap source={source(' A further stretch of synthetic words arrives after the refusal, long enough to count as new material for another update.')} saving={false} liveActive
        onPrivateSave={() => {}} onGeneratingChange={() => {}} onScheduleChange={value => { schedule = value; }} />
    </MemoryRouter></SitesRuntimeContext.Provider>));
    await tick(180_000);
    expect(generateCalls()).toHaveLength(1);
    expect(automatic().checked).toBe(false);
    // Nothing was mapped, so every word still counts as new for the canvas and for a deliberate retry.
    expect(schedule).toMatchObject({ state: 'error', mappedChars: 0 });
  });

  it('treats a map opened from this device as covering its own transcript', async () => {
    const complete = { ...source(), complete: true };
    const bundle = mapped(complete);
    await mount(personal, { source: complete, savedBundle: bundle, liveActive: false });
    expect(schedule.mappedChars).toBe(bundle.full_transcript.length);
    expect(generateCalls()).toHaveLength(0);
  });

  it('keeps a withdrawn permission when the saved keys are re-read and the same chain arrives as a new object', async () => {
    generate.mockImplementation(() => new Promise(() => {}));
    await mount(personal);
    await act(async () => permission().click());
    const reread = JSON.parse(JSON.stringify(personal));
    await act(async () => root.render(<SitesRuntimeContext.Provider value={reread}><MemoryRouter>
      <RecordingConversationMap source={source()} saving={false} liveActive onPrivateSave={() => {}} onGeneratingChange={() => {}} onScheduleChange={value => { schedule = value; }} />
    </MemoryRouter></SitesRuntimeContext.Provider>));
    await tick(120_000);
    expect(permission().checked).toBe(false);
    expect(automatic().checked).toBe(false);
    expect(generateCalls()).toHaveLength(0);
    expect(fetch.mock.calls.filter(([path]) => path === '/api/cloud/map/status')).toHaveLength(1);
  });

  it('keeps a withdrawn permission for the rest of the recording when the model is changed in Settings', async () => {
    generate.mockImplementation(() => new Promise(() => {}));
    await mount(personal);
    await act(async () => permission().click());
    const changed = { ...personal, preferences: { ...personal.preferences, mapChain: [{ backend: 'anthropic', model: 'claude-other' }] } };
    await act(async () => root.render(<SitesRuntimeContext.Provider value={changed}><MemoryRouter>
      <RecordingConversationMap source={source()} saving={false} liveActive onPrivateSave={() => {}} onGeneratingChange={() => {}} onScheduleChange={value => { schedule = value; }} />
    </MemoryRouter></SitesRuntimeContext.Provider>));
    await tick(120_000);
    expect(permission().checked).toBe(false);
    expect(automatic().checked).toBe(false);
    expect(generateCalls()).toHaveLength(0);
  });
});

// tests/intent/map-words-permission.md
describe('words are sent for maps only after a yes to the recipients', () => {
  const two = { ...personal, keys: { ...personal.keys, gemini: 'synthetic-gemini-key' }, preferences: { ...personal.preferences, mapChain: [...personal.preferences.mapChain, { backend: 'gemini', model: 'gemini-test' }] } };
  const rerender = (runtime, props = {}) => act(async () => root.render(<SitesRuntimeContext.Provider value={runtime}><MemoryRouter>
    <RecordingConversationMap source={source()} saving={false} liveActive onPrivateSave={() => {}} onGeneratingChange={() => {}} onScheduleChange={value => { schedule = value; }} {...props} /></MemoryRouter></SitesRuntimeContext.Provider>));

  it.each([['was never asked', null], ['said no', false]])('sends nothing when the person %s, however long the recording', async (_, answer) => {
    if (answer !== null) rememberMapConsent(['anthropic'], answer);
    await mount(personal);
    expect([permission().checked, automatic().checked, automatic().disabled]).toEqual([false, false, true]);
    await tick(600_000);
    expect(generateCalls()).toHaveLength(0);
    expect(schedule.state).toBe('needs-consent');
  });

  it('a tick while words come in is the answer: maps start, and the next recording does not ask', async () => {
    await mount(personal);
    await act(async () => permission().click());
    expect(readMapConsent(['anthropic'])).toBe(true);
    await tick(1500);
    expect(generateCalls()).toHaveLength(1);
    await rerender(personal, { source: { ...source(), recordingId: '00000000-0000-4000-8000-0000000000bb' } }); await tick(50);
    expect(permission().checked).toBe(true);
  });

  it('an untick is an answer too, for later recordings', async () => {
    rememberMapConsent(['anthropic'], true); generate.mockImplementation(() => new Promise(() => {}));
    await mount(personal);
    await act(async () => permission().click());
    expect(readMapConsent(['anthropic'])).toBe(false);
    await rerender(personal, { source: { ...source(), recordingId: '00000000-0000-4000-8000-0000000000bb' } }); await tick(60_000);
    expect(permission().checked).toBe(false); expect(generateCalls()).toHaveLength(0);
  });

  it('new recipients in the middle of a recording get nothing without a yes of their own', async () => {
    rememberMapConsent(['anthropic'], true);
    await mount(personal); await tick(1500); expect(generateCalls()).toHaveLength(1);
    await rerender(two, { source: source(' A further stretch of synthetic words arrives after the order was changed, long enough to count as new material for another update of it.') });
    await tick(600_000);
    expect(permission().checked).toBe(false); expect(generateCalls()).toHaveLength(1); expect(schedule.state).toBe('needs-consent');
    await act(async () => permission().click());
    expect(readMapConsent(['anthropic', 'gemini'])).toBe(true);
  });

  it('a tick for one request is not an answer for later recordings', async () => {
    await mount(personal, { liveActive: false });
    expect(permission().checked).toBe(false);
    await act(async () => permission().click());
    expect(permission().checked).toBe(true); expect(readMapConsent(['anthropic'])).toBeNull();
    expect(container.textContent).not.toContain('remembered in this browser');
  });

  it('an untick for one request holds for it, and leaves the answer for recordings', async () => {
    rememberMapConsent(['anthropic'], true);
    await mount(personal, { liveActive: false, source: { ...source(), complete: true } });
    expect(permission().checked).toBe(true);
    await act(async () => permission().click());
    expect(permission().checked).toBe(false); expect(readMapConsent(['anthropic'])).toBe(true);
  });

  it('an order with a Site key is ticked each time, whatever was answered', async () => {
    rememberMapConsent(['anthropic'], true); rememberMapConsent(['anthropic', 'openrouter'], true);
    await mount(mixed);
    expect(permission().checked).toBe(false); await tick(120_000); expect(generateCalls()).toHaveLength(0);
    await act(async () => permission().click());
    localStorage.clear(); await act(async () => permission().click()); expect(localStorage.length).toBe(0);
  });

  it('says that the answer is remembered, where it is', async () => {
    await mount(personal);
    expect(container.textContent).toContain('Your answer is remembered in this browser for these recipients. While it is ticked, maps start by themselves in later recordings too.');
  });
});
