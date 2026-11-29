// @vitest-environment node
// Test intent (shared USD budget on the Sites map and live-transcription routes; the real Worker on fully
// migrated in-memory SQLite, synthetic source and keys, no provider is ever contacted):
// - a request the budget refuses costs nothing else: no attempt is counted, no concurrency slot is held and no
//   provider is called (2026-11-29: the attempt was admitted first and stayed counted after the refusal);
// - a budget that is switched on before its table exists fails with a clear message, again before any attempt;
// - when attempt admission refuses, the budget reserved for that request is given back;
// - a completed call settles its reservation to the cost the provider reported;
// - a call made only with the user's own key never touches the shared budget;
// - only site-key calls reach the ledger: in a chain that also has the user's own key, a reply their key paid for
//   leaves no row at all, and when the shared budget is used up the chain goes on with their key alone;
// - a reservation ends at the reported cost (also for a reply that was rejected after it was paid for), at zero
//   when no site-key call could have been billed, and stays whole when the outcome is uncertain;
// - the same holds for a live-transcription session: a budget refusal uses up no session of the lifetime limit;
// - a budget setting that cannot be read as an amount or a window refuses shared calls. It never switches the
//   cap off (2026-11-29: "720h" as the window disabled the cap silently);
// - status and health apply the reservation's own test to the smallest request that starts a map (a longer
//   transcript reserves more and can still be refused, before anything is counted):
//   the ordered map status keeps capacity (`available`, true for every route) apart from the shared budget
//   (`shared_budget_available`, site-key routes only), so a visitor with their own key is not locked out
//   (2026-11-29: one flag covered both, and the per-backend status and health ignored the budget);
// - a budget refusal points to a personal key only on a Site that accepts them;
// - a reservation exists only from the moment a site-key call is about to be made: while a visitor's own key
//   is working, an order that also lists the site key holds nothing and refuses nobody else (2026-11-29
//   re-review: it reserved up front and another visitor was refused meanwhile);
// - an order that can reach the site key is admitted at the site key's pacing, whichever route is first
//   (a made-up "personal" key listed first got the site key called six at a time, half a second apart);
// - a budget held by calls still in progress is "busy, try again", never "reached": the hold ends when the
//   call settles, and a reservation that can no longer be running counts as spent;
// - status and health test the smallest request that starts a map, built the way a real request is built,
//   so "available" is true exactly when that request would be admitted.
// Added 2026-11-29 after an independent mutation review found that no test held these:
// - a visitor's own key never reaches the ledger: a session made with their own Soniox key is served when the
//   shared budget is used up, and a map call made only with their own key holds nothing while it runs;
// - which provider answers free a reservation: HTTP 400, 401, 402, 403, 404 and 429 settle it to zero and every
//   5xx keeps it whole, also when an earlier call of the same request had no route or was made with the
//   visitor's own key; a request is settled once, to the cost a later model reported;
// - the amount reserved is the estimate for the request that is sent (its size in characters and its output
//   cap, the long cap for a long transcript) and for the session length the Site allows, which is also the
//   length status and health test;
// - a storage failure never lets a call through uncounted: a reservation that cannot be written refuses the
//   call before anything else is counted, a later failure gives the reservation back, and a give-back that
//   fails is logged without changing the refusal;
// - status counts only spending inside the rolling window, as the reservation does; health pauses both
//   services when the ledger is missing, and tests one session (not one map call) for live transcription;
// - a session Soniox refuses is settled to zero, and the status message names the shared budget; an order that
//   also holds the visitor's own key goes on with it when the budget is not valid or its table is missing;
// - a site Gemini or Anthropic key is budgeted like the OpenRouter one and keeps its estimate (neither reports
//   a cost); the streamed map route settles to the cost in the final chunk, and a budget refusal there is a
//   plain 429, not an event stream.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { estimateMapReserveUsd } from '../../../sites/sharedBudget.js';

const SITE = 'https://synthetic-budget.example.chatgpt.site';
const journal = JSON.parse(readFileSync(new URL('../../../drizzle/meta/_journal.json', import.meta.url), 'utf8'));
const source = { recordingId: 'synthetic', startedAt: Date.UTC(2026, 9, 9), complete: true,
  finalTokens: [{ text: 'An exact synthetic turn.', speaker: 'S1', startMs: 0, endMs: 1000 }] };
const graph = { metadata: { conversation_title: 'Synthetic map', executive_summary: 'One turn.' },
  nodes: [{ id: 'moment', semantic_level: 1, semantic_type: 'chunk', node_name: 'A moment', summary: 'A synthetic turn.',
    source_ref: { utterance_ids: ['utterance-0001'] }, source_excerpt: '', parent_id: null,
    children_ids: [], thread_id: null, memberships: [] }], edges: [], conversation_threads: [] };
const completion = usage => new Response(JSON.stringify({
  choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(graph) } }], ...(usage ? { usage } : {}),
}), { headers: { 'content-type': 'application/json' } });
// `failing`: a pattern a case sets to make every statement that matches it throw, as a storage fault would.
let sqlite, worker, fetchMock, failing;

