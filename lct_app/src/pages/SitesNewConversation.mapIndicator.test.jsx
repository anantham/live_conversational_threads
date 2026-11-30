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
const pausedHealth = service => ({ service, enabled: true, available: false, reachable: false, allowance: 'unknown', capacity: 'paused',
  detail: 'Shared calls are paused: the shared budget setting is not valid.', checked_at: Date.now() });
const mapStatus = extra => ({ available: true, personal: true, audience: 'public', providers: {
  openrouter: { enabled: true, model: 'fixture/model', provider: 'Fixture', fallback_models: [] },
  anthropic: { enabled: true, model: 'claude-site', provider: 'Anthropic', fallback_models: [] } }, ...extra });

let root, host, health, otherHealth, status;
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
  otherHealth = service => json(healthy(service));
  vi.stubGlobal('fetch', vi.fn(async path => {
    if (path === '/api/cloud/health/openrouter') return health();
    if (path === '/api/cloud/map/status') return status();
    if (path.startsWith('/api/cloud/health/')) return otherHealth(path.split('/').at(-1));
    if (path === '/api/cloud/soniox/status') return json({ enabled: true, audience: 'public', max_session_seconds: 300 });
    if (path === '/api/cloud/files/status') return json({ enabled: true, configured: true, synthetic_only: true });
    return json({}, 404);
  }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
// jsdom has no dialog methods. They are put back only after the page is gone, because closing an open dialog uses them.
const dialogMethods = Object.fromEntries(['showModal', 'close'].map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]));
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  for (const [name, descriptor] of Object.entries(dialogMethods)) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
    else delete HTMLDialogElement.prototype[name];
  }
});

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

// Test intent (review round 9): a paused shared budget stops the Site's key in the same way a used-up one
// does, and leaves the visitor's own key alone in the same way. "Map making: Paused" is then as untrue as
// "Not available right now" was. No limit was reached, so the sentence must not say one was.
describe('the map indicator while the shared budget is paused', () => {
  beforeEach(() => { health = () => json(pausedHealth('openrouter')); });

  it('does not say map making is paused when the visitor\'s own key would serve', async () => {
    await mount(siteThenOwn);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Available with your key');
    const shown = await popover();
    expect(shown).toContain('Shared map making is paused on this Site. A map request will use your own key, which is also in your provider order.');
    expect(shown).not.toMatch(/Map making: Paused|shared limit|record audio/);
    expect(indicator().querySelector('span').className).not.toMatch(/amber|rose/);
    expect(calls('/api/cloud/map/status')).toHaveLength(1);
  });

  it('keeps "Paused" on a Site that does not accept personal keys', async () => {
    status = () => json(mapStatus({ shared_budget_available: false, personal: false }));
    await mount(siteThenOwn);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Paused');
  });

  it('keeps "Paused" with only the Site key in the order, and asks nothing more', async () => {
    await mount(siteOnly);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Paused');
    expect(calls('/api/cloud/map/status')).toHaveLength(0);
  });
});

describe('the map indicator with only the Site key in the order', () => {
  it('still says "Not available right now" for a used-up shared budget, and asks nothing more', async () => {
    await mount(siteOnly);
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Not available right now');
    expect(calls('/api/cloud/map/status')).toHaveLength(0);
  });
});

// Test intent (review round 9): one shared budget covers maps and live transcription. When it cannot be read
// the Site pauses both, so a visitor with no key of their own is told live transcription is closed and is
// offered audio only. The map indicator on that same page must not then say the transcript still works.
describe('the page while a paused shared budget has closed both shared services', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function () { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function () { this.open = false; } });
    vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } });
    health = () => json(pausedHealth('openrouter'));
    otherHealth = service => json(pausedHealth(service));
  });

  it('says nothing on the map indicator that the page contradicts', async () => {
    await mount(null);
    const page = host.textContent.replace(/\s+/g, ' ');
    expect(page).toContain('Live transcription is closed for now. Shared transcription is paused on this Site. You can still record audio.');
    expect(indicator().getAttribute('aria-label')).toBe('Map making: Paused');
    expect(await popover()).toBe('Map making: Paused Shared map making is paused on this Site. You can still record audio.');
    expect(host.textContent).not.toMatch(/transcript still work/);
    // What the page offers agrees with both sentences: audio only.
    await act(async () => [...host.querySelectorAll('button')].find(node => (node.getAttribute('aria-label') || node.textContent) === 'Start session').click());
    await flush(4);
    expect(host.querySelector('dialog').textContent).toContain('Record audio locally');
  });
});
