// Intent: tests/intent/live-map-availability.md. Synthetic words and keys only; the Worker is a fetch stub.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapRecipients, rememberMapConsent } from '../../services/cloud/mapConsent.js';
import RecordingConversationMap from './RecordingConversationMap.jsx';
import { SitesRuntimeContext } from '../../contexts/SitesRuntimeContext';
import { createRecordingThreads } from '../../services/cloud/recordingThreads.js';

const source = { recordingId: '00000000-0000-4000-8000-0000000000ac', startedAt: 1, complete: false, finalTokens: [
  { text: 'Hello there.', speaker: 'S1', startMs: 0, endMs: 900 },
  { text: ' We discuss a synthetic community garden, then a reading group, then the decisions needed to make both work, with more source words.', speaker: 'S2', startMs: 1000, endMs: 9000 },
] };
const mapped = input => createRecordingThreads({ ...input, graph: { metadata: { conversation_title: 'Synthetic map' }, nodes: [
  { id: 'synthetic-moment', semantic_level: 1, semantic_type: 'chunk', node_name: 'Synthetic moment',
    source_ref: { utterance_ids: ['utterance-0001'] }, source_excerpt: 'Hello there.' }], edges: [] } }).bundle;
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const key = model => ({ credentialsReady: true, keys: { anthropic: 'synthetic-anthropic-key' },
  preferences: { map: ['anthropic'], models: {}, guidance: '', mapChain: [{ backend: 'anthropic', model }] } });
const own = key('claude-test');
const notReady = { ...own, credentialsReady: false };
const siteOnly = { credentialsReady: true, keys: {}, preferences: { map: ['openrouter'], models: {}, guidance: '', mapChain: [{ backend: 'openrouter', model: '' }] } };
const yes = { available: true, personal_available: true, attempt_limit_reached: false, personal: true, audience: 'public',
  providers: { openrouter: { enabled: true, model: 'fixture/model', provider: 'Fixture', fallback_models: [] } } };
const busy = { ...yes, available: false, personal_available: false };
const atLimit = { ...busy, attempt_limit_reached: true };

let root, container, status, generate, schedule, visibility;
const asked = () => fetch.mock.calls.filter(([path]) => path === '/api/cloud/map/status').length;
const maps = () => fetch.mock.calls.filter(([path]) => path === '/api/cloud/map/generate').length;
const tick = ms => act(async () => vi.advanceTimersByTimeAsync(ms));
const button = text => [...container.querySelectorAll('button')].find(node => node.textContent.includes(text));
const alert = () => container.querySelector('[role=alert]')?.textContent || '';
const element = (runtime, props) => <SitesRuntimeContext.Provider value={runtime}><MemoryRouter>
  <RecordingConversationMap source={source} saving={false} liveActive onPrivateSave={() => {}} onGeneratingChange={() => {}} onScheduleChange={value => { schedule = value; }} {...props} />