beforeEach(async () => {
  failing = null;
  sqlite = new DatabaseSync(':memory:');
  for (const entry of journal.entries) sqlite.exec(readFileSync(new URL(`../../../drizzle/${entry.tag}.sql`, import.meta.url), 'utf8'));
  fetchMock = vi.fn(async () => { throw Error('No provider call is permitted in this case'); });
  vi.stubGlobal('fetch', fetchMock);
  worker = (await import('../../../sites/worker.js')).default;
}, 30_000); // The first Worker import transforms the whole Sites bundle.
afterEach(() => { sqlite?.close(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// `extra` comes last so a case can override any default (2026-11-29: it was spread first and silently lost).
const env = (budgetUsd, extra = {}) => ({ LCT_OPENROUTER_ENABLED: 'true', LCT_OPENROUTER_PROJECT_BUDGET_CONFIRMED: 'true',
  LCT_OPENROUTER_MODEL: 'provider/synthetic-model', LCT_OPENROUTER_PROVIDER: 'synthetic-provider',
  LCT_OPENROUTER_DATA_COLLECTION: 'deny', LCT_OPENROUTER_AUDIENCE: 'public', LCT_OPENROUTER_MAX_REQUESTS: '20',
  LCT_OPENROUTER_MAX_OUTPUT_TOKENS: '2048', OPENROUTER_API_KEY: 'synthetic-key', LCT_PERSONAL_PROVIDERS_ENABLED: 'true',
  LCT_SONIOX_ENABLED: 'true', LCT_SONIOX_PROJECT_BUDGET_CONFIRMED: 'true', LCT_SONIOX_MAX_SESSIONS: '4',
  LCT_SONIOX_MAX_SESSION_SECONDS: '300', LCT_SONIOX_AUDIENCE: 'public', SONIOX_API_KEY: 'synthetic-main-key',
  ...(budgetUsd ? { LCT_SHARED_BUDGET_USD: budgetUsd } : {}),
  DB: { prepare(sql) { let values = []; const refuse = () => { if (failing?.test(sql)) throw new Error('synthetic storage failure'); };
    return { bind(...args) { values = args; return this; },
      async first() { refuse(); return sqlite.prepare(sql).get(...values) || null; },
      async run() { refuse(); sqlite.prepare(sql).run(...values); return { success: true }; } }; } }, ...extra });
const generate = settings => worker.fetch(new Request(SITE + '/api/cloud/openrouter/generate', { method: 'POST',
  headers: { origin: SITE, 'content-type': 'application/json', 'x-lct-openrouter-consent': 'generate-v1' },
  body: JSON.stringify({ source }) }), settings);
const session = (settings, headers = {}) => worker.fetch(new Request(SITE + '/api/cloud/soniox/session', { method: 'POST',
  headers: { origin: SITE, 'x-lct-soniox-consent': 'transcribe-v1', ...headers } }), settings);
const get = (path, settings) => worker.fetch(new Request(SITE + path, { headers: { origin: SITE } }), settings).then(r => r.json());
const sessions = () => sqlite.prepare('SELECT COUNT(*) AS n FROM lct_soniox_sessions').get().n;
const spend = (usd, at = Date.now() - 5000) => sqlite.prepare("INSERT INTO lct_shared_budget_ledger (id, kind, provider, created_at, reserved_usd, actual_usd) VALUES (?, 'map', 'synthetic', ?, ?, ?)")
  .run(`synthetic-spent-${usd}`, at, usd, usd);
const attempts = () => sqlite.prepare('SELECT COUNT(*) AS n FROM lct_openrouter_attempts').get().n;
const ledger = () => sqlite.prepare('SELECT kind, reserved_usd, actual_usd FROM lct_shared_budget_ledger ORDER BY created_at').all().map(row => ({ ...row }));
const counted = () => sqlite.prepare('SELECT COALESCE(SUM(COALESCE(actual_usd, reserved_usd)), 0) AS usd FROM lct_shared_budget_ledger').get().usd;
const providers = () => sqlite.prepare('SELECT provider FROM lct_shared_budget_ledger ORDER BY created_at').all().map(row => row.provider);
const called = () => fetchMock.mock.calls.map(([url]) => new URL(url).hostname);

// The ordered map route, the one the browser uses: `routes` is the visitor's provider order.
const auditReply = JSON.stringify({ format: 'audit-v1', independent_points: [], contradictions: [], entity_splits: [] });
const personal = { backend: 'anthropic', key: 'sk-ant-synthetic-personal-key-000000', model: 'claude-synthetic' };
const site = { backend: 'openrouter' };
const ordered = (routes, settings, body = {}, headers = {}) => worker.fetch(new Request(SITE + '/api/cloud/map/generate', { method: 'POST',
  headers: { origin: SITE, 'content-type': 'application/json', 'x-lct-map-consent': 'generate-v1', ...headers },
  body: JSON.stringify({ source, ...body, routes }) }), settings);
const audit = (routes, settings, headers) => ordered(routes, settings, { task: 'audit', nodes: [] }, headers);
const anthropicReply = () => Response.json({ type: 'message', role: 'assistant', stop_reason: 'end_turn',
  content: [{ type: 'text', text: auditReply }], usage: { input_tokens: 1200, output_tokens: 300 } });
const openRouterReply = (content, usage) => Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], ...(usage ? { usage } : {}) });
const sonioxKey = () => new Response(JSON.stringify({ api_key: 'snx_temp_synthetic', expires_at: new Date(Date.now() + 60_000).toISOString() }), { status: 201 });

