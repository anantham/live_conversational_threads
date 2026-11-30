// @vitest-environment node
// Test intent (synthetic data only; the AI provider is a stand-in, nothing leaves the machine):
// - Against the Site's real admission code and a real SQLite ledger, live fact checks on a personal key do not
//   refuse each other: every claim is verified, each with exactly one provider call.
// - A refusal at admission (429) is waited out; it sends nothing, so the claim is not used up. A check that never
//   gets in is given back, reported truthfully, and not asked again until the transcript or the checks change.
// - A final shared-budget refusal is not waited on, and a provider failure is not retried (it may have been paid for).
// - Turning checks off ends a wait at once and gives its claims back.
// - The browser says "busy" when the Site has no attempt limit, and never tells anyone to expect an "owner review".
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleOpenRouter } from '../../../sites/openRouter.js';
import { PERSONAL_PACING } from '../../../sites/openRouterPolicy.js';
import { STALE_ATTEMPT_MS } from './generationDeadlines.js';
import { verifyFactualClaim } from './openRouterClient.js';
import { countVerifiedClaims, decideLiveChecks, nextLiveChecksFailure, runParallelLiveChecks } from './liveChecksRunner.js';

const routes = [{ backend: 'openrouter', key: `sk-or-v1-${'0'.repeat(64)}`, model: 'fixture/model' }];
const source = { recordingId: 'r1', startedAt: 1, complete: false, finalTokens: [{ text: 'Hello', speaker: '1' }] };
const claims = n => ({ conversation_id: 'r1', full_transcript: 'synthetic transcript', graph_data: [], utterances: [],
  epistemic: { cruxes: [], normative_assumptions: [], factual_claims: Array.from({ length: n }, (_, i) => ({ id: `f${i}`, statement: `Synthetic claim ${i}.` })) } });
const supported = { factCheck: { status: 'supported', note: 'ok', sources: [] }, backend: 'openrouter', model: 'fixture/model' };
const refusal = (fields = {}) => Object.assign(new Error('refused at admission'), { status: 429, code: 'attempt_limit', ...fields });
const run = (n, options) => runParallelLiveChecks({ source, bundle: claims(n), routes, checkFacts: true, checkedClaims: new Set(), intervalMs: 0,
  admissionRetryMs: 1, admissionBudgetMs: 3, ...options });

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

