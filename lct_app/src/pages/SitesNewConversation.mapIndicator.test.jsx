// Test intent (review round 8, MIXED-INDICATOR): the map indicator follows the first provider in the
// visitor's order. With the Site's own key first and the visitor's own key later, a used-up shared budget
// stops only the Site's key: the request goes on with theirs. The indicator must not then say "Map making:
// Not available right now". It may say the visitor's key will be used only when the order's own status
// confirms that; at the attempt limit (which applies to every route), on a Site that does not accept
// personal keys, or when that status cannot be read, the old headline stays, because there it is true.
// The real page and the real indicator run; the Worker is a fetch stub with the documented shapes.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/cloud/localConversationStore.js', () => ({ readLocalConversation: async () => null, saveLocalConversation: async () => {}, readCachedAudioTranscript: async () => null }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => null }));
import SitesNewConversation from './SitesNewConversation.jsx';
import { SitesRuntimeContext } from '../contexts/SitesRuntimeContext';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const order = (chain, keys = {}) => ({ credentialsReady: true, keys,
  preferences: { speech: ['soniox'], map: chain.map(row => row.backend), models: {}, guidance: '', mapChain: chain } });
const siteThenOwn = order([{ backend: 'openrouter', model: '' }, { backend: 'anthropic', model: 'claude-synthetic' }], { anthropic: 'synthetic-own-key' });
const siteOnly = order([{ backend: 'openrouter', model: '' }]);
const healthy = service => ({ service, enabled: true, reachable: true, available: true, allowance: 'unknown', checked_at: Date.now(), detail: 'API responded.' });
const exhausted = detail => ({ service: 'openrouter', enabled: true, available: false, reachable: false, allowance: 'unknown', capacity: 'exhausted', detail, checked_at: Date.now() });
const mapStatus = extra => ({ available: true, personal: true, audience: 'public', providers: {
  openrouter: { enabled: true, model: 'fixture/model', provider: 'Fixture', fallback_models: [] },
  anthropic: { enabled: true, model: 'claude-site', provider: 'Anthropic', fallback_models: [] } }, ...extra });

let root, host, health, status;
const flush = async (times = 12) => { for (let i = 0; i < times; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); }); };
const indicator = () => host.querySelector('button[aria-label^="Map making"]');
const calls = path => fetch.mock.calls.filter(([url]) => url === path);
async function mount(runtime) {
  await act(async () => root.render(<SitesRuntimeContext.Provider value={runtime}><MemoryRouter initialEntries={['/new']}><SitesNewConversation /></MemoryRouter></SitesRuntimeContext.Provider>));
  await flush();
}
async function popover() {
  await act(async () => indicator().click());
  return [...host.querySelector('#status-openrouter').children].filter(node => node.tagName === 'P').map(node => node.textContent).join(' ');
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } }); vi.stubGlobal('MediaRecorder', class {});
  health = () => json(exhausted('The shared budget ($10.00) has been reached.'));
  status = () => json(mapStatus({ shared_budget_available: false }));
  vi.stubGlobal('fetch', vi.fn(async path => {
    if (path === '/api/cloud/health/openrouter') return health();
    if (path === '/api/cloud/map/status') return status();
    if (path.startsWith('/api/cloud/health/')) return json(healthy(path.split('/').at(-1)));
    if (path === '/api/cloud/soniox/status') return json({ enabled: true, audience: 'public', max_session_seconds: 300 });
    if (path === '/api/cloud/files/status') return json({ enabled: true, configured: true, synthetic_only: true });
    return json({}, 404);
  }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the map indicator with the Site key first and the visitor\'s own key later', () => {
  it('does not say map making is unavailable when the shared budget is used up and their key would serve', async () => {
    await mount(siteThenOwn);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Available with your key');
    const shown = await popover();
    expect(shown).toContain('The Site\'s own key has reached its shared limit. A map request will use your own key, which is also in your provider order.');
    expect(shown).not.toMatch(/Not available right now|Map making has reached its shared limit/);
    expect(indicator().querySelector('span').className).not.toMatch(/amber|rose/);
  });

  it('keeps "Not available right now" at the attempt limit, which applies to their key too', async () => {
    health = () => json(exhausted('The shared attempt limit has been reached.'));
    status = () => json(mapStatus({ available: false }));
    await mount(siteThenOwn);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Not available right now');
    expect(await popover()).toContain('Map making has reached its shared limit.');
  });

  it('keeps "Not available right now" on a Site that does not accept personal keys', async () => {
    status = () => json(mapStatus({ shared_budget_available: false, personal: false }));
    await mount(siteThenOwn);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Not available right now');
  });

  it('keeps "Not available right now" when the order\'s status cannot be read', async () => {
    status = () => json({ error: 'synthetic failure' }, 500);
    await mount(siteThenOwn);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Not available right now');
  });

  it('asks about the order only when the Site key is at a limit', async () => {
    health = () => json(healthy('openrouter'));
    await mount(siteThenOwn);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Available');
    expect(calls('/api/cloud/map/status')).toHaveLength(0);
  });

  it('picks the order up once the saved keys have been read', async () => {
    await mount({ ...siteThenOwn, credentialsReady: false });
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Not available right now');
    await mount(siteThenOwn);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Available with your key');
  });
});

describe('the map indicator with only the Site key in the order', () => {
  it('still says "Not available right now" for a used-up shared budget, and asks nothing more', async () => {
    await mount(siteOnly);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Not available right now');
    expect(calls('/api/cloud/map/status')).toHaveLength(0);
  });
});
