// @vitest-environment jsdom
// Test intent:
// - Displays Shared M5 Library sessions alongside browser-saved recordings with clear M5 Library · Tailscale badge.
// - Opens an M5 session by fetching both its `.threads` artifact and its audio blob (when hasAudio is true),
//   attaching `audioFile` in `/view` navigation state for iPad playback.
// - Supports inline Rename (PATCH /api/v1/sessions/:id) and Move to Trash (DELETE /api/v1/sessions/:id) with Bearer auth.
// - Does not make background network requests when no M5 Bridge token is saved; gracefully surfaces Token Required and Offline states.

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions');
});

import RecordedConversations from './RecordedConversations.jsx';
import { SitesRuntimeContext } from '../../contexts/SitesRuntimeContext.js';

vi.mock('../../services/cloud/localConversationStore.js', () => ({
  listLocalConversations: vi.fn(async () => [
    { id: 'local-1', title: 'Browser Recording', updatedAt: Date.UTC(2026, 11, 16, 8, 0, 0), stage: 'stopped' },
  ]),
  deleteLocalConversation: vi.fn(async () => {}),
}));

const BRIDGE = 'https://adityas-macbook-pro.tail4741ad.ts.net:5449';
const TOKEN = 'm5-library-token';

const VALID_THREADS = {
  format: 'lct.threads',
  format_version: 2,
  conversation_id: 'm5-sess-1',
  conversation_title: 'Design Review',
  recorded_at: '2026-12-16T09:00:00Z',
  utterances: [{ id: 'u-1', speaker_id: '1', sequence_number: 1, text: 'Let us ship the bridge.' }],
  graph_data: [{ id: 'm1', semantic_level: 1, semantic_type: 'chunk', node_name: 'Bridge', summary: 'Ship bridge', source_ref: { utterance_ids: ['u-1'] } }],
  edges: [],
  edge_schema: { version: 1, directed: true, endpoint_space: 'graph_data.id' },
  conversation_threads: [],
};

let root, container, lastViewState;

function ViewProbe() {
  const loc = useLocation();
  lastViewState = loc.state;
  return <div data-testid="view-probe">{loc.state?.sourceName}</div>;
}