describe('shared USD budget on the map route', () => {
  it('refuses over the cap without counting an attempt, holding a slot or calling a provider', async () => {
    const response = await generate(env('0.01')); // one map reserves more than a cent
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: 'budget_limit' });
    expect(attempts()).toBe(0);
    expect(ledger()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails clearly, before any attempt, when the budget is on but its table does not exist', async () => {
    sqlite.exec('DROP TABLE lct_shared_budget_ledger');
    const response = await generate(env('5'));
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.code).toBe('budget_unavailable');
    expect(body.error).toMatch(/migration 0021/);
    expect(attempts()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives the reservation back when attempt admission refuses the request', async () => {
    // Another attempt started a moment ago, so admission refuses this one (the 10 s interval).
    sqlite.prepare('INSERT INTO lct_openrouter_attempts (id, created_at, max_output_tokens, completed_at) VALUES (?, ?, ?, ?)')
      .run('synthetic-recent', Date.now() - 1000, 2048, Date.now() - 500);
    const response = await generate(env('5'));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: 'attempt_limit' });
    expect(counted()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('settles a completed call to the cost the provider reported', async () => {
    fetchMock.mockImplementation(async () => completion({ prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0.0123 }));
    const settings = env('5');
    const response = await generate(settings);
    expect(response.status).toBe(200);
    const rows = ledger();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'map', actual_usd: 0.0123 });
    expect(rows[0].reserved_usd).toBeGreaterThan(0.0123);
    expect(counted()).toBe(0.0123);
  });

  it('never touches the shared budget for a call made only with the user\'s own key', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 500 }));
    const response = await worker.fetch(new Request(SITE + '/api/cloud/map/generate', { method: 'POST',
      headers: { origin: SITE, 'content-type': 'application/json', 'x-lct-map-consent': 'generate-v1' },
      body: JSON.stringify({ source, routes: [{ backend: 'anthropic', key: 'sk-ant-synthetic-personal-key-000000', model: 'claude-synthetic' }] }) }), env('0.01'));
    expect((await response.json()).code).not.toBe('budget_limit'); // a cent would refuse any shared call
    expect(ledger()).toEqual([]);
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe('what a map call leaves in the shared ledger', () => {
  // The one-cent case in the group above cannot tell "nothing was reserved" from "the reservation was refused":
  // this budget has room, and the ledger is read while the provider call is in progress.
  it('holds nothing, during the call or after it, for an order made only of the user\'s own key', async () => {
    const during = [];
    fetchMock.mockImplementation(async () => { during.push(ledger()); return anthropicReply(); });
    const response = await audit([personal], env('5'));
    expect(response.status).toBe(200);
    expect((await response.json()).backend).toBe('anthropic');
    expect(during).toEqual([[]]); // one provider call, and the ledger was empty while it ran
    expect(ledger()).toEqual([]);
  });

  it('records nothing when the user\'s own key answers a chain that also lists the site key', async () => {
    fetchMock.mockImplementation(async url => (String(url).includes('anthropic') ? anthropicReply() : openRouterReply(auditReply, { cost: 0.5 })));
    const response = await audit([personal, site], env('5'));
    expect(response.status).toBe(200);
    expect(called()).toEqual(['api.anthropic.com']);
    expect(ledger()).toEqual([]);
  });

  it('holds no shared budget, and refuses nobody else, while the user\'s own key is working', async () => {
    let release; const gate = new Promise(resolve => { release = resolve; });
    fetchMock.mockImplementation(async url => {
      if (String(url).includes('anthropic')) { await gate; return anthropicReply(); }
      return completion({ prompt_tokens: 900, completion_tokens: 300, total_tokens: 1200, cost: 0.004 });
    });
    const settings = env('0.10'); // room for one site-key reservation, not two
    const first = audit([personal, site], settings);
    await vi.waitFor(() => expect(called()).toEqual(['api.anthropic.com']));
    expect(ledger()).toEqual([]);
    expect(await get('/api/cloud/map/status', settings)).toMatchObject({ shared_budget_available: true });
    sqlite.exec('UPDATE lct_openrouter_attempts SET created_at = created_at - 11000'); // the 10 s interval has passed
    const other = await generate(settings); // another visitor, on the site key
    expect(other.status).toBe(200);
    release();
    expect((await (await first).json()).backend).toBe('anthropic');
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: 0.004 }]); // the other visitor's call only
  });

  it('reserves at the moment the site key is about to be asked, after the user\'s own key was refused', async () => {
    fetchMock.mockImplementation(async url => (String(url).includes('anthropic')
      ? new Response('{}', { status: 401 }) : openRouterReply(auditReply, { prompt_tokens: 800, completion_tokens: 200, cost: 0.004 })));
    const response = await audit([personal, site], env('5'));
    expect(response.status).toBe(200);
    expect((await response.json()).backend).toBe('openrouter');
    expect(called()).toEqual(['api.anthropic.com', 'openrouter.ai']);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: 0.004 }]);
  });

  it('does not ask the site key when the budget cannot cover it, after the user\'s own key was refused', async () => {
    fetchMock.mockImplementation(async url => (String(url).includes('anthropic')
      ? new Response('{}', { status: 401 }) : openRouterReply(auditReply, { cost: 0.004 })));
    const response = await audit([personal, site], env('0.01')); // a cent cannot cover one site-key call
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'provider_refused', upstream_status: 401 });
    expect(called()).toEqual(['api.anthropic.com']);
    expect(ledger()).toEqual([]);
  });

  it('passes over the site key the budget cannot cover and goes on to a second key of the user\'s own', async () => {
    const secondOwn = { backend: 'openrouter', key: 'sk-or-synthetic-personal-key-000000', model: 'synthetic/own-model' };
    fetchMock.mockImplementation(async url => (String(url).includes('anthropic')
      ? new Response('{}', { status: 401 }) : openRouterReply(auditReply, { cost: 0.004 })));
    const response = await audit([personal, site, secondOwn], env('0.01')); // a cent cannot cover one site-key call
    expect(response.status).toBe(200);
    expect(called()).toEqual(['api.anthropic.com', 'openrouter.ai']);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer sk-or-synthetic-personal-key-000000');
    expect(ledger()).toEqual([]);
  });

  // The site key's approved rate is one start per 10 s. A second request one second later must wait, whatever
  // key the order lists first; only an order made entirely of the visitor's own keys starts sooner.
  it.each([
    ['a made-up key first, then the site key', [{ backend: 'anthropic', key: 'x', model: 'claude-x' }, site], 429],
    ['the site key alone', [site], 429],
    ['the user\'s own key alone', [personal], 200],
  ])('paces a second request one second later by what the order can reach: %s', async (_case, routes, second) => {
    fetchMock.mockImplementation(async url => (String(url).includes('anthropic')
      ? (routes.length === 1 ? anthropicReply() : new Response('{}', { status: 401 }))
      : openRouterReply(auditReply, { cost: 0.004 })));
    const settings = env('5');
    expect((await audit(routes, settings)).status).toBe(200);
    sqlite.exec('UPDATE lct_openrouter_attempts SET created_at = created_at - 1000'); // one second later
    const next = await audit(routes, settings);
    expect(next.status).toBe(second);
    if (second === 429) expect(await next.json()).toMatchObject({ code: 'attempt_limit' });
  });

  it('never writes the cost of a call the user\'s own key paid for, even when that reply reports one', async () => {
    const ownOpenRouter = { backend: 'openrouter', key: 'sk-or-synthetic-personal-key-000000', model: 'synthetic/own-model' };
    fetchMock.mockImplementation(async () => openRouterReply(auditReply, { prompt_tokens: 800, completion_tokens: 200, cost: 0.42 }));
    const response = await audit([ownOpenRouter, site], env('5'));
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer sk-or-synthetic-personal-key-000000');
    expect(counted()).toBe(0);
  });

  it.each([
    ['site key first', [site, personal]],
    ['own key first', [personal, site]],
  ])('goes on with the user\'s own key when the shared budget is used up (%s)', async (_order, routes) => {
    fetchMock.mockImplementation(async () => anthropicReply());
    const response = await audit(routes, env('0.01')); // a cent cannot cover one site-key call
    expect(response.status).toBe(200);
    expect((await response.json()).backend).toBe('anthropic');
    expect(called()).toEqual(['api.anthropic.com']);
    expect(ledger()).toEqual([]);
  });

  // README: the two 503 refusals also leave an order that holds the visitor's own key to go on with that key.
  it.each([
    ['its setting is not valid', '$10', false],
    ['its table is missing', '5', true],
  ])('goes on with the user\'s own key when the shared budget cannot be applied (%s)', async (_case, usd, withoutTable) => {
    if (withoutTable) sqlite.exec('DROP TABLE lct_shared_budget_ledger');
    fetchMock.mockImplementation(async () => anthropicReply());
    const response = await audit([site, personal], env(usd));
    expect(response.status).toBe(200);
    expect((await response.json()).backend).toBe('anthropic');
    expect(called()).toEqual(['api.anthropic.com']); // the site key was never asked
  });

  // The README's list: these answers come before any provider work, so the call cannot have been billed.
  it.each([400, 401, 402, 403, 404, 429])('frees the reservation when the site key was refused with HTTP %i, before any work was done', async status => {
    fetchMock.mockImplementation(async () => new Response('{}', { status }));
    const response = await audit([site], env('5'));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'provider_refused', upstream_status: status });
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: 0 }]);
  });

  it('settles to the cost of a reply that was paid for and then rejected', async () => {
    fetchMock.mockImplementation(async () => openRouterReply('not the requested JSON', { prompt_tokens: 800, completion_tokens: 200, cost: 0.0042 }));
    const response = await audit([site], env('5'));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'invalid_completion' });
    expect(ledger()).toMatchObject([{ actual_usd: 0.0042 }]);
  });

  it.each([
    ...[500, 502, 503, 504].map(status => [`a server error (HTTP ${status})`, async () => new Response('{}', { status })]),
    ['a connection that fails', async () => { throw new TypeError('synthetic network failure'); }],
    ['a reply that reports no cost', async () => openRouterReply(auditReply)],
  ])('keeps the whole reservation after %s, because the site key may have been billed', async (_case, reply) => {
    fetchMock.mockImplementation(reply);
    await audit([site], env('5'));
    const rows = ledger();
    expect(rows).toHaveLength(1);
    expect(rows[0].actual_usd).toBeNull();
    expect(counted()).toBe(rows[0].reserved_usd);
    expect(rows[0].reserved_usd).toBeGreaterThan(0);
  });

  // A request with more than one call. One uncertain site-key call is enough to keep the reservation: a call
  // that had no route, or one made with the visitor's own key, does not make the request "refused before any work".
  const models = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).model);
  const fallback = { LCT_OPENROUTER_FALLBACK_MODELS: 'provider/synthetic-fallback' };

  it('keeps the whole reservation when the first site model had no route (404) and the next ended in a server error', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {}); // the model fallback is logged
    const replies = [404, 500];
    fetchMock.mockImplementation(async () => new Response('{}', { status: replies.shift() }));
    const response = await audit([site], env('5', fallback));
    expect(await response.json()).toMatchObject({ code: 'provider_refused', upstream_status: 500 });
    expect(models()).toEqual(['provider/synthetic-model', 'provider/synthetic-fallback']);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: null }]);
  });

  it('keeps the whole reservation when the user\'s own key was refused (401) and the site key then ended in a server error', async () => {
    fetchMock.mockImplementation(async url => new Response('{}', { status: String(url).includes('anthropic') ? 401 : 500 }));
    const response = await audit([personal, site], env('5'));
    expect(await response.json()).toMatchObject({ code: 'provider_refused', upstream_status: 500 });
    expect(called()).toEqual(['api.anthropic.com', 'openrouter.ai']);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: null }]);
  });

  // README: a request is settled once. A later model's reported cost replaces the estimate, whatever came before it.
  it('settles the request once, to the cost a fallback model reported after the first had no route (503)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {}); // the model fallback is logged
    const replies = [new Response('{}', { status: 503 }), openRouterReply(auditReply, { prompt_tokens: 800, completion_tokens: 200, cost: 0.002 })];
    fetchMock.mockImplementation(async () => replies.shift());
    const response = await audit([site], env('5', fallback));
    expect(response.status).toBe(200);
    expect(models()).toEqual(['provider/synthetic-model', 'provider/synthetic-fallback']);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: 0.002 }]); // one row for the request, at the reported cost
  });
});

