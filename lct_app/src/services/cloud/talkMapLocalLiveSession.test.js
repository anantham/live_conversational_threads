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
  TalkMapLocalLiveSession,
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
    expect(await listTalkMapSessions({ url: 'https://attacker.tailEVIL.ts.net:5449', fetchImpl })).toEqual([]);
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
        return Response.json({ ok: true });
      }
      if (url.endsWith('/api/v1/sessions/s-1') && init.method === 'PATCH') {
        return Response.json({ ok: true, id: 's-1', title: 'Renamed' });
      }
      if (url.endsWith('/api/v1/sessions/s-1') && init.method === 'DELETE') {
        return Response.json({ ok: true });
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

describe('TalkMapLocalLiveSession consolidated capture, diarization, auth, and archive', () => {
  const M5_STT = 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions';
  const jsonResponse = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

  it.each(['stop', 'cancel'])('does not resurrect a pending start after %s', async action => {
    let finishStart;
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      calls.push([url, init]);
      if (url.endsWith('/start')) return new Promise(resolve => { finishStart = resolve; });
      return jsonResponse({ ok: true });
    };
    const stages = [];
    const session = new TalkMapLocalLiveSession({
      url: DEFAULT_TALKMAP_BRIDGE_URL,
      token: TOKEN,
      m5Url: M5_STT,
      m5Token: 'm5-tok',
      fetchImpl,
      onStage: s => stages.push(s.stage),
    });
    const pending = session.start();
    await session[action]();
    finishStart(jsonResponse({ ok: true, remoteSliceCount: 1 }));
    const res = await pending;
    expect(res).toEqual({ ok: false, cancelled: true });
    expect(session.state).toBe('cancelled');
    expect(stages).not.toContain('recording');
    expect(calls.filter(([url]) => !url.endsWith('/start') && !url.endsWith('/stop'))).toEqual([]);
    // Only the single /stop sent by cancel(), never a duplicate /stop from the stale start() resolution
    expect(calls.filter(([url]) => url.endsWith('/stop'))).toHaveLength(1);
    expect(calls.every(([, init]) => init.redirect === 'error' && init.headers?.Authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(session.pollTimer).toBeNull();
  });

  it('never kills a newer capture when a cancelled prior start() resolves late', async () => {
    let finishFirstStart;
    let firstSignal;
    let startCount = 0;
    const events = [];
    const fetchImpl = vi.fn(async (url, init = {}) => {
      if (url.endsWith('/api/v1/session/start')) {
        startCount += 1;
        const n = startCount;
        events.push(`start-${n}`);
        if (n === 1) {
          firstSignal = init.signal;
          return new Promise(resolve => { finishFirstStart = resolve; });
        }
        return jsonResponse({ ok: true, finalTokens: [], partialTokens: [] });
      }
      if (url.endsWith('/api/v1/session/stop')) {
        events.push('stop');
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ ok: true });
    });

    const sessionA = new TalkMapLocalLiveSession({ url: DEFAULT_TALKMAP_BRIDGE_URL, token: TOKEN, pollMs: 60_000, fetchImpl });
    const sessionB = new TalkMapLocalLiveSession({ url: DEFAULT_TALKMAP_BRIDGE_URL, token: TOKEN, pollMs: 60_000, fetchImpl });

    const pendingA = sessionA.start();
    sessionA.cancel();
    expect(firstSignal?.aborted).toBe(true);

    const resB = await sessionB.start();
    expect(resB).toEqual({ ok: true });
    expect(sessionB.state).toBe('recording');

    // Now Session A's late /start resolves after Session B is live:
    finishFirstStart(jsonResponse({ ok: true, finalTokens: [], partialTokens: [] }));
    const resA = await pendingA;
    expect(resA).toEqual({ ok: false, cancelled: true });
    // Exact event sequence: start-1 -> stop (from A.cancel) -> start-2, with NO stop after start-2!
    expect(events).toEqual(['start-1', 'stop', 'start-2']);
    expect(sessionB.state).toBe('recording');
    sessionB.cancel();
  });

  it('re-emits archive audio as complete when stop() is called from paused', async () => {
    const audios = [];
    const fetchImpl = vi.fn(async url => {
      if (url.endsWith('/api/v1/session/audio')) {
        return { ok: true, status: 200, blob: async () => new Blob(['paused-wav'], { type: 'audio/wav' }) };
      }
      // TalkMap's /stop replies with its snapshot; isRecording:false confirms capture is off.
      return jsonResponse({ ok: true, isRecording: !url.endsWith('/stop'), finalTokens: [], partialTokens: [] });
    });
    const session = new TalkMapLocalLiveSession({
      url: LOCAL_TALKMAP_BRIDGE_URL,
      pollMs: 60_000,
      fetchImpl,
      onAudio: a => audios.push(a),
    });
    await session.start();
    await session.pause();
    expect(audios.at(-1)?.complete).toBe(false);
    await session.stop();
    expect(session.state).toBe('stopped');
    expect(audios.at(-1)?.complete).toBe(true);
    expect(audios.at(-1)?.segments).toHaveLength(1);
  });

  it('fails closed without calling fetch when url is omitted even if token is set', async () => {
    const fetchImpl = vi.fn();
    const session = new TalkMapLocalLiveSession({ token: TOKEN, fetchImpl });
    await expect(session.start()).rejects.toMatchObject({ code: 'invalid_url' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends Bearer auth on start, remote WAV diarization, voice samples, audio archive, and pause/resume offsets', async () => {
    const stages = [];
    const transcripts = [];
    const voiceSamples = [];
    const audios = [];
    const metrics = [];
    const calls = [];

    const fetchImpl = vi.fn(async (url, init = {}) => {
      calls.push([url, init]);
      if (url.endsWith('/api/v1/session/start')) {
        return jsonResponse({
          ok: true,
          elapsedMs: 100,
          remoteSliceCount: 1,
          finalTokens: [{ text: 'Hello mic', speaker: 'Me', startMs: 100, endMs: 900 }],
          partialTokens: [],
        });
      }
      if (url.endsWith('/api/v1/session/remote-slices/0')) {
        return { ok: true, status: 200, blob: async () => new Blob(['wav-bytes'], { type: 'audio/wav' }) };
      }
      if (url === M5_STT) {
        return jsonResponse({
          segments: [{ text: 'Hi from remote', speaker: 'SPEAKER_01', start: 0.2, end: 1.5 }],
          speaker_voice_samples: {
            model_id: 'ecapa-tdnn-192',
            speakers: {
              SPEAKER_01: {
                embedding: Array.from({ length: 192 }, (_, i) => (i === 0 ? 1 : 0)),
                solo_seconds: 6,
                cohesion: 0.9,
              },
            },
          },
        });
      }
      if (url.endsWith('/api/v1/session/stop')) {
        return jsonResponse({
          ok: true,
          isRecording: false,
          elapsedMs: 2000,
          finalTokens: [{ text: 'Hello mic', speaker: 'Me', startMs: 100, endMs: 900 }],
          partialTokens: [],
        });
      }
      if (url.endsWith('/api/v1/session/audio')) {
        return { ok: true, status: 200, blob: async () => new Blob(['mixed-wav'], { type: 'audio/wav' }) };
      }
      return jsonResponse({ ok: true });
    });

    const session = new TalkMapLocalLiveSession({
      url: DEFAULT_TALKMAP_BRIDGE_URL,
      token: TOKEN,
      mode: 'meeting',
      m5Url: M5_STT,
      m5Token: 'm5-secret',
      pollMs: 60_000,
      fetchImpl,
      onStage: s => stages.push(s.stage),
      onTranscript: t => transcripts.push(t),
      onVoiceSamples: v => voiceSamples.push(v),
      onAudio: a => audios.push(a),
      onMetrics: m => metrics.push(m),
    });

    await session.start();
    await session.pause();
    expect(stages).toContain('paused');
    expect(audios.at(-1)?.complete).toBe(false);
    expect(audios.at(-1)?.mimeType).toBe('audio/wav');
    expect(transcripts.at(-1)?.finalTokens.some(t => t.speaker === 'Remote: SPEAKER_01')).toBe(true);
    expect(voiceSamples.flat().some(s => s.speaker === 'Remote: SPEAKER_01')).toBe(true);
    expect(metrics.at(-1)?.provider).toBe('talkmap_mac');

    // Every bridge call must include Bearer token and redirect:'error'
    const bridgeCalls = calls.filter(([url]) => url.startsWith(DEFAULT_TALKMAP_BRIDGE_URL));
    expect(bridgeCalls.length).toBeGreaterThanOrEqual(4);
    expect(bridgeCalls.every(([, init]) => init.redirect === 'error' && init.headers?.Authorization === `Bearer ${TOKEN}`)).toBe(true);
    // M5 diarization call must include m5Token and redirect:'error'
    const m5Call = calls.find(([url]) => url === M5_STT);
    expect(m5Call?.[1]?.redirect).toBe('error');
    expect(m5Call?.[1]?.headers?.Authorization).toBe('Bearer m5-secret');

    await session.resume();
    await session.stop();
    expect(stages.at(-1)).toBe('stopped');
    expect(audios.at(-1)?.complete).toBe(true);
    expect(audios.at(-1)?.segments).toHaveLength(2);
  });

  it('fails closed on untrusted non-tailnet m5Url so remote WAV slices and m5Token are never leaked', async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url, init = {}) => {
      calls.push([url, init]);
      if (url.endsWith('/api/v1/session/start')) {
        return jsonResponse({ ok: true, elapsedMs: 100, remoteSliceCount: 1, finalTokens: [], partialTokens: [] });
      }
      return jsonResponse({ ok: true });
    });
    const session = new TalkMapLocalLiveSession({
      url: LOCAL_TALKMAP_BRIDGE_URL,
      m5Url: 'https://evil.example/v1/audio/transcriptions',
      m5Token: 'never-send-me',
      pollMs: 60_000,
      fetchImpl,
    });
    await session.start();
    await session.stop();
    expect(calls.some(([url]) => url.includes('evil.example') || url.includes('/remote-slices/'))).toBe(false);
  });
});