function site(settings = {}, { providerMs = 50 } = {}) {
  const database = new DatabaseSync(':memory:');
  const drizzle = new URL('../../../drizzle/', import.meta.url);
  for (const entry of JSON.parse(readFileSync(new URL('meta/_journal.json', drizzle), 'utf8')).entries) {
    database.exec(readFileSync(new URL(`${entry.tag}.sql`, drizzle), 'utf8'));
  }
  const prepare = sql => { let params = []; return { bind(...v) { params = v; return this; }, async first() { return database.prepare(sql).get(...params) ?? null; },
    async all() { return { results: database.prepare(sql).all(...params) }; }, async run() { return database.prepare(sql).run(...params); } }; };
  const env = { LCT_PERSONAL_PROVIDERS_ENABLED: 'true', LCT_OPENROUTER_AUDIENCE: 'public', LCT_GENERATION_ATTEMPT_LIMIT_ENABLED: 'false',
    LCT_OPENROUTER_MAX_OUTPUT_TOKENS: '8192', LCT_OPENROUTER_LONG_MAX_OUTPUT_TOKENS: '12000', DB: { prepare }, ...settings };
  const seen = { statuses: [], providerCalls: 0, database };
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (String(url).startsWith('/api/')) {
      const reply = await handleOpenRouter(new Request(`http://site.test${url}`, { method: 'POST', headers: { ...init.headers, origin: 'http://site.test' }, body: init.body }), env);
      seen.statuses.push(reply.status);
      return reply;
    }
    seen.providerCalls += 1;
    await new Promise(resolve => setTimeout(resolve, providerMs));
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant',
      content: JSON.stringify({ format: 'fact-check-v1', status: 'supported', note: 'n', sources: [] }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  return seen;
}

describe('against the real Site admission', () => {
  it('verifies every claim with one provider call each', async () => {
    const seen = site();
    const res = await run(3, { intervalMs: undefined, admissionRetryMs: undefined, admissionBudgetMs: undefined });
    expect(res.factError).toBe('');
    expect(countVerifiedClaims(res.bundle)).toBe(3);
    expect(seen.providerCalls).toBe(3);
  }, 20_000);

  it('waits out a refusal caused by another call on the Site', async () => {
    const seen = site();
    seen.database.prepare('INSERT INTO lct_openrouter_attempts (id, created_at, max_output_tokens, completed_at) VALUES (?, ?, ?, ?)').run('map-update', Date.now() + 1000, 8192, Date.now());
    const res = await run(1, { admissionRetryMs: 200, admissionBudgetMs: 10_000 });
    expect(seen.statuses[0]).toBe(429);
    expect(countVerifiedClaims(res.bundle)).toBe(1);
    expect(seen.providerCalls).toBe(1);
    expect(res.factError).toBe('');
  }, 20_000);

  it.each([
    ['no attempt limit', {}, /^The Site is busy with other AI calls/],
    ['an attempt limit', { LCT_GENERATION_ATTEMPT_LIMIT_ENABLED: 'true', LCT_OPENROUTER_MAX_REQUESTS: '1' }, /shared generation limit is reached or another attempt is starting/],
  ])('says what the refusal was, and that nothing was sent (%s)', async (_label, settings, message) => {
    const seen = site(settings);
    seen.database.prepare('INSERT INTO lct_openrouter_attempts (id, created_at, max_output_tokens, completed_at) VALUES (?, ?, ?, ?)').run('earlier', Date.now() + 60_000, 8192, Date.now());
    const error = await verifyFactualClaim('Synthetic claim.', undefined, routes).catch(e => e);
    expect(error).toMatchObject({ status: 429, code: 'attempt_limit' });
    expect(error.message).toMatch(message);
    expect(error.message).toMatch(/Nothing was sent to an AI provider/);
    expect(error.message).not.toMatch(/owner review/);
    expect(seen.providerCalls).toBe(0);
  });
});

describe('a check that is not admitted', () => {
  it('starts calls at least the interval apart', async () => {
    const starts = [];
    await run(3, { intervalMs: 60, verifyClaim: async () => { starts.push(Date.now()); return supported; } });
    expect(starts).toHaveLength(3);
    for (const i of [1, 2]) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(55);
  });

  it.each([['a personal key', routes, PERSONAL_PACING.admissionIntervalMs], ['the Site key', [{ backend: 'openrouter' }], 10_000]])(
    'by default keeps further apart than the Site asks for (%s)', async (_label, via, siteInterval) => {
      vi.useFakeTimers();
      const starts = [];
      const pending = run(3, { routes: via, intervalMs: undefined, verifyClaim: async () => { starts.push(Date.now()); return supported; } });
      await vi.advanceTimersByTimeAsync(60_000);
      await pending;
      expect(starts).toHaveLength(3);
      for (const i of [1, 2]) expect(starts[i] - starts[i - 1]).toBeGreaterThan(siteInterval);
    });

  it('spaces a fact check from the analysis before it', async () => {
    const starts = [];
    await run(0, { intervalMs: 60, checkFallacies: true, runEpistemic: async () => { starts.push(Date.now()); return { bundle: claims(1) }; },
      verifyClaim: async () => { starts.push(Date.now()); return supported; } });
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(55);
  });

  it('keeps every claim: a refused one is asked again and verified once', async () => {
    const refusedOnce = new Set();
    const verifyClaim = vi.fn(async text => { if (!refusedOnce.has(text)) { refusedOnce.add(text); throw refusal(); } return supported; });
    const res = await run(4, { verifyClaim });
    expect(countVerifiedClaims(res.bundle)).toBe(4);
    expect(verifyClaim).toHaveBeenCalledTimes(8);
    expect(res.factError).toBe('');
  });

  it('gives unchecked claims back and says so when it never gets in, keeping the ones it verified', async () => {
    const checkedClaims = new Set();
    const verifyClaim = vi.fn(async text => { if (text === 'Synthetic claim 0.') return supported; throw refusal(); });
    const res = await run(4, { verifyClaim, checkedClaims, maxConcurrentFacts: 1 });
    expect([...checkedClaims]).toEqual(['synthetic claim 0.']);
    expect(countVerifiedClaims(res.bundle)).toBe(1);
    expect(res.factsRefused).toBe(true);
    expect(res.factError).toMatch(/^3 claims were not checked/);
    expect(res.factError).toMatch(/Nothing was sent/);
    // One claim's full wait shows the Site is not taking calls: the others are not each waited out in turn.
    expect(new Set(verifyClaim.mock.calls.map(([text]) => text))).toEqual(new Set(['Synthetic claim 0.', 'Synthetic claim 1.']));
  });

  it('lets a call already in flight finish and keeps its result when another gives up', async () => {
    const verifyClaim = vi.fn(async text => {
      if (text === 'Synthetic claim 1.') throw refusal();
      await new Promise(resolve => setTimeout(resolve, 80));
      return supported;
    });
    const checkedClaims = new Set();
    const res = await run(3, { verifyClaim, checkedClaims });
    expect([...checkedClaims]).toEqual(['synthetic claim 0.']);
    expect(countVerifiedClaims(res.bundle)).toBe(1);
    expect(verifyClaim.mock.calls.map(([text]) => text)).not.toContain('Synthetic claim 2.');
  });

  it('is not asked again until the transcript grows or the checks change', async () => {
    const wants = { wantEpistemic: false, wantFacts: true };
    const bundle = claims(2), checkedClaims = new Set();
    const decision = decideLiveChecks({ ...wants, bundle, checkedClaims });
    const result = await run(2, { checkedClaims, verifyClaim: async () => { throw refusal(); } });
    const failed = nextLiveChecksFailure(null, { decision, result, wants });
    expect(decideLiveChecks({ ...wants, bundle, checkedClaims, failed }).run).toBe(false);
    expect(decideLiveChecks({ ...wants, bundle: { ...bundle, full_transcript: `${bundle.full_transcript} more` }, checkedClaims, failed }).run).toBe(true);
    expect(decideLiveChecks({ wantEpistemic: true, wantFacts: true, bundle, checkedClaims, failed }).run).toBe(true);
    // A later run that gets in forgets it.
    expect(nextLiveChecksFailure(failed, { decision, result: { epistemicError: '', factError: '' }, wants })).toBeNull();
  });

  it('keeps holding back a refused analysis when the fact checks after it were not admitted either', () => {
    const wants = { wantEpistemic: true, wantFacts: true }, bundle = claims(1), length = bundle.full_transcript.length;
    const failed = nextLiveChecksFailure(null, { decision: { length, checkFallacies: true, checkFacts: true },
      result: { epistemicError: 'refused', factError: 'not admitted', factsRefused: true }, wants });
    expect(decideLiveChecks({ ...wants, bundle, failed }).run).toBe(false);
    expect(failed.message).toBe('refused');
  });

  it('waits out a refused analysis too, without repeating one that reached a provider', async () => {
    const runEpistemic = vi.fn().mockRejectedValueOnce(refusal()).mockResolvedValueOnce({ bundle: claims(1) });
    const res = await run(0, { checkFallacies: true, checkFacts: false, runEpistemic });
    expect(res.epistemicError).toBe('');
    expect(runEpistemic).toHaveBeenCalledTimes(2);
    const failing = vi.fn().mockRejectedValue(Object.assign(new Error('provider failed'), { status: 502, code: 'provider_refused' }));
    expect((await run(0, { checkFallacies: true, checkFacts: false, runEpistemic: failing })).epistemicError).toBe('provider failed');
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it('does not repeat a fact check that may have been paid for, and leaves it marked as checked', async () => {
    const checkedClaims = new Set();
    const verifyClaim = vi.fn().mockRejectedValue(Object.assign(new Error('provider failed'), { status: 502, code: 'provider_refused' }));
    const res = await run(1, { verifyClaim, checkedClaims });
    expect(verifyClaim).toHaveBeenCalledTimes(1);
    expect(checkedClaims.size).toBe(1);
    expect(res).toMatchObject({ factError: 'provider failed' });
    expect(res.factsRefused).toBeFalsy();
  });

  it('waits out a shared budget held by calls in progress', async () => {
    const verifyClaim = vi.fn().mockRejectedValueOnce(refusal({ code: 'budget_busy' })).mockResolvedValue(supported);
    expect(countVerifiedClaims((await run(1, { verifyClaim })).bundle)).toBe(1);
  });

  it('does not repeat a call refused with a 429 that is not the Site saying it was not admitted', async () => {
    const checkedClaims = new Set();
    const verifyClaim = vi.fn().mockRejectedValue(refusal({ code: undefined }));
    const res = await run(1, { verifyClaim, checkedClaims });
    expect(verifyClaim).toHaveBeenCalledTimes(1);
    expect(checkedClaims.size).toBe(1);
    expect(res.factsRefused).toBeFalsy();
  });

  it.each([['budget_limit', 429], ['budget_invalid', 503]])('does not wait on a final shared-budget refusal (%s), and gives the claim back', async (code, status) => {
    const checkedClaims = new Set();
    const verifyClaim = vi.fn().mockRejectedValue(Object.assign(new Error('The shared budget is reached.'), { status, code }));
    const res = await run(1, { verifyClaim, checkedClaims });
    expect(verifyClaim).toHaveBeenCalledTimes(1);
    expect(checkedClaims.size).toBe(0);
    expect(res).toMatchObject({ factsRefused: true });
    expect(res.factError).toContain('The shared budget is reached.');
  });

  it('ends a wait at once when the user stops the checks, and gives the claims back', async () => {
    const controller = new AbortController(), checkedClaims = new Set();
    const verifyClaim = vi.fn().mockRejectedValue(refusal());
    const pending = run(2, { verifyClaim, checkedClaims, signal: controller.signal, admissionRetryMs: 30_000, admissionBudgetMs: 60_000 });
    await new Promise(resolve => setTimeout(resolve, 20));
    const started = Date.now();
    controller.abort();
    const res = await pending;
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(checkedClaims.size).toBe(0);
    expect(res).toMatchObject({ factError: '' });
  });

  it('ends the other waits at once when one check is refused for good, and gives all their claims back', async () => {
    vi.useFakeTimers();
    const checkedClaims = new Set();
    const verifyClaim = vi.fn(async text => {
      if (text === 'Synthetic claim 0.') throw refusal();
      await new Promise(resolve => setTimeout(resolve, 10));
      throw Object.assign(new Error('The shared budget is reached.'), { status: 429, code: 'budget_limit' });
    });
    const pending = run(3, { verifyClaim, checkedClaims, admissionRetryMs: 30_000, admissionBudgetMs: 60_000 });
    let done = false;
    pending.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(true); // the first claim's 30 s wait was cut short
    expect(checkedClaims.size).toBe(0);
    expect((await pending).factError).toMatch(/^3 claims were not checked: The shared budget is reached\./);
    expect(verifyClaim).toHaveBeenCalledTimes(2);
  });

  it('still reports a check that failed at the provider when later ones are not admitted', async () => {
    const verifyClaim = vi.fn(async text => { throw text === 'Synthetic claim 0.' ? Object.assign(new Error('synthetic provider failure'), { status: 502 }) : refusal(); });
    const res = await run(2, { verifyClaim, maxConcurrentFacts: 1 });
    expect(res.factError).toMatch(/^1 claim was not checked/);
    expect(res.factError).toContain('synthetic provider failure');
  });

  it('keeps asking long enough for a slot held by a call that never finished to be released', async () => {
    vi.useFakeTimers();
    let first = null, last = null;
    const verifyClaim = vi.fn(async () => { first ??= Date.now(); last = Date.now(); throw refusal(); });
    const pending = run(1, { verifyClaim, admissionRetryMs: undefined, admissionBudgetMs: undefined });
    await vi.advanceTimersByTimeAsync(STALE_ATTEMPT_MS * 2);
    expect((await pending).factsRefused).toBe(true);
    expect(last - first).toBeGreaterThanOrEqual(STALE_ATTEMPT_MS);
    expect(verifyClaim.mock.calls.length).toBeLessThan(20);
  });

  it('says it is waiting only once the wait is long, and takes that back when it gets in', async () => {
    vi.useFakeTimers();
    const statuses = [];
    const verifyClaim = vi.fn().mockRejectedValueOnce(refusal()).mockRejectedValueOnce(refusal()).mockResolvedValue(supported);
    const pending = run(1, { verifyClaim, admissionRetryMs: 2000, admissionBudgetMs: 60_000, onStatus: s => statuses.push(s) });
    await vi.advanceTimersByTimeAsync(1000);
    expect(statuses.at(-1)).toMatchObject({ factCheckRunning: true, error: '' }); // a two-second wait is not worth a message
    await vi.advanceTimersByTimeAsync(2000);
    expect(statuses.at(-1)).toMatchObject({ factCheckRunning: true, error: expect.stringMatching(/will try again by itself/) });
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
    expect(statuses.at(-1)).toEqual({ epistemicRunning: false, factCheckRunning: false, error: '' });
  });

  it('says it is waiting once, and not while a later check is simply running', async () => {
    vi.useFakeTimers();
    const statuses = [];
    let refusals = 3;
    const verifyClaim = vi.fn(async text => {
      if (text === 'Synthetic claim 0.' && refusals > 0) { refusals -= 1; throw refusal(); }
      if (text === 'Synthetic claim 1.') await new Promise(resolve => setTimeout(resolve, 60_000));
      return supported;
    });
    const pending = run(2, { verifyClaim, maxConcurrentFacts: 1, admissionRetryMs: 4000, admissionBudgetMs: 60_000, onStatus: s => statuses.push(s) });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(verifyClaim.mock.lastCall[0]).toBe('Synthetic claim 1.'); // still running
    expect(statuses.filter(s => /will try again/.test(s.error))).toHaveLength(1);
    expect(statuses.at(-1)).toMatchObject({ factCheckRunning: true, error: '' });
    await vi.advanceTimersByTimeAsync(60_000);
    await pending;
  });
});