describe('the amount a site-key map call reserves', () => {
  // More than five minutes from its first turn to its last, so it is sent with the long output cap.
  const longSource = { recordingId: 'synthetic-long', startedAt: Date.UTC(2026, 9, 9), complete: true,
    finalTokens: [{ text: 'A first synthetic turn.', speaker: 'S1', startMs: 0, endMs: 1000 },
      { text: 'A later synthetic turn.', speaker: 'S2', startMs: 400_000, endMs: 401_000 }] };
  // Malayalam: each letter is one character and three bytes, and the README counts four characters a token.
  // Twelve turns, so that counting bytes instead would reserve visibly more (about $0.0007).
  const malayalamSource = { ...source, finalTokens: Array.from({ length: 12 }, (_, turn) => (
    { text: 'ഇത് ഒരു കൃത്രിമ സംഭാഷണമാണ്.', speaker: turn % 2 ? 'S2' : 'S1', startMs: turn * 2000, endMs: turn * 2000 + 1000 })) };

  it.each([
    ['a short transcript, at the output cap', source, [site], 2048],
    ['a transcript over five minutes, at the long output cap', longSource, [site], 16384],
    ['a transcript in another script, by its characters', malayalamSource, [site], 2048],
    ['the site-key request, not the visitor\'s own that was refused before it', source, [personal, site], 2048],
  ])('reserves the estimate for the request it sends: %s', async (_case, recording, routes, cap) => {
    // Every site-key answer is a server error: the outcome is uncertain, so the reservation stays as it was made.
    fetchMock.mockImplementation(async url => new Response('{}', { status: String(url).includes('anthropic') ? 401 : 500 }));
    await ordered(routes, env('5', { LCT_OPENROUTER_LONG_MAX_OUTPUT_TOKENS: '16384' }), { source: recording });
    expect(called().at(-1)).toBe('openrouter.ai');
    const sent = fetchMock.mock.calls.at(-1)[1].body; // the JSON the Worker sent with the site key
    expect(JSON.parse(sent).max_tokens).toBe(cap);
    expect(ledger()).toEqual([{ kind: 'map', reserved_usd: estimateMapReserveUsd(sent.length, cap), actual_usd: null }]);
  });
});

