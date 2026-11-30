// Test intent (shared USD budget on the map panel; review round 8, MAP-PANEL-COPY):
// - when a set-up route cannot be used because of the Site's shared budget, the panel says so, instead of
//   the attempt-limit sentence ("unresolved attempts may need owner review"), which is untrue for a budget;
// - the personal-key sentence appears only when the Site says it accepts personal keys;
// - when capacity is the reason, the capacity sentence says so and that the page checks again by itself.
// Latch (review round 8, STATUS-BAND, browser half): status tests the smallest request, so it can say yes for
// a request the budget then refuses. After such a refusal the panel stops inviting the same call (button
// disabled, budget sentence shown) until setup is checked again. A "budget_busy" refusal and an admission
// refusal clear by themselves, so they must not latch.
// Count (review round 8, REFUSAL-CONTEXT b): a click the shared budget refuses, for good or because other
// requests hold it, sent nothing and the Worker counted no attempt. The panel's own count of attempts must
// agree, or the alert says "no attempt was counted" beside "3 attempts used" and six refused clicks lock
// "Update map while I speak". A failure the Worker did count still counts here.
// Synthetic words and settings only; the Worker is a fetch stub that answers with the documented status shapes.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RecordingConversationMap from './RecordingConversationMap.jsx';
import { SitesRuntimeContext } from '../../contexts/SitesRuntimeContext';

const source = { recordingId: '00000000-0000-4000-8000-0000000000ab', startedAt: 1, complete: true, finalTokens: [
  { text: 'Hello there.', speaker: 'S1', startMs: 0, endMs: 900 },
  { text: ' We discuss a synthetic community garden, then a reading group.', speaker: 'S2', startMs: 1000, endMs: 9000 },
] };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const siteOnly = { credentialsReady: true, keys: {}, preferences: { map: ['openrouter'], models: {}, guidance: '', mapChain: [{ backend: 'openrouter', model: '' }] } };
const orderedStatus = extra => ({ available: true, personal: true, audience: 'public',
  providers: { openrouter: { enabled: true, model: 'fixture/model', provider: 'Fixture', fallback_models: [] } }, ...extra });
const providerStatus = extra => ({ backend: 'openrouter', enabled: true, available: true, configured: true, schema_ready: true,
  audience: 'public', model: 'fixture/model', provider: 'Fixture', fallback_models: [], ...extra });

