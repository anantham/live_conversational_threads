// Test intent (TalkMap live capture, capture_id_v1; contract in docs/TALKMAP_BRIDGE_API.md):
// - Live capture is refused, before any command, by a TalkMap that cannot scope commands to one capture.
// - Every stop, snapshot, audio and slice request names this capture; a stop never ends another
//   client's capture, and media from another capture is never transcribed, archived or exported.
// - The page says "stopped" or "paused" only after the Mac confirms this capture is off. A lost Start
//   reply is reconciled with the Mac, and a cancelled start cannot begin recording later.
// - A missing audio part marks the archive incomplete; one failed diarization slice keeps TalkMap's words.
// The fake Mac below applies commands in the order they ARRIVE and can lose or hold any reply, so the
// assertions are about what the Mac is doing, not about which requests the client sent.

import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions');
});

import {
  CAPTURE_HEADER,
  CAPTURE_PROTOCOL,
  LOCAL_TALKMAP_BRIDGE_URL,
  TalkMapLocalLiveSession,
} from './talkMapLocalLiveSession.js';

const TOKEN = 'm5-secret-token-123';
const M5_STT = 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

class FakeMac {
  constructor({ capabilities = [CAPTURE_PROTOCOL] } = {}) {
    this.capabilities = capabilities;
    this.active = null; // { sessionId, operationId, recording }
    this.cancelledOps = new Set();
    this.media = new Map(); // sessionId -> { audio, slices, finalTokens }
    this.log = [];
    this.lose = new Set(); // "METHOD path": apply, then lose the reply once
    this.hold = new Map(); // "METHOD path": deliver the request only when released
    this.count = 0;
    this.m5 = null; // optional M5 handler
  }

  // Another client (or the Mac's own UI) starts a capture.
  startOther() {
    const sessionId = `other-${++this.count}`;
    this.active = { sessionId, operationId: 'other-op', recording: true };
    this.media.set(sessionId, { audio: `audio:${sessionId}`, slices: [`slice:${sessionId}`], finalTokens: [] });
    return sessionId;
  }

  stopActiveLocally() { if (this.active) this.active.recording = false; }

  snapshot(id = this.active?.sessionId) {
    const media = this.media.get(id);
    return {
      sessionId: id,
      operationId: this.active?.sessionId === id ? this.active.operationId : undefined,
      isRecording: Boolean(this.active?.sessionId === id && this.active.recording),
      finalTokens: media?.finalTokens || [],
      partialTokens: [],
      remoteSliceCount: media?.slices.length || 0,
    };
  }

  apply(method, path, query, body) {
    if (path === '/health') {
      return json({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true, capabilities: this.capabilities });
    }
    if (method === 'POST' && path === '/api/v1/session/start') {
      if (this.cancelledOps.has(body.operationId)) return json({ ok: false, error: 'operation_cancelled' }, 409);
      if (this.active?.recording) return json({ ok: false, error: 'capture_active', sessionId: this.active.sessionId }, 409);
      const sessionId = `cap-${++this.count}`;
      this.active = { sessionId, operationId: body.operationId, recording: true };
      this.media.set(sessionId, { audio: `audio:${sessionId}`, slices: [], finalTokens: [{ text: 'hello', speaker: 'Me', startMs: 0, endMs: 500 }] });
      return json(this.snapshot(sessionId));
    }
    if (method === 'POST' && path === '/api/v1/session/stop') {
      if (body.operationId) {
        if (this.active?.operationId === body.operationId) {
          this.active.recording = false;
          return json({ ...this.snapshot(this.active.sessionId), operationId: body.operationId });
        }
        this.cancelledOps.add(body.operationId);
        return json({ ok: true, operationId: body.operationId, isRecording: false });
      }
      if (this.active?.recording && this.active.sessionId !== body.sessionId) {
        return json({ ok: false, error: 'capture_mismatch', activeSessionId: this.active.sessionId }, 409);
      }
      if (this.active?.sessionId === body.sessionId) this.active.recording = false;
      return json({ ...this.snapshot(body.sessionId), isRecording: false });
    }
    if (path === '/api/v1/session/snapshot') {
      const id = query.get('sessionId');
      if (id && this.active?.sessionId !== id) return json({ ok: false, error: 'capture_mismatch' }, 409);
      return this.active ? json(this.snapshot()) : json({ isRecording: false });
    }
    const slice = path.match(/^\/api\/v1\/session\/remote-slices\/(\d+)$/);
    if (path === '/api/v1/session/audio' || slice) {
      const id = query.get('sessionId');
      const media = this.media.get(id);
      const bytes = slice ? media?.slices[Number(slice[1])] : media?.audio;
      if (!bytes) return json({ ok: false, error: 'capture_mismatch' }, 409);
      return new Response(bytes, { status: 200, headers: { 'Content-Type': 'audio/wav', [CAPTURE_HEADER]: id } });
    }
    return json({ ok: false }, 404);
  }

