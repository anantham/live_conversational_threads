// @vitest-environment node
// Test intent: lct_app/tests/intent/intent-signals-review.md. Synthetic identities and signals only.
import { describe, expect, it, vi } from 'vitest';
import worker from '../../sites/worker.js';
import { LCT_BACKEND_ORIGIN, normalizeLctBackendOrigin } from './tailnetEndpoint.js';
import { listIntentSignals, readSiteOwner, reviewIntentSignal } from './intentSignalsReview.js';

const SITE = 'https://fixture-owner.example.chatgpt.site';
const OWNER_ENV = { LCT_MEETINGS_OWNER: 'chatgpt:synthetic-owner' };
const ownerRequest = (headers = {}, method = 'GET') => new Request(`${SITE}/api/cloud/owner`, { method, headers });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ID = '12345678-1234-4123-8123-123456789abc';
const signal = (overrides = {}) => ({ id: ID, conversation_id: 'c1', raw_text: 'Could we keep this open?',
  context_window: 'Before. Could we keep this open? After.', speaker_id: 'S1', source_utterance_ids: ['u1'],
  status: 'active', sightings: [], ...overrides });

describe('Site owner status (Worker)', () => {
  it('says yes only for the configured owner', async () => {
    const ask = async (headers, env = OWNER_ENV) => (await (await worker.fetch(ownerRequest(headers), env)).json()).owner;
    expect(await ask({ 'oai-authenticated-user-id': 'synthetic-owner' })).toBe(true);
    expect(await ask({ 'oai-authenticated-user-id': 'someone-else' })).toBe(false);
    expect(await ask({})).toBe(false);
    expect(await ask({ 'oai-authenticated-user-id': 'synthetic-owner' }, {})).toBe(false);
    expect(await ask({ 'oai-authenticated-user-id': 'synthetic-owner' }, { LCT_MEETINGS_OWNER: 'synthetic-owner' })).toBe(false);
  });
  it('is private and uncached, and exposes no owner identifier', async () => {
    const response = await worker.fetch(ownerRequest({ 'oai-authenticated-user-id': 'synthetic-owner' }), OWNER_ENV);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.text()).toBe('{"owner":true}');
    expect((await worker.fetch(ownerRequest({}, 'POST'), OWNER_ENV)).status).toBe(405);
  });
  it('treats anything but an explicit yes as no in the browser', async () => {
    expect(await readSiteOwner(async () => json({ owner: true }))).toBe(true);
    expect(await readSiteOwner(async () => json({ owner: 'yes' }))).toBe(false);
    expect(await readSiteOwner(async () => json({ owner: true }, 500))).toBe(false);
    expect(await readSiteOwner(async () => { throw new TypeError('offline'); })).toBe(false);
  });
});

describe('owner backend origin', () => {
  it('accepts only an https machine on the trusted tailnet with no path', () => {
    const suffix = '.tail4741ad.ts.net';
    expect(normalizeLctBackendOrigin('https://asus-strix-scar.tail4741ad.ts.net', suffix)).toBe('https://asus-strix-scar.tail4741ad.ts.net');
    for (const value of ['http://asus-strix-scar.tail4741ad.ts.net', 'https://evil.other.ts.net', 'https://a.tail4741ad.ts.net/api',
      'https://u:p@a.tail4741ad.ts.net', 'https://a.tail4741ad.ts.net/?x=1', 'https://example.com']) {
      expect(normalizeLctBackendOrigin(value, suffix)).toBeNull();
    }
    expect(normalizeLctBackendOrigin('https://asus-strix-scar.tail4741ad.ts.net', null)).toBeNull();
    expect(LCT_BACKEND_ORIGIN).toBe('https://asus-strix-scar.tail4741ad.ts.net');
  });
});

describe('backend client', () => {
  const origin = 'https://backend.fixture.ts.net';
  it('sends the token only to the backend origin, without cookies or redirects', async () => {
    const fetchImpl = vi.fn(async () => json({ count: 1, items: [signal()] }));
    expect(await listIntentSignals({ token: 'tok', filter: 'open', fetchImpl, origin })).toEqual([signal()]);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`${origin}/api/intent-signals?status=active%2Caccumulating%2Cready&limit=200`);
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', mode: 'cors', headers: { Authorization: 'Bearer tok' } });
  });
  it('never calls out without a token or an origin, or with an unknown filter', async () => {
    const fetchImpl = vi.fn();
    await expect(listIntentSignals({ token: '', fetchImpl, origin })).rejects.toMatchObject({ code: 'token' });
    await expect(listIntentSignals({ token: 'tok', fetchImpl, origin: null })).rejects.toMatchObject({ code: 'unavailable' });
    await expect(listIntentSignals({ token: 'tok', filter: 'everything', fetchImpl, origin })).rejects.toMatchObject({ code: 'filter' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it.each([[401, 'token'], [503, 'unconfigured'], [409, 'formalized'], [500, 'failed']])('names HTTP %i as %s', async (status, code) => {
    await expect(listIntentSignals({ token: 'tok', fetchImpl: async () => json({}, status), origin })).rejects.toMatchObject({ code });
  });
  it('refuses a malformed list instead of showing it as empty', async () => {
    for (const body of [{}, { items: [{ id: ID }] }, { items: [signal({ status: 'invented' })] }]) {
      await expect(listIntentSignals({ token: 'tok', fetchImpl: async () => json(body), origin })).rejects.toMatchObject({ code: 'malformed' });
    }
  });
  it('reviews with only status and a trimmed note', async () => {
    const fetchImpl = vi.fn(async () => json(signal({ status: 'ready' })));
    await reviewIntentSignal({ token: 'tok', id: ID, status: 'ready', note: '  worth keeping ', fetchImpl, origin });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`${origin}/api/intent-signals/${ID}`);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ status: 'ready', human_review_note: 'worth keeping' });
    await expect(reviewIntentSignal({ token: 'tok', id: ID, status: 'formalized', fetchImpl, origin })).rejects.toMatchObject({ code: 'status' });
    await expect(reviewIntentSignal({ token: 'tok', id: '../x', status: 'ready', fetchImpl, origin })).rejects.toMatchObject({ code: 'missing' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
