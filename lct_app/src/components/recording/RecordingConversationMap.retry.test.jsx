// Intent: tests/intent/live-map-retry.md. Synthetic words and keys only; the Worker is a fetch stub.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RecordingConversationMap from './RecordingConversationMap.jsx';
import { liveMapHeartbeat } from './liveMapHeartbeatModel.js';
import { rememberMapConsent } from '../../services/cloud/mapConsent.js';
import { SitesRuntimeContext } from '../../contexts/SitesRuntimeContext';
import { createRecordingThreads } from '../../services/cloud/recordingThreads.js';

const more = ' A further stretch of synthetic words about the garden, the reading group and the week after, long enough to count as new material.';
const source = (extra = '', rest = {}) => ({ recordingId: '00000000-0000-4000-8000-0000000000ae', startedAt: 1, complete: false, finalTokens: [
  { text: 'Hello there.', speaker: 'S1', startMs: 0, endMs: 900 },
  { text: ' We discuss a synthetic community garden, then a reading group, then the decisions needed to make both work, with more source words.' + extra, speaker: 'S2', startMs: 1000, endMs: 9000 },
], ...rest });
const words = value => value.finalTokens.map(token => token.text).join('');
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const good = input => json({ request_id: '00000000-0000-4000-8000-000000000001', backend: 'anthropic', model: 'claude-test',
  artifact: createRecordingThreads({ ...input.source, graph: { metadata: { conversation_title: 'Synthetic map' }, edges: [], nodes: [
    { id: 'synthetic-moment', semantic_level: 1, semantic_type: 'chunk', node_name: 'Synthetic moment',
      source_ref: { utterance_ids: ['utterance-0001'] }, source_excerpt: 'Hello there.' }] } }).bundle });
const rejected = extra => () => json({ error: 'x', code: 'invalid_completion', ...extra }, 502);
const bad = rejected({ validation_stage: 'hierarchy', validation_rule: 'parent_missing' });
const notAdmitted = () => json({ error: 'x', code: 'attempt_limit' }, 429);
const runtime = (mapChain, keys) => ({ credentialsReady: true, keys, preferences: { map: ['anthropic'], models: {}, guidance: '', mapChain } });
const step = model => ({ backend: 'anthropic', model });
const own = runtime([step('claude-test')], { anthropic: 'synthetic-anthropic-key' });
const reordered = runtime([step('claude-other')], { anthropic: 'synthetic-anthropic-key' });
const mixed = runtime([step('claude-test'), { backend: 'openrouter', model: '' }], { anthropic: 'synthetic-anthropic-key' });