  fetch = async (url, init = {}) => {
    if (url.startsWith(M5_STT)) {
      this.log.push({ method: init.method, path: 'M5', auth: init.headers?.Authorization });
      if (!this.m5) return json({ ok: false }, 503);
      return this.m5(init.body);
    }
    const parsed = new URL(url);
    const method = init.method || 'GET';
    const key = `${method} ${parsed.pathname}`;
    const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
    this.log.push({ method, path: parsed.pathname, query: parsed.search, body, auth: init.headers?.Authorization });
    if (this.hold.has(key)) {
      const gate = this.hold.get(key);
      this.hold.delete(key);
      await gate.promise;
    }
    const res = this.apply(method, parsed.pathname, parsed.searchParams, body);
    if (this.lose.has(key)) {
      this.lose.delete(key);
      throw new TypeError('reply lost');
    }
    return res;
  };

  holdNext(key) {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    this.hold.set(key, { promise });
    return release;
  }

  sent(path) { return this.log.filter(entry => entry.path === path); }
}

function makeSession(mac, extra = {}) {
  const stages = [], warnings = [], audios = [];
  const session = new TalkMapLocalLiveSession({
    url: LOCAL_TALKMAP_BRIDGE_URL,
    token: TOKEN,
    pollMs: 60_000,
    fetchImpl: mac.fetch,
    onStage: value => stages.push(value),
    onFailure: value => warnings.push(value.message),
    onAudio: value => audios.push(value),
    ...extra,
  });
  return { session, stages, warnings, audios, last: () => stages.at(-1)?.stage };
}