describe('a site Gemini or Anthropic key and the shared budget', () => {
  const direct = {
    anthropic: { host: 'api.anthropic.com', reply: anthropicReply,
      settings: { LCT_ANTHROPIC_ENABLED: 'true', LCT_ANTHROPIC_PROJECT_BUDGET_CONFIRMED: 'true', LCT_ANTHROPIC_MODEL: 'claude-synthetic', ANTHROPIC_API_KEY: 'synthetic-anthropic-site-key' } },
    gemini: { host: 'generativelanguage.googleapis.com', reply: () => openRouterReply(auditReply, { prompt_tokens: 800, completion_tokens: 200, total_tokens: 1000 }),
      settings: { LCT_GEMINI_ENABLED: 'true', LCT_GEMINI_PROJECT_BUDGET_CONFIRMED: 'true', LCT_GEMINI_MODEL: 'gemini-synthetic', GEMINI_API_KEY: 'synthetic-gemini-site-key' } },
  };

  it.each(Object.keys(direct))('refuses a site %s call a one-cent budget cannot cover, before any attempt or provider call', async backend => {
    const response = await audit([{ backend }], env('0.01', direct[backend].settings));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: 'budget_limit' });
    expect(attempts()).toBe(0);
    expect(ledger()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Neither provider reports a cost, so the estimate is what the ledger counts (README, "Limits of the figure").
  it.each(Object.keys(direct))('reserves a site %s call under that provider and keeps the estimate when it answers', async backend => {
    fetchMock.mockImplementation(async () => direct[backend].reply());
    const response = await audit([{ backend }], env('5', direct[backend].settings));
    expect(response.status).toBe(200);
    expect((await response.json()).backend).toBe(backend);
    expect(called()).toEqual([direct[backend].host]);
    const sent = fetchMock.mock.calls[0][1].body;
    expect(providers()).toEqual([backend]);
    expect(ledger()).toEqual([{ kind: 'map', reserved_usd: estimateMapReserveUsd(sent.length, 2048), actual_usd: null }]);
    expect(counted()).toBeGreaterThan(0.0512); // more than 2,048 output tokens alone: the request's input is counted too
  });
});

describe('the streamed map route and the shared budget', () => {
  const encoder = new TextEncoder();
  const chunk = value => encoder.encode(`data: ${JSON.stringify(value)}\n\n`);
  const streamed = settings => audit([site], settings, { accept: 'text/event-stream' });

  it('settles a streamed site-key reply to the cost reported in its final chunk', async () => {
    fetchMock.mockImplementation(async () => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(chunk({ choices: [{ delta: { content: auditReply } }] }));
      controller.enqueue(chunk({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940, cost: 0.0031 } }));
      controller.close();
    } }), { headers: { 'content-type': 'text/event-stream' } }));
    const response = await streamed(env('5'));
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
    expect(await response.text()).toMatch(/event: complete/);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).stream).toBe(true); // the provider was asked to stream
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: 0.0031 }]);
  });

  it('answers a budget refusal with a plain 429, not an event stream, and counts nothing', async () => {
    const response = await streamed(env('0.01')); // a cent cannot cover one site-key call
    expect(response.status).toBe(429);
    expect(response.headers.get('content-type')).toMatch(/application\/json/);
    expect(await response.json()).toMatchObject({ code: 'budget_limit' });
    expect(attempts()).toBe(0);
    expect(ledger()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('shared USD budget on the live-transcription route', () => {
  it('refuses over the cap without using up a session of the lifetime limit', async () => {
    spend(0.01); // the whole one-cent budget is already spent
    const response = await session(env('0.01'));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: 'budget_limit' });
    expect(sessions()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives the reservation back when the session limit refuses the request', async () => {
    sqlite.prepare('INSERT INTO lct_soniox_sessions (id, created_at, max_session_seconds, lease_until) VALUES (?, ?, ?, ?)')
      .run('synthetic-recent', Date.now() - 1000, 300, Date.now() - 500);
    const response = await session(env('5'));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: 'session_limit' });
    expect(counted()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reserves a session at its maximum length and keeps that when the key is issued', async () => {
    fetchMock.mockImplementation(async () => sonioxKey());
    const response = await session(env('5'));
    expect(response.status).toBe(201);
    expect(ledger()).toEqual([{ kind: 'stt', reserved_usd: 0.01, actual_usd: null }]); // 300 s at $0.12 an hour
  });

  // 300 seconds is also what the estimate falls back to, so the case above passes when the setting is ignored.
  it('reserves a 900-second session at three cents, the length the Site allows', async () => {
    fetchMock.mockImplementation(async () => sonioxKey());
    const response = await session(env('5', { LCT_SONIOX_MAX_SESSION_SECONDS: '900' }));
    expect(response.status).toBe(201);
    expect((await response.json()).max_session_seconds).toBe(900);
    expect(ledger()).toEqual([{ kind: 'stt', reserved_usd: 0.03, actual_usd: null }]); // 900 s at $0.12 an hour
  });

  it('settles a session to zero when Soniox refuses to issue a key', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 402 }));
    const response = await session(env('5'));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'provider_refused' });
    expect(ledger()).toEqual([{ kind: 'stt', reserved_usd: 0.01, actual_usd: 0 }]); // no key, so nothing can be billed
  });

  // The visitor's own Soniox key is theirs to spend: the shared budget neither refuses it nor records it.
  it.each([
    ['is used up', '0.01', 0.01],
    ['has room', '5', 0],
  ])('serves a session made with the visitor\'s own Soniox key and leaves the ledger alone when the shared budget %s', async (_case, usd, alreadySpent) => {
    if (alreadySpent) spend(alreadySpent);
    const before = ledger();
    fetchMock.mockImplementation(async () => sonioxKey());
    const response = await session(env(usd), { 'x-lct-personal-soniox-key': 'synthetic-personal-soniox-key' });
    expect(response.status).toBe(201);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer synthetic-personal-soniox-key');
    expect(ledger()).toEqual(before);
  });
});

