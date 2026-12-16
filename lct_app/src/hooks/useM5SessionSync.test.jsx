// @vitest-environment jsdom
// Test intent:
// - When a recording finishes (`stage='stopped'`, `quiet=false`) and an M5 Bridge Bearer token is saved,
//   probes the M5 bridge and syncs the `.threads` artifact (`POST /api/v1/sessions`) and audio
//   (`PUT /api/v1/sessions/:id/audio`) non-blockingly.
// - Never syncs quiet (already-saved `?local=`) recordings on open, and degrades gracefully when M5 is offline.

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions');
});

import { useM5SessionSync } from './useM5SessionSync.js';

const BRIDGE = 'https://adityas-macbook-pro.tail4741ad.ts.net:5449';
const TOKEN = 'm5-sync-token';

function Harness(props) {
  const { syncStatus } = useM5SessionSync(props);
  return <div data-state={syncStatus.state}>{syncStatus.message}</div>;
}

let root, container;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('useM5SessionSync', () => {
  it('syncs finished recording artifact + audio to M5 with Bearer auth and stays silent on quiet reopen', async () => {
    const calls = [];
    fetch.mockImplementation(async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || 'GET', auth: init.headers?.Authorization });
      if (url === `${BRIDGE}/health`) {
        return Response.json({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true });
      }
      if (url === `${BRIDGE}/api/v1/sessions` && init.method === 'POST') {
        return Response.json({ ok: true, id: 'rec-sync-1' }, { status: 201 });
      }
      if (url === `${BRIDGE}/api/v1/sessions/rec-sync-1/audio` && init.method === 'PUT') {
        return Response.json({ ok: true });
      }
      return new Response('not found', { status: 404 });
    });

    const runtime = { preferences: { talkMapBridgeUrl: BRIDGE }, keys: { talkmap_bridge: TOKEN } };
    const recording = { id: 'rec-sync-1', startedAt: Date.UTC(2026, 11, 16, 11, 0, 0) };
    const bundle = { schema_version: 2, conversation_id: 'rec-sync-1', utterances: [{ id: 'u-1', text: 'Hello' }], graph_data: [] };
    const audio = { blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }), mimeType: 'audio/webm' };

    // Quiet reopen must not sync
    await act(async () => root.render(<Harness recording={recording} stage="stopped" quiet bundle={bundle} audio={audio} runtime={runtime} />));
    expect(calls).toEqual([]);

    // Active stop triggers sync of .threads + audio
    await act(async () => root.render(<Harness recording={recording} stage="stopped" quiet={false} bundle={bundle} audio={audio} runtime={runtime} />));
    expect(calls).toEqual([
      { url: `${BRIDGE}/health`, method: 'GET', auth: `Bearer ${TOKEN}` },
      { url: `${BRIDGE}/api/v1/sessions`, method: 'POST', auth: `Bearer ${TOKEN}` },
      { url: `${BRIDGE}/api/v1/sessions/rec-sync-1/audio`, method: 'PUT', auth: `Bearer ${TOKEN}` },
    ]);
    expect(container.textContent).toContain('Synced to M5 Library');
  });

  it('degrades gracefully when M5 is offline', async () => {
    fetch.mockRejectedValue(new TypeError('offline'));
    const runtime = { preferences: { talkMapBridgeUrl: BRIDGE }, keys: { talkmap_bridge: TOKEN } };
    const recording = { id: 'rec-offline-1', startedAt: Date.UTC(2026, 11, 16, 11, 0, 0) };
    await act(async () => root.render(<Harness recording={recording} stage="stopped" quiet={false} bundle={null} audio={null} runtime={runtime} />));
    expect(container.textContent).toContain('M5 offline');
  });
});
