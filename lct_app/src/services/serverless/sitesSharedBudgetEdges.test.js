// @vitest-environment node
// Test intent (shared USD budget, the cases beside the main ones in sitesSharedBudgetWorker.test.js; the real
// Worker on fully migrated in-memory SQLite, synthetic source and keys, no provider is ever contacted).
// A second reviewer mutated the source after the main cases were written; each case here is one a mutant
// survived (2026-11-29), or one of two small defects that review found:
// - a visitor's own key is served when the shared budget cannot be applied (setting not valid, table missing);
// - which answers free a reservation, for a site Gemini or Anthropic key too, and in orders that mix keys:
//   every site-key call refused before any work settles to zero; one uncertain site-key call keeps it whole,
//   whatever comes after; a call made with the visitor's own key is never counted as a site-key call;
// - the rolling window is the same for the reservation, the status test, the figures and health;
// - a session Soniox answers without a key is settled to zero, whatever the status;
// - with the visitor's own key first, the site key is never asked without a reservation: not when the budget
//   cannot be applied, not while it is only busy, and not when its storage fails at that moment (that fault
//   was reported as "provider could not be reached"); with the site key first the order goes on with theirs;
// - the status and health routes of a site Gemini or Anthropic key apply the budget;
// - the streamed route settles a refused or failed request as the plain route does;
// - a budget refusal stays a 429 with its reason when the read that only chooses its wording fails;
// - on an OpenRouter account that routes through the owner's own provider key, the reply's `cost` is only
//   OpenRouter's fee: the provider's charge it reports beside it is counted too.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { estimateMapReserveUsd, readSharedBudget, reserveSharedBudget, sharedBudgetPolicy, sharedBudgetStatus } from '../../../sites/sharedBudget.js';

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
const spend = (usd, at = Date.now() - 5000) => sqlite.prepare("INSERT INTO lct_shared_budget_ledger (id, kind, provider, created_at, reserved_usd, actual_usd) VALUES (?, 'map', 'synthetic', ?, ?, ?)")
  .run(`synthetic-spent-${usd}`, at, usd, usd);
const attempts = () => sqlite.prepare('SELECT COUNT(*) AS n FROM lct_openrouter_attempts').get().n;
const ledger = () => sqlite.prepare('SELECT kind, reserved_usd, actual_usd FROM lct_shared_budget_ledger ORDER BY created_at').all().map(row => ({ ...row }));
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


const models = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).model);
const fallback = { LCT_OPENROUTER_FALLBACK_MODELS: 'provider/synthetic-fallback' };
const direct = {
  anthropic: { host: 'api.anthropic.com',
    settings: { LCT_ANTHROPIC_ENABLED: 'true', LCT_ANTHROPIC_PROJECT_BUDGET_CONFIRMED: 'true', LCT_ANTHROPIC_MODEL: 'claude-synthetic', ANTHROPIC_API_KEY: 'synthetic-anthropic-site-key' } },
  gemini: { host: 'generativelanguage.googleapis.com',
    settings: { LCT_GEMINI_ENABLED: 'true', LCT_GEMINI_PROJECT_BUDGET_CONFIRMED: 'true', LCT_GEMINI_MODEL: 'gemini-synthetic', GEMINI_API_KEY: 'synthetic-gemini-site-key' } },
};
// [case name, the amount setting, whether the ledger table is dropped]
const cannotApply = [['its setting is not valid', '$10', false], ['its table is missing', '5', true]];
const quiet = () => { vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); };
// One site-key map call in progress, holding its reservation. `ownKey` answers for the visitor's own key meanwhile.
const held = async (settings, ownKey) => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  let siteCalls = 0;
  fetchMock.mockImplementation(async url => {
    if (String(url).includes('anthropic')) return ownKey();
    siteCalls += 1;
    if (siteCalls === 1) await gate;
    return completion({ prompt_tokens: 900, completion_tokens: 300, total_tokens: 1200, cost: 0.0041 });
  });
  const first = generate(settings);
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  sqlite.exec('UPDATE lct_openrouter_attempts SET created_at = created_at - 11000'); // the 10 s interval has passed
  return { first, release };
};

