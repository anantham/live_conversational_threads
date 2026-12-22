// @vitest-environment jsdom
// Test intent: tests/intent/recording-consent-once.md (Shared M5 Library export).
import { Blob as NodeBlob } from 'node:buffer';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readWebmOpus } from '../services/cloud/webmOpusJoin.js';
import { useM5SessionSync } from './useM5SessionSync.js';

vi.hoisted(() => {
  vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions');
});

const BRIDGE = 'https://adityas-macbook-pro.tail4741ad.ts.net:5449';
const TOKEN = 'm5-sync-token';
const runtime = (url = BRIDGE, token = TOKEN) => ({ preferences: { talkMapBridgeUrl: url }, keys: { talkmap_bridge: token } });
const recording = { id: '7a1c3c52-5f0e-4f55-9d5a-2b8f1f3a9c01', startedAt: Date.UTC(2026, 11, 16, 11) };
const bundle = { format: 'lct.threads', format_version: 2, conversation_id: recording.id, utterances: [{ id: 'u-1', text: 'Hello' }], graph_data: [] };
const audio = { complete: true, blob: new NodeBlob(['synthetic'], { type: 'audio/webm' }), mimeType: 'audio/webm' };
const health = () => Response.json({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true });
const saved = () => Response.json({ ok: true, id: recording.id }, { status: 201 });

function Harness(props) {
  const { syncStatus, label, send } = useM5SessionSync(props);
  return <>{label && <button onClick={send}>{label}</button>}<output>{syncStatus.message}</output></>;
}