const text = blob => (typeof blob.text === 'function' ? blob.text() : new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(blob); }));
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('TalkMap live capture protocol', () => {
  it('refuses live capture on a TalkMap without capture IDs, before any command', async () => {
    const mac = new FakeMac({ capabilities: ['mic', 'shared_library_rw'] });
    const { session, warnings, last } = makeSession(mac);
    await expect(session.start()).rejects.toMatchObject({ code: 'talkmap_outdated' });
    expect(last()).toBe('error');
    expect(warnings.at(-1)).toMatch(/Update TalkMap/);
    expect(mac.sent('/api/v1/session/start')).toHaveLength(0);
    expect(mac.active).toBeNull();
  });

  it('names its capture in every request and exports only that capture\'s audio', async () => {
    const mac = new FakeMac();
    const { session, audios, last } = makeSession(mac);
    await session.start();
    const captureId = mac.active.sessionId;
    expect(mac.sent('/api/v1/session/start')[0].body.operationId).toEqual(expect.any(String));
    await session._pollOnce();
    await session.stop();
    expect(last()).toBe('stopped');
    expect(mac.active.recording).toBe(false);
    expect(mac.sent('/api/v1/session/stop')[0].body).toEqual({ sessionId: captureId });
    for (const path of ['/api/v1/session/snapshot', '/api/v1/session/audio']) {
      expect(mac.sent(path).every(entry => entry.query === `?sessionId=${captureId}`)).toBe(true);
    }
    expect(audios.at(-1)).toMatchObject({ complete: true, missingParts: [] });
    expect(await text(audios.at(-1).blob)).toBe(`audio:${captureId}`);
    expect(mac.log.every(entry => entry.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('cannot stop another client\'s capture, and keeps its own audio', async () => {
    const mac = new FakeMac();
    const { session, audios, last } = makeSession(mac);
    await session.start();
    const mine = mac.active.sessionId;
    mac.stopActiveLocally();
    const theirs = mac.startOther();
    await session.stop();
    expect(mac.active).toMatchObject({ sessionId: theirs, recording: true });
    expect(last()).toBe('stopped');
    expect(await text(audios.at(-1).blob)).toBe(`audio:${mine}`);
  });

  it.each(['pause', 'stop'])('does not report %s when the Mac\'s reply is lost, and a retry confirms it', async action => {
    const mac = new FakeMac();
    const { session, warnings, stages, last } = makeSession(mac);
    await session.start();
    mac.lose.add('POST /api/v1/session/stop');
    await session[action]();
    expect(last()).toBe('recording');
    expect(stages.map(s => s.stage)).not.toContain(action === 'pause' ? 'paused' : 'stopped');
    expect(warnings.at(-1)).toMatch(/may still be recording/);
    expect(mac.sent('/api/v1/session/audio')).toHaveLength(0);
    await session.stop();
    expect(last()).toBe('stopped');
  });

  it.each([
    [{ sessionId: 'cap-1', isRecording: true }, 200],
    [{ sessionId: 'cap-1' }, 200],
    [{ isRecording: false }, 200],
    [{ sessionId: 'cap-1', isRecording: false, ok: false }, 200],
    [{ sessionId: 'cap-1', isRecording: false }, 503],
  ])('treats stop reply %j (%i) as unconfirmed', async (reply, status) => {
    const mac = new FakeMac();
    const { session, last } = makeSession(mac);
    await session.start();
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, query, body) => (path === '/api/v1/session/stop' ? json(reply, status) : real(method, path, query, body));
    await session.pause();
    expect(last()).toBe('recording');
  });

  it('adopts the capture when the Start reply is lost but the Mac reports this operation', async () => {
    const mac = new FakeMac();
    const { session, last } = makeSession(mac);
    mac.lose.add('POST /api/v1/session/start');
    await expect(session.start()).resolves.toMatchObject({ ok: true, reconciled: true });
    expect(last()).toBe('recording');
    await session.stop();
    expect(mac.active.recording).toBe(false);
    expect(last()).toBe('stopped');
  });

  it('keeps warning after a lost Start reply it cannot reconcile, and Stop ends that operation', async () => {
    const mac = new FakeMac();
    const { session, warnings, last } = makeSession(mac);
    mac.lose.add('POST /api/v1/session/start');
    mac.lose.add('GET /api/v1/session/snapshot');
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain' });
    expect(mac.active.recording).toBe(true);
    expect(warnings.at(-1)).toMatch(/may be recording/);
    mac.lose.add('POST /api/v1/session/stop');
    await session.stop();
    expect(last()).not.toBe('stopped');
    await session.stop();
    expect(mac.active.recording).toBe(false);
    expect(last()).toBe('stopped');
  });

  it('a Start reply without a capture ID is not a start', async () => {
    const mac = new FakeMac();
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, query, body) => {
      const res = real(method, path, query, body);
      return path === '/api/v1/session/start' ? json({ ok: true, isRecording: true }) : res;
    };
    const { session } = makeSession(mac);
    // The Mac did start; the reconcile finds this operation and adopts its real ID.
    await session.start();
    expect(session.captureId).toBe(mac.active.sessionId);
  });

  it('a start cancelled before the Mac runs it can never begin recording', async () => {
    const mac = new FakeMac();
    const { session, last } = makeSession(mac);
    const release = mac.holdNext('POST /api/v1/session/start');
    const pending = session.start();
    await vi.waitFor(() => expect(mac.sent('/api/v1/session/start')).toHaveLength(1));
    session.cancel();
    await flush();
    release();
    await expect(pending).resolves.toMatchObject({ cancelled: true });
    await flush();
    expect(mac.active).toBeNull();
    expect(last()).toBe('cancelled');
  });

  it('cancel while recording warns until the Mac confirms, and never stops another capture', async () => {
    const mac = new FakeMac();
    const { session, warnings, stages } = makeSession(mac);
    await session.start();
    mac.stopActiveLocally();
    const theirs = mac.startOther();
    session.cancel();
    expect(stages.at(-1).message).toMatch(/Waiting for the Mac/);
    await vi.waitFor(() => expect(stages.at(-1).message).toMatch(/confirmed/));
    expect(mac.active).toMatchObject({ sessionId: theirs, recording: true });

    const lost = new FakeMac();
    const second = makeSession(lost);
    await second.session.start();
    lost.lose.add('POST /api/v1/session/stop');
    second.session.cancel();
    await vi.waitFor(() => expect(second.warnings.at(-1)).toMatch(/may still be recording/));
    expect(warnings).toEqual([]);
  });

  it('refuses media that does not name this capture', async () => {
    const mac = new FakeMac();
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, query, body) => {
      const res = real(method, path, query, body);
      if (path === '/api/v1/session/audio' || path.includes('remote-slices')) {
        return new Response('someone else', { status: 200, headers: { [CAPTURE_HEADER]: 'other' } });
      }
      return res;
    };
    mac.m5 = vi.fn(async () => json({ segments: [] }));
    const { session, audios, warnings, last } = makeSession(mac, { m5Url: M5_STT, m5Token: 'm5-tok' });
    await session.start();
    mac.media.get(session.captureId).slices.push('slice');
    await session._pollOnce();
    await session.stop();
    expect(mac.m5).not.toHaveBeenCalled();
    expect(audios).toHaveLength(0);
    expect(warnings.at(-1)).toMatch(/did not return the audio/);
    expect(last()).toBe('stopped');
  });

  it('marks the archive incomplete when an earlier part\'s audio is missing', async () => {
    const mac = new FakeMac();
    const { session, audios } = makeSession(mac);
    await session.start();
    mac.lose.add('GET /api/v1/session/audio');
    await session.pause();
    expect(session.state).toBe('paused');
    await session.resume();
    await session.stop();
    expect(audios.at(-1)).toMatchObject({ complete: false, missingParts: [1] });
    expect(audios.at(-1).segments).toHaveLength(1);
  });

  it('keeps TalkMap\'s Remote words where diarization failed and replaces them where it succeeded', async () => {
    const mac = new FakeMac();
    let calls = 0;
    mac.m5 = vi.fn(async () => (++calls === 1
      ? json({ segments: [{ text: 'diarized one', speaker: 'SPEAKER_00', start: 0.1, end: 1 }] })
      : json({ ok: false }, 503)));
    const transcripts = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push('slice-0', 'slice-1');
    media.finalTokens = [
      { text: 'raw one', speaker: 'Remote', startMs: 1000, endMs: 2000 },
      { text: 'raw two', speaker: 'Remote', startMs: 7000, endMs: 8000 },
    ];
    await session._pollOnce();
    await session.diarizeQueue;
    expect(transcripts.at(-1)).toContain('diarized one');
    expect(transcripts.at(-1)).not.toContain('raw one');
    expect(transcripts.at(-1)).toContain('raw two');
    await session.stop();
  });

  it('completes the archive once if Stop supersedes a pending pause', async () => {
    const mac = new FakeMac();
    const { session, audios, last } = makeSession(mac);
    await session.start();
    const release = mac.holdNext('POST /api/v1/session/stop');
    const pending = session.pause();
    await session.stop();
    release();
    await pending;
    expect(last()).toBe('stopped');
    expect(audios.map(a => a.complete)).toEqual([true]);
  });

  it('fails closed without contacting anything when the bridge or M5 address is untrusted', async () => {
    const fetchImpl = vi.fn();
    const noUrl = new TalkMapLocalLiveSession({ token: TOKEN, fetchImpl });
    await expect(noUrl.start()).rejects.toMatchObject({ code: 'invalid_url' });
    expect(fetchImpl).not.toHaveBeenCalled();
    const mac = new FakeMac();
    const { session } = makeSession(mac, { m5Url: 'https://evil.example.com/v1/audio/transcriptions', m5Token: 'm5-tok' });
    expect(session.m5Url).toBe('');
    expect(session.m5Token).toBe('');
  });
});