let root, container, replies, sent, schedule, health, props, current;
// In short steps: React renders only when an act ends, and the next try depends on what was rendered.
const tick = async ms => { for (let left = ms; left > 0; left -= 250) await act(async () => vi.advanceTimersByTimeAsync(Math.min(left, 250))); };
const box = label => [...container.querySelectorAll('label')].find(node => node.textContent.includes(label)).querySelector('input');
const automatic = () => box('Update map while I speak');
const button = text => [...container.querySelectorAll('button')].find(node => node.textContent.includes(text));
const alert = () => container.querySelector('[role=alert]')?.textContent || '';
const pill = () => liveMapHeartbeat(schedule, words(props.source), Date.now());
async function render(next = {}, value = current) {
  Object.assign(props, next); current = value;
  await act(async () => root.render(<SitesRuntimeContext.Provider value={value}><MemoryRouter><RecordingConversationMap {...props} /></MemoryRouter></SitesRuntimeContext.Provider>));
}
async function mount(value = own, next = {}) { await render(next, value); await tick(50); }

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); rememberMapConsent(['anthropic'], true); vi.useFakeTimers();
  sent = []; replies = []; health = []; schedule = undefined;
  props = { source: source(), saving: false, liveActive: true, onPrivateSave() {}, onGeneratingChange() {},
    onScheduleChange: value => { schedule = value; }, onHealthChange: value => health.push(value) };
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:synthetic-map'; static revokeObjectURL = () => {}; });
  vi.stubGlobal('fetch', vi.fn(async (path, init) => {
    if (path === '/api/cloud/map/status') return json({ available: true, personal_available: true, attempt_limit_reached: false, personal: true, audience: 'public',
      providers: { openrouter: { enabled: true, model: 'fixture/model', provider: 'Fixture', fallback_models: [] } } });
    if (path !== '/api/cloud/map/generate') return json({}, 404);
    const input = JSON.parse(init.body); sent.push({ at: Date.now(), text: words(input.source) });
    return (replies.shift() ?? good)(input);
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('a badly formed map while recording, on the visitor\'s own key', () => {
  it('is asked for again by itself, and live updates go on', async () => {
    replies = [bad];
    await mount();
    await tick(8_000);
    expect(sent).toHaveLength(2);
    expect(automatic().checked).toBe(true);
    expect(alert()).toBe('');
    expect(schedule).toMatchObject({ state: 'scheduled', mappedChars: words(props.source).length, intervalMs: 25_000, minNewChars: 120, attemptsUsed: 2 });
    await render({ source: source(more) });
    await tick(30_000);
    expect(sent).toHaveLength(3); // the next ordinary update
  });

  it('is asked for at most twice more; then updates stop and the reason is said', async () => {
    replies = [bad, bad, bad];
    await mount();
    await tick(60_000);
    expect(sent).toHaveLength(3);
    expect(automatic().checked).toBe(false);
    expect(alert()).toMatch(/incomplete or invalid map.*hierarchy\/parent_missing/);
    expect(pill()).toMatchObject({ label: 'Last map did not finish', actionLabel: 'Try again' });
    await render({ source: source(more) });
    await tick(120_000);
    expect(sent).toHaveLength(3);
  });

  it('counts each time as one of the conversation\'s attempts and stops at their limit', async () => {
    replies = Array(40).fill(bad);
    await mount();
    for (let i = 0; i < 12; i++) { await tick(40_000); if (!automatic().checked && !automatic().disabled) await act(async () => automatic().click()); }
    expect(sent).toHaveLength(20);
    expect(schedule.attemptsUsed).toBe(20);
    expect(automatic().checked).toBe(false);
    expect(alert()).not.toBe('');
  });

  it('gets its two again after a map that worked', async () => {
    replies = [bad, bad, good, bad, bad, good];
    await mount();
    await tick(12_000);
    expect(sent).toHaveLength(3);
    await render({ source: source(more) });
    await tick(40_000);
    expect(sent).toHaveLength(6);
    expect(automatic().checked).toBe(true);
    expect(alert()).toBe('');
  });

  it('gets its two again when the user switches updates back on', async () => {
    replies = [bad, bad, bad, bad, bad, bad];
    await mount();
    await tick(15_000);
    expect(sent).toHaveLength(3);
    await act(async () => automatic().click());
    await tick(40_000);
    expect(sent).toHaveLength(6);
  });

  it('is forgotten when updates are switched off and on: the next waits for new words, and has its own two', async () => {
    replies = [bad];
    await mount();
    await tick(1_100);
    await act(async () => automatic().click());
    await render({ source: source('', { finalTokens: source().finalTokens.slice(0, 1) }) }); // too few words for an update
    await act(async () => automatic().click());
    await tick(60_000);
    expect(sent).toHaveLength(1);
    expect(schedule).toMatchObject({ state: 'scheduled', intervalMs: 25_000, minNewChars: 120 });
    replies = [bad, bad, good];
    await render({ source: source() });
    await tick(20_000);
    expect(sent).toHaveLength(4);
    expect(automatic().checked).toBe(true);
  });

  it('sends the words there are by then, at least three seconds after the one before', async () => {
    replies = [bad];
    await mount();
    await tick(1_100);
    expect(sent).toHaveLength(1);
    await render({ source: source(' Two more.') });
    await tick(8_000);
    expect(sent[1].text).toBe(words(source(' Two more.')));
    expect(sent[1].at - sent[0].at).toBeGreaterThanOrEqual(3_000);
    expect(sent[1].at - sent[0].at).toBeLessThan(5_000);
  });

  it('says on the pill when the next one comes, never that the last did not finish', async () => {
    replies = [bad];
    await mount();
    await tick(1_100);
    expect(sent).toHaveLength(1);
    expect(pill().label).toMatch(/^Next map in [123] s · \d+ new words$/);
  });

  it('is not silent: the status box is told of the failure and that another try follows', async () => {
    replies = [bad];
    await mount();
    await tick(1_100);
    expect(health.at(-1)).toMatchObject({ ok: false, detail: expect.stringMatching(/hierarchy\/parent_missing.*It is tried again by itself\.$/) });
    await tick(8_000);
    expect(health.at(-1)).toMatchObject({ ok: true });
  });

  it('does not say another try follows when none does', async () => {
    replies = [bad, bad, bad];
    await mount();
    await tick(20_000);
    expect(health.at(-1).detail).toBe(alert());
  });

  it('after Stop, the last words still get their map', async () => {
    await mount();
    await tick(2_000);
    replies = [bad];
    await render({ source: source(' Bye.', { complete: true }), liveActive: false });
    await tick(40_000);
    expect(sent.map(call => call.text)).toEqual([words(source()), words(source(' Bye.')), words(source(' Bye.'))]);
    expect(schedule.mappedChars).toBe(words(source(' Bye.')).length);
  });

  it('still comes when the recording ended with a gap, which is neither live nor complete', async () => {
    replies = [bad, bad, good];
    await mount();
    await tick(1_100);
    expect(sent).toHaveLength(1);
    await render({ liveActive: false, recordingBusy: true }); // stopping
    await tick(5_000);
    expect(sent).toHaveLength(1);
    await render({ source: source(' Bye.'), recordingBusy: false });
    expect(schedule.state).toBe('scheduled');
    await tick(8_000);
    expect(sent.map(call => call.text)).toEqual([words(source()), words(source(' Bye.')), words(source(' Bye.'))]);
    expect(schedule.mappedChars).toBe(words(source(' Bye.')).length);
    await render({ source: source(' Bye.' + more) });
    await tick(60_000);
    expect(sent).toHaveLength(3); // no ordinary update follows, as before
  });

  it('waits while the recording is paused and goes on when it resumes', async () => {
    replies = [bad];
    await mount();
    await tick(1_100);
    await render({ liveActive: false, recordingBusy: true });
    await tick(60_000);
    expect(sent).toHaveLength(1);
    await render({ liveActive: true, recordingBusy: true });
    await tick(2_000);
    expect(sent).toHaveLength(2);
  });

  it('also follows one the Site did not admit, which a live check that just started can cause', async () => {
    replies = [notAdmitted];
    await mount();
    await tick(8_000);
    expect(sent).toHaveLength(2);
    expect(automatic().checked).toBe(true);
  });

  it('retries a map the user asked for while automatic updates are on, even with few new words', async () => {
    await mount();
    await tick(2_000);
    replies = [bad];
    await render({ source: source(' Two more.') });
    await act(async () => button('Generate another map').click());
    await tick(250);
    expect(pill().label).toBe('Next map in 3 s · 2 new words'); // two new words are too few for an ordinary update
    await tick(8_000);
    expect(sent).toHaveLength(3);
    expect(sent[2].text).toBe(words(source(' Two more.')));
  });
});

describe('nothing is asked for again', () => {
  it.each([
    ['a reply cut off at the output limit', rejected({ stop_reason: 'max_tokens', validation_stage: 'content_json' })],
    ['a model that declined', rejected({ stop_reason: 'refusal', validation_stage: 'choice_refusal' })],
    ['an answer too large', rejected({ validation_stage: 'content_size' })],
    ['an error inside the reply', rejected({ validation_stage: 'response_envelope' })],
    ['a rejection of unknown kind', rejected({})],
    ['an account without credit', () => json({ error: 'x', code: 'provider_refused', upstream_status: 402 }, 502)],
    ['a provider that could not be reached', () => json({ error: 'x', code: 'provider_unreachable' }, 502)],
    ['the provider time limit', () => json({ error: 'x', code: 'timeout' }, 408)],
    ['a 429 that is not the Site\'s own', () => json({ error: 'x' }, 429)],
    ['the shared budget', () => json({ error: 'x', code: 'budget_limit' }, 429)],
    ['an unreadable reply', () => new Response('not json', { status: 200, headers: { 'content-type': 'text/plain' } })],
    ['a dropped connection', () => { throw new TypeError('Failed to fetch'); }],
  ])('after %s', async (_name, reply) => {
    replies = [reply];
    await mount();
    await tick(60_000);
    expect(sent).toHaveLength(1);
    expect(automatic().checked).toBe(false);
    expect(alert()).not.toBe('');
  });

  it('when an order can reach the Site\'s key', async () => {
    replies = [bad];
    await mount(mixed);
    await act(async () => box('I have permission').click());
    await act(async () => automatic().click());
    await tick(120_000);
    expect(sent).toHaveLength(1);
    expect(automatic().checked).toBe(false);
  });

  it('when the user pressed the button with automatic updates off', async () => {
    replies = [bad];
    await mount(own, { liveActive: false });
    await act(async () => box('I have permission').click()); // one request: not ticked beforehand
    await act(async () => button('Generate conversation map').click());
    await tick(60_000);
    expect(sent).toHaveLength(1);
    expect(alert()).toMatch(/hierarchy\/parent_missing/);
  });

  const between = [
    ['switches updates off', () => act(async () => automatic().click())],
    ['takes permission back', () => act(async () => box('I have permission').click())],
    ['changes the model in Settings', () => render({}, reordered)],
  ];
  it.each(between)('when the user %s before the next try', async (_name, change) => {
    replies = [bad];
    await mount();
    await tick(1_100);
    expect(sent).toHaveLength(1);
    await change();
    await tick(120_000);
    expect(sent).toHaveLength(1);
    expect(automatic().checked).toBe(false);
  });

  it.each([
    ['switches updates off', () => act(async () => automatic().click()), /hierarchy\/parent_missing/],
    ['changes the model in Settings', () => render({}, reordered), /^$/], // which stops the request and checks setup afresh
  ])('when the user %s while the map is being made', async (_name, change, said) => {
    let answer;
    replies = [() => new Promise(resolve => { answer = () => resolve(bad()); })];
    await mount();
    await tick(1_100);
    expect(sent).toHaveLength(1);
    await change();
    await act(async () => answer());
    await tick(120_000);
    expect(sent).toHaveLength(1);
    expect(automatic().checked).toBe(false);
    expect(alert()).toMatch(said);
  });

  it('of another recording\'s: a new one starts with its own two', async () => {
    replies = [bad, bad, bad, bad, good];
    await mount();
    await tick(5_000);
    expect(sent).toHaveLength(2);
    await render({ source: { ...source(' Another one.'), recordingId: '00000000-0000-4000-8000-0000000000af' } });
    await tick(20_000);
    expect(sent.filter(call => call.text.endsWith('Another one.'))).toHaveLength(3);
    expect(automatic().checked).toBe(true);
  });
});

// tests/intent/map-words-permission.md: a retry is a sending like any other, so it needs the yes when it goes out.
describe('a retry and the yes to the recipients', () => {
  const hold = () => { let answer; replies = [() => new Promise(resolve => { answer = () => resolve(bad()); })]; return () => act(async () => answer()); };
  it.each([
    ['unticked while the map is made', async () => act(async () => box('I have permission').click())],
    ['taken back in another tab while the map is made', async () => rememberMapConsent(['anthropic'], false)],
  ])('%s: the badly formed answer is not asked again', async (_, change) => {
    const answer = hold(); await mount(); await tick(1_500); expect(sent).toHaveLength(1);
    await change(); await answer(); await tick(60_000);
    expect(sent).toHaveLength(1);
  });
  it.each([
    ['unticked', async () => act(async () => box('I have permission').click())],
    ['taken back in another tab', async () => rememberMapConsent(['anthropic'], false)],
    ['other recipients', async () => { rememberMapConsent(['anthropic', 'gemini'], true); await render({}, runtime([step('claude-test'), { backend: 'gemini', model: 'g' }], { anthropic: 'synthetic', gemini: 'synthetic' })); }],
  ])('a promised retry is not sent after: %s', async (_, change) => {
    const answer = hold(); await mount(); await tick(1_500); await answer();
    await change(); await tick(60_000);
    expect(sent).toHaveLength(1);
  });
  it('a retry promised before a stop with a gap needs the yes too', async () => {
    const answer = hold(); await mount(); await tick(1_500); await answer();
    rememberMapConsent(['anthropic'], false); await render({ liveActive: false, source: source('', { complete: false }) }); await tick(60_000);
    expect(sent).toHaveLength(1);
  });
  it('control: the promised retry is sent when the yes still stands', async () => {
    const answer = hold(); await mount(); await tick(1_500); await answer(); await tick(6_000);
    expect(sent).toHaveLength(2);
  });
});
