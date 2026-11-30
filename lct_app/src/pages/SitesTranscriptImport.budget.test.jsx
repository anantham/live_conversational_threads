// Test intent (shared USD budget on the transcript-import panel; review round 8, IMPORT-SILENT):
// - a set-up route that cannot be used shows a sentence beside the disabled "Build map": the shared budget
//   when that is the reason (with the personal-key sentence only on a Site that accepts personal keys),
//   otherwise capacity. Before, the panel showed nothing at all;
// - "Check again" reads setup again, so a budget that has come back enables the button without a reload.
// Latch (review round 8, STATUS-BAND, browser half): status can say yes for a run the budget then refuses
// (a long transcript reserves more than status tests). After such a refusal "Build map" stays disabled with
// the budget sentence until setup is checked again. A "budget_busy" refusal clears by itself and does not latch.
// The real browser client and the real pipeline run; the Worker is a fetch stub with the documented shapes.
// Synthetic words only.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../components/recording/RecordingConversationMap.jsx', () => ({ default: () => null }));
vi.mock('../components/recording/LiveConversationGraph.jsx', () => ({ default: () => null }));
vi.mock('../components/audit/MapAuditPanel.jsx', () => ({ default: () => null }));
vi.mock('../components/publish/PublishLinkPanel.jsx', () => ({ default: () => null }));
vi.mock('../services/cloud/pdfTranscriptReader.js', () => ({ readTranscriptFile: vi.fn() }));
const { MultiWindowPipelinePanel } = await import('./SitesTranscriptImport.jsx');
const { SitesRuntimeContext } = await import('../contexts/SitesRuntimeContext');

const source = { recordingId: 'synthetic-import', startedAt: 1, complete: true, finalTokens: [
  { text: 'Hello there.', speaker: 'S1', startMs: 0, endMs: 900 },
  { text: '\nWe discuss a synthetic community garden, then a reading group.', speaker: 'S2', startMs: 1000, endMs: 9000 } ] };
const parsed = { title: 'Garden plan', source, turns: [{ text: 'Hello there.' }, { text: 'We discuss.' }], wordCount: 12,
  speakers: ['S1', 'S2'], invitedEmails: [], mediaRefs: [], durationMs: 9000 };
const siteOnly = { credentialsReady: true, keys: {}, preferences: { map: ['openrouter'], models: {}, guidance: '', mapChain: [{ backend: 'openrouter', model: '' }] } };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const status = extra => ({ available: true, personal: true, audience: 'public',
  providers: { openrouter: { enabled: true, model: 'fixture/model', provider: 'Fixture', fallback_models: [] } }, ...extra });