describe('a visitor\'s own key when the shared budget cannot be applied', () => {
  it.each(cannotApply)('serves a session made with their own Soniox key (%s)', async (_case, usd, drop) => {
    quiet(); if (drop) sqlite.exec('DROP TABLE lct_shared_budget_ledger');
    fetchMock.mockImplementation(async () => sonioxKey());
    const response = await session(env(usd), { 'x-lct-personal-soniox-key': 'synthetic-personal-soniox-key' });
    expect(response.status).toBe(201);
  });

  it.each(cannotApply)('serves an order made only of their own map key (%s)', async (_case, usd, drop) => {
    quiet(); if (drop) sqlite.exec('DROP TABLE lct_shared_budget_ledger');
    fetchMock.mockImplementation(async () => anthropicReply());
    const response = await audit([personal], env(usd));
    expect(response.status).toBe(200);
    expect(called()).toEqual(['api.anthropic.com']);
  });
});

describe('which answers free a reservation, beyond one call with the site OpenRouter key', () => {
  it.each([['anthropic', 401], ['gemini', 429], ['anthropic', 400], ['gemini', 403]])('frees it when the site %s key was refused with HTTP %i', async (backend, status) => {
    quiet();
    fetchMock.mockImplementation(async () => new Response('{}', { status }));
    const response = await audit([{ backend }], env('5', direct[backend].settings));
    expect(response.status).toBe(502);
    expect(called()).toEqual([direct[backend].host]);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: 0 }]);
  });

  it.each([['anthropic', 500], ['gemini', 503]])('keeps it when the site %s key ended in HTTP %i', async (backend, status) => {
    quiet();
    fetchMock.mockImplementation(async () => new Response('{}', { status }));
    await audit([{ backend }], env('5', direct[backend].settings));
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: null }]);
  });

  // One uncertain site-key call is enough, whichever comes first.
  it('keeps it when the first site model answered 503 and the fallback was then refused with 404', async () => {
    quiet();
    const replies = [503, 404];
    fetchMock.mockImplementation(async () => new Response('{}', { status: replies.shift() }));
    const response = await audit([site], env('5', fallback));
    expect(await response.json()).toMatchObject({ upstream_status: 404 });
    expect(models()).toEqual(['provider/synthetic-model', 'provider/synthetic-fallback']);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: null }]);
  });

  it('frees it when their own key was refused (401) and the site key was then refused before any work (402)', async () => {
    quiet();
    fetchMock.mockImplementation(async url => new Response('{}', { status: String(url).includes('anthropic') ? 401 : 402 }));
    const response = await audit([personal, site], env('5'));
    expect(await response.json()).toMatchObject({ code: 'provider_refused', upstream_status: 402 });
    expect(called()).toEqual(['api.anthropic.com', 'openrouter.ai']);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: 0 }]);
  });

  it('frees it when the site key was rate-limited (429) and their own key then answered', async () => {
    quiet();
    fetchMock.mockImplementation(async url => (String(url).includes('anthropic') ? anthropicReply() : new Response('{}', { status: 429 })));
    const response = await audit([site, personal], env('5'));
    expect(response.status).toBe(200);
    expect((await response.json()).backend).toBe('anthropic');
    expect(called()).toEqual(['openrouter.ai', 'api.anthropic.com']);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: 0 }]);
  });
});

describe('the rolling window is one window everywhere', () => {
  const windowed = extra => env('1', { LCT_SHARED_BUDGET_WINDOW_HOURS: '1', ...extra });

  it('health leaves out spending older than the window', async () => {
    quiet();
    spend(1, Date.now() - 2 * 3_600_000); // the whole dollar, two hours ago
    fetchMock.mockImplementation(async () => Response.json({ models: [{ id: 'synthetic-model' }] }));
    const map = await get('/api/cloud/health/openrouter', windowed({ OPENROUTER_API_KEY: 'synthetic-window-key' }));
    expect(map).not.toHaveProperty('capacity');
    const stt = await get('/api/cloud/health/soniox', windowed({ SONIOX_API_KEY: 'synthetic-window-stt-key' }));
    expect(stt).not.toHaveProperty('capacity');
    expect(stt).toMatchObject({ available: true });
  });

  it('the reservation counts spending 45 minutes old in a one-hour window', async () => {
    spend(0.99, Date.now() - 45 * 60_000);
    const settings = windowed();
    expect(await get('/api/cloud/map/status', settings)).toMatchObject({ shared_budget_available: false, budget: { spent_usd: 0.99 } });
    const refused = await generate(settings);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: 'budget_limit' });
    expect(attempts()).toBe(0);
  });

  it('the reservation, the status test and the figures all count spending 59 minutes old', async () => {
    const settings = windowed(), hour = 3_600_000;
    expect(await reserveSharedBudget(settings, { id: 'a', kind: 'stt', provider: 'soniox', reservedUsd: 0.9, now: 10 * hour })).toMatchObject({ admitted: true });
    const late = 10 * hour + 59 * 60_000;
    expect((await reserveSharedBudget(settings, { id: 'b', kind: 'stt', provider: 'soniox', reservedUsd: 0.9, now: late })).admitted).toBe(false);
    expect(await sharedBudgetStatus(settings, 0.9, late)).toMatchObject({ usable: false, state: 'reached' });
    expect(await readSharedBudget(settings, late)).toMatchObject({ spent_usd: 0.9 });
  });
});