let root, container;
const render = (props = {}) => act(async () => root.render(<Harness stage="stopped" recording={recording} bundle={bundle} audio={audio} runtime={runtime()} {...props} />));
const button = () => container.querySelector('button');
const send = () => act(async () => button().click());

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (init.method === 'GET') return health();
    if (init.method === 'POST') return saved();
    return Response.json({ ok: true, id: recording.id, bytes: init.body.size });
  }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('useM5SessionSync', () => {
  it('offers no transfer while recording, on quiet reopen, with stale content or without a trusted destination and token', async () => {
    for (const props of [
      { stage: 'recording' }, { stage: 'paused' }, { quiet: true }, { bundle: { ...bundle, conversation_id: 'other' } },
      { runtime: runtime('https://evil.example') }, { runtime: runtime('', '') }, { runtime: runtime(BRIDGE, '  ') },
    ]) {
      await render(props);
      expect(button()).toBeNull();
    }
    expect(fetch.mock.calls).toEqual([]);
  });

  // TalkMap replaces a non-UUID ID with its own, so the shared copy could not be completed or found.
  it.each(['rec-sync-1', '', 'not-a-uuid-at-all'])('offers no export for recording ID %j, before any request', async id => {
    await render({ recording: { ...recording, id }, bundle: { ...bundle, conversation_id: id } });
    expect(button()).toBeNull();
    expect(fetch.mock.calls).toEqual([]);
  });

  it('uses the default trusted bridge origin when a token is saved without an explicit URL override', async () => {
    await render({ runtime: runtime('') });
    expect(button().textContent).toContain(`to the shared M5 Library at ${BRIDGE}`);
    await send();
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      [`${BRIDGE}/health`, 'GET'],
      [`${BRIDGE}/api/v1/sessions`, 'POST'],
      [`${BRIDGE}/api/v1/sessions/${recording.id}/audio`, 'PUT'],
    ]);
    expect(container.textContent).toContain(`Sent to the shared M5 Library at ${BRIDGE}`);
  });

  it('sends one snapshot to the displayed origin without redirect or later automatic updates', async () => {
    await render({ runtime: runtime(` ${BRIDGE}/ `) });
    expect(fetch.mock.calls).toEqual([]);
    expect(button().textContent).toContain(`transcript and map to the shared M5 Library at ${BRIDGE}`);
    await act(async () => { button().click(); button().click(); });
    await render({ bundle: { ...bundle, graph_data: [{ id: 'later' }] } });
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method, init.headers.Authorization, init.redirect])).toEqual([
      [`${BRIDGE}/health`, 'GET', `Bearer ${TOKEN}`, 'error'],
      [`${BRIDGE}/api/v1/sessions`, 'POST', `Bearer ${TOKEN}`, 'error'],
      [`${BRIDGE}/api/v1/sessions/${recording.id}/audio`, 'PUT', `Bearer ${TOKEN}`, 'error'],
    ]);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ ...bundle, id: recording.id });
    expect(fetch.mock.calls[2][1].body).toBe(audio.blob);
    expect(container.textContent).toContain('Sent to the shared M5 Library');
    await render({ recording: { ...recording, id: '0b9e4a51-2f7d-4c1e-8a53-6d0f2c4b7e12' }, bundle: null });
    expect(container.textContent).not.toContain('Sent to');
    expect(fetch.mock.calls).toHaveLength(3);
  });

  it.each(['change host', 'remove token', 'new recording'])('stops before sending content on %s during a probe', async change => {
    let resolve;
    fetch.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    await render(); await send();
    await render(change === 'new recording' ? { recording: { ...recording, id: '0b9e4a51-2f7d-4c1e-8a53-6d0f2c4b7e12' }, bundle: null }
      : { runtime: change === 'change host' ? runtime('https://another.tail4741ad.ts.net') : runtime(BRIDGE, '') });
    await act(async () => resolve(health()));
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${BRIDGE}/health`]);
    expect(container.textContent).not.toContain('Sending');
  });

  it('does not fall back offline or retry without another explicit action', async () => {
    fetch.mockRejectedValueOnce(new TypeError('offline'));
    await render(); await send();
    await render();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${BRIDGE}/health`]);
    expect(container.textContent).toContain('No recording was sent');
    await send();
    expect(container.textContent).toContain('Sent to the shared M5 Library');
  });

  it('does not attach audio to a different session', async () => {
    fetch.mockResolvedValueOnce(health()).mockResolvedValueOnce(Response.json({ ok: true, id: 'other' }));
    await render(); await send();
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST']);
    expect(container.textContent).toContain('A copy may already exist');
  });

  it('reports a partial remote copy if the audio receipt is short', async () => {
    fetch.mockResolvedValueOnce(health()).mockResolvedValueOnce(saved())
      .mockResolvedValueOnce(Response.json({ ok: true, id: recording.id, bytes: 1 }));
    await render(); await send();
    expect(container.textContent).toContain('did not confirm all the audio');
    expect(fetch.mock.calls).toHaveLength(3);
  });

  it('does not replace an exported map when retrying audio, even after credentials reload', async () => {
    fetch.mockResolvedValueOnce(health()).mockResolvedValueOnce(saved()).mockRejectedValueOnce(new Error('offline'));
    await render(); await send();
    await render({ bundle: null, runtime: runtime(BRIDGE, '') });
    await render({ bundle: null });
    expect(button().textContent).toContain('Retry audio only');
    await send();
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST', 'PUT', 'GET', 'PUT']);
    await render({ quiet: true }); await render(); await send();
    expect(fetch.mock.calls).toHaveLength(5);
  });

  it('blocks another upsert after losing the session receipt', async () => {
    fetch.mockResolvedValueOnce(health()).mockRejectedValueOnce(new Error('lost receipt'));
    await render(); await send(); await render({ bundle: null }); await send();
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST']);
    expect(container.textContent).toContain('A copy may already exist');
  });

  // Cancelling stops waiting for the reply (the request is aborted), so its outcome is unknown:
  // an unanswered session POST blocks another POST, and an unanswered PUT keeps "Retry audio only".
  it.each(['POST', 'PUT'])('treats a %s cancelled before its receipt as uncertain', async method => {
    let resolve;
    fetch.mockImplementation(async (url, init) => {
      if (init.method === 'GET') return health();
      if (init.method === method) return new Promise(done => { resolve = () => done(method === 'POST' ? saved() : Response.json({ ok: true, id: recording.id, bytes: init.body.size })); });
      return saved();
    });
    await render(); await send();
    await render({ runtime: runtime(BRIDGE, '') });
    await act(async () => resolve());
    expect(container.textContent).not.toContain('Sent to');
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(method === 'POST' ? ['GET', 'POST'] : ['GET', 'POST', 'PUT']);
    await render();
    if (method === 'POST') {
      expect(container.textContent).toContain('did not confirm the session');
      await send();
      expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST']);
    } else {
      expect(button().textContent).toContain('Retry audio only');
      fetch.mockImplementation(async (url, init) => init.method === 'GET' ? health() : Response.json({ ok: true, id: recording.id, bytes: init.body.size }));
      await send();
      expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST', 'PUT', 'GET', 'PUT']);
      expect(container.textContent).toContain('Sent to');
    }
  });

  it('reports the current probe failure during an audio-only retry', async () => {
    fetch.mockResolvedValueOnce(health()).mockResolvedValueOnce(saved()).mockRejectedValueOnce(new Error('offline'));
    await render(); await send();
    fetch.mockRejectedValueOnce(new Error('offline'));
    await send();
    expect(container.textContent).toContain('did not confirm the connection');
    expect(button().textContent).toContain('Retry audio only');
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST', 'PUT', 'GET']);
  });

  // A single synthetic Opus packet per independently recorded WebM. Distinct markers
  // make dropping the first part or duplicating the final part observable.
  function part(marker) {
    const element = (id, ...body) => [...id, 0x80 | body.length, ...body];
    const track = element([0xae], 0xd7, 0x81, 1, 0x83, 0x81, 2, 0x86, 0x86, ...new TextEncoder().encode('A_OPUS'));
    const bytes = [
      ...element([0x1a, 0x45, 0xdf, 0xa3]),
      ...element([0x18, 0x53, 0x80, 0x67],
        ...element([0x16, 0x54, 0xae, 0x6b], ...track),
        ...element([0x1f, 0x43, 0xb6, 0x75], 0xe7, 0x81, 0, ...element([0xa3], 0x81, 0, 0, 0x80, 0xff, 3, marker, marker))),
    ];
    return { ...audio, blob: new Blob([Uint8Array.from(bytes)], { type: 'audio/webm' }) };
  }

  it('uploads both WebM stretches in order as a single playable container', async () => {
    const segments = [part(41), part(42)];
    await render({ audio: { ...segments[1], segments } }); await send();
    const sent = fetch.mock.calls[2][1].body;
    const result = readWebmOpus(new Uint8Array(await sent.arrayBuffer()));
    expect(result.cutShort).toBe(false);
    expect(result.packets.map(packet => [packet.at, packet.data[2]])).toEqual([[0, 41], [60, 42]]);
  });

  it('refuses cut, incomplete and unsupported multipart audio before sending any content', async () => {
    for (const first of [{ ...audio, blob: part(41).blob.slice(0, -1) }, { ...audio, complete: false }, { ...audio, mimeType: 'audio/mp4' }]) {
      await render({ audio: { ...audio, segments: [first, part(42)] } }); await send();
      expect(container.textContent).toContain('Nothing was sent');
    }
    expect(fetch.mock.calls).toEqual([]);
  });
});

// Test intent: oversized audio must never create a partial session, including the exact boundary + one byte.
it('checks the M5 request size before exporting even the transcript', async () => {
  const full = new NodeBlob([new Uint8Array(64 * 1024 * 1024)], { type: 'audio/webm' });
  await render({ audio: { ...audio, blob: new NodeBlob([full, 'x'], { type: full.type }) } });
  await send();
  expect(fetch).not.toHaveBeenCalled();
  expect(container.textContent).toContain('64 MiB');
  await render({ audio: { ...audio, blob: full } });
  await send();
  expect(fetch.mock.calls.at(-1)[1].body.size).toBe(full.size);
  expect(container.textContent).toContain('Sent to the shared M5 Library');
});