let host, root, replies;
const flush = async (times = 12) => { for (let i = 0; i < times; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); }); };
const button = text => [...host.querySelectorAll('button')].find(node => node.textContent.includes(text));
const consent = () => host.querySelector('label input[type="checkbox"]');
const text = () => host.textContent.replace(/\s+/g, ' ');
const calls = path => fetch.mock.calls.filter(([url]) => url === path);
const NOTICE = /shared budget for this Site has been reached or is paused/;
// The notice paragraph alone. The alert and the run log of a refused run carry their own sentences.
const notice = () => [...host.querySelectorAll('p:not([role=alert])')].find(node => NOTICE.test(node.textContent))?.textContent || '';
async function mount(runtime = siteOnly) {
  await act(async () => root.render(<SitesRuntimeContext.Provider value={runtime}><MemoryRouter>
    <MultiWindowPipelinePanel parsed={parsed} onBundleReady={() => {}} /></MemoryRouter></SitesRuntimeContext.Provider>));
  await flush();
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  replies = {};
  vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async path => replies[path] ? replies[path]() : json({}, 404)));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the transcript-import panel says why "Build map" is disabled', () => {
  it('names the shared budget, and the personal key, on a Site that accepts personal keys', async () => {
    replies['/api/cloud/map/status'] = () => json(status({ shared_budget_available: false, personal: true }));
    await mount();
    await act(async () => consent().click());
    expect(button('Build map').disabled).toBe(true);
    expect(text()).toMatch(/shared budget for this Site has been reached or is paused/);
    expect(text()).toMatch(/personal API key in Settings is not affected/);
    expect(text()).not.toMatch(/capacity is unavailable/);
  });

  it('leaves the personal key out on a Site that does not accept personal keys', async () => {
    replies['/api/cloud/map/status'] = () => json(status({ shared_budget_available: false, personal: false }));
    await mount();
    expect(text()).toMatch(/shared budget for this Site has been reached or is paused/);
    expect(text()).not.toMatch(/personal API key in Settings is not affected/);
  });

  it('names capacity when capacity is the reason', async () => {
    replies['/api/cloud/map/status'] = () => json(status({ available: false }));
    await mount();
    await act(async () => consent().click());
    expect(button('Build map').disabled).toBe(true);
    expect(text()).toMatch(/Shared generation capacity is unavailable/);
    expect(text()).not.toMatch(/shared budget/);
  });

  it('shows neither sentence while the route is available', async () => {
    replies['/api/cloud/map/status'] = () => json(status({}));
    await mount();
    await act(async () => consent().click());
    expect(button('Build map').disabled).toBe(false);
    expect(text()).not.toMatch(/shared budget|capacity is unavailable/);
    expect(button('Check again')).toBeUndefined();
  });

  it('reads setup again on "Check again" and enables the button when the budget is back', async () => {
    let budgetOk = false;
    replies['/api/cloud/map/status'] = () => json(status({ shared_budget_available: budgetOk }));
    await mount();
    await act(async () => consent().click());
    expect(button('Build map').disabled).toBe(true);
    budgetOk = true;
    await act(async () => button('Check again').click());
    await flush();
    expect(calls('/api/cloud/map/status')).toHaveLength(2);
    expect(button('Build map').disabled).toBe(false);
    expect(text()).not.toMatch(/shared budget/);
  });
});

// Test intent (review round 9): "Check again" is the only way out of a disabled "Build map" without a reload,
// so it must be there whenever setup is unusable or could not be read, and it must not be pressable while it
// could mislead: a second press while a check is on its way, or a check during the visitor's own run, which
// the Worker would count as capacity in use.
describe('"Check again" on the transcript-import panel', () => {
  it('is offered when setup could not be read, and a good reply then enables the button', async () => {
    let reply = () => json({ error: 'synthetic failure' }, 500);
    replies['/api/cloud/map/status'] = () => reply();
    await mount();
    expect(text()).toMatch(/Could not check provider readiness\./);
    expect(button('Build map').disabled).toBe(true);
    reply = () => json(status({}));
    await act(async () => button('Check again').click());
    await flush();
    expect(text()).not.toMatch(/Could not check provider readiness\./);
    await act(async () => consent().click());
    expect(button('Build map').disabled).toBe(false);
    expect(button('Check again')).toBeUndefined();
  });

  it('cannot be pressed again while its check is on its way', async () => {
    let answer;
    replies['/api/cloud/map/status'] = () => json(status({ shared_budget_available: false }));
    await mount();
    replies['/api/cloud/map/status'] = () => new Promise(resolve => { answer = () => resolve(json(status({}))); });
    await act(async () => button('Check again').click());
    expect(button('Checking…').disabled).toBe(true);
    await act(async () => button('Checking…').click());
    await flush();
    expect(calls('/api/cloud/map/status')).toHaveLength(2);
    answer();
    await flush();
    expect(text()).not.toMatch(NOTICE);
    expect(button('Checking…')).toBeUndefined();
  });

  it('cannot be pressed during the visitor\'s own run', async () => {
    let finish;
    replies['/api/cloud/map/status'] = () => json(status({}));
    replies['/api/cloud/map/generate'] = () => new Promise(resolve => { finish = () => resolve(json({ error: 'server text', code: 'provider_refused', upstream_status: 400 }, 502)); });
    await mount();
    await act(async () => consent().click());
    await act(async () => button('Build map').click());
    await flush();
    // Saved keys are read again during the run; the Worker counts the run itself as capacity in use.
    replies['/api/cloud/map/status'] = () => json(status({ available: false }));
    await mount({ ...siteOnly, preferences: { ...siteOnly.preferences } });
    expect(button('Mapping…')).toBeDefined();
    expect(button('Check again').disabled).toBe(true);
    finish();
    await flush(20);
    expect(button('Check again').disabled).toBe(false);
  });
});