</MemoryRouter></SitesRuntimeContext.Provider>;
async function mount(runtime = own, props = {}) { await act(async () => root.render(element(runtime, props))); await tick(50); }
const show = value => act(async () => { visibility = value; document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(20); });

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); rememberMapConsent(mapRecipients([{ backend: 'anthropic' }]), true); schedule = undefined; visibility = 'visible';
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:synthetic-map'; static revokeObjectURL = () => {}; });
  status = () => json(yes);
  generate = async input => json({ request_id: '00000000-0000-4000-8000-000000000001', backend: 'anthropic', model: 'claude-test', artifact: mapped(input.source) });
  vi.stubGlobal('fetch', vi.fn(async (path, options) => path === '/api/cloud/map/status' ? status(options)
    : path === '/api/cloud/map/generate' ? generate(JSON.parse(options.body)) : json({}, 404)));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('an unavailable map panel asks again by itself', () => {
  it('becomes available, says so on the pill, and starts the scheduled updates, with no press', async () => {
    status = () => json(busy);
    await mount();
    expect(schedule.state).toBe('busy');
    expect(container.textContent).toContain('Map making is busy');
    expect(button('Generate conversation map').disabled).toBe(true);
    await tick(9_000);
    expect(asked()).toBe(1);
    status = () => json(yes);
    await tick(1_000);
    expect(asked()).toBe(2);
    expect(container.textContent).not.toContain('Map making is busy');
    expect(button('Generate conversation map').disabled).toBe(false);
    await tick(1_500);
    expect(maps()).toBe(1);
  });

  it('keeps asking while busy and stops once it is available', async () => {
    status = () => json(busy);
    await mount(own, { liveActive: false });
    await tick(30_000);
    expect(asked()).toBe(4);
    status = () => json(yes);
    await tick(10_000);
    expect(asked()).toBe(5);
    await tick(120_000);
    expect(asked()).toBe(5);
    expect(maps()).toBe(0); // available again is not a reason to send anything
  });

  it('asks once a minute at the attempt limit, and says what the reason is', async () => {
    status = () => json(atLimit);
    await mount();
    expect(schedule.state).toBe('unavailable');
    expect(container.textContent).toContain('reached its limit on map requests');
    await tick(59_000);
    expect(asked()).toBe(1);
    await tick(1_000);
    expect(asked()).toBe(2);
  });

  it('does not claim "busy" when the Site does not say what the reason is, and still asks again', async () => {
    status = () => json({ ...yes, available: false, personal_available: undefined, attempt_limit_reached: undefined });
    await mount();
    expect(schedule.state).toBe('unavailable');
    expect(container.textContent).not.toContain('Map making is busy');
    expect(container.textContent).toContain('Shared generation capacity is unavailable');
    await tick(10_000);
    expect(asked()).toBe(2);
  });

  it('does not ask while the tab is hidden, and asks at once when it comes back', async () => {
    status = () => json(busy);
    await mount();
    await show('hidden');
    await tick(60_000);
    expect(asked()).toBe(1);
    await show('visible');
    expect(asked()).toBe(2);
  });

  it('asks one question at a time, and gives up on one that hangs', async () => {
    status = () => json(busy);
    await mount();
    const signals = [];
    status = ({ signal }) => new Promise((_, reject) => { signals.push(signal); signal.addEventListener('abort', () => reject(signal.reason)); });
    await tick(10_000);
    await show('hidden'); await show('visible');
    expect(signals).toHaveLength(1);
    await tick(8_000);
    expect(signals[0].aborted).toBe(true);
    status = () => json(yes);
    await tick(10_000);
    expect(button('Generate conversation map').disabled).toBe(false);
  });

  it('stops with the panel, and ignores an answer that arrives after it closed', async () => {
    status = () => json(busy);
    await mount();
    let answer, signal;
    status = options => { signal = options.signal; return new Promise(resolve => { answer = () => resolve(json(yes)); }); };
    await tick(10_000);
    await act(async () => root.render(null));
    expect(signal.aborted).toBe(true);
    answer();
    await tick(60_000);
    expect(asked()).toBe(2);
  });
});

