// Test intent (shared USD budget on the map panel; review round 8, MAP-PANEL-COPY):
// - when a set-up route cannot be used because of the Site's shared budget, the panel says so, instead of
//   the attempt-limit sentence ("unresolved attempts may need owner review"), which is untrue for a budget;
// - the personal-key sentence appears only when the Site says it accepts personal keys;
// - when capacity is the reason, the capacity sentence stays as it was.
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
    expect(sentences()).toMatch(/Shared generation capacity is unavailable\. Check setup again before retrying; unresolved attempts may need owner review\./);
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