function renderWithRuntime(runtimeValue) {
  return act(async () => {
    root.render(
      <SitesRuntimeContext.Provider value={runtimeValue}>
        <MemoryRouter initialEntries={['/browse']}>
          <Routes>
            <Route path="/browse" element={<RecordedConversations />} />
            <Route path="/view" element={<ViewProbe />} />
            <Route path="/settings/runtime" element={<div>Settings</div>} />
          </Routes>
        </MemoryRouter>
      </SitesRuntimeContext.Provider>,
    );
  });
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  lastViewState = null;
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('RecordedConversations Shared M5 Library', () => {
  it('stays quiet on mount without a saved bridge token and connects only on explicit click', async () => {
    await renderWithRuntime({
      credentialsReady: true,
      preferences: { talkMapBridgeUrl: BRIDGE },
      keys: {},
    });
    expect(container.textContent).toContain('Browser Recording');
    expect(fetch).not.toHaveBeenCalled();

    fetch.mockResolvedValueOnce(Response.json({
      ok: true,
      service: 'TalkMap',
      authRequired: true,
      authenticated: false,
    }));
    const connectBtn = [...container.querySelectorAll('button')].find(b => b.textContent.includes('Connect M5 Library'));
    await act(async () => connectBtn.click());
    expect(container.textContent).toContain('Token Required');
    expect(container.textContent).toContain('Add token in Settings');
  });

  it('loads M5 sessions when authenticated, opens .threads with the fetched audio file attached, renames, and trashes', async () => {
    const calls = [];
    fetch.mockImplementation(async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || 'GET', auth: init.headers?.Authorization, body: init.body });
      if (url === `${BRIDGE}/health`) {
        return Response.json({ ok: true, service: 'TalkMap', version: '0.4.0', authRequired: true, authenticated: true });
      }
      if (url === `${BRIDGE}/api/v1/sessions` && init.method === 'GET') {
        return Response.json({
          sessions: [
            { id: 'm5-sess-1', title: 'Design Review', startedAt: '2026-12-16T09:00:00Z', durationSeconds: 95, utteranceCount: 12, threadCount: 2, hasAudio: true },
            { id: 'm5-sess-2', title: 'Quick Note', startedAt: '2026-12-16T10:00:00Z', durationSeconds: 20, utteranceCount: 3, threadCount: 0, hasAudio: false },
          ],
        });
      }
      if (url === `${BRIDGE}/api/v1/sessions/m5-sess-1` && init.method === 'PATCH') {
        return Response.json({ ok: true, id: 'm5-sess-1', title: 'Design Review v2' });
      }
      if (url === `${BRIDGE}/api/v1/sessions/m5-sess-2` && init.method === 'DELETE') {
        return Response.json({ ok: true, id: 'm5-sess-2', trashed: true });
      }
      if (url === `${BRIDGE}/api/v1/sessions/m5-sess-1.threads`) {
        return Response.json(VALID_THREADS);
      }
      if (url === `${BRIDGE}/api/v1/sessions/m5-sess-1/audio`) {
        return new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46]), { status: 200, headers: { 'Content-Type': 'audio/wav' } });
      }
      return new Response('not found', { status: 404 });
    });

    await renderWithRuntime({
      credentialsReady: true,
      preferences: { talkMapBridgeUrl: BRIDGE },
      keys: { talkmap_bridge: TOKEN },
    });

    expect(container.textContent).toContain('M5 Library · Tailscale');
    expect(container.textContent).toContain('Design Review');
    expect(container.textContent).toContain('Quick Note');

    // Rename m5-sess-1
    const renameBtn = container.querySelector('button[aria-label="Rename Design Review"]');
    await act(async () => renameBtn.click());
    const input = container.querySelector('input[aria-label="New title for Design Review"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Design Review v2');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const saveTitleBtn = container.querySelector('button[aria-label="Save title"]');
    await act(async () => saveTitleBtn.click());
    expect(container.textContent).toContain('Design Review v2');
    expect(calls.find(c => c.method === 'PATCH')).toMatchObject({
      url: `${BRIDGE}/api/v1/sessions/m5-sess-1`,
      auth: `Bearer ${TOKEN}`,
      body: JSON.stringify({ title: 'Design Review v2' }),
    });

    // Move m5-sess-2 to Trash
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const trashBtn = container.querySelector('button[aria-label="Move Quick Note to M5 Trash"]');
    await act(async () => trashBtn.click());
    expect(container.querySelector('button[aria-label="Move Quick Note to M5 Trash"]')).toBeNull();
    expect(container.textContent).toContain('Moved “Quick Note” to macOS Trash on M5.');
    expect(calls.find(c => c.method === 'DELETE')).toMatchObject({
      url: `${BRIDGE}/api/v1/sessions/m5-sess-2`,
      auth: `Bearer ${TOKEN}`,
    });

    // Open m5-sess-1 and verify audioFile is attached for /view playback
    const openBtn = [...container.querySelectorAll('button')].find(b => b.textContent.includes('Design Review v2'));
    await act(async () => openBtn.click());
    expect(lastViewState?.threadsBundle?.conversation_id).toBe('m5-sess-1');
    expect(lastViewState?.audioFile).toBeTruthy();
    expect(lastViewState?.audioFile?.type).toBe('audio/wav');
  });
});

// A new pairing must not inherit any controls or delayed audio from the old library.
it('clears the old session and ignores an in-flight open when the bridge changes', async () => {
  let deliver;
  const pending = new Promise(resolve => { deliver = resolve; });
  fetch.mockImplementation(async url => {
    if (url === BRIDGE + '/health') return Response.json({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true });
    if (url === BRIDGE + '/api/v1/sessions') return Response.json({ sessions: [{ id: 'm5-sess-1', title: 'Prior library', hasAudio: true }] });
    if (url === BRIDGE + '/api/v1/sessions/m5-sess-1.threads') return pending;
    throw new Error('Unexpected request');
  });
  await renderWithRuntime({ preferences: { talkMapBridgeUrl: BRIDGE }, keys: { talkmap_bridge: TOKEN } });
  await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent.includes('Prior library')).click());
  expect(fetch.mock.calls.at(-1)[0]).toContain('m5-sess-1.threads');
  await renderWithRuntime({ preferences: { talkMapBridgeUrl: 'http://127.0.0.1:8789' }, keys: {} });
  expect(container.textContent).not.toContain('Prior library');
  await act(async () => deliver(Response.json(VALID_THREADS)));
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/audio'))).toBe(false);
  expect(lastViewState).toBeNull();
});