describe('a shared budget that cannot be applied refuses shared calls', () => {
  it.each([
    ['a window that is not a number of hours', { LCT_SHARED_BUDGET_WINDOW_HOURS: '720h' }, '10'],
    ['an amount with a currency sign', {}, '$10'],
  ])('refuses map and transcription calls when the setting is %s', async (_case, extra, usd) => {
    const settings = env(usd, extra);
    const map = await generate(settings);
    expect(map.status).toBe(503);
    expect(await map.json()).toMatchObject({ code: 'budget_invalid' });
    const stt = await session(settings);
    expect(stt.status).toBe(503);
    expect(await stt.json()).toMatchObject({ code: 'budget_invalid' });
    expect(attempts()).toBe(0);
    expect(sessions()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await get('/api/cloud/map/status', settings)).toMatchObject({ available: true, shared_budget_available: false });
    expect(await get('/api/cloud/openrouter/status', settings)).toMatchObject({ available: false, shared_budget_available: false });
    expect(await get('/api/cloud/soniox/status', settings)).toMatchObject({ enabled: false });
  });

  // A cap that was never asked for is not an invalid cap: a stray window value alone changes nothing.
  it('stays off, and refuses nothing, when no amount is set even if the window value is unreadable', async () => {
    fetchMock.mockImplementation(async () => completion());
    const settings = env(null, { LCT_SHARED_BUDGET_WINDOW_HOURS: '24h' });
    expect((await generate(settings)).status).toBe(200);
    expect(ledger()).toEqual([]);
    expect(await get('/api/cloud/soniox/status', settings)).toMatchObject({ enabled: true });
  });

  it('reports shared calls unavailable while the budget is on but its table does not exist', async () => {
    sqlite.exec('DROP TABLE lct_shared_budget_ledger');
    const settings = env('5');
    vi.spyOn(console, 'error').mockImplementation(() => {}); // the unreadable ledger is logged
    expect(await get('/api/cloud/map/status', settings)).toMatchObject({ available: true, shared_budget_available: false });
    expect(await get('/api/cloud/openrouter/status', settings)).toMatchObject({ available: false, shared_budget_available: false });
    expect(await get('/api/cloud/soniox/status', settings)).toMatchObject({ enabled: false });
    const stt = await session(settings);
    expect(stt.status).toBe(503);
    expect(await stt.json()).toMatchObject({ code: 'budget_unavailable' });
    expect(sessions()).toBe(0);
  });

  it('reports available with the budget figures when the budget is on and has room', async () => {
    spend(1.25);
    const settings = env('5');
    expect(await get('/api/cloud/map/status', settings)).toMatchObject({ available: true, shared_budget_available: true,
      budget: { limit_usd: 5, spent_usd: 1.25, remaining_usd: 3.75 } });
    expect(await get('/api/cloud/openrouter/status', settings)).toMatchObject({ available: true, shared_budget_available: true });
    expect(await get('/api/cloud/soniox/status', settings)).toMatchObject({ enabled: true, budget: { remaining_usd: 3.75 } });
    const off = await get('/api/cloud/map/status', env());
    expect(off).not.toHaveProperty('budget'); // budget off: nothing to show
    expect(off).toMatchObject({ available: true, shared_budget_available: true });
  });
});

