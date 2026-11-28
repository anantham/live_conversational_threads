// Test intent:
// - Orchestrates parallel, non-blocking live fallacy/crux (epistemic-v1) and claim-only
//   external fact-check runs alongside live conversation mapping.
// - Deduplicates checked claims so each claim is verified at most once per session, bounds
//   concurrent fact-check requests (default 2) and total checks per session (default 12),
//   and never lets a check failure interrupt recording or mapping.

import { runEpistemicAnalysis } from './epistemicPipeline.js';
import { verifyFactualClaim } from './openRouterClient.js';

const DEFAULT_MAX_CONCURRENT_FACTS = 2;
const DEFAULT_MAX_SESSION_FACTS = 12;

function normalizeClaimKey(text) {
  return String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function claimTextOf(claim) {
  return String(claim?.statement || claim?.claim || '').trim();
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
export async function runParallelLiveChecks({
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
} = {}) {
  if (!bundle || !Array.isArray(routes) || !routes.length || (!checkFallacies && !checkFacts)) {
    return { bundle, epistemicError: '', factError: '' };
  }
  let current = bundle;
  let epistemicError = '';
  let factError = '';

  const needsEpistemic = checkFallacies || (checkFacts && !current.epistemic?.factual_claims?.length);
  if (needsEpistemic && !signal?.aborted) {
    onStatus?.({ epistemicRunning: true, factCheckRunning: false, error: '' });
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
        onBundle?.(current);
      }
    } catch (error) {
      if (!signal?.aborted) epistemicError = error?.message || 'Live fallacy check did not finish.';
    } finally {
      if (!signal?.aborted) onStatus?.({ epistemicRunning: false, factCheckRunning: false, error: epistemicError });
    }
  }

  if (checkFacts && !signal?.aborted) {
    const claims = Array.isArray(current.epistemic?.factual_claims) ? current.epistemic.factual_claims : [];
    const pending = [];
    for (let index = 0; index < claims.length; index += 1) {
      if (checkedClaims.size + pending.length >= maxSessionFacts) break;
      const claim = claims[index];
      const text = claimTextOf(claim);
      const key = normalizeClaimKey(text);
      if (!key || claim.external_verification || checkedClaims.has(key)) continue;
      checkedClaims.add(key);
      pending.push({ index, text, key });
    }

    if (pending.length) {
      onStatus?.({ epistemicRunning: false, factCheckRunning: true, error: epistemicError });
      let cursor = 0;
      const worker = async () => {
        while (cursor < pending.length && !signal?.aborted) {
          const item = pending[cursor];
          cursor += 1;
          try {
            const res = await verifyClaim(item.text, signal, routes);
            if (signal?.aborted) return;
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
            if (!signal?.aborted) factError = error?.message || 'Live fact-check did not finish.';
          }
        }
      };
      const poolSize = Math.max(1, Math.min(maxConcurrentFacts, pending.length));
      await Promise.all(Array.from({ length: poolSize }, () => worker()));
      if (!signal?.aborted) {
        onStatus?.({ epistemicRunning: false, factCheckRunning: false, error: factError || epistemicError });
      }
    }
  }

  return { bundle: current, epistemicError, factError };
}
