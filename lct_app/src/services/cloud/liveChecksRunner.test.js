import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_CHECKS_MAX_SESSION_FACTS, countEpistemicFindings, countVerifiedClaims, decideLiveChecks, nextLiveChecksFailure, runParallelLiveChecks, shouldStopLiveChecksRun, standingLiveChecksFailure } from './liveChecksRunner.js';

// How far apart live checks start is tested in liveChecksAdmission.test.js; these tests do not wait for it.
vi.mock('./liveChecksAdmission.js', async importOriginal => ({ ...(await importOriginal()), liveChecksIntervalMs: () => 0 }));

describe('liveChecksRunner', () => {
  const routes = [{ backend: 'anthropic', model: 'claude-haiku-4-5', key: 'synthetic-key' }];
  const source = { recordingId: 'r1', startedAt: 1, complete: false, finalTokens: [{ text: 'Hello', speaker: '1' }] };
  const baseBundle = { conversation_id: 'r1', graph_data: [], utterances: [] };

  it('runs epistemic extraction and parallel deduplicated fact-checks with bounded concurrency', async () => {
    let active = 0;
    let peak = 0;
    const runEpistemic = vi.fn().mockResolvedValue({
      bundle: {
        ...baseBundle,
        epistemic: {
          cruxes: [{ id: 'c1', label: 'Core tension' }],
          normative_assumptions: [{ id: 'n1', label: 'Hidden premise' }],
          factual_claims: [
            { id: 'f1', claim: 'Earth orbits the Sun.' },
            { id: 'f2', claim: 'Water boils at 100C at sea level.' },
            { id: 'f3', claim: 'Mars has two moons.' },
          ],
        },
      },
    });
    const verifyClaim = vi.fn().mockImplementation(async claim => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 10));
      active -= 1;
      return { factCheck: { status: 'supported', summary: `Verified: ${claim}` }, backend: 'anthropic', model: 'claude-haiku-4-5' };
    });

    const checkedClaims = new Set();
    const updates = [];
    const first = await runParallelLiveChecks({
      source,
      bundle: baseBundle,
      routes,
      checkFallacies: true,
      checkFacts: true,
      checkedClaims,
      runEpistemic,
      verifyClaim,
      maxConcurrentFacts: 2,
      onBundle: b => updates.push(b),
    });

    expect(runEpistemic).toHaveBeenCalledTimes(1);
    expect(verifyClaim).toHaveBeenCalledTimes(3);
    expect(peak).toBe(2);
    expect(countEpistemicFindings(first.bundle)).toBe(5);
    expect(countVerifiedClaims(first.bundle)).toBe(3);
    expect(updates.length).toBeGreaterThanOrEqual(2);

    // Second tick with same claims must NOT re-verify already checked claims
    await runParallelLiveChecks({
      source,
      bundle: first.bundle,
      routes,
      checkFallacies: true,
      checkFacts: true,
      checkedClaims,
      runEpistemic,
      verifyClaim,
      maxConcurrentFacts: 2,
    });
    expect(verifyClaim).toHaveBeenCalledTimes(3);
  });

  it('isolates errors without throwing into the live recording loop', async () => {
    const runEpistemic = vi.fn().mockRejectedValue(new Error('Rate limited'));
    const res = await runParallelLiveChecks({
      source,
      bundle: baseBundle,
      routes,
      checkFallacies: true,
      checkFacts: false,
      runEpistemic,
    });
    expect(res.epistemicError).toBe('Rate limited');
    expect(res.bundle).toBe(baseBundle);
  });

  it('verifies epistemic-v1 factual_claims that use statement instead of claim', async () => {
    const runEpistemic = vi.fn().mockResolvedValue({
      bundle: {
        ...baseBundle,
        epistemic: {
          cruxes: [],
          normative_assumptions: [],
          factual_claims: [
            { id: 'claim-1', statement: 'The Eiffel Tower is in Paris.', provenance: 'stated' },
          ],
        },
      },
    });
    const verifyClaim = vi.fn().mockResolvedValue({
      factCheck: { status: 'supported', note: 'Confirmed.' },
      backend: 'anthropic',
      model: 'claude-haiku-4-5',
    });
    const res = await runParallelLiveChecks({
      source,
      bundle: baseBundle,
      routes,
      checkFallacies: false,
      checkFacts: true,
      checkedClaims: new Set(),
      runEpistemic,
      verifyClaim,
    });
    expect(verifyClaim).toHaveBeenCalledTimes(1);
    // The conversation id is for the local cost ledger, so each fact-check joins its conversation's waterfall.
    expect(verifyClaim).toHaveBeenCalledWith('The Eiffel Tower is in Paris.', undefined, routes, { conversationId: source.recordingId });
    expect(countVerifiedClaims(res.bundle)).toBe(1);
  });

  // 2026-11-29 review (N3): fact-checks carried no conversation id, so their cost-ledger entries joined no
  // conversation's waterfall. Each takes the recording source's id, the key the epistemic stage records under.
  it('labels every fact-check with the recording source id, not the map bundle id', async () => {
    const recording = { ...source, recordingId: 'synthetic-recording-7' };
    const bundle = { ...baseBundle, epistemic: { factual_claims: ['A', 'B', 'C'].map(letter => ({ claim: `Synthetic claim ${letter}.` })) } };
    const verifyClaim = vi.fn().mockResolvedValue({ factCheck: { status: 'supported' } });
    await runParallelLiveChecks({ source: recording, bundle, routes, checkFacts: true, checkedClaims: new Set(), verifyClaim });
    expect(verifyClaim.mock.calls.map(call => call[3])).toEqual(Array(3).fill({ conversationId: 'synthetic-recording-7' }));
  });
});