describe('asking again is quiet', () => {
  it('shows no check in progress and leaves every control as it was', async () => {
    status = () => json(busy);
    await mount();
    status = () => new Promise(() => {});
    await tick(10_000);
    expect(asked()).toBe(2);
    expect(schedule.state).toBe('busy');
    expect(container.textContent).not.toContain('Checking generation setup');
    expect(button('Retry generation setup').disabled).toBe(false);
  });

  it('keeps the message of a map that failed, and does not turn automatic updates back on', async () => {
    generate = async () => json({ error: 'synthetic refusal' }, 429);
    await mount();
    await tick(1_500);
    expect(maps()).toBe(1);
    const message = alert();
    expect(message).not.toBe('');
    status = () => json(busy);
    // A new model in Settings makes the panel check again, and that check now says busy.
    await act(async () => root.render(element(key('claude-other'))));
    await tick(50);
    generate = vi.fn();
    expect(schedule.state).toBe('busy');
    status = () => json(yes);
    await tick(60_000);
    expect(button('Generate conversation map').disabled).toBe(false);
    expect(generate).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-label="Update map while I speak"]').checked).toBe(false);
  });

  it('keeps a withdrawn permission withdrawn', async () => {
    await mount();
    const permission = () => [...container.querySelectorAll('label')].find(node => node.textContent.includes('I have permission')).querySelector('input');
    await act(async () => permission().click());
    status = () => json(busy);
    await act(async () => button('Retry generation setup').click()); await tick(50);
    status = () => json(yes);
    await tick(30_000);
    expect(permission().checked).toBe(false);
    expect(maps()).toBe(0);
  });

  it('does not ask while a map is being made', async () => {
    generate = () => new Promise(() => {});
    await mount();
    await tick(1_500);
    expect(maps()).toBe(1);
    await tick(60_000);
    expect(asked()).toBe(1);
  });
});

describe('asking again beside a deliberate check', () => {
  it('waits while Retry is asking', async () => {
    status = () => json(busy);
    await mount();
    status = () => new Promise(() => {});
    await act(async () => button('Retry generation setup').click());
    await tick(25_000);
    expect(asked()).toBe(2);
  });

  it('gives way to Retry: an older answer that arrives later changes nothing', async () => {
    status = () => json(busy);
    await mount();
    let late;
    status = () => new Promise(resolve => { late = () => resolve(json(busy)); }); // does not listen to its signal
    await tick(10_000);
    status = () => json(yes);
    await act(async () => button('Retry generation setup').click());
    await tick(20);
    expect(button('Generate conversation map').disabled).toBe(false);
    await act(async () => late());
    await tick(20);
    expect(container.textContent).not.toContain('Map making is busy');
    expect(button('Generate conversation map').disabled).toBe(false);
  });
});

describe('when not to ask again', () => {
  it('leaves a shared-budget refusal to a deliberate check', async () => {
    status = () => json({ ...yes, shared_budget_available: false });
    await mount(siteOnly);
    expect(schedule.state).toBe('unavailable');
    await tick(180_000); await show('hidden'); await show('visible');
    expect(asked()).toBe(1);
  });

  it('leaves a Site without generation set up alone', async () => {
    status = () => json({ ...yes, providers: {} });
    await mount(siteOnly);
    await tick(180_000);
    expect(asked()).toBe(1);
  });

  it('does not repeat a check the user cancelled', async () => {
    status = () => new Promise(() => {});
    await mount();
    await act(async () => [...container.querySelectorAll('button')].find(node => /cancel|stop/i.test(node.textContent)).click());
    await tick(50);
    expect(alert()).toContain('Generation setup stopped');
    status = () => json(yes);
    await tick(120_000);
    expect(asked()).toBe(1);
  });
});

describe('a setup check that failed', () => {
  it('is asked again, and its message goes when an answer comes', async () => {
    status = () => { throw new TypeError('synthetic network failure'); };
    await mount();
    expect(alert()).toContain('Generation setup is unavailable');
    await tick(10_000);
    expect(asked()).toBe(2);
    expect(alert()).toContain('Generation setup is unavailable');
    status = () => json(yes);
    await tick(10_000);
    expect(alert()).toBe('');
    expect(button('Generate conversation map').disabled).toBe(false);
  });

  it('shows no error when keys are read while the first check is still open, and asks for the new order', async () => {
    let first;
    status = ({ signal }) => { first = signal; return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))); };
    await mount(notReady);
    status = () => json(yes);
    await act(async () => root.render(element(own)));
    await tick(20);
    expect(first.aborted).toBe(true);
    expect(alert()).toBe('');
    await tick(1_000);
    expect(alert()).toBe('');
    expect(button('Generate').disabled).toBe(false);
  });
});
