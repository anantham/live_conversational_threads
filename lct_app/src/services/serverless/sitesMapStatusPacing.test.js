// @vitest-environment node
// Intent: tests/intent/live-map-availability.md. Synthetic state only; the provider is a stub.
// What the map status says must be what the next request would meet. Each case asks the real Worker for its
// status, reads it with the real client, then sends the same order to the real generate route and compares.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../../../sites/worker.js';
import { getOrderedMapStatus } from '../cloud/openRouterClient.js';

const SITE = 'https://synthetic-pacing.example.chatgpt.site';
const source = { recordingId: 'synthetic', startedAt: Date.UTC(2026, 10, 5), complete: true,
  finalTokens: [{ text: 'An exact synthetic turn.', speaker: 'S1', startMs: 0, endMs: 1000 }] };
const own = { backend: 'openrouter', key: 'sk-or-synthetic-personal-key-0000000000', model: 'vendor/own-model' };
const site = { backend: 'openrouter' };
const NOW = Date.UTC(2026, 10, 30, 12);
let sqlite, env, provider;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {});
  sqlite = new DatabaseSync(':memory:');
  const drizzle = new URL('../../../drizzle/', import.meta.url);
  for (const entry of JSON.parse(readFileSync(new URL('meta/_journal.json', drizzle), 'utf8')).entries) sqlite.exec(readFileSync(new URL(`${entry.tag}.sql`, drizzle), 'utf8'));
  env = { LCT_PERSONAL_PROVIDERS_ENABLED: 'true', LCT_OPENROUTER_ENABLED: 'true', LCT_OPENROUTER_PROJECT_BUDGET_CONFIRMED: 'true',
    LCT_OPENROUTER_MODEL: 'provider/site-model', LCT_OPENROUTER_PROVIDER: 'synthetic-provider', LCT_OPENROUTER_DATA_COLLECTION: 'deny',
    LCT_OPENROUTER_AUDIENCE: 'public', LCT_OPENROUTER_MAX_REQUESTS: '30', LCT_OPENROUTER_MAX_OUTPUT_TOKENS: '2048', OPENROUTER_API_KEY: 'synthetic-site-key',
    DB: { prepare(sql) { let values = []; return { bind(...args) { values = args; return this; }, async first() { return sqlite.prepare(sql).get(...values) || null; } }; } } };
  provider = vi.fn(async () => new Response('{}', { status: 400 }));
  vi.stubGlobal('fetch', vi.fn(async (url, options) => String(url).startsWith('/')
    ? worker.fetch(new Request(SITE + url, { headers: options?.headers }), env) : provider(url, options)));
});
afterEach(() => { sqlite.close(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

let seeded = 0;
/** Attempts `seconds` old; a failed one never gets its completed_at. */
function seed(seconds, { failed = false, times = 1 } = {}) {
  for (let i = 0; i < times; i++) sqlite.prepare('INSERT INTO lct_openrouter_attempts (id, created_at, max_output_tokens, completed_at) VALUES (?, ?, 2048, ?)')
    .run(`seed-${++seeded}`, NOW - seconds * 1000, failed ? null : NOW - seconds * 1000 + 1);
}
const said = async routes => getOrderedMapStatus(new AbortController().signal, routes);
/** True when the Worker let the request through to a provider. */
async function admitted(routes) {
  const response = await worker.fetch(new Request(SITE + '/api/cloud/map/generate', { method: 'POST', headers: { origin: SITE, 'content-type': 'application/json',
    'x-lct-map-consent': 'generate-v1', 'x-lct-openrouter-consent': 'generate-v1' }, body: JSON.stringify({ source, routes }) }), env);
  if (provider.mock.calls.length) return true;
  expect(await response.json()).toMatchObject({ code: 'attempt_limit' }); // refused by admission, not by the request itself
  return false;
}

// [what happened, how, then what is true for: own key only, own key with the site key behind it, site key only]
const cases = [
  ['nothing yet', () => {}, true, true, true],
  ['a map finished 3 s ago', () => seed(3), true, false, false],
  ['a map finished 11 s ago', () => seed(11), true, true, true],
  ['a map started less than half a second ago', () => seed(0.4), false, false, false],
  ['a map started just over half a second ago', () => seed(0.6), true, false, false],
  ['two failed in the last five minutes', () => seed(60, { failed: true, times: 2 }), true, false, false],
  ['five failed in the last five minutes', () => seed(60, { failed: true, times: 5 }), true, false, false],
  ['six failed in the last five minutes', () => seed(60, { failed: true, times: 6 }), false, false, false],
  ['six failed over five minutes ago', () => seed(301, { failed: true, times: 6 }), true, true, true],
  ['the attempt limit is reached', () => seed(5000, { times: 30 }), false, false, false],
];
describe('the status agrees with admission', () => {
  for (const [name, arrange, ...expected] of cases) {
    [['own key only', [own]], ['own key, then the site key', [own, site]], ['site key only', [site]]].forEach(([order, routes], index) => {
      it(`${name}: ${order}`, async () => {
        arrange();
        expect((await said(routes)).available).toBe(expected[index]);
        expect(await admitted(routes)).toBe(expected[index]);
      });
    });
  }

  it('paces an order as the visitor\'s own when its site-key route is not set up', async () => {
    env.LCT_OPENROUTER_ENABLED = 'false';
    seed(3);
    expect((await said([own, site])).available).toBe(true);
    expect(await admitted([own, site])).toBe(true);
  });

  it('says when the attempt limit is the reason, which waiting a few seconds does not change', async () => {
    seed(3);
    expect((await said([site])).limitReached).toBe(false);
    seed(5000, { times: 30 });
    expect((await said([site])).limitReached).toBe(true);
    env.LCT_GENERATION_ATTEMPT_LIMIT_ENABLED = 'false';
    expect((await said([own])).limitReached).toBe(false);
    expect((await said([own])).available).toBe(true);
  });

  it('is unavailable on every order when the ledger cannot be read or generation is not set up', async () => {
    const ready = env.DB;
    env.DB = { prepare() { throw new Error('synthetic storage failure'); } };
    for (const routes of [[own], [site]]) expect(await said(routes)).toMatchObject({ available: false, limitReached: undefined });
    env.DB = ready; delete env.LCT_OPENROUTER_AUDIENCE;
    expect(await said([own])).toMatchObject({ available: false, limitReached: undefined });
  });
});

describe('the client reading a status', () => {
  const answer = extra => ({ available: false, personal: true, audience: 'public',
    providers: { openrouter: { enabled: true, model: 'vendor/site-model', provider: 'synthetic-provider', fallback_models: [] } }, ...extra });
  const read = (routes, extra) => { fetch.mockResolvedValueOnce(new Response(JSON.stringify(answer(extra)), { headers: { 'content-type': 'application/json' } })); return said(routes); };

  it('uses the one answer an older Site sends, for every order', async () => {
    expect(await read([own], {})).toMatchObject({ available: false, limitReached: undefined });
    expect(await read([own], { available: true })).toMatchObject({ available: true });
  });

  it('refuses answers that are not a yes or a no', async () => {
    await expect(read([own], { personal_available: 'yes' })).rejects.toThrow(/unreadable/);
    await expect(read([own], { attempt_limit_reached: 1 })).rejects.toThrow(/unreadable/);
  });

  it('never lets the own-key answer speak for a Site that does not accept own keys', async () => {
    expect(await read([own, site], { personal: false, personal_available: true })).toMatchObject({ available: false });
    expect(await read([own], { personal: false, personal_available: true })).toMatchObject({ enabled: false, available: false });
  });
});