describe('the transcript-import panel after a run is refused for the shared budget', () => {
  const alertText = () => [...host.querySelectorAll('[role=alert]')].map(node => node.textContent).join(' ');
  async function refusedRun(refusal) {
    replies['/api/cloud/map/status'] = () => json(status({}));
    replies['/api/cloud/map/generate'] = () => json(...refusal);
    await mount();
    await act(async () => consent().click());
    expect(button('Build map').disabled).toBe(false);
    await act(async () => button('Build map').click());
    await flush(20);
  }

  it('stops inviting the same run and says why, until setup is checked again', async () => {
    await refusedRun([{ error: 'server text', code: 'budget_limit', personal_keys: true }, 429]);
    expect(alertText()).toMatch(/shared budget for this Site has been reached, so nothing was sent/);
    expect(button('Build map').disabled).toBe(true);
    // The notice keeps what setup said about personal keys; the alert's own sentence does not stand in for it.
    expect(notice()).toBe('The shared budget for this Site has been reached or is paused, so the Site\'s own key cannot make this map. A personal API key in Settings is not affected by this limit.');
    await act(async () => button('Build map').click());
    await flush();
    expect(calls('/api/cloud/map/generate')).toHaveLength(1);

    await act(async () => button('Check again').click());
    await flush();
    expect(button('Build map').disabled).toBe(false);
    expect(text()).not.toMatch(NOTICE);
    // The refused run's alert does not stay beside a button that invites the run again.
    expect(alertText()).toBe('');
  });

  // Saved keys are read again whenever a Settings tab refreshes them. That hands the panel a new order with
  // the same contents; a latch tied to the old one would be lost, and the next click would be refused again.
  it('still latches when saved keys are read again while the run is in progress', async () => {
    let refuse;
    replies['/api/cloud/map/status'] = () => json(status({}));
    replies['/api/cloud/map/generate'] = () => new Promise(resolve => { refuse = () => resolve(json({ error: 'server text', code: 'budget_limit' }, 429)); });
    await mount();
    await act(async () => consent().click());
    await act(async () => button('Build map').click());
    await flush();
    expect(calls('/api/cloud/map/generate')).toHaveLength(1);
    await mount({ ...siteOnly, preferences: { ...siteOnly.preferences } });
    refuse();
    await flush(20);
    expect(alertText()).toMatch(/shared budget for this Site has been reached, so nothing was sent/);
    // Permission is asked again for a re-read order; with it, the button still does not invite the same run.
    await act(async () => consent().click());
    expect(consent().checked).toBe(true);
    expect(button('Build map').disabled).toBe(true);
    expect(text()).toMatch(NOTICE);
  });

  // The refusal belongs to the order that was sent. An order saved meanwhile that runs on the visitor's own
  // key is not held back by it: the shared budget does not apply to that key.
  it('does not carry the latch over to a different order saved while the run was in progress', async () => {
    let refuse;
    replies['/api/cloud/map/status'] = () => json(status({}));
    replies['/api/cloud/map/generate'] = () => new Promise(resolve => { refuse = () => resolve(json({ error: 'server text', code: 'budget_limit' }, 429)); });
    await mount();
    await act(async () => consent().click());
    await act(async () => button('Build map').click());
    await flush();
    await mount({ credentialsReady: true, keys: { openrouter: 'synthetic-own-key' },
      preferences: { map: ['openrouter'], models: {}, guidance: '', mapChain: [{ backend: 'openrouter', model: 'vendor/own-model' }] } });
    refuse();
    await flush(20);
    await act(async () => consent().click());
    expect(button('Build map').disabled).toBe(false);
    expect(text()).not.toMatch(NOTICE);
  });

  it('latches on a paused budget too', async () => {
    await refusedRun([{ error: 'server text', code: 'budget_invalid' }, 503]);
    expect(alertText()).toMatch(/paused/);
    expect(button('Build map').disabled).toBe(true);
    expect(text()).toMatch(NOTICE);
  });

  it('does not latch when other shared requests hold part of the budget, because waiting helps', async () => {
    await refusedRun([{ error: 'server text', code: 'budget_busy' }, 429]);
    expect(alertText()).toMatch(/Other shared requests are in progress/);
    expect(button('Build map').disabled).toBe(false);
    expect(text()).not.toMatch(NOTICE);
  });
});