// A reachable local app must never substitute its sessions for the selected library.
it.each(['offline', 'locked'])('keeps an %s remote selection on localhost without credentials', async state => {
  expect(location.hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  fetch.mockImplementation(async url => {
    if (url === BRIDGE + '/health') {
      if (state === 'offline') throw new TypeError('offline');
      return Response.json({ ok: true, service: 'TalkMap', authRequired: true, authenticated: false });
    }
    if (url === 'http://127.0.0.1:8789/health') return Response.json({ ok: true, service: 'TalkMap', authRequired: false });
    return Response.json({ sessions: [{ id: 'wrong', title: 'Wrong library' }] });
  });
  await renderWithRuntime({ preferences: { talkMapBridgeUrl: BRIDGE }, keys: {} });
  await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent.includes('Connect M5 Library')).click());
  expect(container.textContent).not.toContain('Wrong library');
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([BRIDGE + '/health']);
  expect(container.textContent).toContain(state === 'offline' ? 'M5 Offline' : 'Token Required');
});

// Test intent: a library that could not be listed is never shown as empty, and an unconfirmed
// Trash or rename leaves the row in place and re-reads the library from the Mac.
describe('M5 library failures are reported, not hidden', () => {
  const runtime = { credentialsReady: true, preferences: { talkMapBridgeUrl: BRIDGE }, keys: { talkmap_bridge: TOKEN } };
  const health = () => Response.json({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true });

  it.each([
    [() => new Response('<html>', { status: 200 })],
    [() => Response.json({ ok: true })],
    [() => Response.json({ ok: false }, { status: 500 })],
    [() => Response.json({ ok: false, error: 'library_unavailable', sessions: [] })],
    [() => Response.json({ sessions: [{ title: 'Missing identity' }] })],
  ])('says the list is unavailable instead of empty (%#)', async reply => {
    fetch.mockImplementation(async url => (url === `${BRIDGE}/health` ? health() : reply()));
    await renderWithRuntime(runtime);
    expect(container.textContent).toContain('did not return its library list');
    expect(container.textContent).not.toContain('No conversations in your M5 TalkMap library yet');
  });

  it.each([
    ['a lost connection', () => { throw new TypeError('Failed to fetch'); }],
    ['an unconfirmed receipt', () => Response.json({ ok: false, error: 'trash failed' })],
  ])('re-reads the library after %s, because the Trash may or may not have happened', async (label, reply) => {
    let lists = 0;
    fetch.mockImplementation(async (url, init = {}) => {
      if (url === `${BRIDGE}/health`) return health();
      if (url === `${BRIDGE}/api/v1/sessions` && (init.method || 'GET') === 'GET') {
        lists += 1;
        return Response.json({ sessions: [{ id: 'm5-sess-2', title: 'Quick Note', hasAudio: false }] });
      }
      if (init.method === 'DELETE') return reply();
      return new Response('not found', { status: 404 });
    });
    await renderWithRuntime(runtime);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await act(async () => container.querySelector('button[aria-label="Move Quick Note to M5 Trash"]').click());
    await act(async () => {});
    expect(lists).toBe(2);
  });

  it('keeps a session whose Trash was not confirmed and re-reads the library', async () => {
    let lists = 0;
    fetch.mockImplementation(async (url, init = {}) => {
      if (url === `${BRIDGE}/health`) return health();
      if (url === `${BRIDGE}/api/v1/sessions` && (init.method || 'GET') === 'GET') {
        lists += 1;
        return Response.json({ sessions: [{ id: 'm5-sess-2', title: 'Quick Note', hasAudio: false }] });
      }
      if (init.method === 'DELETE') return Response.json({ ok: false, error: 'trash failed' });
      return new Response('not found', { status: 404 });
    });
    await renderWithRuntime(runtime);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await act(async () => container.querySelector('button[aria-label="Move Quick Note to M5 Trash"]').click());
    await act(async () => {});
    expect(container.querySelector('button[aria-label="Move Quick Note to M5 Trash"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Moved “Quick Note”');
    expect(container.textContent).toContain('did not confirm the move to Trash');
    expect(lists).toBe(2);
  });
});
