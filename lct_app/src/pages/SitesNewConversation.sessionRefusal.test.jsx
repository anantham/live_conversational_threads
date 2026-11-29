// Test intent (review round 8, LIVE-COPY): on the live recording page a refused transcription session must
// tell the visitor why. The page used to show "Recording authorization failed." for a used-up shared budget,
// a paused one and a missing sign-in alike. The real recording session and the real session client run here;
// the Worker is a fetch stub with the documented refusal shapes, the microphone is synthetic, and nothing
// leaves the process.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/cloud/localConversationStore.js', () => ({ readLocalConversation: async () => null, saveLocalConversation: async () => {}, readCachedAudioTranscript: async () => null }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => null }));
import SitesNewConversation from './SitesNewConversation.jsx';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const dialogMethods = Object.fromEntries(['showModal', 'close'].map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]));
let root, host, session, track;
const flush = async (times = 12) => { for (let i = 0; i < times; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); }); };
const button = name => [...host.querySelectorAll('button')].find(node => (node.getAttribute('aria-label') || node.textContent) === name);
const click = async name => { await act(async () => button(name).click()); await flush(4); };
const alerts = () => [...host.querySelectorAll('[role=alert]')].map(node => node.textContent);

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function () { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function () { this.open = false; } });
  track = { stop: vi.fn(), label: 'Synthetic microphone' };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track], getAudioTracks: () => [track] })) } });
  vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } });
  session = () => json({ error: 'server text', code: 'something_else' }, 500);
  vi.stubGlobal('fetch', vi.fn(async path => {
    if (path === '/api/cloud/soniox/session') return session();
    if (path === '/api/cloud/soniox/status') return json({ enabled: true, audience: 'public', max_session_seconds: 300 });
    if (path === '/api/cloud/files/status') return json({ enabled: true, configured: true, synthetic_only: true });
    if (path.startsWith('/api/cloud/health/')) return json({ service: path.split('/').at(-1), enabled: true, reachable: true, available: true, allowance: 'unknown', checked_at: Date.now(), detail: 'API responded.' });
    return json({}, 404);
  }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
  for (const [name, descriptor] of Object.entries(dialogMethods)) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
    else delete HTMLDialogElement.prototype[name];
  }
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

async function startTranscription() {
  await act(async () => root.render(<MemoryRouter initialEntries={['/new']}><SitesNewConversation /></MemoryRouter>));
  await flush();
  await click('Start session');
  await act(async () => host.querySelector('dialog input[type=checkbox]').click());
  await click('Start transcription');
  await flush();
}

describe('a refused transcription session on the live recording page', () => {
  it.each([
    ['the shared budget is used up', () => json({ error: 'server text', code: 'budget_limit' }, 429), /shared budget for this Site has been reached\. No audio was sent for this attempt\./],
    ['the shared budget is paused', () => json({ error: 'server text', code: 'budget_unavailable' }, 503), /shared transcription is paused because the shared budget for this Site is not set up correctly/],
    ['other shared requests hold part of the budget', () => json({ error: 'server text', code: 'budget_busy' }, 429), /other shared requests in progress are holding part of the shared budget/],
    ['sign-in is required', () => json({ error: 'server text', code: 'sign_in' }, 401), /Recording requires sign-in for this transcription test\./],
  ])('tells the visitor that %s', async (_name, reply, sentence) => {
    session = reply;
    await startTranscription();
    expect(fetch.mock.calls.filter(([path]) => path === '/api/cloud/soniox/session')).toHaveLength(1);
    expect(alerts().join(' ')).toMatch(sentence);
    expect(alerts().join(' ')).not.toMatch(/server text|^Recording authorization failed\.$/);
    // The indicator's account of the failed attempt carries the same reason.
    await act(async () => host.querySelector('button[aria-controls="status-soniox"]').click());
    expect(host.querySelector('#status-soniox').textContent).toMatch(sentence);
    expect(track.stop).toHaveBeenCalled();
  });

  it('keeps the general sentence when the request itself fails', async () => {
    session = () => { throw new TypeError('fetch failed: private detail'); };
    await startTranscription();
    expect(alerts()).toEqual(['Recording authorization failed.']);
  });
});