// Test intent: a missing or contradictory stop receipt must not imply that the
// Mac's microphone is off. Block export, pause and stop until the Mac confirms
// this capture is off, and never send a blind second /stop that could end a
// replacement capture. (Ported from #339's 16843181 onto #344's auth bridge.)
describe('TalkMap capture confirmation', () => {
  const jsonResponse = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const make = (fetchImpl, extra = {}) => new TalkMapLocalLiveSession({
    url: LOCAL_TALKMAP_BRIDGE_URL, token: TOKEN, pollMs: 60_000, fetchImpl, ...extra,
  });

  it.each(['pause', 'stop'])('keeps %s unconfirmed on a lost receipt and permits an explicit retry', async action => {
    let stops = 0;
    const stages = [], warnings = [], requests = [];
    const session = make(async url => {
      requests.push(url);
      if (url.endsWith('/start') || url.endsWith('/snapshot')) return jsonResponse({ sessionId: 'test-id', isRecording: true });
      if (url.endsWith('/stop')) {
        if (++stops === 1) throw new Error('network unavailable');
        return jsonResponse({ sessionId: 'test-id', isRecording: false });
      }
      return jsonResponse({});
    }, { onStage: value => stages.push(value.stage), onFailure: value => warnings.push(value.message) });
    await session.start();
    await session[action]();
    expect(stages).not.toContain('paused');
    expect(stages).not.toContain('stopped');
    expect(warnings.at(-1)).toMatch(/may still be recording/i);
    expect(requests.some(url => url.endsWith('/audio'))).toBe(false);
    await session.stop();
    expect(stops).toBe(2);
    expect(stages.at(-1)).toBe('stopped');
  });

  it.each([
    [503, { sessionId: 'test-id', isRecording: false }],
    [200, { sessionId: 'test-id', isRecording: true }],
    [200, { sessionId: 'test-id', ok: true }],
    [200, { isRecording: false, sessionId: 'other' }],
    [200, { isRecording: false }],
    [200, { sessionId: 'test-id', ok: false, isRecording: false }],
  ])('rejects unsafe stop confirmation %i %j', async (status, body) => {
    const stages = [];
    const session = make(async url => (url.endsWith('/start')
      ? jsonResponse({ sessionId: 'test-id', isRecording: true }) : jsonResponse(body, status)),
    { onStage: value => stages.push(value.stage) });
    await session.start();
    await session.pause();
    expect(stages.at(-1)).toBe('recording');
    expect(stages).not.toContain('paused');
  });

  it.each(['same', 'replacement'])('does not repeat a stop for a %s session already off', async sessionId => {
    const requests = [];
    const session = make(async url => {
      requests.push(url);
      if (url.endsWith('/start')) return jsonResponse({ sessionId: 'same', isRecording: true });
      if (url.endsWith('/stop')) throw new Error('response lost');
      return jsonResponse({ sessionId, isRecording: false });
    });
    await session.start();
    await session.stop();
    await session.stop();
    expect(requests.filter(url => url.endsWith('/stop'))).toHaveLength(1);
    expect(requests.some(url => url.endsWith('/audio'))).toBe(sessionId === 'same');
    expect(session.state).toBe(sessionId === 'same' ? 'stopped' : 'recording');
  });

  it('ignores duplicate stop and a late reply after cancellation', async () => {
    let finish;
    const requests = [];
    const stages = [];
    const session = make(async url => {
      requests.push(url);
      if (url.endsWith('/stop')) return new Promise(resolve => { finish = resolve; });
      return jsonResponse({ isRecording: true });
    }, { onStage: value => stages.push(value) });
    await session.start();
    const pending = session.pause();
    await session.stop();
    session.cancel();
    finish(jsonResponse({ isRecording: false }));
    await pending;
    expect(session.state).toBe('cancelled');
    expect(stages.at(-1).message).toMatch(/check the mac/i);
    expect(requests.filter(url => url.endsWith('/stop'))).toHaveLength(1);
    expect(requests.some(url => url.endsWith('/audio'))).toBe(false);
  });

  it('applies only live snapshots for the established capture', async () => {
    vi.useFakeTimers();
    try {
      const texts = [];
      const snapshots = [{}, { sessionId: 'other' }, { sessionId: 'same' }];
      const session = make(async url => {
        if (url.endsWith('/start')) return jsonResponse({ sessionId: 'same', isRecording: true });
        if (url.endsWith('/stop')) return jsonResponse({ sessionId: 'same', isRecording: false });
        return jsonResponse({ ...snapshots.shift(), isRecording: true, finalTokens: [{ text: 'sample' }] });
      }, { pollMs: 500, onTranscript: value => texts.push(value.finalText) });
      await session.start();
      await vi.advanceTimersByTimeAsync(1000);
      expect(texts).not.toContain('sample');
      await vi.advanceTimersByTimeAsync(500);
      expect(texts).toContain('sample');
      await session.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('completes the archive once if Stop supersedes a pending pause', async () => {
    let finish;
    const archived = [];
    const session = make(async url => {
      if (url.endsWith('/stop')) return new Promise(resolve => { finish = resolve; });
      if (url.endsWith('/audio')) return { ok: true, status: 200, blob: async () => new Blob(['fixture']) };
      return jsonResponse({ isRecording: true });
    }, { onAudio: value => archived.push(value.complete) });
    await session.start();
    const pending = session.pause();
    await session.stop();
    finish(jsonResponse({ isRecording: false }));
    await pending;
    expect(session.state).toBe('stopped');
    expect(archived).toEqual([true]);
  });
});
