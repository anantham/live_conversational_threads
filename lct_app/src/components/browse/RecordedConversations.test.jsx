// @vitest-environment jsdom
// Test intent: mount/retry never contacts the helper; only explicit connection may
// probe/list. Helper refusal never lists/fetches or reconnects automatically.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import RecordedConversations from './RecordedConversations.jsx';
const local = vi.hoisted(() => ({ fail: false }));
vi.mock('../../services/cloud/localConversationStore.js', () => ({
  listLocalConversations: async () => { if (local.fail) throw new Error('Synthetic browser storage failure'); return []; }, deleteLocalConversation: vi.fn(),
}));
let root, host;
beforeEach(() => {
  local.fail = false;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const response = body => ({ ok: true, json: async () => body });
async function mount() { await act(async () => root.render(<MemoryRouter><RecordedConversations /></MemoryRouter>)); }
async function connect() { await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent.includes('Connect TalkMap Mac library')).click()); }
it('contacts nothing on mount and lists only after explicit successful connection', async () => {
  const calls = [];
  vi.stubGlobal('fetch', async url => {
    calls.push(url);
    if (url.endsWith('/health')) return response({ ok: true, service: 'TalkMap' });
    if (url.endsWith('/sessions')) return response({ sessions: [{ id: 'synthetic-1', title: 'Synthetic Mac session', updatedAt: '2026-12-12T00:00:00Z', utteranceCount: 2, threadCount: 1 }] });
    throw new Error(`Unexpected synthetic request: ${url}`);
  });
  await mount(); await mount(); expect(calls).toEqual([]);
  await connect();
  expect(calls).toEqual(['http://127.0.0.1:8789/health', 'http://127.0.0.1:8789/api/v1/sessions']);
  expect(host.textContent).toContain('Synthetic Mac session');
  expect(host.textContent).toContain('Refresh TalkMap Mac library');
  await mount(); expect(calls).toHaveLength(2);
});
it('on helper refusal probes once without listing/opening or automatic reconnect', async () => {
  const calls = [];
  vi.stubGlobal('fetch', async url => { calls.push(url); return response({ ok: false }); });
  await mount(); expect(calls).toEqual([]);
  await connect(); expect(host.textContent).toContain('TalkMap Mac helper is unavailable');
  await mount(); expect(calls).toEqual(['http://127.0.0.1:8789/health']);
});

it('retrying browser-local storage never contacts the helper', async () => {
  const fetchImpl = vi.fn(); vi.stubGlobal('fetch', fetchImpl);
  local.fail = true;
  await mount();
  expect(host.textContent).toContain('Could not read recordings saved in this browser');
  local.fail = false;
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Retry local library').click());
  expect(host.textContent).toContain('No recordings saved here yet');
  expect(fetchImpl).not.toHaveBeenCalled();
});