describe('smaller rules of the ledger', () => {
  it.each([500, 503, 429])('settles a session to zero when Soniox answers HTTP %i without a key', async status => {
    fetchMock.mockImplementation(async () => new Response('{}', { status }));
    const response = await session(env('5'));
    expect(response.status).toBe(502);
    expect(ledger()).toEqual([{ kind: 'stt', reserved_usd: 0.01, actual_usd: 0 }]);
  });

  it.each(['0.0099', '10000.0001'])('calls the nearest amount outside the documented range invalid: %s', usd => {
    expect(sharedBudgetPolicy({ LCT_SHARED_BUDGET_USD: usd, DB: { prepare() {} } })).toMatchObject({ enabled: false, valid: false });
  });

  it('reserves at least a cent for a small request at a small output cap', () => {
    expect(estimateMapReserveUsd(400, 256)).toBe(0.01); // 100 input tokens and 256 output tokens come to $0.0069
  });

  it('points a refused transcription session to a personal key on a Site that accepts them', async () => {
    spend(0.01);
    const body = await (await session(env('0.01'))).json();
    expect(body).toMatchObject({ code: 'budget_limit' });
    expect(body.error).toMatch(/personal API key/);
  });

  it('says in the health check that the budget is used up, not "busy", when both are true', async () => {
    spend(9.96);
    sqlite.prepare('INSERT INTO lct_openrouter_attempts (id, created_at, max_output_tokens, completed_at) VALUES (?, ?, ?, ?)')
      .run('synthetic-recent', Date.now() - 1000, 2048, Date.now() - 500);
    expect(await get('/api/cloud/health/openrouter', env('10'))).toMatchObject({ available: false, capacity: 'exhausted' });
  });
});

describe('an order that also holds their own key, when the site key cannot be budgeted', () => {
  const ownKeyRefused = async url => (String(url).includes('anthropic')
    ? new Response('{}', { status: 401 }) : openRouterReply(auditReply, { cost: 0.004 }));

  it.each(cannotApply)('own key first and refused: the site key is not asked when the budget cannot be applied (%s)', async (_case, usd, drop) => {
    quiet(); if (drop) sqlite.exec('DROP TABLE lct_shared_budget_ledger');
    fetchMock.mockImplementation(ownKeyRefused);
    const response = await audit([personal, site], env(usd));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'provider_refused', upstream_status: 401 });
    expect(called()).toEqual(['api.anthropic.com']);
  });

  it('own key first and refused: the site key is not asked while the budget is only busy', async () => {
    quiet();
    const settings = env('0.10');
    const { first, release } = await held(settings, () => new Response('{}', { status: 401 }));
    const response = await audit([personal, site], settings);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'provider_refused', upstream_status: 401 });
    expect(called()).toEqual(['openrouter.ai', 'api.anthropic.com']); // the call in progress, then their own key only
    release(); await first;
  });

  it('site key first: the order goes on with their own key while the budget is only busy', async () => {
    quiet();
    const settings = env('0.10');
    const { first, release } = await held(settings, () => anthropicReply());
    const response = await audit([site, personal], settings);
    expect(response.status).toBe(200);
    expect((await response.json()).backend).toBe('anthropic');
    expect(called()).toEqual(['openrouter.ai', 'api.anthropic.com']);
    release(); await first;
  });

  // 2026-11-29: this fault left the reservation step as an unexpected error, which the visitor read as
  // "The AI provider could not be reached". Their key was reached, and it refused them.
  it('own key first and refused: a storage fault at the reservation closes the site key, is logged, and is not called a provider fault', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    failing = /INSERT INTO lct_shared_budget_ledger/;
    fetchMock.mockImplementation(ownKeyRefused);
    const response = await audit([personal, site], env('5'));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'provider_refused', upstream_status: 401 });
    expect(called()).toEqual(['api.anthropic.com']);
    expect(ledger()).toEqual([]);
    expect(logged.mock.calls.some(([line]) => String(line).startsWith('[shared-budget]'))).toBe(true);
  });

  it('site key first: the same storage fault refuses the request before anything is counted', async () => {
    quiet();
    failing = /INSERT INTO lct_shared_budget_ledger/;
    const response = await audit([site], env('5'));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'budget_unavailable' });
    expect(attempts()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the status and health routes of a site Gemini or Anthropic key', () => {
  it.each(Object.keys(direct))('the %s status route says unavailable when the budget cannot cover one call', async backend => {
    spend(9.96);
    const status = await get(`/api/cloud/${backend}/status`, env('10', direct[backend].settings));
    expect(status).toMatchObject({ enabled: true, available: false, shared_budget_available: false });
    expect(status.message).toMatch(/shared budget/i);
  });

  it.each(Object.keys(direct))('the %s health route says exhausted when the budget cannot cover one call', async backend => {
    spend(9.96);
    const health = await get(`/api/cloud/health/${backend}`, env('10', direct[backend].settings));
    expect(health).toMatchObject({ service: backend, enabled: true, available: false, capacity: 'exhausted' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the streamed route settles a request that did not complete', () => {
  it.each([[402, 0], [500, null]])('a streamed site-key call answered with HTTP %i ends at %s', async (status, actual) => {
    quiet();
    fetchMock.mockImplementation(async () => new Response('{}', { status }));
    const response = await audit([site], env('5'), { accept: 'text/event-stream' });
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
    expect(await response.text()).toMatch(/event: error/);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: actual }]);
  });
});

