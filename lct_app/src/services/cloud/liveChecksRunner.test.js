import { describe, expect, it, vi } from 'vitest';
import { LIVE_CHECKS_MAX_SESSION_FACTS, countEpistemicFindings, countVerifiedClaims, decideLiveChecks, runParallelLiveChecks, shouldStopLiveChecksRun } from './liveChecksRunner.js';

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
  function pageEffect({ runEpistemic, verifyClaim, initialMap, wantEpistemic = true, wantFacts = true }) {
    const state = { map: initialMap, lastCheckedLength: -1, failed: null, inFlight: null, starts: 0, wantEpistemic, wantFacts };
    const checkedClaims = new Set();
    const runs = [];
    const effect = () => {
      const wants = { wantEpistemic: state.wantEpistemic, wantFacts: state.wantFacts };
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
        if (!controller.signal.aborted && decision.checkFallacies && result.epistemicError) {
          state.failed = { length: decision.length, wantEpistemic: state.wantEpistemic, wantFacts: state.wantFacts };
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
    const onStatus = () => { throw new Error('synthetic status failure'); };
    const verifyClaim = verified();
    const res = await runParallelLiveChecks({ source, bundle: claimsBundle(1), routes, checkFallacies: true, checkFacts: true,
      checkedClaims: new Set(), runEpistemic: async () => ({ bundle: claimsBundle(2) }), verifyClaim, onStatus });
    expect(verifyClaim).toHaveBeenCalledTimes(2);
    expect(countVerifiedClaims(res.bundle)).toBe(2);
    expect(res).toMatchObject({ epistemicError: '', factError: '' });
    expect(warn).toHaveBeenCalled(); // said out loud, not swallowed
    warn.mockRestore();
  });

  it('turns an unexpected internal error into a failed analysis instead of rejecting', async () => {
    const throwingClaims = { size: 0, has: () => false, delete: () => true, add: () => { throw new Error('synthetic internal failure'); } };
    const res = await runParallelLiveChecks({ source, bundle: claimsBundle(1), routes, checkFallacies: false, checkFacts: true,
      checkedClaims: throwingClaims, verifyClaim: verified() });
    // Reported as an analysis failure on purpose: the page then waits instead of retrying a paid call.
    expect(res).toMatchObject({ epistemicError: 'synthetic internal failure', factError: '' });
  });
});
