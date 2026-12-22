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
  probeTalkMapBridge,
} from './talkMapLocalLiveSession.js';

const TOKEN = 'm5-secret-token-123';
const M5_STT = 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions';
const BASE = '/api/v2/capture';
const VOICE_MODEL = 'ecapa-tdnn-192';
const VOICE_DIMENSIONS = 192;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// A whole WAV file whose payload is `label`, so tests can tell whose audio they got.
function wav(label, ms = 0) {
  const text = new TextEncoder().encode(label);
  const size = Math.max(8, Math.ceil(text.length / 2) * 2, Math.round(ms * 32) & ~1);
  const data = new Uint8Array(size).fill(32);
  data.set(text);
  const bytes = new Uint8Array(44 + data.length);
  const view = new DataView(bytes.buffer);
  const put = (at, text) => [...text].forEach((c, i) => { bytes[at + i] = c.charCodeAt(0); });
  put(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); put(8, 'WAVE'); put(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  put(36, 'data'); view.setUint32(40, data.length, true); bytes.set(data, 44);
  return bytes;
}

// The capture_id_v1 contract (docs/TALKMAP_BRIDGE_API.md, "Live capture") as a fake Mac.
class FakeMac {
  constructor({ capabilities = [CAPTURE_PROTOCOL], authenticated = true, retainMedia = true, audioMs = 1000 } = {}) {
    Object.assign(this, { capabilities, authenticated, retainMedia, audioMs });
    this.active = null; // { sessionId, operationId, recording }
    this.ops = new Map(); // operationId -> 'cancelled' | sessionId
    this.media = new Map(); // sessionId -> { audio, slices, finalTokens }
    this.log = [];
    this.lose = new Set(); // "METHOD path": apply, then lose the reply once
    this.drop = new Set(); // "METHOD path": lose the request once, before the Mac sees it
    this.hold = new Map(); // "METHOD path": apply only when released
    this.delay = new Map(); // "METHOD path": apply now, deliver the reply when released
    this.count = 0;
    this.epochN = 1; // changes when the Mac's own Stop control is pressed
    this.revision = 0;
    this.m5 = null; // optional M5 handler
  }

  // Another client (or the Mac's own UI) starts a capture.
  startOther() {
    const sessionId = `other-${++this.count}`;
    this.active = { sessionId, operationId: 'other-op', recording: true };
    this.media.set(sessionId, { audio: wav(`audio:${sessionId}`), slices: [wav(`slice:${sessionId}`)], finalTokens: [] });
    return sessionId;
  }

  stopActiveLocally() { if (this.active) this.active.recording = false; }

  // The Mac's own Stop control: stops capture and refuses every start ID issued or asked for before it.
  emergencyStop() {
    this.stopActiveLocally();
    this.epochN += 1;
    for (const [id, state] of this.ops) if (state === 'issued') this.ops.set(id, 'cancelled');
  }

  snapshot(id) {
    const media = this.media.get(id);
    const active = this.active?.sessionId === id;
    return {
      sessionId: id,
      operationId: active ? this.active.operationId : undefined,
      isRecording: Boolean(active && this.active.recording),
      finalTokens: media?.finalTokens || [],
      partialTokens: active && this.active.recording ? (media?.partialTokens || []) : [],
      revision: ++this.revision,
      remoteSliceCount: media?.slices.length || 0,
      sliceDurationMs: 6000,
    };
  }

  apply(method, path, body) {
    if (path === '/health') {
      return json({ ok: true, service: 'TalkMap', authRequired: true, authenticated: this.authenticated, capabilities: this.capabilities, captureEpoch: `epoch-${this.epochN}` });
    }
    if (method === 'POST' && path === `${BASE}/operations`) {
      if (body.captureEpoch !== `epoch-${this.epochN}`) return json({ ok: false, error: 'stopped_on_mac' }, 409);
      const operationId = `op-${++this.count}`;
      this.ops.set(operationId, 'issued');
      return json({ ok: true, operationId, expiresInMs: 60_000 });
    }
    if (method === 'POST' && path === `${BASE}/start`) {
      if (!body.operationId) return json({ ok: false, error: 'invalid_request' }, 400);
      const seen = this.ops.get(body.operationId);
      if (seen === 'issued') this.ops.set(body.operationId, 'used'); // any Start uses up its ID
      // A repeated operation never starts a second capture.
      if (seen && seen !== 'cancelled' && this.active?.sessionId === seen && this.active.recording) {
        return json({ ...this.snapshot(seen), operationId: body.operationId });
      }
      if (seen !== 'issued') return json({ ok: false, error: 'operation_cancelled' }, 409);
      if (this.active?.recording) return json({ ok: false, error: 'capture_active', sessionId: this.active.sessionId }, 409);
      const sessionId = `cap-${++this.count}`;
      if (!this.retainMedia) this.media.clear();
      this.active = { sessionId, operationId: body.operationId, recording: true };
      this.ops.set(body.operationId, sessionId);
      this.media.set(sessionId, { audio: wav(`audio:${sessionId}`, this.audioMs), slices: [], finalTokens: [{ text: 'hello', speaker: 'Me', startMs: 0, endMs: 500 }] });
      return json({ ...this.snapshot(sessionId), operationId: body.operationId });
    }
    if (method === 'POST' && path === `${BASE}/stop`) {
      if (body.operationId) {
        const owned = this.ops.get(body.operationId);
        const started = Boolean(owned && !['cancelled', 'issued', 'used'].includes(owned));
        if (started && this.active?.sessionId === owned) this.active.recording = false;
        if (!started) this.ops.set(body.operationId, 'cancelled');
        return json({ ok: true, operationId: body.operationId, isRecording: false, started, ...(started ? { sessionId: owned } : {}) });
      }
      if (!this.media.has(body.sessionId)) return json({ ok: false, error: 'capture_unknown', isRecording: false }, 410);
      if (this.active?.sessionId === body.sessionId) this.active.recording = false;
      return json(this.snapshot(body.sessionId));
    }
    const op = path.match(/^\/api\/v2\/capture\/operations\/([^/]+)$/);
    if (op) {
      const owned = this.ops.get(op[1]);
      if (!owned) return json({ ok: false, error: 'operation_unknown' }, 404);
      if (owned === 'issued') return json({ operationId: op[1], state: 'issued', isRecording: false });
      if (['cancelled', 'used'].includes(owned)) return json({ operationId: op[1], state: 'cancelled', isRecording: false });
      const snap = this.snapshot(owned);
      return json({ ...snap, operationId: op[1], state: snap.isRecording ? 'recording' : 'stopped' });
    }
    const scoped = path.match(/^\/api\/v2\/capture\/sessions\/([^/]+)\/(snapshot|audio|remote-slices\/(\d+))$/);
    if (scoped) {
      const [, id, what, slice] = scoped;
      const media = this.media.get(id);
      if (what === 'snapshot') {
        return media ? json(this.snapshot(id)) : json({ ok: false, error: 'capture_unknown', isRecording: false }, 410);
      }
      const bytes = slice != null ? media?.slices[Number(slice)] : media?.audio;
      if (!bytes) return json({ ok: false, error: 'media_unavailable' }, 410);
      return new Response(bytes, { status: 200, headers: { 'Content-Type': 'audio/wav', [CAPTURE_HEADER]: id } });
    }
    return json({ ok: false, error: 'not_found' }, 404);
  }

  fetch = async (url, init = {}) => {
    if (url.startsWith(M5_STT)) {
      this.log.push({ method: init.method, path: 'M5', auth: init.headers?.Authorization });
      if (!this.m5) return json({ ok: false }, 503);
      return this.m5(init.body);
    }
    const parsed = new URL(url);
    const method = init.method || 'GET';
    const path = parsed.pathname;
    const key = `${method} ${path}`;
    const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
    this.log.push({ method, path, body, auth: init.headers?.Authorization });
    const take = map => { const gate = map.get(key); map.delete(key); return gate?.promise; };
    if (this.drop.has(key)) {
      this.drop.delete(key);
      throw new TypeError('request lost');
    }
    if (this.hold.has(key)) await take(this.hold);
    const res = this.apply(method, path, body);
    if (this.delay.has(key)) await take(this.delay);
    if (this.lose.has(key)) {
      this.lose.delete(key);
      throw new TypeError('reply lost');
    }
    return res;
  };

  gate(map, key) {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    map.set(key, { promise });
    return release;
  }

  holdNext(key) { return this.gate(this.hold, key); }
  delayReply(key) { return this.gate(this.delay, key); }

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
const START = `${BASE}/start`;
const STOP = `${BASE}/stop`;
const replyFor = (mac, match, reply) => {
  const real = mac.apply.bind(mac);
  mac.apply = (method, path, body) => (match(method, path) ? reply(real(method, path, body), body) : real(method, path, body));
};

describe('TalkMap live capture protocol', () => {
  it('refuses live capture on a TalkMap without capture IDs, before any command', async () => {
    const mac = new FakeMac({ capabilities: ['mic', 'shared_library_rw'] });
    const { session, warnings, last } = makeSession(mac);
    await expect(session.start()).rejects.toMatchObject({ code: 'talkmap_outdated' });
    expect(last()).toBe('error');
    expect(warnings.at(-1)).toMatch(/Update TalkMap/);
    expect(mac.sent(START)).toHaveLength(0);
    expect(mac.active).toBeNull();
  });

  it('refuses live capture when the Mac does not accept this page\'s token, even if it lists the protocol', async () => {
    const mac = new FakeMac({ authenticated: false });
    const { session } = makeSession(mac);
    await expect(session.start()).rejects.toMatchObject({ code: 'unauthorized' });
    expect(mac.sent(START)).toHaveLength(0);
  });

  it('treats a missing capture route (an older TalkMap behind the same address) as not started', async () => {
    const mac = new FakeMac();
    // An older build: the v2 routes do not exist, so nothing runs.
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, body) => (path.startsWith(BASE) ? json({ ok: false, error: 'not_found' }, 404) : real(method, path, body));
    const { session, warnings } = makeSession(mac);
    await expect(session.start()).rejects.toMatchObject({ code: 'not_started' });
    expect(warnings.at(-1)).toMatch(/Update TalkMap/);
    expect(mac.sent(STOP)).toHaveLength(0);
    expect(mac.active).toBeNull();
  });

  it.each([
    [() => json({ ok: true, operationId: '  ' })],
    [() => json({ ok: false, error: 'busy' }, 503)],
  ])('starts nothing when the Mac does not issue a valid start ID (%#)', async reply => {
    const mac = new FakeMac();
    replyFor(mac, (m, path) => path === `${BASE}/operations`, reply);
    const { session } = makeSession(mac);
    await expect(session.start()).rejects.toMatchObject({ code: 'not_started' });
    expect(mac.sent(START)).toHaveLength(0);
  });

  it('a refused Start uses up its ID, so replaying it later cannot record', async () => {
    const mac = new FakeMac();
    mac.startOther();
    const { session } = makeSession(mac);
    await expect(session.start()).rejects.toMatchObject({ code: 'not_started' });
    const refused = mac.sent(START)[0].body;
    mac.stopActiveLocally();
    const replay = mac.apply('POST', START, refused);
    expect(replay.status).toBe(409);
    expect(mac.active.sessionId).toMatch(/^other-/);
  });

  it('names its capture in every request and exports only that capture\'s audio', async () => {
    const mac = new FakeMac();
    const { session, audios, last } = makeSession(mac);
    await session.start();
    const captureId = mac.active.sessionId;
    expect(mac.sent(START)[0].body.operationId).toBe(mac.sent(`${BASE}/operations`).length ? 'op-1' : null);
    await session._pollOnce();
    await session.stop();
    expect(last()).toBe('stopped');
    expect(mac.active.recording).toBe(false);
    expect(mac.sent(STOP)[0].body).toEqual({ sessionId: captureId });
    expect(mac.sent(`${BASE}/sessions/${captureId}/snapshot`)).toHaveLength(1);
    expect(mac.sent(`${BASE}/sessions/${captureId}/audio`)).toHaveLength(1);
    expect(audios.at(-1)).toMatchObject({ complete: true, missingParts: [] });
    expect(await text(audios.at(-1).blob)).toContain(`audio:${captureId}`);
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
    expect(await text(audios.at(-1).blob)).toContain(`audio:${mine}`);
  });

  it('marks the recording incomplete when the Mac no longer has its audio', async () => {
    const mac = new FakeMac({ retainMedia: false });
    const { session, audios, warnings } = makeSession(mac);
    await session.start();
    mac.stopActiveLocally();
    mac.media.clear();
    await session.stop();
    expect(audios).toHaveLength(0);
    expect(warnings.at(-1)).toMatch(/no longer has part|did not return the audio/);
  });

  it.each(['pause', 'stop'])('does not report %s when the Mac\'s reply is lost, and a retry confirms it', async action => {
    const mac = new FakeMac();
    const { session, warnings, stages, last } = makeSession(mac);
    await session.start();
    mac.lose.add(`POST ${STOP}`);
    await session[action]();
    expect(last()).toBe('recording');
    expect(stages.map(s => s.stage)).not.toContain(action === 'pause' ? 'paused' : 'stopped');
    expect(warnings.at(-1)).toMatch(/may still be recording/);
    expect(mac.log.some(entry => entry.path.endsWith('/audio'))).toBe(false);
    await session.stop();
    expect(last()).toBe('stopped');
  });

  it('keeps the transcript when the confirming stop receipt carries none', async () => {
    const mac = new FakeMac();
    const transcripts = [];
    const { session, last } = makeSession(mac, { onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    mac.lose.add(`POST ${STOP}`);
    await session.stop();
    replyFor(mac, (m, path) => path === STOP, (res, body) => json({ sessionId: body.sessionId, isRecording: false }));
    await session.stop();
    expect(last()).toBe('stopped');
    expect(transcripts.at(-1)).toContain('hello');
  });

  it.each([
    [{ sessionId: 'ID', isRecording: true }, 200],
    [{ sessionId: 'ID' }, 200],
    [{ isRecording: false }, 200],
    [{ sessionId: 'ID', isRecording: false, ok: false }, 200],
    [{ sessionId: 'ID', isRecording: false }, 503],
    [{ ok: false, error: 'capture_mismatch', activeSessionId: 'other-1' }, 409],
    [{ ok: false, error: 'capture_unknown', isRecording: true }, 410],
    [{ ok: true, error: 'capture_unknown' }, 410],
  ])('treats stop reply %j (%i) as unconfirmed', async (reply, status) => {
    const mac = new FakeMac();
    const { session, last } = makeSession(mac);
    await session.start();
    const id = session.captureId;
    const body = JSON.parse(JSON.stringify(reply).replaceAll('"ID"', JSON.stringify(id)));
    const real = mac.apply.bind(mac);
    // Answer without applying the stop, so the Mac really is still recording.
    mac.apply = (method, path, b) => (path === STOP ? json(body, status) : real(method, path, b));
    await session.pause();
    expect(mac.active.recording).toBe(true);
    expect(last()).toBe('recording');
  });

  it('the same stop reply with the right ID and ok is confirmed (control)', async () => {
    const mac = new FakeMac();
    const { session, last } = makeSession(mac);
    await session.start();
    await session.pause();
    expect(last()).toBe('paused');
  });

  it('adopts the capture when the Start reply is lost but the Mac reports this operation', async () => {
    const mac = new FakeMac();
    const { session, last } = makeSession(mac);
    mac.lose.add(`POST ${START}`);
    await expect(session.start()).resolves.toMatchObject({ ok: true, reconciled: true });
    expect(last()).toBe('recording');
    await session.stop();
    expect(mac.active.recording).toBe(false);
    expect(last()).toBe('stopped');
  });

  it.each([
    ['a server error after the Mac started', () => json({ ok: false, error: 'internal' }, 500)],
    ['a success reply that says it failed', (res) => res.json().then(body => json({ ...body, ok: false }))],
    ['a blank capture ID', (res) => res.json().then(body => json({ ...body, sessionId: '  ' }))],
  ])('reconciles instead of trusting %s', async (label, reply) => {
    const mac = new FakeMac();
    replyFor(mac, (m, path) => path === START, reply);
    const { session, last } = makeSession(mac);
    await expect(session.start()).resolves.toMatchObject({ reconciled: true });
    expect(session.captureId).toBe(mac.active.sessionId);
    expect(last()).toBe('recording');
  });

  it('stops the operation when it cannot ask the Mac about it, and keeps warning until that is confirmed', async () => {
    const mac = new FakeMac();
    const { session, warnings, last } = makeSession(mac);
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => { throw new TypeError('lost'); });
    mac.drop.add(`POST ${STOP}`);
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain' });
    expect(mac.sent(STOP)).toHaveLength(1);
    expect(mac.active.recording).toBe(true);
    expect(warnings.at(-1)).toMatch(/may be recording/);
    await session.stop();
    expect(mac.active.recording).toBe(false);
    expect(last()).toBe('stopped');
  });

  it('never forgets an unconfirmed start: a new Start first stops it, or refuses', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => { throw new TypeError('lost'); });
    mac.drop.add(`POST ${STOP}`);
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain' });
    const first = mac.active.sessionId;

    mac.drop.add(`POST ${STOP}`);
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain' });
    expect(warnings.at(-1)).toMatch(/earlier start/);
    expect(mac.sent(START)).toHaveLength(1);
    expect(mac.active).toMatchObject({ sessionId: first, recording: true });

    await session.start();
    expect(mac.active.sessionId).not.toBe(first);
    expect(mac.media.get(first)).toBeTruthy();
    expect(session.captureId).toBe(mac.active.sessionId);
  });

  it('a start cancelled before the Mac runs it can never begin recording', async () => {
    const mac = new FakeMac();
    const { session, last } = makeSession(mac);
    const release = mac.holdNext(`POST ${START}`);
    const pending = session.start();
    await vi.waitFor(() => expect(mac.sent(START)).toHaveLength(1));
    session.cancel();
    await flush();
    release();
    await expect(pending).resolves.toMatchObject({ cancelled: true });
    await flush();
    expect(mac.active).toBeNull();
    expect(last()).toBe('cancelled');
  });

  it('cancel before any command was sent says nothing was recording and sends no stop', async () => {
    const mac = new FakeMac();
    const { session, stages } = makeSession(mac);
    const release = mac.holdNext('GET /health');
    const pending = session.start();
    session.cancel();
    release();
    await pending;
    expect(stages.at(-1).message).toMatch(/Nothing was recording/);
    expect(mac.sent(STOP)).toHaveLength(0);
    expect(mac.sent(START)).toHaveLength(0);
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
    lost.lose.add(`POST ${STOP}`);
    second.session.cancel();
    await vi.waitFor(() => expect(second.warnings.at(-1)).toMatch(/may still be recording/));
    expect(warnings).toEqual([]);
  });

  it('an operation cancel is not confirmed by another capture running, or by a failed receipt', async () => {
    for (const reply of [
      json({ ok: false, error: 'capture_mismatch', activeSessionId: 'other-9' }, 409),
      json({ ok: false, operationId: 'X', isRecording: false }),
    ]) {
      const mac = new FakeMac();
      const { session, warnings } = makeSession(mac);
      const release = mac.holdNext(`POST ${START}`);
      const pending = session.start();
      await vi.waitFor(() => expect(mac.sent(START)).toHaveLength(1));
      replyFor(mac, (m, path) => path === STOP, (res, body) => (reply.status === 409 ? reply.clone() : json({ ok: false, operationId: body.operationId, isRecording: false })));
      session.cancel();
      release();
      await pending;
      await vi.waitFor(() => expect(warnings.at(-1)).toMatch(/may still be recording/));
    }
  });

  it('a Start after Cancel waits for that cancel, and its late confirmation does not overwrite the new recording', async () => {
    const mac = new FakeMac();
    const { session, last } = makeSession(mac);
    await session.start();
    const release = mac.delayReply(`POST ${STOP}`);
    session.cancel();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    const next = session.start();
    await flush();
    expect(mac.sent(STOP)).toHaveLength(1); // one request, shared
    release();
    await next;
    await flush();
    expect(last()).toBe('recording');
  });

  it('refuses media that does not name this capture or is not a whole WAV file', async () => {
    for (const bad of [
      () => new Response(wav('someone else'), { status: 200, headers: { [CAPTURE_HEADER]: 'other' } }),
      (id) => new Response(wav('partial'), { status: 206, headers: { [CAPTURE_HEADER]: id } }),
      (id) => new Response('{"ok":false,"error":"busy"}', { status: 200, headers: { [CAPTURE_HEADER]: id } }),
      (id) => new Response(wav('truncated').slice(0, 46), { status: 200, headers: { [CAPTURE_HEADER]: id } }),
      (id) => { const b = new Uint8Array(48); b.set([82, 73, 70, 70, 40, 0, 0, 0, 87, 65, 86, 69]); return new Response(b, { status: 200, headers: { [CAPTURE_HEADER]: id } }); },
      (id) => { const b = wav('x'); new DataView(b.buffer).setUint32(40, 0, true); return new Response(b, { status: 200, headers: { [CAPTURE_HEADER]: id } }); },
    ]) {
      const mac = new FakeMac();
      replyFor(mac, (m, path) => /\/(audio|remote-slices\/\d+)$/.test(path), () => bad(mac.active.sessionId));
      mac.m5 = vi.fn(async () => json({ segments: [] }));
      const { session, audios, warnings, last } = makeSession(mac, { m5Url: M5_STT, m5Token: 'm5-tok' });
      await session.start();
      mac.media.get(session.captureId).slices.push(wav('slice', 6000));
      await session._pollOnce();
      await session.stop();
      expect(mac.m5).not.toHaveBeenCalled();
      expect(audios).toHaveLength(0);
      expect(warnings.at(-1)).toMatch(/no longer has part|did not return the audio/);
      expect(last()).toBe('stopped');
    }
  });

  it('marks the archive incomplete when an earlier part\'s audio is missing', async () => {
    const mac = new FakeMac();
    const { session, audios } = makeSession(mac);
    await session.start();
    mac.lose.add(`GET ${BASE}/sessions/${session.captureId}/audio`);
    await session.pause();
    expect(session.state).toBe('paused');
    await session.resume();
    await session.stop();
    expect(audios.at(-1)).toMatchObject({ complete: false, missingParts: [1] });
    expect(audios.at(-1).segments).toHaveLength(1);
  });

  it('keeps TalkMap\'s Remote words where diarization failed or found no speech, and replaces them where it succeeded', async () => {
    const mac = new FakeMac();
    let calls = 0;
    mac.m5 = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return json({ segments: [{ text: 'diarized one', speaker: 'SPEAKER_00', start: 0.1, end: 1 }] });
      if (calls % 2 === 0) return json({ segments: [] });
      return json({ segments: [{ text: '   ' }] });
    });
    const transcripts = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('slice-0', 6000), wav('slice-1', 6000), wav('slice-2', 6000));
    media.finalTokens = [
      { text: 'raw one', speaker: 'Remote', startMs: 500, endMs: 900 },
      { text: 'raw two', speaker: 'Remote', startMs: 7000, endMs: 8000 },
      { text: 'raw three', speaker: 'Remote', startMs: 13000, endMs: 13500 },
    ];
    await session._pollOnce();
    await session.diarizeQueue;
    expect(transcripts.at(-1)).toContain('diarized one');
    expect(transcripts.at(-1)).not.toContain('raw one');
    expect(transcripts.at(-1)).toContain('raw two');
    expect(transcripts.at(-1)).toContain('raw three');
    expect(mac.log.filter(e => e.path === 'M5').every(e => e.auth === undefined)).toBe(true);
    await session.stop();
  });

  const voiceSample = () => ({ embedding: Array.from({ length: VOICE_DIMENSIONS }, (_, i) => (i % 7) / 7 + 0.01), solo_seconds: 30, cohesion: 0.9 });

  it('sends the M5 token and hands on voice samples only for speakers it heard', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({
      segments: [{ text: 'hi', speaker: 'SPEAKER_00', start: 0, end: 1 }],
      speaker_voice_samples: { model_id: VOICE_MODEL, speakers: { SPEAKER_00: voiceSample(), SPEAKER_07: voiceSample() } },
    }));
    const samples = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, m5Token: 'm5-tok', onVoiceSamples: value => samples.push(...value) });
    await session.start();
    mac.media.get(session.captureId).slices.push(wav('slice-0', 6000));
    await session._pollOnce();
    await session.diarizeQueue;
    expect(mac.log.find(e => e.path === 'M5').auth).toBe('Bearer m5-tok');
    expect(samples.map(sample => sample.speaker)).toEqual(['Remote: SPEAKER_00']);
    await session.stop();
  });

  it('does not repeat diarized speech after Resume, and places the second part after the first', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'diarized', speaker: 'SPEAKER_00', start: 0.1, end: 1 }] }));
    const transcripts = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => transcripts.push(value) });
    await session.start();
    mac.media.get(session.captureId).slices.push(wav('slice-0', 6000));
    await session._pollOnce();
    await session.diarizeQueue;
    await session.pause();
    await session.resume();
    await session._pollOnce();
    const final = transcripts.at(-1);
    expect(final.finalTokens.filter(t => t.text === 'diarized')).toHaveLength(1);
    const hellos = final.finalTokens.filter(t => t.text === 'hello');
    expect(hellos).toHaveLength(2);
    expect(hellos[1].startMs).toBeGreaterThanOrEqual(hellos[0].endMs);
    await session.stop();
  });

  it('starts a new conversation clean after Stop', async () => {
    const mac = new FakeMac();
    const transcripts = [];
    const { session, audios } = makeSession(mac, { onTranscript: value => transcripts.push(value) });
    await session.start();
    await session.stop();
    await session.start();
    expect(transcripts.at(-1).finalTokens.filter(t => t.text === 'hello')).toHaveLength(1);
    await session.stop();
    expect(audios.at(-1).segments).toHaveLength(1);
    expect(audios.at(-1).number).toBe(1);
  });

  it('a queued slice job for one capture never reads another capture\'s slice', async () => {
    const mac = new FakeMac();
    let gate;
    mac.m5 = vi.fn(() => new Promise(resolve => { gate = () => resolve(json({ segments: [{ text: 'late', start: 0, end: 1 }] })); }));
    const { session } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    const first = session.captureId;
    mac.media.get(first).slices.push(wav('a0', 6000), wav('a1', 6000));
    await session._pollOnce();
    await vi.waitFor(() => expect(mac.m5).toHaveBeenCalledTimes(1));
    const oldQueue = session.diarizeQueue;
    session.cancel();
    await vi.waitFor(() => expect(mac.active.recording).toBe(false));
    await session.start();
    const second = session.captureId;
    mac.media.get(second).slices.push(wav('b0', 6000), wav('b1', 6000));
    gate();
    await oldQueue;
    const sliceReads = mac.log.filter(e => e.path.includes('/remote-slices/')).map(e => e.path);
    expect(sliceReads).toEqual([`${BASE}/sessions/${first}/remote-slices/0`]);
    expect(session.diarizedRemoteTokens).toEqual([]);
    mac.m5 = vi.fn(async () => json({ segments: [] }));
    await session.stop();
  });

  it('stops polling and warns when the Mac reports another capture or this one stopped, sending nothing', async () => {
    const mac = new FakeMac();
    const { session, warnings, last } = makeSession(mac);
    await session.start();
    const mine = session.captureId;
    mac.stopActiveLocally();
    mac.startOther();
    await session._pollOnce();
    expect(warnings.at(-1)).toMatch(/no longer recording this conversation/);
    expect(session.pollTimer).toBeNull();
    expect(mac.sent(STOP)).toHaveLength(0);
    await session.stop();
    expect(last()).toBe('stopped');
    expect(mac.sent(STOP)[0].body).toEqual({ sessionId: mine });
  });

  it('ignores a snapshot that names a different capture', async () => {
    const mac = new FakeMac();
    const transcripts = [];
    const { session } = makeSession(mac, { onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    replyFor(mac, (m, path) => path.endsWith('/snapshot'), () => json({ sessionId: 'cap-99', isRecording: true, finalTokens: [{ text: 'not mine', speaker: 'Me', startMs: 0, endMs: 1 }] }));
    await session._pollOnce();
    expect(transcripts.join(' ')).not.toContain('not mine');
    await session.stop();
  });

  it('cancel during finalizing exports nothing and asks the Mac only about this capture', async () => {
    const mac = new FakeMac();
    const { session, audios, last } = makeSession(mac);
    await session.start();
    const mine = session.captureId;
    const release = mac.delayReply(`POST ${STOP}`);
    const stopping = session.stop();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    session.cancel();
    release();
    await stopping;
    await flush();
    expect(audios).toHaveLength(0);
    expect(last()).toBe('cancelled');
    expect(mac.sent(STOP).every(e => e.body.sessionId === mine)).toBe(true);
  });

  it('completes the archive once if Stop supersedes a pending pause', async () => {
    const mac = new FakeMac();
    const { session, audios, last } = makeSession(mac);
    await session.start();
    const release = mac.holdNext(`POST ${STOP}`);
    const pending = session.pause();
    await session.stop();
    release();
    await pending;
    expect(last()).toBe('stopped');
    expect(audios.map(a => a.complete)).toEqual([true]);
  });

  // Round 3: recovery, cancellation and conversation boundaries.
  const uncertainStart = async (mac, session) => {
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => { throw new TypeError('lost'); });
    mac.drop.add(`POST ${STOP}`);
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain' });
  };

  it('runs one recovery at a time: a second Start while the first resolves sends nothing', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    await uncertainStart(mac, session);
    const release = mac.holdNext(`POST ${STOP}`);
    const first = session.start();
    await expect(session.start()).resolves.toMatchObject({ skipped: true });
    release();
    await first;
    expect(mac.sent(START)).toHaveLength(2);
    expect(session.captureId).toBe(mac.active.sessionId);
    await session.stop();
    expect(mac.active.recording).toBe(false);
  });

  it('Cancel during recovery means the retried Start never records', async () => {
    const mac = new FakeMac();
    const { session, last } = makeSession(mac);
    await uncertainStart(mac, session);
    const release = mac.holdNext(`POST ${STOP}`);
    const retry = session.start();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(2));
    session.cancel();
    release();
    await expect(retry).resolves.toMatchObject({ cancelled: true });
    await flush();
    expect(mac.sent(START)).toHaveLength(1);
    expect(mac.active.recording).toBe(false);
    expect(last()).toBe('cancelled');
  });

  it('nothing from a cancelled conversation reaches the next one, even after a failed recovery', async () => {
    const mac = new FakeMac();
    const transcripts = [];
    const { session, audios } = makeSession(mac, { onTranscript: value => transcripts.push(value) });
    await session.start();
    mac.media.get(session.captureId).finalTokens = [{ text: 'secret A', speaker: 'Me', startMs: 0, endMs: 500 }];
    await session.pause();
    await session.resume();
    mac.drop.add(`POST ${STOP}`);
    session.cancel();
    await flush(); await flush();
    mac.drop.add(`POST ${STOP}`);
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain' });
    expect(session.state).toBe('error');
    await session.start();
    expect(transcripts.at(-1).finalText).not.toContain('secret A');
    await session.stop();
    expect(audios.at(-1).segments).toHaveLength(1);
    expect(audios.at(-1).number).toBe(1);
  });

  it('Stop retries an unconfirmed cancel', async () => {
    const mac = new FakeMac();
    const { session, stages } = makeSession(mac);
    await session.start();
    mac.drop.add(`POST ${STOP}`);
    session.cancel();
    await flush(); await flush();
    expect(mac.active.recording).toBe(true);
    await session.stop();
    expect(mac.active.recording).toBe(false);
    expect(stages.at(-1).message).toMatch(/confirmed .* no longer recording/);
  });

  it('a cancel that fails while a new Start waits for it is reported once, by that Start', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    const release = mac.delayReply(`POST ${STOP}`);
    let stops = 0;
    replyFor(mac, (m, path) => path === STOP, res => (++stops === 1 ? json({ ok: false, error: 'busy' }, 503) : res));
    session.cancel();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    const next = session.start();
    const before = warnings.length;
    release();
    await expect(next).rejects.toMatchObject({ code: 'start_uncertain' });
    await flush();
    expect(warnings.slice(before)).toHaveLength(1);
    await session.start();
    expect(session.state).toBe('recording');
  });

  it('reconciles a refusal that also claims this operation is recording', async () => {
    const mac = new FakeMac();
    replyFor(mac, (m, path) => path === START, async res => {
      const body = await res.json();
      return json({ ok: false, error: 'capture_active', operationId: body.operationId, sessionId: body.sessionId, isRecording: true }, 409);
    });
    const { session } = makeSession(mac);
    await expect(session.start()).resolves.toMatchObject({ reconciled: true });
    expect(session.captureId).toBe(mac.active.sessionId);
    await session.stop();
    expect(mac.active.recording).toBe(false);
  });

  it.each([
    ['never reached the Mac', 'drop', /did not start recording/, false],
    ['started, then its reply was lost', 'lose', /may have recorded briefly/, true],
  ])('after a Start that %s, says what the Mac reports about it', async (label, how, message, recorded) => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    mac[how].add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    await expect(session.start()).rejects.toThrow();
    expect(warnings.at(-1)).toMatch(message);
    expect(Boolean(mac.active)).toBe(recorded);
    if (recorded) expect(mac.active.recording).toBe(false);
  });

  it('places a resumed part after the recorded audio, not after time spent stopping', async () => {
    const mac = new FakeMac({ audioMs: 2000 });
    const transcripts = [];
    const { session } = makeSession(mac, { onTranscript: value => transcripts.push(value) });
    await session.start();
    await session.pause();
    await session.resume();
    const hellos = transcripts.at(-1).finalTokens.filter(t => t.text === 'hello');
    expect(hellos.map(t => t.startMs)).toEqual([0, 2000]);
    await session.stop();
  });

  it('a poll reply that arrives after Stop changes nothing, and polls never overlap', async () => {
    const mac = new FakeMac();
    const transcripts = [];
    const { session } = makeSession(mac, { onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    const id = session.captureId;
    const release = mac.delayReply(`GET ${BASE}/sessions/${id}/snapshot`);
    mac.media.get(id).finalTokens = [{ text: 'stale', speaker: 'Me', startMs: 0, endMs: 1 }];
    const old = session._pollOnce();
    await vi.waitFor(() => expect(mac.sent(`${BASE}/sessions/${id}/snapshot`)).toHaveLength(1));
    await session._pollOnce();
    expect(mac.sent(`${BASE}/sessions/${id}/snapshot`)).toHaveLength(1);
    mac.media.get(id).finalTokens = [{ text: 'final', speaker: 'Me', startMs: 0, endMs: 1 }];
    await session.stop();
    release();
    await old;
    expect(transcripts.at(-1)).toContain('final');
    expect(transcripts.join(' ')).not.toContain('stale');
  });

  it('skips a snapshot older than one already shown', async () => {
    const mac = new FakeMac();
    const transcripts = [];
    const { session } = makeSession(mac, { onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    let revision = 5;
    replyFor(mac, (m, path) => path.endsWith('/snapshot'), async res => {
      const body = await res.json();
      return json({ ...body, revision: revision--, finalTokens: [{ text: `rev${revision + 1}`, speaker: 'Me', startMs: 0, endMs: 1 }] });
    });
    await session._pollOnce();
    await session._pollOnce();
    expect(transcripts.at(-1)).toContain('rev5');
    await session.stop();
  });

  it('a terminal snapshot fetches and sends no audio', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [] }));
    const { session } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    mac.media.get(session.captureId).slices.push(wav('late', 6000));
    mac.stopActiveLocally();
    await session._pollOnce();
    await session.diarizeQueue;
    expect(mac.log.some(e => e.path.includes('/remote-slices/'))).toBe(false);
    expect(mac.m5).not.toHaveBeenCalled();
  });

  it.each([
    [{ ok: false, error: 'capture_unknown' }],
    [{ ok: false, error: 'capture_unknown', isRecording: 'true' }],
    [{ ok: false, error: 'capture_unknown', isRecording: false, sessionId: 'someone-else' }],
  ])('a malformed 410 %j never confirms Stop', async reply => {
    const mac = new FakeMac();
    const { session, last } = makeSession(mac);
    await session.start();
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, body) => (path === STOP ? json(reply, 410) : real(method, path, body));
    await session.stop();
    expect(mac.active.recording).toBe(true);
    expect(last()).toBe('recording');
  });

  it('a Resume that may have recorded but was not saved leaves the archive incomplete', async () => {
    const mac = new FakeMac();
    const { session, audios } = makeSession(mac);
    await session.start();
    await session.pause();
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    await expect(session.resume()).rejects.toMatchObject({ code: 'stopped_after_uncertain_start' });
    mac.apply = FakeMac.prototype.apply.bind(mac);
    await session.start();
    await session.stop();
    expect(audios.at(-1)).toMatchObject({ complete: false, missingParts: [2] });
  });

  it('a TalkMap word that runs past the span the M5 heard keeps its speech', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'yes', speaker: 'SPEAKER_00', start: 0.1, end: 1 }] }));
    const transcripts = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('slice-0', 6000));
    media.finalTokens = [{ text: 'yes and then we left', speaker: 'Remote', startMs: 500, endMs: 4500 }];
    await session._pollOnce();
    await session.diarizeQueue;
    expect(transcripts.at(-1)).toContain('yes and then we left');
    await session.stop();
  });

  it('a slice job from a cancelled capture sends nothing while a later Start is still resolving', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'late', speaker: 'S', start: 0, end: 1 }] }));
    const { session } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    const id = session.captureId;
    mac.media.get(id).slices.push(wav('a0', 6000));
    const releaseSlice = mac.delayReply(`GET ${BASE}/sessions/${id}/remote-slices/0`);
    await session._pollOnce();
    await vi.waitFor(() => expect(mac.sent(`${BASE}/sessions/${id}/remote-slices/0`)).toHaveLength(1));
    mac.drop.add(`POST ${STOP}`);
    session.cancel();
    await flush(); await flush();
    const releaseStop = mac.holdNext(`POST ${STOP}`);
    const next = session.start();
    releaseSlice();
    await flush(); await flush();
    expect(mac.m5).not.toHaveBeenCalled();
    releaseStop();
    await next;
  });

  it('survives malformed tokens in a snapshot', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    await session.start();
    mac.media.get(session.captureId).finalTokens = [null, 7, { text: 'ok', speaker: 'Me', startMs: 0, endMs: 1 }];
    await expect(session._pollOnce()).resolves.toBeUndefined();
    await session.stop();
    expect(session.state).toBe('stopped');
  });

  it('refuses a remote Mac that claims this browser is authenticated without a token', async () => {
    const mac = new FakeMac();
    replyFor(mac, (m, path) => path === '/health', () => json({ ok: true, service: 'TalkMap', authRequired: false, authenticated: true, capabilities: [CAPTURE_PROTOCOL] }));
    const session = new TalkMapLocalLiveSession({ url: 'https://adityas-macbook-pro.tail4741ad.ts.net:5449', token: '', fetchImpl: mac.fetch });
    await expect(session.start()).rejects.toMatchObject({ code: 'unauthorized' });
    expect(mac.sent(START)).toHaveLength(0);
  });

  // Round 5.
  it.each([
    [{ isRecording: false, state: 'pending' }],
    [{ isRecording: false, started: 'no' }],
    [{ isRecording: false, started: false, state: 'issued' }],
  ])('an operation stop receipt %j does not confirm a cancel', async extra => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    const release = mac.holdNext(`POST ${START}`);
    const pending = session.start();
    await vi.waitFor(() => expect(mac.sent(START)).toHaveLength(1));
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, body) => (path === STOP ? json({ operationId: body.operationId, ...extra }) : real(method, path, body));
    session.cancel();
    await vi.waitFor(() => expect(warnings.at(-1)).toMatch(/may still be recording/));
    release();
    await pending;
    expect(session.unresolved).not.toBeNull();
  });

  it('pressing Stop on the Mac while a start ID is being requested means nothing records', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    const release = mac.holdNext(`POST ${BASE}/operations`);
    const pending = session.start();
    await vi.waitFor(() => expect(mac.sent(`${BASE}/operations`)).toHaveLength(1));
    mac.emergencyStop();
    release();
    await expect(pending).rejects.toMatchObject({ code: 'not_started' });
    expect(mac.sent(START)).toHaveLength(0);
    expect(mac.active).toBeNull();
  });

  it('refuses a TalkMap that lists the protocol but gives no capture epoch', async () => {
    const mac = new FakeMac();
    replyFor(mac, (m, path) => path === '/health', () => json({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true, capabilities: [CAPTURE_PROTOCOL] }));
    const { session } = makeSession(mac);
    await expect(session.start()).rejects.toMatchObject({ code: 'talkmap_outdated' });
  });

  it('a capture ending elsewhere stops slice work already queued; Stop picks it up again', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'ok', speaker: 'S', start: 0, end: 1 }] }));
    const { session } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    const id = session.captureId;
    mac.media.get(id).slices.push(wav('s0', 6000), wav('s1', 6000));
    const release = mac.delayReply(`GET ${BASE}/sessions/${id}/remote-slices/0`);
    await session._pollOnce();
    await vi.waitFor(() => expect(mac.sent(`${BASE}/sessions/${id}/remote-slices/0`)).toHaveLength(1));
    mac.stopActiveLocally();
    await session._pollOnce();
    release();
    await flush(); await flush();
    expect(mac.m5).not.toHaveBeenCalled();
    expect(mac.sent(`${BASE}/sessions/${id}/remote-slices/1`)).toHaveLength(0);
    await session.stop();
    expect(mac.m5).toHaveBeenCalledTimes(2);
  });

  it('Cancel aborts an M5 upload in flight', async () => {
    const mac = new FakeMac();
    let aborted = false;
    mac.fetch = (orig => async (url, init = {}) => {
      if (url.startsWith(M5_STT)) {
        return new Promise((resolve, reject) => init.signal?.addEventListener('abort', () => { aborted = true; reject(new DOMException('aborted', 'AbortError')); }));
      }
      return orig(url, init);
    })(mac.fetch);
    const { session } = makeSession(mac, { m5Url: M5_STT });
    session.fetchImpl = mac.fetch;
    await session.start();
    mac.media.get(session.captureId).slices.push(wav('s0', 6000));
    await session._pollOnce();
    await flush(); await flush(); await flush();
    session.cancel();
    await vi.waitFor(() => expect(aborted).toBe(true));
  });

  it('fetches the recording before waiting for diarization', async () => {
    const mac = new FakeMac();
    let gate;
    mac.m5 = vi.fn(() => new Promise(resolve => { gate = () => resolve(json({ segments: [] })); }));
    const { session, audios } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    mac.media.get(session.captureId).slices.push(wav('s0', 6000));
    await session._pollOnce();
    await vi.waitFor(() => expect(mac.m5).toHaveBeenCalled());
    const stopping = session.stop();
    // Fetched before diarization finishes, published after it (so Cancel still discards it).
    await vi.waitFor(() => expect(mac.log.some(e => e.path.endsWith('/audio'))).toBe(true));
    expect(audios).toHaveLength(0);
    gate();
    await stopping;
    expect(audios).toHaveLength(1);
    expect(session.state).toBe('stopped');
  });

  it('ignores an impossible slice count instead of scheduling forever', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [] }));
    const { session } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    for (const count of [Number.POSITIVE_INFINITY, 'Infinity', 1e9, -1, 2.5]) {
      session._applySnapshot({ sessionId: session.captureId, isRecording: true, finalTokens: [], remoteSliceCount: count, sliceDurationMs: 6000 });
    }
    for (const sliceDurationMs of [undefined, 500, 61_000, '6000']) {
      session._applySnapshot({ sessionId: session.captureId, isRecording: true, finalTokens: [], remoteSliceCount: 1, sliceDurationMs });
    }
    expect(session.diarizedSliceIndices.size).toBe(0);
    await session.stop();
  });

  it('does not let a poll replace the Start snapshot with an older or unversioned one', async () => {
    const mac = new FakeMac();
    const transcripts = [];
    replyFor(mac, (m, path) => path === START, async res => json({ ...(await res.json()), revision: 5, finalTokens: [{ text: 'rev5', speaker: 'Me', startMs: 0, endMs: 1 }] }));
    const { session } = makeSession(mac, { onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    let reply = { revision: 4 };
    replyFor(mac, (m, path) => path.endsWith('/snapshot'), async res => json({ ...(await res.json()), ...reply, finalTokens: [{ text: 'older', speaker: 'Me', startMs: 0, endMs: 1 }] }));
    await session._pollOnce();
    reply = {};
    await session._pollOnce();
    expect(transcripts.join(' ')).not.toContain('older');
    await session.stop();
  });

  it('Stop after a failed Resume publishes the archive with the missing part', async () => {
    const mac = new FakeMac();
    const { session, audios } = makeSession(mac);
    await session.start();
    await session.pause();
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    await expect(session.resume()).rejects.toMatchObject({ code: 'stopped_after_uncertain_start' });
    await session.stop();
    expect(audios.at(-1)).toMatchObject({ complete: false, missingParts: [2] });
  });

  it.each([
    ['a token word that ends past the slice the M5 heard', { start: 5.7, end: 6.0 }, { startMs: 6050, endMs: 6200 }],
    ['a reversed M5 segment past the slice', { start: 6.1, end: 6.2 }, { startMs: 6100, endMs: 6150 }],
    ['a TalkMap word without an end time', { start: 0.1, end: 1 }, { startMs: 500, endMs: null }],
  ])('keeps TalkMap\'s word for %s', async (label, seg, raw) => {
    const mac = new FakeMac();
    let call = 0;
    mac.m5 = vi.fn(async () => (++call === 1 ? json({ segments: [{ text: 'm5', speaker: 'S', ...seg }] }) : json({ ok: false }, 503)));
    const transcripts = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000), wav('s1', 6000));
    media.finalTokens = [{ text: 'kept word', speaker: 'Remote', ...raw }];
    await session._pollOnce();
    await session.diarizeQueue;
    expect(transcripts.at(-1)).toContain('kept word');
    await session.stop();
  });

  it.each([
    ['a data chunk shorter than the file', b => { new DataView(b.buffer).setUint32(40, (b.length - 44) / 2, true); return b; }],
    ['a fmt chunk after data', b => b],
  ])('rejects audio with %s', async (label, mutate) => {
    const mac = new FakeMac({ audioMs: 1000 });
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, body) => {
      const res = real(method, path, body);
      if (!path.endsWith('/audio')) return res;
      let bytes = wav('x', 1000);
      if (label.startsWith('a fmt')) {
        const extra = new Uint8Array(24); extra.set([102, 109, 116, 32, 16, 0, 0, 0]);
        const joined = new Uint8Array(bytes.length + 24); joined.set(bytes); joined.set(extra, bytes.length);
        new DataView(joined.buffer).setUint32(4, joined.length - 8, true);
        bytes = joined;
      } else bytes = mutate(bytes);
      return new Response(bytes, { status: 200, headers: { [CAPTURE_HEADER]: res.headers.get(CAPTURE_HEADER) } });
    };
    const { session, audios, warnings } = makeSession(mac);
    await session.start();
    await session.stop();
    expect(audios.at(-1)?.complete).not.toBe(true);
    expect(warnings.at(-1)).toMatch(/no longer has part|did not return the audio/);
  });

  // Round 6.
  it('Stop after a cancelled conversation\'s failed recovery publishes none of its audio', async () => {
    const mac = new FakeMac();
    const { session, audios } = makeSession(mac);
    await session.start();
    await session.pause();
    const published = audios.length;
    await session.resume();
    mac.drop.add(`POST ${STOP}`);
    session.cancel();
    await flush(); await flush();
    mac.drop.add(`POST ${STOP}`);
    await expect(session.start()).rejects.toThrow();
    await session.stop();
    expect(audios.slice(published)).toHaveLength(0);
  });

  it('Stop while a Pause waits for diarization publishes the archive as complete', async () => {
    const mac = new FakeMac();
    let gate;
    mac.m5 = vi.fn(() => new Promise(resolve => { gate = () => resolve(json({ segments: [] })); }));
    const { session, audios, last } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    mac.media.get(session.captureId).slices.push(wav('s0', 6000));
    await session._pollOnce();
    await vi.waitFor(() => expect(mac.m5).toHaveBeenCalled());
    const pausing = session.pause();
    await vi.waitFor(() => expect(audios).toHaveLength(1));
    expect(audios[0].complete).toBe(false);
    await session.stop();
    gate();
    await pausing;
    expect(last()).toBe('stopped');
    expect(audios.at(-1).complete).toBe(true);
  });

  it('a Start reply with a non-number revision still leaves a stoppable recording', async () => {
    const mac = new FakeMac();
    replyFor(mac, (m, path) => path === START, async res => json({ ...(await res.json()), revision: { toString: null } }));
    const { session } = makeSession(mac);
    await session.start();
    expect(session.state).toBe('recording');
    await session.stop();
    expect(mac.active.recording).toBe(false);
  });

  it('a final Stop snapshot older than the one shown does not replace it', async () => {
    const mac = new FakeMac();
    const transcripts = [];
    let rev = 5;
    replyFor(mac, (m, path) => path === START || path.endsWith('/snapshot'), async res => json({ ...(await res.json()), revision: rev, finalTokens: [{ text: `rev${rev}`, speaker: 'Me', startMs: 0, endMs: 1 }] }));
    replyFor(mac, (m, path) => path === STOP, async res => json({ ...(await res.json()), revision: 6, finalTokens: [{ text: 'older', speaker: 'Me', startMs: 0, endMs: 1 }] }));
    const { session } = makeSession(mac, { onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    rev = 8;
    await session._pollOnce();
    await session.stop();
    expect(session.state).toBe('stopped');
    expect(transcripts.at(-1)).toContain('rev8');
  });

  it('a terminal snapshot with unreadable words still retires queued audio work', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [] }));
    const { session } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    const id = session.captureId;
    mac.media.get(id).slices.push(wav('s0', 6000));
    const release = mac.delayReply(`GET ${BASE}/sessions/${id}/remote-slices/0`);
    await session._pollOnce();
    await vi.waitFor(() => expect(mac.sent(`${BASE}/sessions/${id}/remote-slices/0`)).toHaveLength(1));
    replyFor(mac, (m, path) => path.endsWith('/snapshot'), async res => json({ ...(await res.json()), isRecording: false, finalTokens: [{ text: { toString: null }, speaker: 'Me' }] }));
    await session._pollOnce();
    release();
    await flush(); await flush();
    expect(mac.m5).not.toHaveBeenCalled();
  });

  it('a retry that suspension aborted before it ran is still tried after Stop', async () => {
    const mac = new FakeMac();
    let calls = 0;
    mac.m5 = vi.fn(async () => (++calls === 1 ? json({ ok: false }, 503) : json({ segments: [] })));
    const { session } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    const id = session.captureId;
    mac.media.get(id).slices.push(wav('s0', 6000));
    await session._pollOnce();
    await session.diarizeQueue;
    expect(calls).toBe(1);
    mac.stopActiveLocally();
    for (let i = 0; i < 3; i += 1) session._applySnapshot({ ...session.lastBridgeSnapshot }), session._suspendJobs();
    await session._pollOnce();
    await session.stop();
    expect(calls).toBe(2);
  });

  it.each([
    ['an untimed fallback utterance', { utterances: [{ text: 'kept words', speaker: 'Remote' }] }],
    ['a whitespace time', { finalTokens: [{ text: 'kept words', speaker: 'Remote', startMs: ' ', endMs: ' ' }] }],
  ])('keeps %s that the M5 cannot be shown to cover', async (label, words) => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'm5', speaker: 'S', start: 0.1, end: 1 }] }));
    const transcripts = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000));
    replyFor(mac, (m, path) => path.endsWith('/snapshot'), async res => {
      const body = await res.json();
      delete body.finalTokens;
      return json({ ...body, ...words });
    });
    await session._pollOnce();
    await session.diarizeQueue;
    expect(transcripts.at(-1)).toContain('kept words');
    await session.stop();
  });

  it('rejects audio with two fmt chunks', async () => {
    const mac = new FakeMac({ audioMs: 1000 });
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, body) => {
      const res = real(method, path, body);
      if (!path.endsWith('/audio')) return res;
      const one = wav('x', 1000);
      const fmt = one.slice(12, 36);
      const out = new Uint8Array(one.length + 24);
      out.set(one.slice(0, 36)); out.set(fmt, 36); out.set(one.slice(36), 60);
      new DataView(out.buffer).setUint32(4, out.length - 8, true);
      return new Response(out, { status: 200, headers: { [CAPTURE_HEADER]: res.headers.get(CAPTURE_HEADER) } });
    };
    const { session, warnings } = makeSession(mac);
    await session.start();
    await session.stop();
    expect(warnings.at(-1)).toMatch(/no longer has part|did not return the audio/);
  });

  // Round 7.
  it.each([[undefined], ['7'], [-1], [{ toString: null }]])('a terminal reply with revision %j still retires audio work', async revision => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [] }));
    const { session } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    const id = session.captureId;
    mac.media.get(id).slices.push(wav('s0', 6000));
    const release = mac.delayReply(`GET ${BASE}/sessions/${id}/remote-slices/0`);
    await session._pollOnce();
    await vi.waitFor(() => expect(mac.sent(`${BASE}/sessions/${id}/remote-slices/0`)).toHaveLength(1));
    replyFor(mac, (m, path) => path.endsWith('/snapshot'), async res => json({ ...(await res.json()), isRecording: false, revision }));
    await session._pollOnce();
    release();
    await flush(); await flush();
    expect(mac.m5).not.toHaveBeenCalled();
  });

  it('unreadable final words do not stop the recording from being saved', async () => {
    const mac = new FakeMac();
    replyFor(mac, (m, path) => path === STOP, async res => json({ ...(await res.json()), revision: 1e6, finalTokens: [{ text: { toString: null }, speaker: 'Me', startMs: 0, endMs: 1 }, 'hello'] }));
    const { session, audios, last } = makeSession(mac);
    await session.start();
    await session.stop();
    expect(last()).toBe('stopped');
    expect(audios.at(-1)).toMatchObject({ complete: true });
  });

  it('Stop during a Resume finishes the conversation with the parts already saved', async () => {
    const mac = new FakeMac();
    const { session, audios, last } = makeSession(mac);
    await session.start();
    await session.pause();
    const release = mac.holdNext('GET /health');
    const resuming = session.resume().catch(() => {});
    await vi.waitFor(() => expect(session.state).toBe('connecting'));
    await session.stop();
    release();
    await resuming;
    await vi.waitFor(() => expect(last()).toBe('stopped'));
    expect(audios.at(-1)).toMatchObject({ complete: true, missingParts: [] });
  });

  it('Stop during a Resume whose Start may have recorded lists that part as missing', async () => {
    const mac = new FakeMac();
    const { session, audios, last } = makeSession(mac);
    await session.start();
    await session.pause();
    const release = mac.delayReply(`POST ${START}`); // the Mac starts; its reply is late
    const resuming = session.resume().catch(() => {});
    await vi.waitFor(() => expect(mac.active?.recording).toBe(true));
    await session.stop();
    release();
    await resuming;
    await vi.waitFor(() => expect(last()).toBe('stopped'));
    expect(mac.active.recording).toBe(false);
    expect(audios.at(-1)).toMatchObject({ complete: false, missingParts: [2] });
  });

  it('a retry aborted mid-download by suspension is tried again after Stop', async () => {
    const mac = new FakeMac();
    let calls = 0;
    mac.m5 = vi.fn(async () => (++calls === 1 ? json({ ok: false }, 503) : json({ segments: [] })));
    const { session } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    const id = session.captureId;
    mac.media.get(id).slices.push(wav('s0', 6000));
    await session._pollOnce();
    await session.diarizeQueue;
    const release = mac.delayReply(`GET ${BASE}/sessions/${id}/remote-slices/0`);
    await session._pollOnce();
    await vi.waitFor(() => expect(mac.sent(`${BASE}/sessions/${id}/remote-slices/0`)).toHaveLength(2));
    mac.stopActiveLocally();
    await session._pollOnce();
    release();
    await session.stop();
    expect(calls).toBe(2);
  });

  it('places a resumed part at the saved audio\'s length even when a word ends later', async () => {
    const mac = new FakeMac({ audioMs: 400 });
    const transcripts = [];
    const { session } = makeSession(mac, { onTranscript: value => transcripts.push(value) });
    await session.start();
    await session.pause();
    await session.resume();
    await session._pollOnce();
    const hellos = transcripts.at(-1).finalTokens.filter(t => t.text === 'hello');
    expect(hellos[1].startMs).toBe(400);
    await session.stop();
  });

  it.each([[' '], ['1e309'], ['5']])('treats a token time of %j as unknown', async time => {
    const mac = new FakeMac();
    const transcripts = [];
    replyFor(mac, (m, path) => path.endsWith('/snapshot'), async res => json({ ...(await res.json()), finalTokens: [{ text: 'w', speaker: 'Me', startMs: time, endMs: time }] }));
    const { session } = makeSession(mac, { onTranscript: value => transcripts.push(value) });
    await session.start();
    await session._pollOnce();
    expect(transcripts.at(-1).finalTokens[0]).toMatchObject({ startMs: null, endMs: null });
    await session.stop();
  });

  it('a forgotten operation (lookup 404, Stop says started:null) counts as possibly recorded', async () => {
    const mac = new FakeMac();
    const { session, audios, warnings } = makeSession(mac);
    await session.start();
    await session.pause();
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'operation_unknown' }, 404));
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, body) => {
      const res = real(method, path, body);
      return path === STOP && body?.operationId ? json({ operationId: body.operationId, isRecording: false, started: null }) : res;
    };
    await expect(session.resume()).rejects.toMatchObject({ code: 'stopped_after_uncertain_start' });
    expect(warnings.at(-1)).toMatch(/may have recorded briefly/);
    mac.apply = real;
    await session.stop();
    expect(audios.at(-1)).toMatchObject({ complete: false, missingParts: [2] });
  });

  // Round 8.
  it('a second Stop while a Resume is being stopped waits for the Mac to confirm', async () => {
    const mac = new FakeMac();
    const { session, audios, last } = makeSession(mac);
    await session.start();
    await session.pause();
    const releaseStart = mac.delayReply(`POST ${START}`);
    const resuming = session.resume().catch(() => {});
    await vi.waitFor(() => expect(mac.active?.recording).toBe(true));
    const releaseStop = mac.holdNext(`POST ${STOP}`);
    await session.stop();
    await session.stop();
    expect(last()).not.toBe('stopped');
    releaseStop();
    releaseStart();
    await resuming;
    await vi.waitFor(() => expect(last()).toBe('stopped'));
    expect(mac.active.recording).toBe(false);
    expect(audios.at(-1)).toMatchObject({ complete: false, missingParts: [2] });
  });

  it('Stop during a Resume finishes a conversation whose earlier audio was not saved', async () => {
    const mac = new FakeMac();
    replyFor(mac, (m, path) => path.endsWith('/audio'), () => json({ ok: false }, 503));
    const { session, last, audios } = makeSession(mac);
    await session.start();
    await session.pause();
    expect(audios).toHaveLength(0);
    const release = mac.holdNext('GET /health');
    const resuming = session.resume().catch(() => {});
    await vi.waitFor(() => expect(session.state).toBe('connecting'));
    await session.stop();
    release();
    await resuming;
    await vi.waitFor(() => expect(last()).toBe('stopped'));
  });

  it('a replayed Start refused after its capture ended is reconciled as possibly recorded', async () => {
    const mac = new FakeMac();
    const { session, audios } = makeSession(mac);
    await session.start();
    await session.pause();
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, body) => {
      if (path !== START) return real(method, path, body);
      real(method, path, body); // the Mac records, then stops on its own and the reply is a replay refusal
      mac.stopActiveLocally();
      return json({ ok: false, error: 'operation_cancelled' }, 409);
    };
    await expect(session.resume()).rejects.toMatchObject({ code: 'stopped_after_uncertain_start' });
    mac.apply = real;
    await session.stop();
    expect(audios.at(-1)).toMatchObject({ complete: false, missingParts: [2] });
  });

  it('keeps an untimed word in its spoken place when diarization reorders by time', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'them', speaker: 'SPEAKER_00', start: 0.1, end: 0.4 }] }));
    const transcripts = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000));
    media.finalTokens = [
      { text: 'I', speaker: 'Me', startMs: 1000, endMs: 1100 },
      { text: ' didn\'t', speaker: 'Me', startMs: null, endMs: null },
      { text: ' agree', speaker: 'Me', startMs: 1500, endMs: 1600 },
    ];
    await session._pollOnce();
    await session.diarizeQueue;
    expect(transcripts.at(-1)).toMatch(/I\s+didn't\s+agree/);
    await session.stop();
  });

  it('a recovery Stop for a Start this page never received does not claim a saved conversation', async () => {
    const mac = new FakeMac();
    const { session, stages } = makeSession(mac);
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    let stops = 0;
    replyFor(mac, (m, path) => path === STOP, res => (++stops === 1 ? json({ ok: false, error: 'busy' }, 503) : res));
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain' });
    await session.stop();
    expect(stages.at(-1).message).not.toMatch(/Conversation complete/);
    expect(mac.active.recording).toBe(false);
  });

  // Round 9.
  it.each([
    [401, { ok: false, error: 'unauthorized' }],
    [409, { ok: false, error: 'capture_active', sessionId: 'other-1' }],
  ])('a %i refusal of a Start that did record is reconciled, not taken as "nothing started"', async (status, body) => {
    const mac = new FakeMac();
    const { session, audios } = makeSession(mac);
    await session.start();
    await session.pause();
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, b) => {
      if (path !== START) return real(method, path, b);
      real(method, path, b); // recorded, then stopped on the Mac; the page sees a replay's refusal
      mac.stopActiveLocally();
      return json(body, status);
    };
    await expect(session.resume()).rejects.toMatchObject({ code: 'stopped_after_uncertain_start' });
    mac.apply = real;
    await session.stop();
    expect(audios.at(-1)).toMatchObject({ complete: false, missingParts: [2] });
  });

  it('a real capture_active refusal still says another conversation is recording', async () => {
    const mac = new FakeMac();
    mac.startOther();
    const { session, warnings } = makeSession(mac);
    await expect(session.start()).rejects.toMatchObject({ code: 'not_started' });
    expect(warnings.at(-1)).toMatch(/already recording another conversation/);
    expect(mac.active.sessionId).toMatch(/^other-/);
    expect(mac.active.recording).toBe(true);
  });

  it('keeps an untimed Remote word after the timed word diarization replaced', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'I', speaker: 'SPEAKER_00', start: 1.0, end: 1.1 }] }));
    const transcripts = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000));
    media.finalTokens = [
      { text: 'I', speaker: 'Remote', startMs: 1000, endMs: 1100 },
      { text: ' didn\'t', speaker: 'Remote', startMs: null, endMs: null },
      { text: ' agree', speaker: 'Remote', startMs: 1500, endMs: 1600 },
    ];
    await session._pollOnce();
    await session.diarizeQueue;
    expect(transcripts.at(-1)).toMatch(/I\s+didn't\s+agree/);
    await session.stop();
  });

  it('Stop after a Start that failed claims no saved conversation', async () => {
    const mac = new FakeMac();
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    const { session, stages } = makeSession(mac);
    await expect(session.start()).rejects.toMatchObject({ code: 'stopped_after_uncertain_start' });
    await session.stop();
    expect(stages.at(-1).message).not.toMatch(/Conversation complete/);
  });

  it('Cancel while Stop waits for diarization publishes no archive', async () => {
    const mac = new FakeMac();
    let gate;
    mac.m5 = vi.fn(() => new Promise(resolve => { gate = () => resolve(json({ segments: [] })); }));
    const { session, audios } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    mac.media.get(session.captureId).slices.push(wav('s0', 6000));
    await session._pollOnce();
    await vi.waitFor(() => expect(mac.m5).toHaveBeenCalled());
    const stopping = session.stop();
    await vi.waitFor(() => expect(mac.log.some(e => e.path.endsWith('/audio'))).toBe(true));
    session.cancel();
    gate();
    await stopping;
    await flush();
    expect(audios).toHaveLength(0);
  });

  it('a slice whose running attempt was cut short is retried by Stop', async () => {
    const mac = new FakeMac();
    let calls = 0;
    mac.m5 = vi.fn(async () => (++calls === 1 ? json({ ok: false }, 503) : json({ segments: [] })));
    const { session } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    const id = session.captureId;
    mac.media.get(id).slices.push(wav('s0', 6000));
    await session._pollOnce();
    await session.diarizeQueue;
    // The second attempt is running (its attempt counted) when the capture ends elsewhere.
    const release = mac.delayReply(`GET ${BASE}/sessions/${id}/remote-slices/0`);
    await session._pollOnce();
    await vi.waitFor(() => expect(session.jobs.running.has(0)).toBe(true));
    mac.stopActiveLocally();
    await session._pollOnce();
    expect(session.sliceAttempts.get(0)).toBe(1);
    await session.stop();
    release();
    await flush();
    expect(calls).toBe(2);
  });

  // Round 10.
  it('a 404 to a Start that did record (a proxy lost the route) keeps the capture to stop', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    const real = mac.apply.bind(mac);
    let routeGone = false;
    mac.apply = (method, path, b) => {
      if (path === START) { real(method, path, b); routeGone = true; return json({ ok: false, error: 'not_found' }, 404); }
      if (routeGone && path.startsWith(BASE)) return json({ ok: false, error: 'not_found' }, 404);
      return real(method, path, b);
    };
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain' });
    expect(warnings.at(-1)).toMatch(/may be recording/);
    routeGone = false;
    mac.apply = real;
    await session.stop();
    expect(mac.active.recording).toBe(false);
  });

  it('a token rotated after a Start recorded keeps the capture to stop until it is accepted again', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    const real = mac.apply.bind(mac);
    let rotated = false;
    mac.apply = (method, path, b) => {
      if (path === START) { real(method, path, b); rotated = true; }
      return rotated && path !== '/health' ? json({ ok: false, error: 'unauthorized' }, 401) : real(method, path, b);
    };
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain' });
    expect(mac.active.recording).toBe(true);
    await session.stop();
    expect(mac.active.recording).toBe(true);
    rotated = false;
    await session.stop();
    expect(mac.active.recording).toBe(false);
  });

  it.each([
    ['a replacement starting slightly later', [{ text: 'I', speaker: 'Remote', startMs: 1000, endMs: 1100 }], { start: 1.05, end: 1.15 }, 1500],
    ['coarse equal TalkMap times', [{ text: 'I', speaker: 'Me', startMs: 1000, endMs: 1000 }], { start: 0.1, end: 0.2 }, 1000],
  ])('keeps TalkMap word order with %s', async (label, first, seg, agreeAt) => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: first[0].speaker === 'Remote' ? 'I' : 'them', speaker: 'SPEAKER_00', ...seg }] }));
    const transcripts = [];
    const tokens = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => { transcripts.push(value.finalText); tokens.push(value.finalTokens); } });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000));
    const speaker = first[0].speaker;
    media.finalTokens = [...first,
      { text: ' didn\'t', speaker, startMs: null, endMs: null },
      { text: ' agree', speaker, startMs: agreeAt, endMs: agreeAt + 100 }];
    await session._pollOnce();
    await session.diarizeQueue;
    expect(transcripts.at(-1)).toMatch(/I\s+didn't\s+agree/);
    // Diarization ran: a slice holding an untimed Remote word keeps TalkMap's words whole; a slice
    // with only Me words shows the M5's word too.
    const words = tokens.at(-1).filter(t => t.text.trim());
    if (speaker === 'Remote') expect(words.map(t => `${t.speaker}:${t.text.trim()}`)).toEqual(['Remote:I', 'Remote:didn\'t', 'Remote:agree']);
    else expect(words.map(t => t.text.trim())).toEqual(['them', 'I', 'didn\'t', 'agree']);
    expect(mac.m5).toHaveBeenCalled();
    await session.stop();
  });

  // Round 29.
  const trickle = status => {
    let n = 0;
    return new Response(new ReadableStream({
      async pull(controller) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        if (n++ > 100) { controller.close(); return; }
        controller.enqueue(new TextEncoder().encode(' '));
      },
    }), { status, headers: { 'Content-Type': 'text/html' } });
  };

  it('a Stop answered by a trickling 200 page that is not a receipt is reported as unconfirmed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const mac = new FakeMac();
      const { session, warnings } = makeSession(mac);
      await session.start();
      const real = mac.fetch;
      session.fetchImpl = async (url, init = {}) => (new URL(url).pathname === STOP ? trickle(200) : real(url, init));
      const stopping = session.stop();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(warnings.some(w => /may still be recording/.test(w))).toBe(true);
      await vi.advanceTimersByTimeAsync(300_000);
      await stopping;
    } finally {
      vi.useRealTimers();
    }
  });

  it('a trickling proxy error on a poll does not stop the next poll', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const mac = new FakeMac();
      const { session } = makeSession(mac);
      await session.start();
      const real = mac.fetch;
      let first = true;
      session.fetchImpl = async (url, init = {}) => {
        if (new URL(url).pathname.endsWith('/snapshot') && first) { first = false; return trickle(502); }
        return real(url, init);
      };
      await session._pollOnce();
      const before = mac.log.filter(e => e.path.endsWith('/snapshot')).length;
      await session._pollOnce();
      expect(mac.log.filter(e => e.path.endsWith('/snapshot')).length).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an ordinary Stop that names the person as the cause warns of nothing', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    replyFor(mac, (m, path) => m === 'POST' && path === STOP, real => real.json().then(body => json({ ...body, endedReason: 'stopped_by_client' }, real.status)));
    await session.stop();
    expect(warnings).toHaveLength(0);
    expect(session.state).toBe('stopped');
  });

  it('after a 410 at Stop, a refused archive request does not say the Mac may have it', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    replyFor(mac, (m, path) => m === 'POST' && path === STOP, () => json({ ok: false, error: 'capture_unknown', isRecording: false }, 410));
    replyFor(mac, (m, path) => m === 'GET' && path.endsWith('/audio'), () => json({ ok: false, error: 'unauthorized' }, 401));
    await session.stop();
    expect(warnings.at(-1)).toMatch(/no longer has part/);
  });

  // Round 28.
  it('a Stop answered by a trickling proxy error is reported as unconfirmed within the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const mac = new FakeMac();
      const { session, warnings } = makeSession(mac);
      await session.start();
      const real = mac.fetch;
      session.fetchImpl = async (url, init = {}) => {
        if (new URL(url).pathname !== STOP) return real(url, init);
        let n = 0;
        return new Response(new ReadableStream({
          async pull(controller) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            if (n++ > 100) { controller.close(); return; }
            controller.enqueue(new TextEncoder().encode(' '));
          },
        }), { status: 502 });
      };
      const stopping = session.stop();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(warnings.some(w => /may still be recording/.test(w))).toBe(true);
      await vi.advanceTimersByTimeAsync(300_000);
      await stopping;
    } finally {
      vi.useRealTimers();
    }
  });

  it('a Stop receipt naming an automatic ending says so', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    replyFor(mac, (m, path) => m === 'POST' && path === STOP, real => real.json().then(body => json({ ...body, endedReason: 'archive_full' }, real.status)));
    await session.stop();
    expect(warnings.some(w => /size limit/.test(w))).toBe(true);
    expect(session.state).toBe('stopped');
  });

  it('a capture TalkMap ended for a device reason is not blamed on another Stop', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    mac.stopActiveLocally();
    replyFor(mac, (m, path) => path.endsWith('/snapshot'), real => real.json().then(body => json({ ...body, endedReason: 'device_disconnected' }, real.status)));
    await session._pollOnce();
    expect(warnings.at(-1)).toMatch(/it reports: device_disconnected/);
    expect(warnings.at(-1)).not.toMatch(/another page/);
  });

  // Round 27.
  it('a Start reply that keeps trickling in is still reconciled within the request deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const mac = new FakeMac();
      const { session, stages } = makeSession(mac);
      const real = mac.fetch;
      session.fetchImpl = async (url, init = {}) => {
        const res = await real(url, init);
        if (new URL(url).pathname !== START) return res;
        let n = 0;
        return new Response(new ReadableStream({
          async pull(controller) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            if (n++ > 50) { controller.close(); return; }
            controller.enqueue(new TextEncoder().encode(' '));
          },
        }), { status: 502 });
      };
      const starting = session.start().catch(() => {});
      await vi.advanceTimersByTimeAsync(20_000);
      expect(stages.some(st => /did not confirm|making sure|uncertain|may be recording/i.test(st.message || '')) || session.state !== 'connecting').toBe(true);
      await vi.advanceTimersByTimeAsync(200_000);
      await starting;
    } finally {
      vi.useRealTimers();
    }
  });

  // Round 26.
  it('a poll still downloading after 30 s does not hide that recording cannot be confirmed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const mac = new FakeMac();
      const { session, warnings } = makeSession(mac);
      await session.start();
      const real = mac.fetch;
      session.fetchImpl = async (url, init = {}) => (new URL(url).pathname.endsWith('/snapshot')
        ? new Response(new ReadableStream({ pull: () => new Promise(() => {}) }), { status: 200 })
        : real(url, init));
      void session._pollOnce(); // never finishes
      await flush();
      vi.setSystemTime(Date.now() + 31_000);
      await session._pollOnce(); // skipped: one is in flight
      expect(warnings.filter(w => /cannot confirm/.test(w))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a capture TalkMap no longer has (410) is not blamed on another Stop', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    mac.media.delete(session.captureId);
    mac.active = null;
    await session._pollOnce();
    expect(warnings.at(-1)).toMatch(/no longer has this conversation/);
  });

  it('a Pause the Mac confirmed says so while its part downloads', async () => {
    const mac = new FakeMac();
    const { session, stages } = makeSession(mac);
    await session.start();
    await session.pause();
    expect(stages.some(st => st.stage === 'finalizing' && /stopped recording/.test(st.message || ''))).toBe(true);
    expect(session.state).toBe('paused');
  });

  it('a refused archive download says how to recover the recording', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    replyFor(mac, (m, path) => m === 'GET' && path.endsWith('/audio'), () => json({ ok: false, error: 'unauthorized' }, 401));
    await session.stop();
    expect(warnings.some(w => /pair again/.test(w) && /library/.test(w))).toBe(true);
  });

  // Round 25.
  it('polls that keep failing for 30 s warn once that recording cannot be confirmed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const mac = new FakeMac();
      const { session, warnings } = makeSession(mac);
      await session.start();
      replyFor(mac, (m, path) => m === 'GET' && path.endsWith('/snapshot'), () => json({ ok: false, error: 'busy' }, 503));
      await session._pollOnce();
      expect(warnings.some(w => /cannot confirm/.test(w))).toBe(false);
      vi.setSystemTime(Date.now() + 31_000);
      await session._pollOnce();
      await session._pollOnce();
      expect(warnings.filter(w => /cannot confirm/.test(w))).toHaveLength(1);
      expect(session.captureId).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a capture TalkMap ended because the archive filled is explained, and Stop saves it', async () => {
    const mac = new FakeMac();
    const { session, warnings, audios } = makeSession(mac);
    await session.start();
    mac.stopActiveLocally();
    replyFor(mac, (m, path) => path.endsWith('/snapshot') || (m === 'POST' && path === STOP), real => {
      return real.json().then(body => json({ ...body, ok: true, endedReason: 'archive_full' }, real.status));
    });
    await session._pollOnce();
    expect(warnings.at(-1)).toMatch(/size limit/);
    await session.stop();
    expect(session.state).toBe('stopped');
    expect(audios.at(-1)?.complete).toBe(true);
  });

  // Round 24.
  it('a Stop refused after a terminal poll says to pair again, and still that capture is off', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    mac.stopActiveLocally();
    await session._pollOnce();
    replyFor(mac, (m, path) => m === 'POST' && path === STOP, () => json({ ok: false, error: 'unauthorized' }, 401));
    await session.stop();
    expect(warnings.at(-1)).toMatch(/pair again/);
    expect(warnings.at(-1)).toMatch(/no longer recording/);
  });

  it('a Start refused at /start, whose recovery fails on the network, still says to pair again', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    replyFor(mac, (m, path) => m === 'POST' && path === START, () => json({ ok: false, error: 'unauthorized' }, 401));
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`) || (m === 'POST' && path === STOP), () => json({ ok: false, error: 'bad gateway' }, 503));
    await expect(session.start()).rejects.toMatchObject({ message: expect.stringMatching(/pair again/) });
  });

  it('an untimed Remote word follows the Remote word before it, not a later microphone word', async () => {
    const out = await diarizeWith([
      [{ text: 'go home', speaker: 'S', start: 5.2, end: 5.9 }],
      [{ text: 'later', speaker: 'S', start: 3.0, end: 3.5 }],
    ], [
      { text: 'yes', speaker: 'Me', startMs: 6500, endMs: 6800 },
      { text: ' go', speaker: 'Remote', startMs: 5200, endMs: 5500 },
      { text: ' home', speaker: 'Remote', startMs: null, endMs: null },
    ]);
    expect(out.finalText.match(/home/g)).toHaveLength(1);
  });

  // Round 23.
  it('a Stop retry from an error state stops blocking Start once a late receipt confirms the capture off', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    await session.start();
    const releasePause = mac.delayReply(`POST ${STOP}`);
    const pausing = session.pause();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    mac.drop.add(`POST ${STOP}`);
    session.cancel(); // Cancel's Stop is lost
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(2));
    await session.start().catch(() => {}); // shares Cancel's lost Stop -> error
    expect(session.state).toBe('error');
    const releaseRetry = mac.delayReply(`POST ${STOP}`);
    const retry = session.stop(); // the person retries; its reply is slow
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(3));
    releasePause(); // the Pause's receipt confirms the capture off
    await pausing;
    await flush(); await flush();
    expect(session.unresolved).toBeNull();
    const started = await session.start();
    expect(started).not.toMatchObject({ skipped: true });
    expect(session.state).toBe('recording');
    releaseRetry();
    await retry;
    expect(session.state).toBe('recording');
    await session.stop();
  });

  it('Cancel during Stop-during-Resume, then a late receipt: the next Start is not blocked', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    await session.start();
    await session.pause();
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    const releaseReconcile = mac.delayReply(`POST ${STOP}`);
    const resuming = session.resume().catch(() => {});
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(2));
    const releaseFinish = mac.delayReply(`POST ${STOP}`);
    await session.stop(); // Stop during Resume: its own operation Stop is slow
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(3));
    session.cancel();
    releaseReconcile();
    await resuming;
    await flush(); await flush();
    expect(session.unresolved).toBeNull();
    const started = await session.start();
    expect(started).not.toMatchObject({ skipped: true });
    expect(session.state).toBe('recording');
    releaseFinish();
    await flush(); await flush();
    expect(session.state).toBe('recording');
    await session.stop();
  });

  it('a token refused during Start reconciliation says to pair again', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`) || (m === 'POST' && path === STOP), () => json({ ok: false, error: 'unauthorized' }, 401));
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain', message: expect.stringMatching(/pair again/) });
  });

  it('an end-only word with a fractional time just past a slice boundary belongs to the later slice', async () => {
    const out = await diarizeWith([
      [{ text: 'hi', speaker: 'S', start: 1.0, end: 1.5 }],
      [{ text: 'go', speaker: 'S', start: 0.0, end: 0.0005 }],
    ], [
      { text: 'hi', speaker: 'Remote', startMs: 1000, endMs: 1500 },
      { text: ' go', speaker: 'Remote', startMs: null, endMs: 6000.5 },
    ]);
    expect(out.finalText.match(/go/g)).toHaveLength(1);
  });

  // Round 22.
  it('a Stop retry still waiting does not block Start once a late receipt confirms the Cancel', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    await session.start();
    const releasePause = mac.delayReply(`POST ${STOP}`);
    const pausing = session.pause();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    const releaseCancel = mac.delayReply(`POST ${STOP}`);
    session.cancel();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(2));
    const retry = session.stop(); // retries the Cancel, sharing its request
    await flush();
    releasePause(); // the Pause's receipt confirms the capture off
    await pausing;
    await flush(); await flush();
    expect(session.unresolved).toBeNull();
    const started = await session.start();
    expect(started).not.toMatchObject({ skipped: true });
    expect(session.state).toBe('recording');
    releaseCancel();
    await retry;
    expect(session.state).toBe('recording');
    await session.stop();
  });

  it('an end-only Remote word is ordered by its end and holds the slice that end closes', async () => {
    const out = await diarizeWith([
      [{ text: 'earlier', speaker: 'S', start: 1.0, end: 1.5 }, { text: 'go', speaker: 'S', start: 5.8, end: 6.0 }],
    ], [
      { text: 'earlier', speaker: 'Remote', startMs: 1000, endMs: 1500 },
      { text: ' go', speaker: 'Remote', startMs: null, endMs: 6000 },
    ]);
    expect(out.finalText.match(/go/g)).toHaveLength(1);
    expect(out.finalText.indexOf('earlier')).toBeLessThan(out.finalText.indexOf('go'));
  });

  it('a token refused while issuing the start ID asks the person to pair again', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    replyFor(mac, (m, path) => m === 'POST' && path === `${BASE}/operations`, () => json({ ok: false, error: 'unauthorized' }, 401));
    await expect(session.start()).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('a refused reply whose body never arrives is cancelled, not left open', async () => {
    const mac = new FakeMac();
    let cancelled = 0;
    mac.m5 = vi.fn(async () => json({ segments: [] }));
    const { session } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000));
    const real = mac.fetch;
    session.fetchImpl = async (url, init = {}) => (url.includes('/remote-slices/')
      ? new Response(new ReadableStream({ pull: () => new Promise(() => {}), cancel: () => { cancelled += 1; } }), { status: 401 })
      : real(url, init));
    await session._pollOnce();
    await session.diarizeQueue;
    await vi.waitFor(() => expect(cancelled).toBeGreaterThan(0));
    await session.stop();
  });

  // Round 21.
  it('an old Stop whose reply lands while the next Start is resolving never finishes the new capture', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    await session.start();
    const first = session.captureId;
    const releaseFirst = mac.delayReply(`POST ${STOP}`); // Stop: applied, reply slow
    const stopping = session.stop();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    const releaseCancel = mac.delayReply(`POST ${STOP}`); // Cancel's Stop: reply slow too
    session.cancel();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(2));
    const starting = session.start(); // waits for Cancel's Stop to settle
    await flush();
    const releaseAudio = mac.delayReply(`GET ${BASE}/sessions/${first}/audio`); // A's archive: slow
    releaseFirst();
    await flush(); await flush();
    releaseCancel();
    await starting;
    expect(session.captureId).not.toBe(first);
    releaseAudio();
    await stopping;
    await flush(); await flush();
    expect(session.state).toBe('recording');
    expect(mac.active?.recording).toBe(true);
    await session.stop();
    expect(session.state).toBe('stopped');
    expect(mac.active?.recording).toBeFalsy();
  });

  it('a confirmed Cancel lets the next Start run while a Pause still waits for its reply', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    await session.start();
    const release = mac.delayReply(`POST ${STOP}`); // Pause: applied, reply slow
    const pausing = session.pause();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    session.cancel();
    await vi.waitFor(() => expect(session.state).toBe('cancelled'));
    const started = await session.start();
    expect(started).not.toMatchObject({ skipped: true });
    expect(session.state).toBe('recording');
    release();
    await pausing;
    expect(session.state).toBe('recording');
    await session.stop();
  });

  it('a Remote word with only its end time holds the slice it ends in', async () => {
    const out = await diarizeWith([
      [],
      [{ text: 'go', speaker: 'S', start: 0.2, end: 0.5 }],
    ], [
      { text: 'go', speaker: 'Remote', startMs: null, endMs: 6500 },
    ]);
    expect(out.finalText.match(/go/g)).toHaveLength(1);
  });

  // Round 20.
  it('a covered word kept because its own slice stays TalkMap\'s holds the next slice too', async () => {
    const out = await diarizeWith([
      [{ text: 'go', speaker: 'S', start: 5.8, end: 6.0 }],
      [{ text: 'go', speaker: 'S', start: 0.0, end: 0.1 }],
    ], [
      { text: 'please', speaker: 'Remote', startMs: 5000, endMs: 5300 },
      { text: ' go', speaker: 'Remote', startMs: 5800, endMs: 6100 },
    ]);
    expect(out.finalText.match(/go/g)).toHaveLength(1);
  });

  it('a confirmed Cancel lets the next Start run while the first Stop still waits for its reply', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    await session.start();
    const release = mac.delayReply(`POST ${STOP}`); // the first Stop: applied, reply slow
    const stopping = session.stop();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    session.cancel();
    await vi.waitFor(() => expect(session.state).toBe('cancelled'));
    const started = await session.start();
    expect(started).not.toMatchObject({ skipped: true });
    expect(session.state).toBe('recording');
    const second = session.captureId;
    release();
    await stopping;
    expect(session.captureId).toBe(second);
    expect(session.state).toBe('recording');
    await session.stop();
    expect(session.state).toBe('stopped');
  });

  it('a refused token is reported even when the refusal body never arrives', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    const real = mac.fetch;
    session.fetchImpl = async (url, init = {}) => (new URL(url).pathname.endsWith('/snapshot')
      ? new Response(new ReadableStream({ pull: () => new Promise(() => {}) }), { status: 401 })
      : real(url, init));
    await session._pollOnce();
    expect(warnings.filter(w => /refused this page's access token/.test(w))).toHaveLength(1);
  });

  // Round 19.
  it('a kept word crossing into a slice that failed diarization keeps the neighbouring slice too', async () => {
    const out = await diarizeWith([
      [{ text: 'go', speaker: 'S', start: 5.5, end: 6.0 }],
      [], // slice 1: no speech found, so it is never replaced
    ], [
      { text: 'go home', speaker: 'Remote', startMs: 5500, endMs: 6500 },
    ]);
    expect(out.finalText.match(/go/g)).toHaveLength(1);
  });

  it('a retired poll still downloading never stops the next capture being polled', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    await session.start();
    const first = session.captureId;
    const real = mac.fetch;
    let stalled = 0;
    session.fetchImpl = async (url, init = {}) => {
      if (new URL(url).pathname.endsWith(`/${first}/snapshot`)) {
        stalled += 1;
        return new Response(new ReadableStream({ pull: () => new Promise(() => {}) }), { status: 200 });
      }
      return real(url, init);
    };
    void session._pollOnce(); // A's poll: headers arrive, body never finishes
    await vi.waitFor(() => expect(stalled).toBe(1));
    session.cancel();
    await vi.waitFor(() => expect(session.state).toBe('cancelled'));
    await session.start();
    expect(session.captureId).not.toBe(first);
    const before = mac.log.filter(e => e.path.endsWith(`/${session.captureId}/snapshot`)).length;
    await session._pollOnce();
    expect(mac.log.filter(e => e.path.endsWith(`/${session.captureId}/snapshot`)).length).toBe(before + 1);
    await session.stop();
  });

  it('a refused token is reported again for the next capture', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    let refuse = true;
    replyFor(mac, (m, path) => refuse && m === 'GET' && path.endsWith('/snapshot'), () => json({ ok: false, error: 'unauthorized' }, 401));
    await session._pollOnce();
    refuse = false;
    await session.stop();
    await session.start();
    refuse = true;
    await session._pollOnce();
    expect(warnings.filter(w => /refused this page's access token/.test(w))).toHaveLength(2);
  });

  it('a Mac refusing the token on /health is reported as needing pairing, not as offline', async () => {
    const fetchImpl = async () => json({ ok: false, error: 'unauthorized' }, 401);
    const probe = await probeTalkMapBridge({ url: LOCAL_TALKMAP_BRIDGE_URL, token: 'stale', fetchImpl });
    expect(probe.status).toBe('token_required');
    const { session } = makeSession({ fetch: fetchImpl });
    await expect(session.start()).rejects.toMatchObject({ code: 'unauthorized' });
  });

  // Round 18.
  const dripping = (res, { gapMs, chunks }) => {
    let bytes;
    let i = 0;
    let size = 1;
    const body = new ReadableStream({
      async pull(controller) {
        if (!bytes) { bytes = new Uint8Array(await res.arrayBuffer()); size = Math.ceil(bytes.length / chunks); }
        await new Promise(resolve => setTimeout(resolve, gapMs));
        if (i >= bytes.length) { controller.close(); return; }
        controller.enqueue(bytes.slice(i, i + size));
        i += size;
      },
    });
    return new Response(body, { status: res.status, headers: res.headers });
  };

  it('a large final Stop snapshot that keeps arriving is accepted past the request deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const mac = new FakeMac();
      const { session } = makeSession(mac);
      const real = mac.fetch;
      session.fetchImpl = async (url, init = {}) => {
        const res = await real(url, init);
        return new URL(url).pathname === STOP && init.method === 'POST' ? dripping(res, { gapMs: 2000, chunks: 8 }) : res; // ~18 s in all
      };
      await session.start();
      const stopping = session.stop();
      await vi.advanceTimersByTimeAsync(30_000);
      await stopping;
      // The Stop was accepted, so the page went on to fetch the recording.
      expect(session.state).toBe('stopped');
      expect(mac.log.some(entry => entry.path.endsWith('/audio'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a several-word token crossing a slice boundary keeps both slices', async () => {
    const out = await diarizeWith([
      [{ text: 'go', speaker: 'S', start: 5.5, end: 6.0 }],
      [{ text: 'home', speaker: 'S', start: 0.0, end: 0.5 }],
    ], [
      { text: 'go home', speaker: 'Remote', startMs: 5500, endMs: 6500 },
    ]);
    expect(out.finalText.match(/go/g)).toHaveLength(1);
    expect(out.finalText).toMatch(/go home/);
  });

  it('a double-hyphen phrase is not treated as one word', async () => {
    const out = await diarizeWith([[{ text: 'yes', speaker: 'S', start: 1.0, end: 1.2 }]], [
      { text: 'yes--no', speaker: 'Remote', startMs: 1000, endMs: 1300 },
    ]);
    expect(out.finalText).toContain('yes--no');
  });

  it('a refused token while polling is reported once, and the capture stays stoppable', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    replyFor(mac, (m, path) => m === 'GET' && path.endsWith('/snapshot'), () => json({ ok: false, error: 'unauthorized' }, 401));
    await session._pollOnce();
    await session._pollOnce();
    expect(warnings.filter(w => /refused this page's access token/.test(w))).toHaveLength(1);
    expect(session.captureId).toBeTruthy();
  });

  // Round 17.
  it('Stop after a Resume that ended in error, then Start: the stopped conversation finishes first', async () => {
    const mac = new FakeMac();
    const { session, audios } = makeSession(mac);
    await session.start();
    await session.pause();
    mac.drop.add(`POST ${START}`); // Resume's Start never reaches the Mac
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    mac.drop.add(`POST ${STOP}`); // reconciliation's operation Stop is lost
    await session.resume().catch(() => {});
    expect(session.state).toBe('error');
    expect(session.unresolved).not.toBeNull();
    mac.drop.add(`POST ${STOP}`);
    await session.stop(); // the person ends the conversation; its Stop is lost too
    expect(session.unresolved).not.toBeNull();
    await session.start(); // recovery confirms the operation off (started:false)
    expect(session.state).toBe('recording');
    const finished = audios.filter(a => a.complete);
    expect(finished).toHaveLength(1);
    expect(session.elapsedOffsetMs).toBe(0);
    expect(session.segmentNumber).toBe(1);
    await session.stop();
  });

  it('an untimed partial word is placed after the partial before it', async () => {
    const mac = new FakeMac();
    let call = 0;
    mac.m5 = vi.fn(async () => json({ segments: call++ === 0 ? [{ text: 'earlier', speaker: 'S', start: 0.2, end: 0.5 }] : [{ text: 'home', speaker: 'S', start: 0.1, end: 0.4 }] }));
    const tokens = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => tokens.push(value) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000), wav('s1', 6000));
    media.finalTokens = [{ text: 'earlier', speaker: 'Remote', startMs: 200, endMs: 500 }];
    media.partialTokens = [
      { text: ' go', speaker: 'Remote', startMs: 5800, endMs: 6000 },
      { text: ' home', speaker: 'Remote', startMs: null, endMs: null },
    ];
    await session._pollOnce();
    await session.diarizeQueue;
    await session._pollOnce();
    const live = tokens.at(-1);
    expect(mac.m5).toHaveBeenCalledTimes(2);
    expect(`${live.finalText}${live.partialText}`.match(/home/g)).toHaveLength(1);
    await session.stop();
  });

  it('a several-word token partly outside its M5 span keeps the slice even when every other word is covered', async () => {
    const out = await diarizeWith([[{ text: 'can', speaker: 'S', start: 1.0, end: 1.2 }, { text: 'go', speaker: 'S', start: 1.5, end: 1.7 }]], [
      { text: 'can not', speaker: 'Remote', startMs: 1000, endMs: 1300 },
      { text: ' go', speaker: 'Remote', startMs: 1500, endMs: 1700 },
    ]);
    expect(out.finalText).toMatch(/can not\s+go/);
  });

  it('a long archive that keeps arriving is not cut off; one that stalls is', async () => {
    const slowFetch = (mac, { gapMs, chunks }) => async (url, init = {}) => {
      if (!url.endsWith('/audio')) return mac.fetch(url, init);
      const res = await mac.fetch(url, init);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const size = Math.ceil(bytes.length / chunks);
      let i = 0;
      const body = new ReadableStream({
        async pull(controller) {
          await new Promise(resolve => setTimeout(resolve, gapMs));
          if (i >= bytes.length) { controller.close(); return; }
          controller.enqueue(bytes.slice(i, i + size));
          i += size;
        },
      });
      return new Response(body, { status: 200, headers: res.headers });
    };
    for (const [gapMs, saved] of [[20, true], [150, false]]) {
      const mac = new FakeMac();
      const { session, audios } = makeSession(mac, { fetchImpl: null, audioStallMs: 80 });
      session.fetchImpl = slowFetch(mac, { gapMs, chunks: 12 }); // 12 chunks: well past 80 ms in total
      await session.start();
      await session.stop();
      expect(Boolean(audios.at(-1)?.blob)).toBe(saved);
    }
  });

  // Round 16.
  it('a word the M5 did not hear at all keeps its slice, even within the boundary allowance', async () => {
    const out = await diarizeWith([[{ text: 'can', speaker: 'S', start: 1.0, end: 1.2 }, { text: 'go', speaker: 'S', start: 1.3, end: 1.5 }]], [
      { text: 'can', speaker: 'Remote', startMs: 1000, endMs: 1200 },
      { text: ' not', speaker: 'Remote', startMs: 1210, endMs: 1290 },
      { text: ' go', speaker: 'Remote', startMs: 1300, endMs: 1500 },
    ]);
    expect(out.finalText).toMatch(/can\s+not\s+go/);
  });

  it('system-audio speech under another label keeps its slice (no doubled speech)', async () => {
    const out = await diarizeWith([[{ text: 'Agreed', speaker: 'S', start: 1.0, end: 1.5 }]], [
      { text: 'Agreed', speaker: 'Alice', startMs: 1000, endMs: 1500 },
    ]);
    expect(out.finalText.match(/Agreed/g)).toHaveLength(1);
  });

  it('a leading untimed Remote word after Resume keeps its slice', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'don\'t go', speaker: 'S', start: 0.1, end: 0.5 }] }));
    const tokens = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => tokens.push(value) });
    await session.start();
    await session.pause(); // part 1 (1 s of audio) has no Remote slices
    await session.resume();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('b0', 6000));
    media.finalTokens = [
      { text: 'don\'t', speaker: 'Remote', startMs: null, endMs: null },
      { text: ' go', speaker: 'Remote', startMs: 300, endMs: 500 },
    ];
    await session._pollOnce();
    await session.diarizeQueue;
    await session._pollOnce();
    await session.stop();
    expect(mac.m5).toHaveBeenCalled();
    expect(tokens.at(-1).finalText.match(/don't/g)).toHaveLength(1);
  });

  it('a slice with words TalkMap has not finalized is not replaced in live text', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'go home', speaker: 'S', start: 5.0, end: 5.7 }] }));
    const tokens = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => tokens.push(value) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000));
    media.finalTokens = [{ text: 'go', speaker: 'Remote', startMs: 5000, endMs: 5300 }];
    media.partialTokens = [{ text: ' home', speaker: 'Remote', startMs: 5300, endMs: 5700 }];
    await session._pollOnce();
    await session.diarizeQueue;
    await session._pollOnce();
    const live = tokens.at(-1);
    expect(`${live.finalText}${live.partialText}`.match(/home/g)).toHaveLength(1);
    await session.stop();
  });

  it('a Start whose recovery confirms the earlier Resume off finishes the waiting conversation first', async () => {
    const mac = new FakeMac();
    const { session, audios } = makeSession(mac);
    await session.start();
    await session.pause();
    mac.drop.add(`POST ${START}`); // Resume's Start never reaches the Mac
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    const release = mac.delayReply(`POST ${STOP}`); // reconciliation's operation Stop
    const resuming = session.resume().catch(() => {});
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(2));
    mac.drop.add(`POST ${STOP}`);
    await session.stop(); // Stop during Resume: lost -> error, waiting for a receipt
    await vi.waitFor(() => expect(session.state).toBe('error'));
    await session.start(); // recovery confirms the operation off
    expect(session.state).toBe('recording');
    const finished = audios.filter(a => a.complete);
    expect(finished).toHaveLength(1);
    expect(finished[0].missingParts || []).toEqual([]);
    expect(session.elapsedOffsetMs).toBe(0);
    release();
    await resuming;
    await session.stop();
  });

  // Round 15.
  it('M5 words of a replaced slice keep their time order around TalkMap\'s other words', async () => {
    const out = await diarizeWith([[{ text: 'don\'t', speaker: 'S', start: 1.0, end: 1.2 }, { text: 'go', speaker: 'S', start: 1.2, end: 1.5 }]], [
      { text: 'you', speaker: 'Me', startMs: 500, endMs: 900 },
      { text: 'go', speaker: 'Remote', startMs: 1250, endMs: 1500 },
      { text: ' now', speaker: 'Me', startMs: 1600, endMs: 1800 },
    ]);
    expect(out.finalTokens.filter(t => t.text.trim()).map(t => t.text.trim())).toEqual(['you', 'don\'t', 'go', 'now']);
  });

  it('a late receipt after Cancel never publishes the cancelled conversation', async () => {
    const mac = new FakeMac();
    const { session, audios } = makeSession(mac);
    await session.start();
    await session.pause();
    const published = audios.length;
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    const release = mac.delayReply(`POST ${STOP}`); // reconciliation's operation Stop
    const resuming = session.resume().catch(() => {});
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(2));
    mac.drop.add(`POST ${STOP}`);
    await session.stop(); // Stop during Resume: its own request is lost -> error, waits for a receipt
    await vi.waitFor(() => expect(session.state).toBe('error'));
    mac.drop.add(`POST ${STOP}`);
    session.cancel(); // explicit Cancel: its request is lost too
    await flush(); await flush();
    mac.drop.add(`POST ${STOP}`);
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain' }); // recovery fails
    expect(session.state).toBe('error');
    expect(session.unresolved).not.toBeNull();
    release();
    await resuming;
    await flush(); await flush();
    expect(session.unresolved).toBeNull();
    expect(audios.slice(published).filter(a => a.complete)).toHaveLength(0);
    expect(session.state).not.toBe('stopped');
  });

  it('a late confirming receipt replaces an "earlier start may be recording" warning', async () => {
    const mac = new FakeMac();
    const { session, stages } = makeSession(mac);
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    const release = mac.delayReply(`POST ${STOP}`);
    const first = session.start().catch(() => {});
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    mac.drop.add(`POST ${STOP}`);
    session.cancel();
    await flush(); await flush();
    mac.drop.add(`POST ${STOP}`);
    await expect(session.start()).rejects.toMatchObject({ code: 'start_uncertain' });
    release();
    await first;
    await flush(); await flush();
    expect(session.unresolved).toBeNull();
    expect(stages.at(-1).message).toMatch(/confirmed .* no longer recording/);
  });

  // Round 14.
  const diarizeWith = async (segments, finalTokens) => {
    const mac = new FakeMac();
    let call = 0;
    mac.m5 = vi.fn(async () => json({ segments: segments[call++] || [] }));
    const tokens = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => tokens.push(value) });
    await session.start();
    const media = mac.media.get(session.captureId);
    for (let i = 0; i < segments.length; i += 1) media.slices.push(wav(`s${i}`, 6000));
    media.finalTokens = finalTokens;
    await session._pollOnce();
    await session.diarizeQueue;
    await session.stop();
    return tokens.at(-1);
  };

  it('a replacement a little before the next word still keeps the untimed word in place', async () => {
    const out = await diarizeWith([[{ text: 'I', speaker: 'S', start: 1.0, end: 1.18 }, { text: 'agree', speaker: 'S', start: 1.18, end: 1.5 }]], [
      { text: 'I', speaker: 'Remote', startMs: 1000, endMs: 1200 },
      { text: ' didn\'t', speaker: 'Remote', startMs: null, endMs: null },
      { text: ' agree', speaker: 'Remote', startMs: 1200, endMs: 1500 },
    ]);
    expect(out.finalTokens.filter(t => t.text.trim()).map(t => t.text.trim())).toEqual(['I', 'didn\'t', 'agree']);
  });

  it('a slice holding an untimed Remote word is kept as TalkMap heard it', async () => {
    const out = await diarizeWith([[{ text: 'I did not agree', speaker: 'S', start: 1.0, end: 1.5 }]], [
      { text: 'I', speaker: 'Remote', startMs: 1000, endMs: 1100 },
      { text: ' didn\'t', speaker: 'Remote', startMs: null, endMs: null },
      { text: ' agree', speaker: 'Remote', startMs: 1300, endMs: 1500 },
    ]);
    // A slice with an untimed Remote word cannot be checked word by word, so TalkMap keeps it.
    expect(out.finalTokens.filter(t => t.text.trim()).map(t => t.text.trim())).toEqual(['I', 'didn\'t', 'agree']);
  });

  it.each([['我不同意'], ['yes—no']])('a token %s that may hold several words is kept unless fully covered', async text => {
    const out = await diarizeWith([[{ text: 'm5', speaker: 'S', start: 1.19, end: 1.4 }]], [
      { text, speaker: 'Remote', startMs: 1000, endMs: 1400 },
    ]);
    expect(out.finalText).toContain(text);
  });

  it('diarization does not split unrelated Me speech onto separate lines', async () => {
    const out = await diarizeWith([[{ text: 'hi', speaker: 'S', start: 4.0, end: 4.5 }]], [
      { text: 'I', speaker: 'Me', startMs: 100, endMs: 200 },
      { text: ' can', speaker: 'Me', startMs: 200, endMs: 300 },
      { text: ' help', speaker: 'Me', startMs: 300, endMs: 400 },
    ]);
    expect(out.finalText).toMatch(/I can help/);
  });

  it('one successful Cancel announces the confirmation once', async () => {
    const mac = new FakeMac();
    const { session, stages } = makeSession(mac);
    await session.start();
    session.cancel();
    await vi.waitFor(() => expect(mac.active.recording).toBe(false));
    await flush(); await flush();
    expect(stages.filter(st => /confirmed .* no longer recording/.test(st.message || ''))).toHaveLength(1);
  });

  it('a late confirming receipt finishes a Stop-during-Resume that was left in error', async () => {
    const mac = new FakeMac();
    const { session, last, audios } = makeSession(mac);
    await session.start();
    await session.pause();
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    const release = mac.delayReply(`POST ${STOP}`); // reconciliation's operation Stop
    const resuming = session.resume().catch(() => {});
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(2)); // pause's + reconciliation's
    mac.drop.add(`POST ${STOP}`); // Stop-during-Resume's own request is lost
    await session.stop();
    await vi.waitFor(() => expect(last()).toBe('error'));
    release();
    await resuming;
    await vi.waitFor(() => expect(last()).toBe('stopped'));
    expect(audios.at(-1)).toMatchObject({ complete: false, missingParts: [2] });
  });

  // Round 13.
  it('two exact back-to-back replacements keep the untimed word between them', async () => {
    const mac = new FakeMac();
    let call = 0;
    mac.m5 = vi.fn(async () => json({ segments: [++call === 1 ? { text: 'I', speaker: 'S', start: 5.8, end: 6.0 } : { text: 'agree', speaker: 'S', start: 0, end: 0.35 }] }));
    const tokens = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => tokens.push(value.finalTokens) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000), wav('s1', 6000));
    media.finalTokens = [
      { text: 'I', speaker: 'Remote', startMs: 5800, endMs: 6000 },
      { text: ' didn\'t', speaker: 'Remote', startMs: null, endMs: null },
      { text: ' agree', speaker: 'Remote', startMs: 6000, endMs: 6350 },
    ];
    await session._pollOnce();
    await session.diarizeQueue;
    // Slice 0 (only "I", covered) is replaced; slice 1 holds the untimed word, so TalkMap keeps it.
    expect(tokens.at(-1).filter(t => t.text.trim()).map(t => `${t.speaker}:${t.text.trim()}`)).toEqual(['Remote: S:I', 'Remote:didn\'t', 'Remote:agree']);
    await session.stop();
  });

  it('a several-word TalkMap token is kept unless the M5 span covers all of it', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'can', speaker: 'S', start: 1.0, end: 1.2 }] }));
    const transcripts = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000));
    media.finalTokens = [
      { text: 'can not', speaker: 'Remote', startMs: 1000, endMs: 1300 },
      { text: ' go', speaker: 'Remote', startMs: 1500, endMs: 1700 },
    ];
    await session._pollOnce();
    await session.diarizeQueue;
    expect(transcripts.at(-1)).toMatch(/can not/);
    await session.stop();
  });

  it('a successful Stop receipt after a failed Cancel replaces the "may still be recording" status', async () => {
    const mac = new FakeMac();
    const { session, stages } = makeSession(mac);
    await session.start();
    const release = mac.delayReply(`POST ${STOP}`);
    const stopping = session.stop();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    mac.drop.add(`POST ${STOP}`);
    session.cancel();
    await flush(); await flush();
    release();
    await stopping;
    await flush();
    expect(stages.at(-1)).toMatchObject({ stage: 'cancelled', message: expect.stringMatching(/confirmed .* no longer recording/) });
  });

  it('a late operation Stop receipt still settles a Start that Cancel interrupted', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    mac.lose.add(`POST ${START}`);
    replyFor(mac, (m, path) => path.startsWith(`${BASE}/operations/`), () => json({ ok: false, error: 'busy' }, 503));
    const release = mac.delayReply(`POST ${STOP}`);
    const starting = session.start().catch(() => {});
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    mac.drop.add(`POST ${STOP}`);
    session.cancel();
    await flush(); await flush();
    release();
    await starting;
    await flush();
    expect(session.unresolved).toBeNull();
    expect(mac.active.recording).toBe(false);
    await session.start();
    expect(session.state).toBe('recording');
  });

  it('after the Mac reported the capture stopped, a lost Stop reply raises no "may still be recording"', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    mac.stopActiveLocally();
    await session._pollOnce();
    mac.lose.add(`POST ${STOP}`);
    await session.stop();
    expect(session.unresolved).toBeNull();
    expect(warnings.at(-1)).toMatch(/already no longer recording/);
    session.cancel();
    expect(session.unresolved).toBeNull();
  });

  // Round 12.
  it.each([
    ['at the word\'s end', { start: 1.1, end: 1.2 }],
    ['after the word\'s end', { start: 1.12, end: 1.22 }],
  ])('an M5 span starting %s does not replace the word; TalkMap\'s words stay in order', async (label, seg) => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'I', speaker: 'SPEAKER_00', ...seg }] }));
    const tokens = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => tokens.push(value.finalTokens) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000));
    media.finalTokens = [
      { text: 'I', speaker: 'Remote', startMs: 1000, endMs: 1100 },
      { text: ' didn\'t', speaker: 'Remote', startMs: null, endMs: null },
      { text: ' agree', speaker: 'Remote', startMs: 1500, endMs: 1600 },
    ];
    await session._pollOnce();
    await session.diarizeQueue;
    const words = tokens.at(-1).filter(t => t.text.trim());
    expect(words.map(t => `${t.speaker}:${t.text.trim()}`)).toEqual(['Remote:I', 'Remote:didn\'t', 'Remote:agree']);
    expect(mac.m5).toHaveBeenCalled();
    await session.stop();
  });

  it('one exact M5 word does not delete the next word it does not cover', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'can', speaker: 'SPEAKER_00', start: 1.0, end: 1.2 }] }));
    const transcripts = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000));
    media.finalTokens = [
      { text: 'can', speaker: 'Remote', startMs: 1000, endMs: 1200 },
      { text: ' not', speaker: 'Remote', startMs: 1210, endMs: 1400 },
      { text: ' go', speaker: 'Remote', startMs: 1550, endMs: 1750 },
    ];
    await session._pollOnce();
    await session.diarizeQueue;
    expect(transcripts.at(-1)).toMatch(/can\s+not\s+go/);
    await session.stop();
  });

  it('two replacements in two slices keep the untimed word between them', async () => {
    const mac = new FakeMac();
    let call = 0;
    mac.m5 = vi.fn(async () => json({ segments: [++call === 1 ? { text: 'I', speaker: 'S', start: 5.8, end: 5.9 } : { text: 'agree', speaker: 'S', start: 0, end: 0.35 }] }));
    const tokens = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => tokens.push(value.finalTokens) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000), wav('s1', 6000));
    media.finalTokens = [
      { text: 'I', speaker: 'Remote', startMs: 5800, endMs: 5900 },
      { text: ' didn\'t', speaker: 'Remote', startMs: null, endMs: null },
      { text: ' agree', speaker: 'Remote', startMs: 6000, endMs: 6350 },
    ];
    await session._pollOnce();
    await session.diarizeQueue;
    const words = tokens.at(-1).filter(t => t.text.trim()).map(t => `${t.speaker}:${t.text.trim()}`);
    // The untimed word sits in slice 0 (after "I"), so slice 0 stays TalkMap's; slice 1 is replaced.
    expect(words).toEqual(['Remote:I', 'Remote:didn\'t', 'Remote: S:agree']);
    await session.stop();
  });

  it('M5 words keep their time order when TalkMap missed one of them', async () => {
    const mac = new FakeMac();
    mac.m5 = vi.fn(async () => json({ segments: [{ text: 'don\'t', speaker: 'S', start: 1.4, end: 1.6 }, { text: 'go', speaker: 'S', start: 2.0, end: 2.3 }] }));
    const transcripts = [];
    const { session } = makeSession(mac, { m5Url: M5_STT, onTranscript: value => transcripts.push(value.finalText) });
    await session.start();
    const media = mac.media.get(session.captureId);
    media.slices.push(wav('s0', 6000));
    media.finalTokens = [{ text: 'go', speaker: 'Remote', startMs: 2000, endMs: 2300 }];
    await session._pollOnce();
    await session.diarizeQueue;
    expect(transcripts.at(-1)).toMatch(/don't\s+go/);
    await session.stop();
  });

  it('a Stop receipt arriving after Cancel is remembered, so nothing is left to stop', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    const release = mac.delayReply(`POST ${STOP}`);
    const stopping = session.stop();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    mac.drop.add(`POST ${STOP}`);
    session.cancel();
    await flush(); await flush();
    release();
    await stopping;
    await flush();
    expect(session.unresolved).toBeNull();
    const before = warnings.length;
    await session.start();
    expect(session.state).toBe('recording');
    expect(warnings.slice(before).some(w => /earlier start/.test(w))).toBe(false);
  });

  it('Cancel after the Mac reported the capture stopped sends no Stop', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    mac.stopActiveLocally();
    await session._pollOnce();
    const stops = mac.sent(STOP).length;
    const before = warnings.length;
    session.cancel();
    await flush();
    expect(mac.sent(STOP)).toHaveLength(stops);
    expect(warnings.slice(before)).toHaveLength(0);
  });

  it('Cancel during the recording\'s header read lets a new Start run at once and publishes nothing', async () => {
    const mac = new FakeMac();
    const { session, audios } = makeSession(mac);
    await session.start();
    const first = session.captureId;
    const realSlice = Blob.prototype.slice;
    let gateRead;
    const spy = vi.spyOn(Blob.prototype, 'slice').mockImplementation(function slice(...args) {
      const part = realSlice.apply(this, args);
      if (gateRead === undefined) {
        gateRead = null;
        const read = () => new Promise(done => {
          const reader = new FileReader();
          reader.onload = () => done(reader.result);
          reader.readAsArrayBuffer(part);
        });
        return { arrayBuffer: () => new Promise(resolve => { gateRead = () => read().then(resolve); }) };
      }
      return part;
    });
    const stopping = session.stop();
    await vi.waitFor(() => expect(typeof gateRead).toBe('function'));
    session.cancel();
    await stopping;
    spy.mockRestore();
    await session.start();
    expect(session.captureId).not.toBe(first);
    gateRead();
    await flush(); await flush();
    expect(audios).toHaveLength(0);
    await session.stop();
  });

  // Round 11.
  it('Cancel after Cancel retried successfully sends no further Stop', async () => {
    const mac = new FakeMac();
    const { session, warnings } = makeSession(mac);
    await session.start();
    const real = mac.apply.bind(mac);
    let refuse = true;
    mac.apply = (method, path, b) => (refuse && path === STOP ? json({ ok: false, error: 'busy' }, 503) : real(method, path, b));
    await session.stop(); // unconfirmed
    refuse = false;
    session.cancel();
    await vi.waitFor(() => expect(mac.active.recording).toBe(false));
    await flush();
    const stops = mac.sent(STOP).length;
    const before = warnings.length;
    mac.drop.add(`POST ${STOP}`);
    session.cancel();
    await flush(); await flush();
    expect(mac.sent(STOP)).toHaveLength(stops);
    expect(warnings.slice(before)).toHaveLength(0);
    expect(session.unresolved).toBeNull();
  });

  it('Cancel during the recording download lets a new Start run at once', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    await session.start();
    const first = session.captureId;
    mac.holdNext(`GET ${BASE}/sessions/${first}/audio`); // never answers
    const stopping = session.stop();
    await vi.waitFor(() => expect(mac.sent(`${BASE}/sessions/${first}/audio`)).toHaveLength(1));
    session.cancel();
    await stopping;
    const result = await session.start();
    expect(result.ok).toBe(true);
    expect(session.captureId).not.toBe(first);
    await session.stop();
  });

  it('Cancel after Stop superseded a Pause, while diarization finishes, publishes no complete archive', async () => {
    const mac = new FakeMac();
    let gate;
    mac.m5 = vi.fn(() => new Promise(resolve => { gate = () => resolve(json({ segments: [] })); }));
    const { session, audios } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    mac.media.get(session.captureId).slices.push(wav('s0', 6000));
    await session._pollOnce();
    await vi.waitFor(() => expect(mac.m5).toHaveBeenCalled());
    const release = mac.delayReply(`POST ${STOP}`);
    const pausing = session.pause();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    await session.stop();
    release();
    await vi.waitFor(() => expect(mac.log.some(e => e.path.endsWith('/audio'))).toBe(true));
    await flush();
    session.cancel();
    gate();
    await pausing;
    expect(audios.filter(a => a.complete)).toHaveLength(0);
  });

  it('Stop retries an unconfirmed Cancel even while an earlier Stop is still waiting', async () => {
    const mac = new FakeMac();
    const { session } = makeSession(mac);
    await session.start();
    const releaseFirst = mac.holdNext(`POST ${STOP}`);
    const stopping = session.stop();
    await vi.waitFor(() => expect(mac.sent(STOP)).toHaveLength(1));
    let refuse = true;
    const real = mac.apply.bind(mac);
    mac.apply = (method, path, b) => (refuse && path === STOP ? json({ ok: false, error: 'busy' }, 503) : real(method, path, b));
    session.cancel();
    await flush(); await flush();
    expect(mac.active.recording).toBe(true);
    refuse = false;
    await session.stop();
    expect(mac.active.recording).toBe(false);
    releaseFirst();
    await stopping;
  });

  it('Cancel after a confirmed Stop sends no second Stop and raises no warning', async () => {
    const mac = new FakeMac();
    let gate;
    mac.m5 = vi.fn(() => new Promise(resolve => { gate = () => resolve(json({ segments: [] })); }));
    const { session, warnings } = makeSession(mac, { m5Url: M5_STT });
    await session.start();
    mac.media.get(session.captureId).slices.push(wav('s0', 6000));
    await session._pollOnce();
    await vi.waitFor(() => expect(mac.m5).toHaveBeenCalled());
    const stopping = session.stop();
    await vi.waitFor(() => expect(mac.log.some(e => e.path.endsWith('/audio'))).toBe(true));
    const stops = mac.sent(STOP).length;
    const before = warnings.length;
    session.cancel();
    gate();
    await stopping;
    await flush();
    expect(mac.sent(STOP)).toHaveLength(stops);
    expect(warnings.slice(before)).toHaveLength(0);
    expect(session.unresolved).toBeNull();
  });

  it('refuses a capture epoch that is not a string ID', async () => {
    const mac = new FakeMac();
    replyFor(mac, (m, path) => path === '/health', async res => json({ ...(await res.json()), captureEpoch: [1] }));
    const { session } = makeSession(mac);
    await expect(session.start()).rejects.toMatchObject({ code: 'talkmap_outdated' });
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

  // Round 31 (fixes for round 30's two majors).
  const steadily = (status, type, { onCancel } = {}) => {
    let n = 0;
    return new Response(new ReadableStream({
      async pull(controller) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        if (n++ > 150) { controller.close(); return; }
        controller.enqueue(new TextEncoder().encode(' '));
      },
      cancel() { onCancel?.(); },
    }), { status, headers: { 'Content-Type': type } });
  };

  it.each(['text/html', 'application/json'])('a lost Start whose operation lookup keeps arriving (%s) is still stopped within the request deadline', async type => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const mac = new FakeMac();
      const { session } = makeSession(mac);
      mac.lose.add(`POST ${START}`); // the Mac starts recording; its reply is lost
      const real = mac.fetch;
      session.fetchImpl = async (url, init = {}) => (new URL(url).pathname.startsWith(`${BASE}/operations/`) && (init.method || 'GET') === 'GET'
        ? steadily(200, type) : real(url, init));
      const starting = session.start().catch(() => {});
      await vi.advanceTimersByTimeAsync(25_000);
      // The lookup gave up, so reconciliation stopped the operation instead of waiting on the page.
      expect(mac.sent(STOP).length).toBeGreaterThan(0);
      expect(mac.active?.recording).toBe(false);
      await vi.advanceTimersByTimeAsync(400_000);
      await starting;
    } finally {
      vi.useRealTimers();
    }
  });

  it('an archive reply without this capture\'s header is dropped at once, so a confirmed Stop finishes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const mac = new FakeMac();
      const { session, last } = makeSession(mac);
      await session.start();
      const real = mac.fetch;
      let pages = 0, cancelled = 0;
      session.fetchImpl = async (url, init = {}) => {
        if (!new URL(url).pathname.endsWith('/audio')) return real(url, init);
        pages += 1;
        return steadily(200, 'text/html', { onCancel: () => { cancelled += 1; } });
      };
      const stopping = session.stop();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(last()).toBe('stopped');
      // Every such reply was cancelled, not left open on the connection.
      expect(pages).toBeGreaterThan(0);
      expect(cancelled).toBe(pages);
      await stopping;
      await vi.advanceTimersByTimeAsync(400_000);
    } finally {
      vi.useRealTimers();
    }
  });
});
