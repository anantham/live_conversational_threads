// Test intent: tests/intent/sites-conversation-controls.md, "The reason a map failed".
// - the status box gives the same reason as the AI map panel, whatever the failure was;
// - an attempt that was stopped is not called a failure, and its reason shows on a personal key too, where
//   there is no Site check and so no Details;
// - the next attempt that works replaces the reason;
// - the box never shows words from the transcript.
// Both components are mounted and joined as the recording page joins them. Synthetic words and key; the
// Worker is a fetch stub that answers with its documented error shapes.
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RecordingConversationMap from './RecordingConversationMap.jsx';
import ConversationServiceStatus from './ConversationServiceStatus.jsx';
import { createRecordingThreads } from '../../services/cloud/recordingThreads.js';
import { SitesRuntimeContext } from '../../contexts/SitesRuntimeContext';
import { MAP_CLIENT_DEADLINE_MS } from '../../services/cloud/generationDeadlines.js';

const source = { recordingId: '00000000-0000-4000-8000-0000000000ac', startedAt: 1, complete: true, finalTokens: [
  { text: 'Hello there.', speaker: 'S1', startMs: 0, endMs: 900 },
  { text: ' We discuss a synthetic community garden, then a reading group.', speaker: 'S2', startMs: 1000, endMs: 9000 },
] };
const OLD_TEXT = /did not complete|Check the map panel/;
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const runtime = key => ({ credentialsReady: true, keys: key ? { anthropic: key } : {}, preferences: { map: ['anthropic'], models: { anthropic: 'claude-sonnet-5-5' }, guidance: '',
  mapChain: [{ backend: 'anthropic', model: 'claude-sonnet-5-5' }] } });
const OWN_KEY = 'synthetic-key-not-a-real-one';
const mapStatus = () => json({ available: true, personal: true, audience: 'public',
  providers: { anthropic: { enabled: true, model: 'claude-sonnet-5-5', provider: 'Anthropic', fallback_models: [] } } });

let root, container, generate;
const flush = async (times = 12) => { for (let i = 0; i < times; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); }); };
const button = text => [...container.querySelectorAll('button')].find(node => node.textContent.includes(text));
const permission = () => [...container.querySelectorAll('label')].find(node => node.textContent.includes('I have permission')).querySelector('input');
const panelReason = () => container.querySelector('[role=alert]')?.textContent || '';
const indicator = () => container.querySelector('button[aria-label^="Map making"]');
// What the box says outside its Details, which are closed until opened.
async function boxLines() {
  await act(async () => indicator().focus());
  return [...container.querySelector('#status-anthropic').children].filter(node => node.tagName === 'P').map(node => node.textContent);
}

function workingMap() {
  return createRecordingThreads({ ...source, graph: { metadata: { conversation_title: 'Synthetic' }, edges: [], conversation_threads: [],
    nodes: [{ id: 'synthetic-moment', semantic_level: 1, semantic_type: 'chunk', node_name: 'Synthetic moment', source_ref: { utterance_ids: ['utterance-0001', 'utterance-0002'] }, source_excerpt: 'Hello there.' }] } }).bundle;
}