describe('a budget refusal whose wording cannot be chosen', () => {
  // After a refusal the ledger is read once more, only to say "busy" or "reached". If that read fails the
  // refusal still stands (2026-11-29: the visitor got 503 "generation could not finish" instead).
  it('stays a 429 that names the budget, and is logged', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    spend(0.01);
    failing = /AS held/;
    const response = await generate(env('0.01'));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: 'budget_limit' });
    expect(attempts()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logged.mock.calls.some(([line]) => String(line).startsWith('[shared-budget]'))).toBe(true);
  });
});

describe('an OpenRouter account that routes through the owner\'s own provider key', () => {
  // There the reply's `cost` is OpenRouter's fee alone; the provider's charge is reported beside it.
  const usage = { prompt_tokens: 900, completion_tokens: 300, total_tokens: 1200, cost: 0.0011, is_byok: true,
    cost_details: { upstream_inference_cost: 0.0219 } };

  it('counts the fee and the provider\'s charge for a plain reply', async () => {
    fetchMock.mockImplementation(async () => openRouterReply(auditReply, usage));
    const response = await audit([site], env('5'));
    expect(response.status).toBe(200);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: 0.023 }]);
    expect((await response.json()).usage.cost_usd).toBeCloseTo(0.023, 6);
  });

  it('counts both for a streamed reply', async () => {
    const encoder = new TextEncoder();
    const chunk = value => encoder.encode(`data: ${JSON.stringify(value)}\n\n`);
    fetchMock.mockImplementation(async () => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(chunk({ choices: [{ delta: { content: auditReply } }] }));
      controller.enqueue(chunk({ choices: [{ delta: {}, finish_reason: 'stop' }], usage }));
      controller.close();
    } }), { headers: { 'content-type': 'text/event-stream' } }));
    const response = await audit([site], env('5'), { accept: 'text/event-stream' });
    expect(await response.text()).toMatch(/event: complete/);
    expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: 0.023 }]);
  });

  it('adds nothing when no provider charge is reported, or when it is not a positive number', async () => {
    for (const details of [undefined, { upstream_inference_cost: null }, { upstream_inference_cost: 0 }, { upstream_inference_cost: -1 }, { upstream_inference_cost: 'x' }]) {
      sqlite.exec('DELETE FROM lct_shared_budget_ledger; DELETE FROM lct_openrouter_attempts');
      fetchMock.mockImplementation(async () => openRouterReply(auditReply, { cost: 0.0041, ...(details ? { cost_details: details } : {}) }));
      expect((await audit([site], env('5'))).status).toBe(200);
      expect(ledger()).toMatchObject([{ kind: 'map', actual_usd: 0.0041 }]);
    }
  });
});
