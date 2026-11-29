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
//   records nothing, and when the shared budget is used up the chain goes on with their key alone;
// - a reservation ends at the reported cost (also for a reply that was rejected after it was paid for), at zero
//   when no site-key call could have been billed, and stays whole when the outcome is uncertain;
// - the same holds for a live-transcription session: a budget refusal uses up no session of the lifetime limit;
// - a budget setting that cannot be read as an amount or a window refuses shared calls. It never switches the
//   cap off (2026-11-29: "720h" as the window disabled the cap silently);
// - status and health apply the reservation's own test, so they never invite a call that would be refused:
//   the ordered map status keeps capacity (`available`, true for every route) apart from the shared budget
//   (`shared_budget_available`, site-key routes only), so a visitor with their own key is not locked out
//   (2026-11-29: one flag covered both, and the per-backend status and health ignored the budget);
// - a budget refusal points to a personal key only on a Site that accepts them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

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
let sqlite, worker, fetchMock;

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:');
  for (const entry of journal.entries) sqlite.exec(readFileSync(new URL(`../../../drizzle/${entry.tag}.sql`, import.meta.url), 'utf8'));
  fetchMock = vi.fn(async () => { throw Error('No provider call is permitted in this case'); });
  vi.stubGlobal('fetch', fetchMock);
  worker = (await import('../../../sites/worker.js')).default;
}, 30_000); // The first Worker import transforms the whole Sites bundle.
afterEach(() => { sqlite?.close(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const env = (budgetUsd, extra = {}) => ({ ...extra, LCT_OPENROUTER_ENABLED: 'true', LCT_OPENROUTER_PROJECT_BUDGET_CONFIRMED: 'true',
  LCT_OPENROUTER_MODEL: 'provider/synthetic-model', LCT_OPENROUTER_PROVIDER: 'synthetic-provider',
  LCT_OPENROUTER_DATA_COLLECTION: 'deny', LCT_OPENROUTER_AUDIENCE: 'public', LCT_OPENROUTER_MAX_REQUESTS: '20',
  LCT_OPENROUTER_MAX_OUTPUT_TOKENS: '2048', OPENROUTER_API_KEY: 'synthetic-key', LCT_PERSONAL_PROVIDERS_ENABLED: 'true',
  LCT_SONIOX_ENABLED: 'true', LCT_SONIOX_PROJECT_BUDGET_CONFIRMED: 'true', LCT_SONIOX_MAX_SESSIONS: '4',
  LCT_SONIOX_MAX_SESSION_SECONDS: '300', LCT_SONIOX_AUDIENCE: 'public', SONIOX_API_KEY: 'synthetic-main-key',
  ...(budgetUsd ? { LCT_SHARED_BUDGET_USD: budgetUsd } : {}),
  DB: { prepare(sql) { let values = []; return { bind(...args) { values = args; return this; },
    async first() { return sqlite.prepare(sql).get(...values) || null; },
    async run() { sqlite.prepare(sql).run(...values); return { success: true }; } }; } } });
const generate = settings => worker.fetch(new Request(SITE + '/api/cloud/openrouter/generate', { method: 'POST',
  headers: { origin: SITE, 'content-type': 'application/json', 'x-lct-openrouter-consent': 'generate-v1' },
  body: JSON.stringify({ source }) }), settings);
const session = settings => worker.fetch(new Request(SITE + '/api/cloud/soniox/session', { method: 'POST',
  headers: { origin: SITE, 'x-lct-soniox-consent': 'transcribe-v1' } }), settings);
const get = (path, settings) => worker.fetch(new Request(SITE + path, { headers: { origin: SITE } }), settings).then(r => r.json());
const sessions = () => sqlite.prepare('SELECT COUNT(*) AS n FROM lct_soniox_sessions').get().n;
const spend = usd => sqlite.prepare("INSERT INTO lct_shared_budget_ledger (id, kind, provider, created_at, reserved_usd, actual_usd) VALUES (?, 'map', 'synthetic', ?, ?, ?)")
  .run(`synthetic-spent-${usd}`, Date.now() - 5000, usd, usd);
const attempts = () => sqlite.prepare('SELECT COUNT(*) AS n FROM lct_openrouter_attempts').get().n;
const ledger = () => sqlite.prepare('SELECT kind, reserved_usd, actual_usd FROM lct_shared_budget_ledger ORDER BY created_at').all().map(row => ({ ...row }));
const counted = () => sqlite.prepare('SELECT COALESCE(SUM(COALESCE(actual_usd, reserved_usd)), 0) AS usd FROM lct_shared_budget_ledger').get().usd;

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
  const auditReply = JSON.stringify({ format: 'audit-v1', independent_points: [], contradictions: [], entity_splits: [] });
  const personal = { backend: 'anthropic', key: 'sk-ant-synthetic-personal-key-000000', model: 'claude-synthetic' };
  const site = { backend: 'openrouter' };
  const audit = (routes, settings) => worker.fetch(new Request(SITE + '/api/cloud/map/generate', { method: 'POST',
    headers: { origin: SITE, 'content-type': 'application/json', 'x-lct-map-consent': 'generate-v1' },
    body: JSON.stringify({ source, task: 'audit', nodes: [], routes }) }), settings);
  const anthropicReply = () => Response.json({ type: 'message', role: 'assistant', stop_reason: 'end_turn',
    content: [{ type: 'text', text: auditReply }], usage: { input_tokens: 1200, output_tokens: 300 } });
  const openRouterReply = (content, usage) => Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], ...(usage ? { usage } : {}) });
  const called = () => fetchMock.mock.calls.map(([url]) => new URL(url).hostname);

  it('records nothing when the user\'s own key answers a chain that also lists the site key', async () => {
    fetchMock.mockImplementation(async url => (String(url).includes('anthropic') ? anthropicReply() : openRouterReply(auditReply, { cost: 0.5 })));
    const response = await audit([personal, site], env('5'));
    expect(response.status).toBe(200);
    expect(called()).toEqual(['api.anthropic.com']);
    expect(counted()).toBe(0);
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

  it('frees the reservation when the site key was refused before any work was done', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 402 }));
    const response = await audit([site], env('5'));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'provider_refused' });
    expect(ledger()).toMatchObject([{ actual_usd: 0 }]);
  });

  it('settles to the cost of a reply that was paid for and then rejected', async () => {
    fetchMock.mockImplementation(async () => openRouterReply('not the requested JSON', { prompt_tokens: 800, completion_tokens: 200, cost: 0.0042 }));
    const response = await audit([site], env('5'));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'invalid_completion' });
    expect(ledger()).toMatchObject([{ actual_usd: 0.0042 }]);
  });

  it.each([
    ['a server error', async () => new Response('{}', { status: 500 })],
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
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ api_key: 'snx_temp_synthetic', expires_at: new Date(Date.now() + 60_000).toISOString() }), { status: 201 }));
    const response = await session(env('5'));
    expect(response.status).toBe(201);
    expect(ledger()).toEqual([{ kind: 'stt', reserved_usd: 0.01, actual_usd: null }]); // 300 s at $0.12 an hour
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
    expect(await get('/api/cloud/soniox/status', settings)).toMatchObject({ enabled: false, budget: { remaining_usd: 0.005 } });
    const health = await get('/api/cloud/health/soniox', settings);
    expect(health).toMatchObject({ service: 'soniox', enabled: true, available: false, capacity: 'exhausted' });
    expect(health.detail).toMatch(/shared budget/i);
    const refused = await session(settings);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: 'budget_limit' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says shared calls are paused, not "at the limit", when the budget setting cannot be read', async () => {
    for (const service of ['openrouter', 'soniox']) {
      const health = await get(`/api/cloud/health/${service}`, env('$10'));
      expect(health).toMatchObject({ service, enabled: true, available: false });
      expect(health).not.toHaveProperty('capacity');
      expect(health.detail).toMatch(/not valid/);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('goes on to the provider check when the budget has room', async () => {
    spend(1.25);
    const health = await get('/api/cloud/health/openrouter', env('10'));
    expect(health).not.toHaveProperty('capacity');
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe('what a budget refusal tells the visitor', () => {
  it('points to a personal key only on a Site that accepts them', async () => {
    spend(0.01);
    const accepted = await (await generate(env('0.01'))).json();
    expect(accepted).toMatchObject({ code: 'budget_limit', personal_keys: true });
    expect(accepted.error).toMatch(/personal API key/);
    const closed = { ...env('0.01'), LCT_PERSONAL_PROVIDERS_ENABLED: 'false' };
    const refused = await (await generate(closed)).json();
    expect(refused).toMatchObject({ code: 'budget_limit', personal_keys: false });
    expect(refused.error).not.toMatch(/personal/i);
    const stt = await (await session(closed)).json();
    expect(stt).toMatchObject({ code: 'budget_limit' });
    expect(stt.error).not.toMatch(/personal/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