// 2026-11-29 review: with live fallacy and fact checks both on, the page effect re-ran on each result
// and called the paid epistemic model again on an unchanged transcript, without end, once claims
// passed the session cap; and the cap counted each claim twice.
describe('live checks stay bounded', () => {
  const routes = [{ backend: 'anthropic', model: 'claude-haiku-4-5', key: 'synthetic-key' }];
  const source = { recordingId: 'r1', startedAt: 1, complete: false, finalTokens: [{ text: 'Hello', speaker: '1' }] };
  const claimsBundle = (n, transcript = 'synthetic transcript') => ({
    conversation_id: 'r1', graph_data: [], utterances: [], full_transcript: transcript,
    epistemic: { cruxes: [], normative_assumptions: [], factual_claims: Array.from({ length: n }, (_, i) => ({ id: `f${i}`, claim: `Synthetic claim ${i}.` })) },
  });
  const verified = () => vi.fn().mockResolvedValue({ factCheck: { status: 'supported', summary: 'ok' } });

  it.each([[12, 12], [14, LIVE_CHECKS_MAX_SESSION_FACTS]])('verifies %i claims up to the session cap (%i)', async (n, expected) => {
    const verifyClaim = verified();
    await runParallelLiveChecks({ source, bundle: claimsBundle(n), routes, checkFacts: true, checkedClaims: new Set(), verifyClaim });
    expect(verifyClaim).toHaveBeenCalledTimes(expected);
  });

  it('gives back claims an aborted run never finished', async () => {
    const controller = new AbortController();
    const checkedClaims = new Set();
    const verifyClaim = vi.fn().mockImplementation(async () => { controller.abort(); throw Object.assign(new Error('aborted'), { name: 'AbortError' }); });
    await runParallelLiveChecks({ source, bundle: claimsBundle(3), routes, checkFacts: true, checkedClaims, verifyClaim, signal: controller.signal, maxConcurrentFacts: 1 });
    expect(checkedClaims.size).toBe(0);
  });

  it('decides: analyse a new transcript length once, never restart a run on the same one, stop facts at the cap', () => {
    const full = new Set(Array.from({ length: LIVE_CHECKS_MAX_SESSION_FACTS }, (_, i) => `synthetic claim ${i}.`));
    const bundle = claimsBundle(14);
    const len = bundle.full_transcript.length;
    expect(decideLiveChecks({ wantEpistemic: true, wantFacts: true, bundle, lastCheckedLength: -1 })).toMatchObject({ run: true, checkFallacies: true, checkFacts: true });
    expect(decideLiveChecks({ wantEpistemic: true, wantFacts: true, bundle, lastCheckedLength: -1, inFlightLength: len }).run).toBe(false);
    expect(decideLiveChecks({ wantEpistemic: true, wantFacts: true, bundle, lastCheckedLength: len, checkedClaims: full }).run).toBe(false);
    expect(decideLiveChecks({ wantEpistemic: false, wantFacts: true, bundle, lastCheckedLength: len, checkedClaims: new Set() })).toMatchObject({ run: true, checkFallacies: false });
    expect(decideLiveChecks({ wantEpistemic: false, wantFacts: false, bundle }).run).toBe(false);
    const failed = { length: len, wantEpistemic: true, wantFacts: false };
    expect(decideLiveChecks({ wantEpistemic: true, wantFacts: false, bundle, lastCheckedLength: -1, failed }).run).toBe(false);
    // Changing the checks is how a user retries a failed analysis once the transcript stops growing.
    expect(decideLiveChecks({ wantEpistemic: true, wantFacts: true, bundle, lastCheckedLength: -1, failed })).toMatchObject({ run: true, checkFallacies: true });
  });

  // Mirrors the SitesNewConversation live-checks effect, which re-runs whenever the map (or the
  // recording transcript) changes. The start cap only keeps a broken decision from running away
  // inside the test; the assertions catch it.
  function pageEffect({ runEpistemic, verifyClaim, initialMap, wantEpistemic = true, wantFacts = true, checkedClaims = new Set() }) {
    const state = { map: initialMap, lastCheckedLength: -1, failed: null, inFlight: null, starts: 0, wantEpistemic, wantFacts };
    const runs = [];
    const effect = () => {
      const wants = { wantEpistemic: state.wantEpistemic, wantFacts: state.wantFacts };
      state.failed = standingLiveChecksFailure(state.failed, wants);
      if (state.inFlight && shouldStopLiveChecksRun(state.inFlight, wants)) { state.inFlight.controller.abort(); state.inFlight = null; }
      const decision = decideLiveChecks({ ...wants, bundle: state.map, lastCheckedLength: state.lastCheckedLength,
        failed: state.failed, inFlightLength: state.inFlight?.length ?? null, checkedClaims });
      if (!decision.run || ++state.starts > 40) return;
      state.inFlight?.controller.abort();
      const controller = new AbortController();
      const run = { controller, length: decision.length, checkFacts: decision.checkFacts, checkFallacies: decision.checkFallacies, analysisFor: decision.analysisFor };
      state.inFlight = run;
      runs.push(runParallelLiveChecks({
        source, bundle: state.map, routes, checkFallacies: decision.checkFallacies, checkFacts: decision.checkFacts, checkedClaims,
        signal: controller.signal, runEpistemic, verifyClaim,
        onBundle: next => { if (!controller.signal.aborted) { state.map = next; effect(); } },
        onEpistemicDone: () => { if (!controller.signal.aborted) { state.lastCheckedLength = decision.length; state.failed = null; } },
      }).then(result => {
        const current = state.inFlight === run;
        if (current) state.inFlight = null;
        // Recorded against the checks wanted when the run settles, as the page does.
        if (!controller.signal.aborted) {
          state.failed = nextLiveChecksFailure(state.failed, { decision, result, wants: { wantEpistemic: state.wantEpistemic, wantFacts: state.wantFacts } });
        }
        if (current) effect(); // the page decides again once a run settles
      }));
    };
    const settle = async () => { for (let i = 0; i < 20 && runs.length; i += 1) await Promise.all(runs.splice(0)); };
    return { state, effect, settle };
  }

  it('runs the paid analysis once when the page effect re-runs on every result (14 claims, both checks on)', async () => {
    const runEpistemic = vi.fn().mockImplementation(async () => ({ bundle: claimsBundle(14) }));
    const verifyClaim = verified();
    const page = pageEffect({ runEpistemic, verifyClaim, initialMap: { ...claimsBundle(0), epistemic: undefined } });
    page.effect();
    await page.settle();
    page.effect(); // a later map change with the same transcript must not start anything
    await page.settle();
    expect(runEpistemic).toHaveBeenCalledTimes(1);
    expect(verifyClaim).toHaveBeenCalledTimes(LIVE_CHECKS_MAX_SESSION_FACTS);
  });

  it('does not retry a failing analysis on every transcript update, only when the map changes', async () => {
    const runEpistemic = vi.fn().mockRejectedValue(new Error('provider refused'));
    const page = pageEffect({ runEpistemic, verifyClaim: verified(), initialMap: { ...claimsBundle(0), epistemic: undefined } });
    page.effect();
    await page.settle();
    for (let i = 0; i < 10; i += 1) { page.effect(); await page.settle(); } // new words arrive, the map is unchanged
    expect(runEpistemic).toHaveBeenCalledTimes(1);
    page.state.map = { ...page.state.map, full_transcript: `${page.state.map.full_transcript} and more words` }; // a new map
    page.effect();
    await page.settle();
    expect(runEpistemic).toHaveBeenCalledTimes(2);
  });

  it('reports a finished analysis once, and never a failed one', async () => {
    const done = vi.fn();
    await runParallelLiveChecks({ source, bundle: claimsBundle(1), routes, checkFallacies: true, runEpistemic: async () => ({ bundle: claimsBundle(2) }), onEpistemicDone: done });
    await runParallelLiveChecks({ source, bundle: claimsBundle(1), routes, checkFallacies: true, runEpistemic: async () => { throw new Error('refused'); }, onEpistemicDone: done });
    expect(done).toHaveBeenCalledTimes(1);
  });

  // 2026-11-29 review: with only fact checks on and no claims yet, the run analyses the transcript to find
  // claims, and the page took that for a fallacy check the user had turned off: every map update aborted the
  // paid analysis and started it again, including the update carrying the analysis's own result.
  it('keeps a fact-check-only analysis running through map updates, then verifies its claims', async () => {
    let finish;
    const runEpistemic = vi.fn().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const verifyClaim = verified();
    const page = pageEffect({ runEpistemic, verifyClaim, wantEpistemic: false, initialMap: { ...claimsBundle(0), epistemic: undefined } });
    page.effect();
    for (let i = 0; i < 5; i += 1) { page.state.map = { ...page.state.map }; page.effect(); } // re-renders, same transcript
    expect(runEpistemic).toHaveBeenCalledTimes(1);
    finish({ bundle: claimsBundle(3) });
    await page.settle();
    expect(runEpistemic).toHaveBeenCalledTimes(1);
    expect(verifyClaim).toHaveBeenCalledTimes(3);
  });

  // 2026-11-29 review: fact checks turned on while a fallacy-only analysis ran were never started when that
  // analysis failed: the run kept going (it serves a check still wanted), the decision waited for it, and
  // nothing decided again once it settled. The failure was also recorded against the checks wanted at start.
  it('verifies the claims on the map when fact checks are turned on during a fallacy-only analysis that fails, without retrying it', async () => {
    let fail;
    const runEpistemic = vi.fn()
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
      .mockRejectedValue(new Error('provider refused again')); // an unwanted retry fails at once instead of hanging
    const verifyClaim = verified();
    const page = pageEffect({ runEpistemic, verifyClaim, wantFacts: false, initialMap: claimsBundle(2) });
    page.effect();
    page.state.wantFacts = true; page.effect(); // turned on while the analysis runs: it keeps running
    expect(runEpistemic).toHaveBeenCalledTimes(1);
    expect(verifyClaim).not.toHaveBeenCalled();
    fail(new Error('provider refused'));
    await page.settle();
    expect(runEpistemic).toHaveBeenCalledTimes(1);
    expect(verifyClaim.mock.calls.map(([text]) => text)).toEqual(['Synthetic claim 0.', 'Synthetic claim 1.']);
  });

  it('stops a run only for checks it was doing that the user has turned off', () => {
    const forFacts = { checkFacts: true, checkFallacies: true, analysisFor: { fallacies: false, facts: true } };
    expect(shouldStopLiveChecksRun(forFacts, { wantEpistemic: false, wantFacts: true })).toBe(false);
    expect(shouldStopLiveChecksRun(forFacts, { wantEpistemic: true, wantFacts: true })).toBe(false);
    expect(shouldStopLiveChecksRun(forFacts, { wantEpistemic: true, wantFacts: false })).toBe(true); // no more paid fact checks
    const forFallacies = { checkFacts: false, checkFallacies: true, analysisFor: { fallacies: true, facts: false } };
    expect(shouldStopLiveChecksRun(forFallacies, { wantEpistemic: false, wantFacts: true })).toBe(true);
    expect(shouldStopLiveChecksRun({ checkFacts: true, checkFallacies: false, analysisFor: { fallacies: false, facts: false } }, { wantEpistemic: true, wantFacts: true })).toBe(false);
    // Verifying claims the user just turned off stops, even while fallacy checks stay on.
    expect(shouldStopLiveChecksRun({ checkFacts: true, checkFallacies: false, analysisFor: { fallacies: false, facts: false } }, { wantEpistemic: true, wantFacts: false })).toBe(true);
    expect(shouldStopLiveChecksRun({ checkFacts: true, checkFallacies: true, analysisFor: { fallacies: true, facts: false } }, { wantEpistemic: true, wantFacts: false })).toBe(true);
  });

  // 2026-11-29: the page decides again whenever a run settles, so an analysis that returned nothing and threw nothing
  // would be started again on every settle. It counts as a failure, which the decision then waits on.
  it('treats an analysis that returns no result as failed, so settling does not start it again', async () => {
    const runEpistemic = vi.fn().mockResolvedValue({});
    const res = await runParallelLiveChecks({ source, bundle: claimsBundle(0), routes, checkFallacies: true, runEpistemic });
    expect(res.epistemicError).toMatch(/no result/);
    const page = pageEffect({ runEpistemic, verifyClaim: verified(), initialMap: { ...claimsBundle(0), epistemic: undefined } });
    page.effect();
    await page.settle();
    expect(runEpistemic).toHaveBeenCalledTimes(2); // once above, once by the page; never again on settle
  });

  // 2026-11-29 (fifth and sixth reviews): a status display that throws is not an analysis failure. The checks carry on
  // and report their real results; and the page settles a run only when this promise resolves, so it never rejects.
  it('keeps checking when a status callback throws, and reports the real results', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const statuses = [];
    const onStatus = status => { statuses.push(status); throw new Error('synthetic status failure'); };
    const verifyClaim = verified();
    const res = await runParallelLiveChecks({ source, bundle: claimsBundle(1), routes, checkFallacies: true, checkFacts: true,
      checkedClaims: new Set(), runEpistemic: async () => ({ bundle: claimsBundle(2) }), verifyClaim, onStatus });
    expect(verifyClaim).toHaveBeenCalledTimes(2);
    expect(countVerifiedClaims(res.bundle)).toBe(2);
    expect(res).toMatchObject({ epistemicError: '', factError: '' });
    expect(warn).toHaveBeenCalledTimes(statuses.length); // said out loud, not swallowed
    expect(statuses.map(s => [s.epistemicRunning, s.factCheckRunning])).toEqual([[true, false], [false, false], [false, true], [false, false]]);
    warn.mockRestore();
  });

  // 2026-11-29 (#283 final review): the backstop for an error nobody foresaw returned the map the run started from,
  // named the wrong check, left the spinner on, and did not stop the page from starting the run again on every settle.
  describe('an unexpected internal error', () => {
    class ThrowingClaims extends Set {
      constructor(failures = Infinity) { super(); this.failures = failures; this.attempts = 0; }
      add(key) {
        if (this.failures !== undefined) { // the Set constructor may add before the fields exist
          this.attempts += 1;
          if (this.attempts <= this.failures) throw new Error('synthetic internal failure');
        }
        return super.add(key);
      }
    }

    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => vi.restoreAllMocks());

    it('resolves with the finished analysis, names the check that stopped, and turns the spinner off', async () => {
      const analysed = claimsBundle(2);
      const statuses = [];
      const res = await runParallelLiveChecks({ source, bundle: claimsBundle(0), routes, checkFallacies: true, checkFacts: true,
        checkedClaims: new ThrowingClaims(), runEpistemic: async () => ({ bundle: analysed }), verifyClaim: verified(), onStatus: s => statuses.push(s) });
      expect(res).toMatchObject({ epistemicError: '', factError: 'synthetic internal failure', crashed: true });
      expect(res.bundle.epistemic.factual_claims.map(c => c.id)).toEqual(['f0', 'f1']);
      expect(statuses.at(-1)).toEqual({ epistemicRunning: false, factCheckRunning: false, error: 'synthetic internal failure' });
    });

    it('turns the fact-check spinner off when it was already showing', async () => {
      const statuses = [];
      const brokenPool = { valueOf() { throw new Error('synthetic pool failure'); } };
      const res = await runParallelLiveChecks({ source, bundle: claimsBundle(1), routes, checkFacts: true, checkedClaims: new Set(),
        maxConcurrentFacts: brokenPool, verifyClaim: verified(), onStatus: s => statuses.push(s) });
      expect(statuses.map(s => s.factCheckRunning)).toEqual([true, false]);
      expect(res).toMatchObject({ factError: 'synthetic pool failure', crashed: true });
    });

    // An error whose message cannot be read breaks out of the per-claim handler: the one way in with a real Set.
    it('keeps a claim already verified, and the refused analysis, when a later check breaks', async () => {
      const unreadable = Object.defineProperty(new Error(), 'message', { get() { throw new Error('synthetic unreadable error'); } });
      const verifyClaim = vi.fn().mockResolvedValueOnce({ factCheck: { status: 'supported' } }).mockRejectedValueOnce(unreadable);
      const res = await runParallelLiveChecks({ source, bundle: claimsBundle(2), routes, checkFallacies: true, checkFacts: true, checkedClaims: new Set(),
        maxConcurrentFacts: 1, runEpistemic: async () => { throw new Error('refused'); }, verifyClaim });
      expect(res).toMatchObject({ epistemicError: 'refused', factError: 'synthetic unreadable error', crashed: true });
      expect(countVerifiedClaims(res.bundle)).toBe(1);
      expect(console.error).toHaveBeenCalledTimes(1);
    });

    const unreadableError = () => Object.defineProperty(new Error(), 'message', { get() { throw new Error('synthetic unreadable error'); } });

    it('gives back the claims it never checked, keeps the ones it did, and checks the rest on the next run', async () => {
      const checkedClaims = new Set();
      const verifyClaim = vi.fn().mockResolvedValueOnce({ factCheck: { status: 'supported' } }).mockRejectedValueOnce(unreadableError());
      await runParallelLiveChecks({ source, bundle: claimsBundle(4), routes, checkFacts: true, checkedClaims, maxConcurrentFacts: 1, verifyClaim });
      expect([...checkedClaims]).toEqual(['synthetic claim 0.', 'synthetic claim 1.']);
      const next = verified();
      await runParallelLiveChecks({ source, bundle: claimsBundle(4), routes, checkFacts: true, checkedClaims, verifyClaim: next });
      expect(next.mock.calls.map(([text]) => text)).toEqual(['Synthetic claim 2.', 'Synthetic claim 3.']);
    });

    it('waits for a check still in flight, so it is neither lost nor paid for twice', async () => {
      let finish;
      const checkedClaims = new Set();
      const verifyClaim = vi.fn().mockRejectedValueOnce(unreadableError()).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      let settledRun = false;
      const run = runParallelLiveChecks({ source, bundle: claimsBundle(2), routes, checkFacts: true, checkedClaims, verifyClaim }).then(res => { settledRun = true; return res; });
      await new Promise(resolve => setTimeout(resolve, 5));
      expect(settledRun).toBe(false);
      finish({ factCheck: { status: 'supported' } });
      const res = await run;
      expect(res.crashed).toBe(true);
      expect(countVerifiedClaims(res.bundle)).toBe(1);
      expect(checkedClaims.size).toBe(2);
    });

    it('gives its claims back when it is stopped by the user and breaks as well', async () => {
      const controller = new AbortController();
      const checkedClaims = new Set();
      const brokenPool = { valueOf() { controller.abort(); throw new Error('synthetic pool failure'); } };
      const res = await runParallelLiveChecks({ source, bundle: claimsBundle(2), routes, checkFacts: true, checkedClaims, signal: controller.signal, maxConcurrentFacts: brokenPool, verifyClaim: verified() });
      expect(res).toMatchObject({ epistemicError: '', factError: '' });
      expect(res.crashed).toBeUndefined();
      expect(checkedClaims.size).toBe(0);
    });

    it('resolves even when the status callback also throws', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const res = await runParallelLiveChecks({ source, bundle: claimsBundle(1), routes, checkFacts: true,
        checkedClaims: new ThrowingClaims(), verifyClaim: verified(), onStatus: () => { throw new Error('synthetic status failure'); } });
      expect(res).toMatchObject({ factError: 'synthetic internal failure', crashed: true });
      warn.mockRestore();
    });

    it.each([['facts only', false, 1], ['both checks', true, 1]])('does not start the run again on settle (%s)', async (_label, wantEpistemic, starts) => {
      const claims = new ThrowingClaims();
      const runEpistemic = vi.fn().mockImplementation(async () => ({ bundle: claimsBundle(2) }));
      const page = pageEffect({ runEpistemic, verifyClaim: verified(), wantEpistemic, initialMap: claimsBundle(2), checkedClaims: claims });
      page.effect();
      await page.settle();
      for (let i = 0; i < 5; i += 1) { page.effect(); await page.settle(); }
      expect(page.state.starts).toBe(starts);
      expect(runEpistemic).toHaveBeenCalledTimes(wantEpistemic ? 1 : 0);
    });

    it('tries again when the transcript grows, and is not held back by the old failure', async () => {
      const verifyClaim = verified();
      const page = pageEffect({ runEpistemic: vi.fn(), verifyClaim, wantEpistemic: false, initialMap: claimsBundle(2), checkedClaims: new ThrowingClaims(1) });
      page.effect();
      await page.settle();
      expect(verifyClaim).not.toHaveBeenCalled();
      page.state.map = claimsBundle(2, 'synthetic transcript, now longer');
      page.effect();
      await page.settle();
      expect(verifyClaim).toHaveBeenCalledTimes(2);
      expect(page.state.failed).toBeNull();
    });
  });

  it('remembers what a finished run means for the next decision', () => {
    const wants = { wantEpistemic: true, wantFacts: true };
    const analysis = { length: 20, checkFallacies: true, checkFacts: true };
    const factsOnly = { length: 20, checkFallacies: false, checkFacts: true };
    const refused = { epistemicError: 'refused', factError: '' }, fine = { epistemicError: '', factError: '' };
    expect(nextLiveChecksFailure(null, { decision: analysis, result: refused, wants })).toEqual({ length: 20, ...wants, message: 'refused' });
    // An ordinary failed claim is already marked as checked, so it holds nothing back.
    expect(nextLiveChecksFailure(null, { decision: factsOnly, result: { epistemicError: '', factError: 'no reply' }, wants })).toBeNull();
    const crash = nextLiveChecksFailure(null, { decision: factsOnly, result: { ...fine, factError: 'broke', crashed: true }, wants });
    expect(crash).toEqual({ length: 20, ...wants, message: 'broke', crashed: true });
    expect(nextLiveChecksFailure(crash, { decision: factsOnly, result: fine, wants })).toBeNull();
    // A facts-only run says nothing about an analysis that was refused.
    const kept = { length: 20, ...wants, message: 'refused' };
    expect(nextLiveChecksFailure(kept, { decision: factsOnly, result: fine, wants })).toBe(kept);
    expect(nextLiveChecksFailure(kept, { decision: analysis, result: { ...refused, crashed: true }, wants })).toMatchObject({ crashed: true, message: 'refused' });
    // Changing the checks forgets a failure for good, so turning a check off and on again tries again.
    expect(standingLiveChecksFailure(crash, wants)).toBe(crash);
    expect(standingLiveChecksFailure(crash, { wantEpistemic: true, wantFacts: false })).toBeNull();
    expect(standingLiveChecksFailure(crash, { wantEpistemic: false, wantFacts: true })).toBeNull();
    expect(standingLiveChecksFailure(null, wants)).toBeNull();
  });
});

