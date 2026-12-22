// Test intent:
// - Probes the M5 TalkMap Tailscale bridge with Bearer auth and returns exact status
//   ('connected', 'token_required', 'offline', 'invalid_url').
// - Falls back to http://127.0.0.1:8789 on local Mac (localhost/127.0.0.1) only; never falls back on remote hosts.
// - Fails closed with zero network calls when given an untrusted bridge URL.
// - Sends Authorization: Bearer <token> across all Shared M5 Library, LLM, and STT endpoints and
//   handles offline/401 responses gracefully.

import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions');
});

import {
  DEFAULT_TALKMAP_BRIDGE_URL,
  LOCAL_TALKMAP_BRIDGE_URL,
  deleteTalkMapSession,
  fetchTalkMapLlmModels,
  fetchTalkMapSessionAudioBlob,
  fetchTalkMapSttStatus,
  fetchTalkMapThreadsArtifact,
  listTalkMapSessions,
  probeTalkMapBridge,
  renameTalkMapSession,
  resolveTalkMapBridgeCandidates,
  saveSessionToTalkMapBridge,
  uploadAudioToTalkMapBridge,
} from './talkMapLocalLiveSession.js';

const TOKEN = 'm5-secret-token-123';

describe('TalkMap M5 Tailscale bridge client', () => {
  it('resolves Tailscale URL alone on non-localhost and adds 127.0.0.1 fallback on localhost', () => {
    expect(resolveTalkMapBridgeCandidates({ hostname: 'threads.adityaarpitha.com' })).toEqual([
      DEFAULT_TALKMAP_BRIDGE_URL,
    ]);
    expect(resolveTalkMapBridgeCandidates({ hostname: 'localhost' })).toEqual([
      DEFAULT_TALKMAP_BRIDGE_URL,
      LOCAL_TALKMAP_BRIDGE_URL,
    ]);
    expect(resolveTalkMapBridgeCandidates({ url: 'https://evil.example.com', hostname: 'localhost' })).toEqual([]);
  });

  it('probes M5 Connected, Token Required, and M5 Offline states with Bearer auth', async () => {
    const connectedFetch = vi.fn(async (url, init) => {
      expect(url).toBe(`${DEFAULT_TALKMAP_BRIDGE_URL}/health`);
      expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
      expect(init.redirect).toBe('error');
      return Response.json({
        ok: true,
        service: 'TalkMap',
        version: '0.4.0',
        authRequired: true,
        authenticated: true,
        capabilities: ['shared_library_rw', 'ollama_proxy', 'stt_proxy'],
        defaultModel: 'qwen3:14b',
      });
    });
    const okRes = await probeTalkMapBridge({
      url: DEFAULT_TALKMAP_BRIDGE_URL,
      token: TOKEN,
      fetchImpl: connectedFetch,
      fallbackToLocal: false,
    });
    expect(okRes).toMatchObject({
      ok: true,
      status: 'connected',
      authenticated: true,
      message: 'M5 Connected',
      version: '0.4.0',
      defaultModel: 'qwen3:14b',
    });

    const tokenReqFetch = vi.fn(async () => Response.json({
      ok: true,
      service: 'TalkMap',
      version: '0.4.0',
      authRequired: true,
      authenticated: false,
    }));
    const needToken = await probeTalkMapBridge({
      url: DEFAULT_TALKMAP_BRIDGE_URL,
      token: '',
      fetchImpl: tokenReqFetch,
      fallbackToLocal: false,
    });
    expect(needToken).toMatchObject({
      ok: true,
      status: 'token_required',
      authenticated: false,
      message: 'Token Required',
    });

    const offlineFetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const offline = await probeTalkMapBridge({
      url: DEFAULT_TALKMAP_BRIDGE_URL,
      token: TOKEN,
      fetchImpl: offlineFetch,
      fallbackToLocal: false,
    });
    expect(offline).toMatchObject({
      ok: false,
      status: 'offline',
      message: 'M5 Offline / Tailscale Disconnected',
    });
  });

  it('falls back seamlessly to http://127.0.0.1:8789 on localhost when Tailscale is unreachable', async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url) => {
      calls.push(url);
      if (url.startsWith(DEFAULT_TALKMAP_BRIDGE_URL)) throw new TypeError('Tailscale down');
      return Response.json({ ok: true, service: 'TalkMap', version: '0.4.0', authRequired: false, authenticated: true });
    });
    const res = await probeTalkMapBridge({ hostname: 'localhost', fetchImpl });
    expect(calls).toEqual([
      `${DEFAULT_TALKMAP_BRIDGE_URL}/health`,
      `${LOCAL_TALKMAP_BRIDGE_URL}/health`,
    ]);
    expect(res).toMatchObject({ ok: true, status: 'connected', url: LOCAL_TALKMAP_BRIDGE_URL });
  });

  it('fails closed without calling fetch when given an untrusted host', async () => {
    const fetchImpl = vi.fn();
    const res = await probeTalkMapBridge({ url: 'https://attacker.tailEVIL.ts.net:5449', fetchImpl });
    expect(res.status).toBe('invalid_url');
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(listTalkMapSessions({ url: 'https://attacker.tailEVIL.ts.net:5449', fetchImpl })).rejects.toMatchObject({ code: 'invalid_url' });
    await expect(saveSessionToTalkMapBridge({ id: 'x' }, { url: 'https://evil.example.com', fetchImpl }))
      .rejects.toMatchObject({ code: 'invalid_url' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('performs Shared M5 Library list, fetch .threads, audio blob, upsert, audio upload, rename, and delete with Bearer auth', async () => {
    const seen = [];
    const fetchImpl = vi.fn(async (url, init) => {
      seen.push({ url, method: init.method, auth: init.headers?.Authorization, contentType: init.headers?.['Content-Type'] });
      if (url.endsWith('/api/v1/sessions') && init.method === 'GET') {
        return Response.json({ sessions: [{ id: 's-1', title: 'Sync Meeting', hasAudio: true }] });
      }
      if (url.endsWith('/api/v1/sessions/s-1.threads')) {
        return Response.json({ schema_version: 2, conversation_id: 's-1', conversation_title: 'Sync Meeting', utterances: [] });
      }
      if (url.endsWith('/api/v1/sessions/s-1/audio') && init.method === 'GET') {
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'Content-Type': 'audio/wav' } });
      }
      if (url.endsWith('/api/v1/sessions') && init.method === 'POST') {
        return Response.json({ ok: true, id: 's-2', title: 'iPad Note', utteranceCount: 3, threadCount: 1, hasAudio: false }, { status: 201 });
      }
      if (url.endsWith('/api/v1/sessions/s-2/audio') && init.method === 'PUT') {
        return Response.json({ ok: true, id: 's-2', bytes: 2 });
      }
      if (url.endsWith('/api/v1/sessions/s-1') && init.method === 'PATCH') {
        return Response.json({ ok: true, id: 's-1', title: 'Renamed' });
      }
      if (url.endsWith('/api/v1/sessions/s-1') && init.method === 'DELETE') {
        return Response.json({ ok: true, id: 's-1', trashed: true });
      }
      if (url.endsWith('/api/v1/llm/models')) {
        return Response.json({ ok: true, defaultModel: 'qwen3:14b', models: ['qwen3:14b', { id: 'llama3.3:70b', label: 'Llama 3.3' }] });
      }
      if (url.endsWith('/api/v1/stt/status')) {
        return Response.json({ ok: true, engines: { fluidaudio: { ready: true }, sravaani: { ready: true, languages: ['ml', 'manglish'] } } });
      }
      return new Response('Not found', { status: 404 });
    });

    const opts = { url: DEFAULT_TALKMAP_BRIDGE_URL, token: TOKEN, fetchImpl };
    const sessions = await listTalkMapSessions(opts);
    expect(sessions).toHaveLength(1);

    const artifact = await fetchTalkMapThreadsArtifact('s-1', opts);
    expect(artifact.conversation_id).toBe('s-1');

    const audio = await fetchTalkMapSessionAudioBlob('s-1', { ...opts, title: 'Sync Meeting' });
    expect(audio.mimeType).toBe('audio/wav');
    expect(audio.blob.size).toBe(4);
    expect(audio.file.name).toBe('Sync_Meeting.wav');

    const saved = await saveSessionToTalkMapBridge({ id: 's-2', title: 'iPad Note' }, opts);
    expect(saved).toMatchObject({ ok: true, id: 's-2' });

    await uploadAudioToTalkMapBridge('s-2', new Blob([new Uint8Array([9, 8])], { type: 'audio/webm' }), opts);
    await renameTalkMapSession('s-1', { title: 'Renamed' }, opts);
    await deleteTalkMapSession('s-1', opts);

    const llm = await fetchTalkMapLlmModels(opts);
    expect(llm).toMatchObject({
      ok: true,
      defaultModel: 'qwen3:14b',
      models: [{ id: 'qwen3:14b', label: 'qwen3:14b' }, { id: 'llama3.3:70b', label: 'Llama 3.3' }],
    });

    const stt = await fetchTalkMapSttStatus(opts);
    expect(stt.engines.sravaani.ready).toBe(true);

    expect(seen.every(item => item.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(seen.find(item => item.method === 'PUT')?.contentType).toBe('audio/webm');
  });
});

it('never forwards a bridge token to a fallback listener on localhost', async () => {
  const fetchImpl = vi.fn(async () => { throw new TypeError('offline'); });
  const result = await probeTalkMapBridge({ hostname: 'localhost', url: DEFAULT_TALKMAP_BRIDGE_URL, token: TOKEN, fetchImpl });
  expect(result.status).toBe('offline');
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([`${DEFAULT_TALKMAP_BRIDGE_URL}/health`]);
});


// Test intent: library and status replies count only when they say so. A failure, a refusal or an
// unreadable body is never shown as success, an empty library, an authenticated bridge or a ready engine.
describe('TalkMap replies are validated, not assumed', () => {
  const opts = fetchImpl => ({ url: DEFAULT_TALKMAP_BRIDGE_URL, token: TOKEN, fetchImpl });
  const health = body => vi.fn(async () => Response.json({ ok: true, service: 'TalkMap', ...body }));

  it.each([
    [{}, 'offline'],
    [{ authRequired: false }, 'offline'],
    [{ authRequired: false, authenticated: false }, 'token_required'],
    [{ authRequired: true, authenticated: false }, 'token_required'],
  ])('does not treat health %j on a tailnet bridge as authenticated', async (body, status) => {
    const result = await probeTalkMapBridge({ ...opts(health(body)), fallbackToLocal: false });
    expect(result.status).toBe(status);
    expect(result.authenticated).not.toBe(true);
  });

  it('does not count a remote bridge as authenticated when this browser sent no token', async () => {
    for (const token of ['', '   ']) {
      const result = await probeTalkMapBridge({ url: DEFAULT_TALKMAP_BRIDGE_URL, token, fetchImpl: health({ authRequired: false, authenticated: true }), fallbackToLocal: false });
      expect(result.authenticated).toBe(false);
      expect(result.status).toBe('token_required');
    }
  });

  it('accepts an unauthenticated helper only on loopback, and only when it says so', async () => {
    const said = await probeTalkMapBridge({ url: LOCAL_TALKMAP_BRIDGE_URL, fetchImpl: health({ authRequired: false, authenticated: false }), fallbackToLocal: false });
    expect(said.status).toBe('connected');
    const silent = await probeTalkMapBridge({ url: LOCAL_TALKMAP_BRIDGE_URL, fetchImpl: health({}), fallbackToLocal: false });
    expect(silent.ok).toBe(false);
  });

  it.each([
    [401, { ok: false }, 'unauthorized'],
    [503, { ok: false }, 'unreadable'],
    [200, { ok: true }, 'unreadable'],
    [200, null, 'unreadable'],
    [200, { ok: false, error: 'library_unavailable', sessions: [] }, 'unreadable'],
    [200, { sessions: [{ title: 'Missing identity' }] }, 'unreadable'],
    [200, { sessions: [{ id: 's-1' }, { id: '  ' }] }, 'unreadable'],
  ])('reports a library list that failed (%i %j) instead of an empty library', async (status, body, code) => {
    const fetchImpl = vi.fn(async () => (body ? Response.json(body, { status }) : new Response('<html>', { status })));
    await expect(listTalkMapSessions(opts(fetchImpl))).rejects.toMatchObject({ code });
  });

  it.each([
    ['PATCH', { ok: false, error: 'locked' }],
    ['PATCH', { ok: true, id: 'other' }],
    ['PATCH', null],
    ['PATCH', { ok: true, id: 's-1' }],
    ['DELETE', { ok: true, id: 's-1' }],
    ['DELETE', { ok: false, id: 's-1', trashed: true }],
    ['DELETE', null],
  ])('refuses an unconfirmed %s receipt %j', async (method, body) => {
    const fetchImpl = vi.fn(async () => (body ? Response.json(body) : new Response('not json')));
    const run = method === 'PATCH'
      ? renameTalkMapSession('s-1', { title: 'New' }, opts(fetchImpl))
      : deleteTalkMapSession('s-1', opts(fetchImpl));
    await expect(run).rejects.toMatchObject({ code: 'unconfirmed' });
  });

  it.each([
    [null],
    [{ ok: true }],
    [{ ok: true, models: [] }],
    [{ models: ['qwen3:14b'] }],
    [{ ok: true, models: [''] }],
    [{ ok: true, models: [{ id: '  ' }] }],
  ])('does not report Ollama available for %j', async body => {
    const fetchImpl = vi.fn(async () => (body ? Response.json(body) : new Response('nope')));
    expect((await fetchTalkMapLlmModels(opts(fetchImpl))).ok).toBe(false);
  });

  it.each([
    [{}],
    [{ ok: true, engines: { sravaani: {} } }],
    [{ ok: true, engines: { sravaani: { ready: 'yes' } } }],
  ])('does not report a ready speech engine for %j', async body => {
    const result = await fetchTalkMapSttStatus(opts(vi.fn(async () => Response.json(body))));
    expect(result.ok).toBe(false);
    expect(result.engines.sravaani?.ready ?? false).toBe(false);
  });

  it('times out a reply whose headers arrive but whose body stalls', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }));
      const pending = listTalkMapSessions({ ...opts(fetchImpl), timeoutMs: 1000 });
      const outcome = expect(pending).rejects.toMatchObject({ code: 'aborted' });
      await vi.advanceTimersByTimeAsync(1001);
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets the caller cancel a stalled body read', async () => {
    const controller = new AbortController();
    let reading;
    const started = new Promise(resolve => { reading = resolve; });
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: () => { reading(); return new Promise(() => {}); } }));
    const pending = renameTalkMapSession('s-1', 'New', { ...opts(fetchImpl), signal: controller.signal });
    await started; // the body read has begun; only now cancel
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
  });
});