// eslint-disable-next-line react/prop-types
function Page({ personal }) {
  const [inference, setInference] = useState(null);
  return <>
    <RecordingConversationMap source={source} backend="anthropic" saving={false} onPrivateSave={() => {}} onGeneratingChange={() => {}} onHealthChange={setInference} />
    <ConversationServiceStatus backend="anthropic" inference={inference} personalInference={personal} />
  </>;
}
async function mount(key = OWN_KEY) {
  await act(async () => root.render(<SitesRuntimeContext.Provider value={runtime(key)}><MemoryRouter><Page personal={Boolean(key)} /></MemoryRouter></SitesRuntimeContext.Provider>));
  await flush();
  if (!permission().checked) await act(async () => permission().click());
}
async function makeMap(reply) {
  generate = reply;
  await act(async () => button('Generate').click());
  await flush();
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  generate = () => json({}, 500);
  vi.stubGlobal('fetch', vi.fn(async (path, init) => path === '/api/cloud/map/status' ? mapStatus()
    : path === '/api/cloud/map/generate' ? generate(init)
      : path.startsWith('/api/cloud/health/') ? json({ service: path.split('/').at(-1), enabled: true, available: true, reachable: true, allowance: 'unknown', checked_at: Date.now(), detail: 'API responded.' })
        : json({}, 404)));
  // jsdom has no object URLs; a finished map makes one for its download.
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:synthetic', revokeObjectURL: () => {} }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const REPLIES = [
  ['an account without credit', () => json({ error: 'x', code: 'provider_refused', upstream_status: 402 }, 502), /out of credits/],
  ['a refused key', () => json({ error: 'x', code: 'provider_refused', upstream_status: 401 }, 502), /refused the API key/],
  ['a rate limit', () => json({ error: 'x', code: 'provider_refused', upstream_status: 429 }, 502), /rate-limiting/],
  ['a provider error, with its request id', () => json({ error: 'x', code: 'provider_refused', upstream_status: 529, upstream_request_id: `req_${'a1'.repeat(40)}` }, 502), /HTTP 529.*req_(a1){40}/],
  ['a reply cut off at the output limit', () => json({ error: 'x', code: 'invalid_completion', stop_reason: 'max_tokens', output_tokens: 8192, max_output_tokens: 8192 }, 502), /8,192 of 8,192 tokens/],
  ['a reply that broke a map rule', () => json({ error: 'x', code: 'invalid_completion', validation_stage: 'hierarchy', validation_rule: 'parent', stop_reason: 'end_turn', output_tokens: 2100 }, 502), /hierarchy\/parent after 2,100 output tokens/],
  ['a provider that could not be reached', () => json({ error: 'x', code: 'provider_unreachable', attempts: [{ backend: 'anthropic', outcome: 'network_error', error_name: 'TypeError' }] }, 502), /could not be reached.*TypeError/],
  ['the provider time limit', () => json({ error: 'x', code: 'timeout' }, 408), /did not finish within the time limit/],
  ['the attempt limit', () => json({ error: 'x', code: 'attempt_limit' }, 429), /shared generation limit is reached or another attempt is starting/],
  ['generation being switched off', () => json({ error: 'x', code: 'disabled' }, 503), /Generation is unavailable/],
  ['the shared budget', () => json({ error: 'x', code: 'budget_limit' }, 429), /shared budget for this Site has been reached/],
  ['a held shared budget', () => json({ error: 'x', code: 'budget_busy' }, 429), /Other shared requests are in progress/],
  ['an unreadable reply', () => new Response('not json', { status: 200, headers: { 'content-type': 'text/plain' } }), /unreadable or oversized/],
  ['a dropped connection', () => { throw new TypeError('Failed to fetch'); }, /Failed to fetch/],
];

describe.each([['on a personal key', OWN_KEY], ['on the Site\'s key', null]])('the status box after a failed map, %s', (_, key) => {
  it.each(REPLIES)('gives the panel\'s reason for %s', async (_name, reply, expected) => {
    await mount(key);
    await makeMap(reply);
    expect(panelReason()).toMatch(expected);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Last attempt failed');
    expect(await boxLines()).toEqual(['Map making: Last attempt failed', panelReason()]);
    expect(container.textContent).not.toMatch(OLD_TEXT);
    expect((await boxLines()).join(' ')).not.toMatch(/Hello there|community garden|reading group/);
  });

  it('gives each failure its own reason, and drops it once a map works', async () => {
    await mount(key);
    await makeMap(REPLIES[0][1]);
    expect((await boxLines())[1]).toMatch(/out of credits/);
    await makeMap(REPLIES[5][1]);
    expect((await boxLines())[1]).toMatch(/hierarchy\/parent/);
    expect((await boxLines()).join(' ')).not.toMatch(/out of credits/);
    await makeMap(() => json({ request_id: '00000000-0000-4000-8000-0000000000ad', backend: 'anthropic', model: 'claude-sonnet-5-5', artifact: workingMap() }));
    expect(panelReason()).toBe('');
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Working');
    expect(await boxLines()).toEqual(['Map making: Working', expect.stringMatching(/^Last map completed in \d+\.\d s\.$/)]);
  });
});

describe('the status box after an attempt that was stopped', () => {
  const hang = init => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
  it('says so on a personal key, and does not call it a failure', async () => {
    await mount();
    generate = hang;
    await act(async () => button('Generate').click());
    await act(async () => button('Cancel').click());
    await flush();
    expect(panelReason()).toMatch(/^Waiting stopped\./);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Personal key set');
    expect(await boxLines()).toContain(`This session: ${panelReason()}`);
    expect(container.textContent).not.toMatch(OLD_TEXT);
  });
  it('says so when the browser gave up waiting', async () => {
    await mount();
    generate = hang;
    vi.useFakeTimers({ shouldAdvanceTime: false });
    await act(async () => button('Generate').click());
    await act(async () => vi.advanceTimersByTimeAsync(MAP_CLIENT_DEADLINE_MS + 1));
    expect(panelReason()).toMatch(/^Waiting stopped\./);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Personal key set');
    expect(await boxLines()).toContain(`This session: ${panelReason()}`);
  });
  it('says it once, under Details, on the Site\'s key', async () => {
    await mount(null);
    generate = hang;
    await act(async () => button('Generate').click());
    await act(async () => button('Cancel').click());
    await flush();
    await act(async () => indicator().focus());
    const box = container.querySelector('#status-anthropic');
    expect(box.querySelector('details').textContent).toContain(`This session: ${panelReason()}`);
    expect(box.textContent.split('This session:')).toHaveLength(2);
    expect(box.textContent).not.toMatch(OLD_TEXT);
  });
});