// Test intent (found by a live end-to-end run, 2026-11-30): a map update replaces the map, which starts without findings.
// What a claim's check found out, already paid for, comes back with the claim; words already analysed whose map has no
// findings are analysed again, and an analysis that found nothing is not.
describe('checks survive a new map', () => {
  const map = words => ({ full_transcript: words, graph_data: [], edges: [] });
  const analysis = statements => vi.fn(async ({ bundle }) => ({ bundle: { ...bundle, epistemic: { cruxes: [], normative_assumptions: [], factual_claims: statements.map(statement => ({ statement })) } } }));
  const verifyClaim = () => vi.fn(async text => ({ factCheck: { status: 'contested', summary: text } }));
  const run = (bundle, extra) => runParallelLiveChecks({ source: { recordingId: 'synthetic' }, bundle, routes: [{ backend: 'openrouter', key: 'k', model: 'm' }],
    checkFallacies: true, checkFacts: true, intervalMs: 0, ...extra });

  it('gives a claim its earlier check back, unpaid, and checks only the new one', async () => {
    const session = { checkedClaims: new Set(), verifications: new Map() }, verify = verifyClaim();
    await run(map('a'), { ...session, runEpistemic: analysis(['Water boils.']), verifyClaim: verify });
    const second = await run(map('a b'), { ...session, runEpistemic: analysis(['Snow is cold.', 'Water boils.']), verifyClaim: verify });
    expect(verify.mock.calls.map(([text]) => text)).toEqual(['Water boils.', 'Snow is cold.']);
    expect(second.bundle.epistemic.factual_claims.map(c => c.external_verification?.summary)).toEqual(['Snow is cold.', 'Water boils.']);
  });

  it('prefers the check on the map over the remembered one', async () => {
    const verifications = new Map([['water boils.', { status: 'old' }]]);
    const bundle = { ...map('a'), epistemic: { factual_claims: [{ statement: 'Water boils.', external_verification: { status: 'newer' } }] } };
    const result = await run(bundle, { verifications, runEpistemic: analysis(['Water boils.']), verifyClaim: verifyClaim() });
    expect(result.bundle.epistemic.factual_claims[0].external_verification.status).toBe('newer');
  });

  it('remembers nothing of a check that failed', async () => {
    const verifications = new Map();
    await run(map('a'), { verifications, runEpistemic: analysis(['Water boils.']), verifyClaim: vi.fn(async () => { throw new Error('synthetic'); }) });
    expect(verifications.size).toBe(0);
  });

  it('analyses a new map of words already analysed, and not one whose analysis found nothing', () => {
    const decide = bundle => decideLiveChecks({ wantEpistemic: true, bundle, lastCheckedLength: 1 });
    expect(decide(map('a'))).toMatchObject({ run: true, checkFallacies: true });
    expect(decide({ ...map('a'), epistemic: { factual_claims: [] } }).run).toBe(false);
  });

  it('does not repeat a failed analysis of a map without findings', () => {
    expect(decideLiveChecks({ wantEpistemic: true, bundle: map('a'), lastCheckedLength: 1, failed: { length: 1, wantEpistemic: true, wantFacts: false } }).run).toBe(false);
  });
});
