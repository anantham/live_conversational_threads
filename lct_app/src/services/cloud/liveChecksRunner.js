// Test intent:
// - Orchestrates parallel, non-blocking live fallacy/crux (epistemic-v1) and claim-only
//   external fact-check runs alongside live conversation mapping.
// - Deduplicates checked claims so each claim is verified at most once per session, bounds
//   concurrent fact-check requests (default 2) and total checks per session (default 12),
//   and never lets a check failure interrupt recording or mapping.

import { runEpistemicAnalysis } from './epistemicPipeline.js';
import { verifyFactualClaim } from './openRouterClient.js';

const DEFAULT_MAX_CONCURRENT_FACTS = 2;
export const LIVE_CHECKS_MAX_SESSION_FACTS = 12;
const DEFAULT_MAX_SESSION_FACTS = LIVE_CHECKS_MAX_SESSION_FACTS;

function normalizeClaimKey(text) {
  return String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function claimTextOf(claim) {
  return String(claim?.statement || claim?.claim || '').trim();
}

export function liveClaimKey(claim) {
  return normalizeClaimKey(claimTextOf(claim));
}

/**
 * Whether a live-checks run should start for this map, and what it should do. Pure, so the page
 * effect that calls it (and re-runs on every map change, including the run's own results) cannot
 * loop: the paid epistemic analysis runs only for a transcript length not yet analysed, fact
 * checks stop at the session cap, and a run already working on this transcript is never restarted.
 */
export function decideLiveChecks({
  wantEpistemic = false,
  wantFacts = false,
  bundle,
  lastCheckedLength = -1,
  failed = null,
  inFlightLength = null,
  checkedClaims = new Set(),
  maxSessionFacts = DEFAULT_MAX_SESSION_FACTS,
} = {}) {
  if ((!wantEpistemic && !wantFacts) || !bundle) return { run: false };
  const length = typeof bundle.full_transcript === 'string' ? bundle.full_transcript.length : 0;
  const claims = Array.isArray(bundle.epistemic?.factual_claims) ? bundle.epistemic.factual_claims : [];
  // An analysis that failed is not retried for the same transcript and the same checks: the page re-runs
  // this on every map change, and retrying a failing paid call each time would loop. A longer transcript or
  // a change of checks (how a user retries once recording has stopped) tries again.
  const failedHere = Boolean(failed) && failed.length === length
    && Boolean(failed.wantEpistemic) === wantEpistemic && Boolean(failed.wantFacts) === wantFacts;
  const freshEpistemic = (wantEpistemic || (wantFacts && !claims.length)) && length !== lastCheckedLength && !failedHere;
  const uncheckedFacts = wantFacts && checkedClaims.size < maxSessionFacts && claims.some(claim => {
    const key = liveClaimKey(claim);
    return key && !claim.external_verification && !checkedClaims.has(key);
  });
  if (!freshEpistemic && !uncheckedFacts) return { run: false, length };
  // A run is already working on this transcript. It verifies facts only if it was started with them; otherwise
  // the page decides again when it settles.
  if (inFlightLength !== null && (inFlightLength === length || !freshEpistemic)) return { run: false, length };
  // checkFallacies means "run the epistemic analysis", which fact checks also need while there are no
  // claims yet; analysisFor says which of the two it is for, so a run is not stopped for the wrong one.
  const analysisFor = freshEpistemic ? { fallacies: wantEpistemic, facts: wantFacts && !claims.length } : { fallacies: false, facts: false };
  return { run: true, length, checkFallacies: freshEpistemic, checkFacts: wantFacts, analysisFor };
}

/**
 * Whether a run in flight should stop because the user turned checks off: it is about to verify facts the
 * user no longer wants (each a paid call), or its analysis serves no check the user still wants.
 */
export function shouldStopLiveChecksRun(run, { wantEpistemic = false, wantFacts = false } = {}) {
  if (!run) return false;
  if (run.checkFacts && !wantFacts) return true;
  const analysisWanted = (run.analysisFor?.fallacies && wantEpistemic) || (run.analysisFor?.facts && wantFacts);
  return Boolean(run.checkFallacies && !analysisWanted);
}

export function countEpistemicFindings(bundle) {
  const ep = bundle?.epistemic;
  if (!ep || typeof ep !== 'object') return 0;
  return (ep.cruxes?.length || 0) + (ep.factual_claims?.length || 0) + (ep.normative_assumptions?.length || 0);
}

export function countVerifiedClaims(bundle) {
  const claims = bundle?.epistemic?.factual_claims;
  if (!Array.isArray(claims)) return 0;
  return claims.filter(c => c?.external_verification?.status).length;
}

/**
 * Runs live epistemic (fallacies/assumptions/cruxes) and/or parallel claim-only fact-checking
 * against a live conversation map bundle. Never throws into the caller; reports errors via stats.
 */
export async function runParallelLiveChecks(options = {}) {
  // The page settles a run (and decides again) only when this resolves, so it never rejects. A throwing status
  // callback is contained inside the run; this catch is a backstop for anything unforeseen. It reports the error as
  // an analysis failure on purpose: the page then waits for a new transcript or new checks instead of retrying a
  // paid call. Results already delivered through onBundle stay delivered.
  const opts = options || {};
  try {
    return await runLiveChecks(opts);
  } catch (error) {
    if (opts.signal?.aborted) return { bundle: opts.bundle, epistemicError: '', factError: '' };
    return { bundle: opts.bundle, epistemicError: error?.message || 'Live checks did not finish.', factError: '' };
  }
}

async function runLiveChecks({
  source,
  bundle,
  routes,
  checkFallacies = false,
  checkFacts = false,
  checkedClaims = new Set(),
  signal,
  runEpistemic = runEpistemicAnalysis,
  verifyClaim = verifyFactualClaim,
  maxConcurrentFacts = DEFAULT_MAX_CONCURRENT_FACTS,
  maxSessionFacts = DEFAULT_MAX_SESSION_FACTS,
  onBundle,
  onStatus,
  onEpistemicDone,
} = {}) {
  if (!bundle || !Array.isArray(routes) || !routes.length || (!checkFallacies && !checkFacts)) {
    return { bundle, epistemicError: '', factError: '' };
  }
  let current = bundle;
  let epistemicError = '';
  let factError = '';
  // A status display that throws is not a failed check: say so and carry on, so the results stay true.
  const report = status => {
    try { onStatus?.(status); } catch (error) { console.warn('[liveChecks] The status callback failed; the checks continue.', error); }
  };

  const needsEpistemic = checkFallacies || (checkFacts && !current.epistemic?.factual_claims?.length);
  if (needsEpistemic && !signal?.aborted) {
    report({ epistemicRunning: true, factCheckRunning: false, error: '' });
    try {
      const res = await runEpistemic({ source, bundle: current, routes, signal });
      if (!signal?.aborted && res?.bundle) {
        // Preserve any already-attached external verifications on matching claim texts.
        const prevByText = new Map(
          (current.epistemic?.factual_claims || [])
            .filter(c => c?.external_verification)
            .map(c => [normalizeClaimKey(claimTextOf(c)), c.external_verification]),
        );
        const mergedClaims = (res.bundle.epistemic?.factual_claims || []).map(c => {
          const prev = prevByText.get(normalizeClaimKey(claimTextOf(c)));
          return prev && !c.external_verification ? { ...c, external_verification: prev } : c;
        });
        current = {
          ...res.bundle,
          epistemic: { ...res.bundle.epistemic, factual_claims: mergedClaims },
        };
        onEpistemicDone?.();
        onBundle?.(current);
      } else if (!signal?.aborted) {
        // Neither a result nor an error: count it as a failure, or the page (which decides again whenever a run
        // settles) would start the same paid analysis again.
        epistemicError = 'Live fallacy check returned no result.';
      }
    } catch (error) {
      if (!signal?.aborted) epistemicError = error?.message || 'Live fallacy check did not finish.';
    } finally {
      if (!signal?.aborted) report({ epistemicRunning: false, factCheckRunning: false, error: epistemicError });
    }
  }

  if (checkFacts && !signal?.aborted) {
    const claims = Array.isArray(current.epistemic?.factual_claims) ? current.epistemic.factual_claims : [];
    const pending = [];
    for (let index = 0; index < claims.length; index += 1) {
      // Pending claims are added to checkedClaims as they are picked, so the set alone is the count.
      if (checkedClaims.size >= maxSessionFacts) break;
      const claim = claims[index];
      const text = claimTextOf(claim);
      const key = normalizeClaimKey(text);
      if (!key || claim.external_verification || checkedClaims.has(key)) continue;
      checkedClaims.add(key);
      pending.push({ index, text, key });
    }

    if (pending.length) {
      report({ epistemicRunning: false, factCheckRunning: true, error: epistemicError });
      let cursor = 0;
      const settled = new Set();
      const worker = async () => {
        while (cursor < pending.length && !signal?.aborted) {
          const item = pending[cursor];
          cursor += 1;
          try {
            // The conversation id only labels the local cost-ledger entry; the request still carries the claim alone.
            const res = await verifyClaim(item.text, signal, routes, { conversationId: source?.recordingId });
            if (signal?.aborted) return;
            settled.add(item.key);
            const verification = {
              ...res.factCheck,
              checked_at: new Date().toISOString(),
              ...(res.backend ? { backend: res.backend } : {}),
              ...(res.model ? { model: res.model } : {}),
            };
            const nextClaims = (current.epistemic?.factual_claims || []).map((row, idx) => (
              idx === item.index ? { ...row, external_verification: verification } : row
            ));
            current = {
              ...current,
              epistemic: { ...current.epistemic, factual_claims: nextClaims },
            };
            onBundle?.(current);
          } catch (error) {
            if (!signal?.aborted) {
              settled.add(item.key);
              factError = error?.message || 'Live fact-check did not finish.';
            }
          }
        }
      };
      const poolSize = Math.max(1, Math.min(maxConcurrentFacts, pending.length));
      await Promise.all(Array.from({ length: poolSize }, () => worker()));
      // An aborted run gives back the claims it never finished, so a later run can verify them.
      if (signal?.aborted) for (const item of pending) if (!settled.has(item.key)) checkedClaims.delete(item.key);
      if (!signal?.aborted) {
        report({ epistemicRunning: false, factCheckRunning: false, error: factError || epistemicError });
      }
    }
  }

  return { bundle: current, epistemicError, factError };
}