describe('status and health agree with what a shared call would get', () => {
  // Four cents are left of $10. One site-key map call reserves at least $0.0512 (2,048 output tokens).
  it('keeps map capacity apart from the shared budget when the budget cannot cover one call', async () => {
    spend(9.96);
    const settings = env('10');
    expect(await get('/api/cloud/map/status', settings)).toMatchObject({ available: true, shared_budget_available: false,
      budget: { remaining_usd: 0.04 } });
    const status = await get('/api/cloud/openrouter/status', settings);
    expect(status).toMatchObject({ enabled: true, available: false, shared_budget_available: false });
    expect(status.message).toMatch(/shared budget/i);
    const refused = await generate(settings);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: 'budget_limit' });
  });

  it('reports map making at its limit in the health check, without asking the provider', async () => {
    spend(9.96);
    const health = await get('/api/cloud/health/openrouter', env('10'));
    expect(health).toMatchObject({ service: 'openrouter', enabled: true, available: false, capacity: 'exhausted' });
    expect(health.detail).toMatch(/shared budget/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Half a cent is left of $1. A 300-second session reserves a cent.
  it('reports live transcription at its limit when the budget cannot cover one session', async () => {
    spend(0.995);
    const settings = env('1');
    const status = await get('/api/cloud/soniox/status', settings);
    expect(status).toMatchObject({ enabled: false, budget: { remaining_usd: 0.005 } });
    expect(status.message).toMatch(/shared budget/i); // it names the reason, and does not say "available"
    const health = await get('/api/cloud/health/soniox', settings);
    expect(health).toMatchObject({ service: 'soniox', enabled: true, available: false, capacity: 'exhausted' });
    expect(health.detail).toMatch(/shared budget/i);
    const refused = await session(settings);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: 'budget_limit' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Two cents are left of $1. A 900-second session reserves three; the default 300 seconds would reserve one.
  it('tests a session of the length the Site allows, not the default five minutes', async () => {
    spend(0.98);
    const settings = env('1', { LCT_SONIOX_MAX_SESSION_SECONDS: '900' });
    expect(await get('/api/cloud/soniox/status', settings)).toMatchObject({ enabled: false, max_session_seconds: 900, budget: { remaining_usd: 0.02 } });
    expect(await get('/api/cloud/health/soniox', settings)).toMatchObject({ service: 'soniox', available: false, capacity: 'exhausted' });
    const refused = await session(settings);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: 'budget_limit' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says shared calls are paused, not "at the limit" or "unreachable", when the budget cannot be read', async () => {
    for (const service of ['openrouter', 'soniox']) {
      const health = await get(`/api/cloud/health/${service}`, env('$10'));
      // The page's indicator reads these four as well; without them it falls back to "Not reachable".
      expect(health).toMatchObject({ service, enabled: true, available: false, capacity: 'paused', reachable: false });
      expect(typeof health.checked_at).toBe('number');
      expect(health.detail).toMatch(/not valid/);
    }
    vi.spyOn(console, 'error').mockImplementation(() => {}); // the unreadable ledger is logged
    sqlite.exec('DROP TABLE lct_shared_budget_ledger');
    for (const service of ['openrouter', 'soniox']) {
      const missing = await get(`/api/cloud/health/${service}`, env('10'));
      expect(missing).toMatchObject({ service, enabled: true, available: false, capacity: 'paused' });
      expect(missing.detail).toMatch(/storage/);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('goes on to the provider check when the budget has room', async () => {
    spend(1.25);
    const health = await get('/api/cloud/health/openrouter', env('10'));
    expect(health).not.toHaveProperty('capacity');
    expect(fetchMock).toHaveBeenCalled();
  });

  // Five cents are left of $1: room for five 300-second sessions, and for no map call at all.
  // The Worker keeps a provider check for a minute per key, so this case asks with a key no other case uses.
  it('tests one session, not one map call, before the live-transcription provider check', async () => {
    spend(0.95);
    fetchMock.mockImplementation(async () => Response.json({ models: [{ id: 'synthetic-model' }] }));
    const health = await get('/api/cloud/health/soniox', env('1', { SONIOX_API_KEY: 'synthetic-health-check-key' }));
    expect(health).toMatchObject({ service: 'soniox', available: true, reachable: true });
    expect(health).not.toHaveProperty('capacity');
    expect(called()).toEqual(['api.soniox.com']);
  });

  it('counts only spending inside the rolling window, as the reservation does', async () => {
    const settings = env('1', { LCT_SHARED_BUDGET_WINDOW_HOURS: '1' });
    spend(1, Date.now() - 2 * 3_600_000); // the whole dollar, two hours ago: outside the window
    expect(await get('/api/cloud/map/status', settings)).toMatchObject({ shared_budget_available: true,
      budget: { limit_usd: 1, spent_usd: 0, remaining_usd: 1, window_hours: 1 } });
    expect(await get('/api/cloud/openrouter/status', settings)).toMatchObject({ available: true, shared_budget_available: true });
    expect(await get('/api/cloud/soniox/status', settings)).toMatchObject({ enabled: true, budget: { spent_usd: 0 } });
    fetchMock.mockImplementation(async () => completion({ prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0.01 }));
    expect((await generate(settings)).status).toBe(200); // and the call status invited is served
    spend(0.99, Date.now() - 1_800_000); // 99 cents half an hour ago: inside it, with the cent just spent
    expect(await get('/api/cloud/map/status', settings)).toMatchObject({ shared_budget_available: false,
      budget: { spent_usd: 1, remaining_usd: 0 } });
  });
});

describe('a storage failure around the shared ledger', () => {
  // Any failure of the reserving statement, not only the missing table: the call is refused with the budget
  // named as the reason, and the fault is logged (it was an unexplained "could not finish" before).
  it('refuses a map call and a session, counting nothing, when the reservation cannot be written', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    failing = /INSERT INTO lct_shared_budget_ledger/;
    const settings = env('5');
    const map = await generate(settings);
    expect(map.status).toBe(503);
    expect(await map.json()).toMatchObject({ code: 'budget_unavailable' });
    const stt = await session(settings);
    expect(stt.status).toBe(503);
    expect(await stt.json()).toMatchObject({ code: 'budget_unavailable' });
    expect(logged.mock.calls.filter(([line]) => String(line).startsWith('[shared-budget]'))).toHaveLength(2);
    expect(attempts()).toBe(0);
    expect(sessions()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives the reservation back when the attempt cannot be written after it', async () => {
    failing = /INSERT INTO lct_openrouter_attempts/;
    const response = await generate(env('5'));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'generation_failed' });
    expect(ledger()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives the reservation back when the session cannot be written after it', async () => {
    failing = /INSERT INTO lct_soniox_sessions/;
    const response = await session(env('5'));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'session_failed' });
    expect(ledger()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still gives the admission refusal, and logs once, when the reservation cannot be given back', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Another attempt started a moment ago, so admission refuses this one and its reservation is released.
    sqlite.prepare('INSERT INTO lct_openrouter_attempts (id, created_at, max_output_tokens, completed_at) VALUES (?, ?, ?, ?)')
      .run('synthetic-recent', Date.now() - 1000, 2048, Date.now() - 500);
    failing = /DELETE FROM lct_shared_budget_ledger/;
    const response = await generate(env('5'));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: 'attempt_limit' });
    expect(logged.mock.calls.filter(([text]) => String(text).startsWith('[shared-budget]'))).toHaveLength(1);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: null }]); // it stays counted: the cap errs toward spending less
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('a shared budget held by a call that is still in progress', () => {
  const held = async (settings) => {
    let release; const gate = new Promise(resolve => { release = resolve; });
    fetchMock.mockImplementation(async () => { await gate; return completion({ prompt_tokens: 900, completion_tokens: 300, total_tokens: 1200, cost: 0.0041 }); });
    const first = generate(settings);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    sqlite.exec('UPDATE lct_openrouter_attempts SET created_at = created_at - 11000'); // the 10 s interval has passed
    return { first, release };
  };

  it('says "busy, try again" and not "reached", and serves the same request once the call has settled', async () => {
    const settings = env('0.10'); // room for one reservation, not two
    const { first, release } = await held(settings);
    const refused = await generate(settings);
    expect(refused.status).toBe(429);
    const body = await refused.json();
    expect(body.code).toBe('budget_busy');
    expect(body.error).toMatch(/in progress/);
    expect(body.error).not.toMatch(/reached|personal/i);
    expect(attempts()).toBe(1); // the refused request counted nothing
    release();
    expect((await first).status).toBe(200);
    sqlite.exec('UPDATE lct_openrouter_attempts SET created_at = created_at - 11000');
    expect((await generate(settings)).status).toBe(200);
  });

  it('is reported as busy, not as a budget that is used up', async () => {
    const settings = env('0.07'); // the map in progress holds $0.0644, so not even a one-cent session fits
    const { first, release } = await held(settings);
    expect(await get('/api/cloud/map/status', settings)).toMatchObject({ shared_budget_available: true });
    const status = await get('/api/cloud/openrouter/status', settings);
    expect(status).toMatchObject({ available: false, shared_budget_available: true });
    const health = await get('/api/cloud/health/openrouter', settings);
    expect(health).toMatchObject({ available: false, capacity: 'busy' });
    expect(await get('/api/cloud/soniox/status', settings)).toMatchObject({ enabled: true }); // not switched off for a hold
    const stt = await session(settings);
    expect(stt.status).toBe(429);
    expect(await stt.json()).toMatchObject({ code: 'budget_busy' });
    expect(sessions()).toBe(0);
    release();
    await first;
  });

  it('counts a reservation that can no longer be running as spent', async () => {
    const settings = env('0.10');
    // Reserved six minutes ago and never settled: its outcome was uncertain, so it stays counted.
    sqlite.prepare("INSERT INTO lct_shared_budget_ledger (id, kind, provider, created_at, reserved_usd) VALUES ('synthetic-uncertain', 'map', 'synthetic', ?, 0.06)")
      .run(Date.now() - 360_000);
    const refused = await generate(settings);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: 'budget_limit' });
    expect(await get('/api/cloud/map/status', settings)).toMatchObject({ shared_budget_available: false });
  });
});

describe('the amount status and health test is a real request', () => {
  const start = (task, settings) => worker.fetch(new Request(SITE + '/api/cloud/map/generate', { method: 'POST',
    headers: { origin: SITE, 'content-type': 'application/json', 'x-lct-map-consent': 'generate-v1' },
    body: JSON.stringify({ source, routes: [{ backend: 'openrouter' }], ...(task === 'map' ? {} : { task }) }) }), settings);
  const refusedForBudget = async (task, settings) => (await (await start(task, settings)).json()).code === 'budget_limit';
  const reset = left => {
    sqlite.exec('DELETE FROM lct_shared_budget_ledger; DELETE FROM lct_openrouter_attempts');
    spend(Math.round((10 - left) * 10_000) / 10_000);
  };

  // Either task can start a map. Status must say yes exactly when at least one of them would be admitted.
  it('says a shared map call is available exactly when the smallest map-starting request would be admitted', async () => {
    const settings = env('10');
    const seen = new Set();
    for (let left = 0.040; left <= 0.0801; left += 0.002) {
      reset(left);
      const status = await get('/api/cloud/map/status', settings);
      const perProvider = await get('/api/cloud/openrouter/status', settings);
      reset(left);
      const mapRefused = await refusedForBudget('map', settings);
      reset(left);
      const skeletonRefused = await refusedForBudget('skeleton', settings);
      const possible = !(mapRefused && skeletonRefused);
      expect({ left: left.toFixed(3), status: status.shared_budget_available, perProvider: perProvider.available })
        .toEqual({ left: left.toFixed(3), status: possible, perProvider: possible });
      seen.add(possible);
    }
    expect([...seen].sort()).toEqual([false, true]); // the sweep crosses the boundary
    expect(fetchMock.mock.calls.every(([url]) => String(url).includes('openrouter.ai'))).toBe(true);
  });

  it('reports the health check at its limit in the same band', async () => {
    reset(0.052); // more than 2,048 output tokens alone would reserve, less than any real request
    const settings = env('10');
    expect(await refusedForBudget('map', settings)).toBe(true);
    reset(0.052);
    expect(await refusedForBudget('skeleton', settings)).toBe(true);
    reset(0.052);
    fetchMock.mockClear();
    expect(await get('/api/cloud/health/openrouter', settings)).toMatchObject({ available: false, capacity: 'exhausted' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('what a budget refusal tells the visitor', () => {
  it('points to a personal key only on a Site that accepts them', async () => {
    spend(0.01);
    const accepted = await (await generate(env('0.01'))).json();
    expect(accepted).toMatchObject({ code: 'budget_limit', personal_keys: true });
    expect(accepted.error).toMatch(/personal API key/);
    const closed = env('0.01', { LCT_PERSONAL_PROVIDERS_ENABLED: 'false' });
    const refused = await (await generate(closed)).json();
    expect(refused).toMatchObject({ code: 'budget_limit', personal_keys: false });
    expect(refused.error).not.toMatch(/personal/i);
    const stt = await (await session(closed)).json();
    expect(stt).toMatchObject({ code: 'budget_limit' });
    expect(stt.error).not.toMatch(/personal/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