let root, container, replies;
const flush = async (times = 12) => { for (let i = 0; i < times; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); }); };
const sentences = () => [...container.querySelectorAll('p')].map(node => node.textContent).join('\n');
const alertText = () => container.querySelector('[role=alert]')?.textContent || '';
const permission = () => [...container.querySelectorAll('label')].find(node => node.textContent.includes('I have permission')).querySelector('input');
const generateCalls = path => fetch.mock.calls.filter(([url]) => url === path);
const NOTICE = /shared budget for this Site has been reached or is paused/;
// The notice paragraph alone. The alert of a refused request is a different paragraph with its own sentences.
const notice = () => [...container.querySelectorAll('p:not([role=alert])')].find(node => NOTICE.test(node.textContent))?.textContent || '';
const button = text => [...container.querySelectorAll('button')].find(node => node.textContent.includes(text));
async function mount(runtime) {
  await act(async () => root.render(<SitesRuntimeContext.Provider value={runtime}><MemoryRouter>
    <RecordingConversationMap source={source} saving={false} onPrivateSave={() => {}} onGeneratingChange={() => {}} />
  </MemoryRouter></SitesRuntimeContext.Provider>));
  await flush();
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  replies = {};
  vi.stubGlobal('fetch', vi.fn(async path => replies[path] ? replies[path]() : json({}, 404)));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe('the map panel says why a set-up route is unavailable', () => {
  it('names the shared budget, and the personal key, when the Site accepts personal keys', async () => {
    replies['/api/cloud/map/status'] = () => json(orderedStatus({ shared_budget_available: false, personal: true }));
    await mount(siteOnly);
    expect(sentences()).toMatch(/shared budget for this Site has been reached or is paused/);
    expect(sentences()).toMatch(/personal API key in Settings is not affected/);
    expect(sentences()).not.toMatch(/unresolved attempts|capacity is unavailable/);
    expect(button('Generate conversation map').disabled).toBe(true);
    // The whole notice, with the way out of it: the button it names is on the panel and can be pressed.
    expect(notice()).toBe('The shared budget for this Site has been reached or is paused, so the Site\'s own key cannot make this map. A personal API key in Settings is not affected by this limit. Use “Retry generation setup” to check again.');
    expect(button('Retry generation setup').disabled).toBe(false);
  });

  it('leaves the personal key out when the Site does not accept personal keys', async () => {
    replies['/api/cloud/map/status'] = () => json(orderedStatus({ shared_budget_available: false, personal: false }));
    await mount(siteOnly);
    expect(sentences()).toMatch(/shared budget for this Site has been reached or is paused/);
    expect(sentences()).not.toMatch(/personal API key/);
  });

  it('keeps the capacity sentence when capacity is the reason', async () => {
    replies['/api/cloud/map/status'] = () => json(orderedStatus({ available: false, shared_budget_available: true }));
    await mount(siteOnly);
    expect(sentences()).toMatch(/Shared generation capacity is unavailable\. This page checks again by itself; unresolved attempts may need owner review\./);
    expect(sentences()).not.toMatch(/shared budget/);
    expect(button('Generate conversation map').disabled).toBe(true);
  });

  it('says nothing of the kind while the route is available', async () => {
    replies['/api/cloud/map/status'] = () => json(orderedStatus({}));
    await mount(siteOnly);
    expect(sentences()).not.toMatch(/shared budget|capacity is unavailable/);
  });

  it('names the shared budget on a provider route\'s own status, with no personal-key sentence', async () => {
    replies['/api/cloud/openrouter/status'] = () => json(providerStatus({ available: false, shared_budget_available: false,
      message: 'The shared budget ($10.00) has been reached.' }));
    await mount(null);
    expect(sentences()).toMatch(/shared budget for this Site has been reached or is paused/);
    expect(sentences()).not.toMatch(/personal API key|unresolved attempts/);
    expect(button('Generate conversation map').disabled).toBe(true);
  });

  it('keeps the capacity sentence on a provider route whose budget is fine', async () => {
    replies['/api/cloud/openrouter/status'] = () => json(providerStatus({ available: false, shared_budget_available: true }));
    await mount(null);
    expect(sentences()).toMatch(/Shared generation capacity is unavailable/);
    expect(sentences()).not.toMatch(/shared budget/);
  });
});

describe('the map panel after a request is refused for the shared budget', () => {
  async function refusedClick(runtime, generatePath, statusPath, statusReply, refusal) {
    replies[statusPath] = statusReply;
    replies[generatePath] = () => json(...refusal);
    await mount(runtime);
    await act(async () => permission().click());
    expect(button('Generate conversation map').disabled).toBe(false);
    await act(async () => button('Generate conversation map').click());
    await flush();
  }

  it('stops inviting the same call and says why, until setup is checked again', async () => {
    await refusedClick(siteOnly, '/api/cloud/map/generate', '/api/cloud/map/status', () => json(orderedStatus({})),
      [{ error: 'server text', code: 'budget_limit', personal_keys: true }, 429]);
    expect(alertText()).toMatch(/shared budget for this Site has been reached, so nothing was sent/);
    expect(button('Generate conversation map').disabled).toBe(true);
    // The notice keeps what setup said about personal keys; the alert's own sentence does not stand in for it.
    expect(notice()).toMatch(/personal API key in Settings is not affected/);
    expect(notice()).toMatch(/Use “Retry generation setup” to check again\./);
    // A disabled button sends nothing: one request in all.
    await act(async () => button('Generate conversation map').click());
    await flush();
    expect(generateCalls('/api/cloud/map/generate')).toHaveLength(1);

    await act(async () => button('Retry generation setup').click());
    await flush();
    expect(generateCalls('/api/cloud/map/status')).toHaveLength(2);
    expect(button('Generate conversation map').disabled).toBe(false);
    expect(sentences()).not.toMatch(NOTICE);
  });

  it.each(['budget_invalid', 'budget_unavailable'])('latches on a paused budget too (%s)', async code => {
    await refusedClick(siteOnly, '/api/cloud/map/generate', '/api/cloud/map/status', () => json(orderedStatus({})),
      [{ error: 'server text', code }, 503]);
    expect(alertText()).toMatch(/paused/);
    expect(button('Generate conversation map').disabled).toBe(true);
    expect(sentences()).toMatch(NOTICE);
  });

  it('latches on a provider route as well', async () => {
    await refusedClick(null, '/api/cloud/openrouter/generate', '/api/cloud/openrouter/status', () => json(providerStatus({})),
      [{ error: 'server text', code: 'budget_limit' }, 429]);
    expect(button('Generate conversation map').disabled).toBe(true);
    expect(sentences()).toMatch(NOTICE);
    expect(sentences()).not.toMatch(/personal API key/);
  });

  it.each([
    ['other shared requests hold part of the budget', { error: 'server text', code: 'budget_busy' }, /Other shared requests are in progress/],
    ['admission refuses', { error: 'server text', code: 'attempt_limit' }, /shared generation limit is reached or another attempt is starting/],
  ])('does not latch when %s, because waiting helps', async (_name, body, sentence) => {
    await refusedClick(siteOnly, '/api/cloud/map/generate', '/api/cloud/map/status', () => json(orderedStatus({})), [body, 429]);
    expect(alertText()).toMatch(sentence);
    expect(button('Generate conversation map').disabled).toBe(false);
    expect(sentences()).not.toMatch(NOTICE);
  });
});

describe('the panel\'s own count of attempts', () => {
  const automatic = () => container.querySelector('input[aria-label="Update map while I speak"]');
  async function start(refusal) {
    replies['/api/cloud/map/status'] = () => json(orderedStatus({}));
    replies['/api/cloud/map/generate'] = () => json(...refusal);
    await mount(siteOnly);
    await act(async () => permission().click());
  }
  const clickGenerate = async () => { await act(async () => button('Generate conversation map').click()); await flush(); };

  it('does not count clicks refused because other shared requests hold the budget', async () => {
    await start([{ error: 'server text', code: 'budget_busy' }, 429]);
    for (let click = 0; click < 6; click++) await clickGenerate();
    expect(generateCalls('/api/cloud/map/generate')).toHaveLength(6);
    expect(sentences()).not.toMatch(/attempts used|Automatic updates have reached their limit/);
    expect(automatic().disabled).toBe(false);
  });

  it('does not count clicks refused for a used-up budget, even over six setup checks', async () => {
    await start([{ error: 'server text', code: 'budget_limit' }, 429]);
    for (let click = 0; click < 6; click++) {
      await clickGenerate();
      // The refusal latches; checking setup again (which still says yes) invites the next click.
      await act(async () => button('Retry generation setup').click());
      await flush();
    }
    expect(generateCalls('/api/cloud/map/generate')).toHaveLength(6);
    expect(sentences()).not.toMatch(/attempts used|Automatic updates have reached their limit/);
    expect(automatic().disabled).toBe(false);
  });

  // The Worker's admission refusal (a 429 without a budget code) covers its attempt limit, where the attempt
  // may be counted, so the panel keeps counting it. Only the two shared-budget refusals are taken back.
  it('still counts a click the Worker\'s admission refused', async () => {
    await start([{ error: 'server text', code: 'attempt_limit' }, 429]);
    await clickGenerate();
    expect(alertText()).toMatch(/shared generation limit is reached or another attempt is starting/);
    expect(sentences()).toMatch(/1 attempts used\./);
    for (let click = 0; click < 5; click++) await clickGenerate();
    expect(generateCalls('/api/cloud/map/generate')).toHaveLength(6);
    expect(sentences()).toMatch(/Automatic updates have reached their limit/);
    expect(automatic().disabled).toBe(true);
  });

  it('still counts a failure the Worker counted', async () => {
    await start([{ error: 'server text', code: 'provider_refused', upstream_status: 500 }, 502]);
    await clickGenerate();
    expect(alertText()).toMatch(/the attempt remains counted/);
    expect(sentences()).toMatch(/1 attempts used\./);
    for (let click = 0; click < 5; click++) await clickGenerate();
    expect(sentences()).toMatch(/Automatic updates have reached their limit/);
    expect(automatic().disabled).toBe(true);
  });
});
