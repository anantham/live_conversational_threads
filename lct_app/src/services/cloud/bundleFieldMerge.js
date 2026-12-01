// Background passes over a finished map (epistemic lenses, the map audit, an external claim check)
// each own one field of the bundle. They finish against the bundle as it was when they started, so
// applying their whole result would throw away anything the user changed meanwhile: an audit, a
// boundary correction, a reaction, or another pass that landed first. Callers merge only the owned
// field onto the latest bundle, after checking that the latest bundle is still the same map.

/** The epistemic pass owns `bundle.epistemic`. */
export function withEpistemic(latest, epistemic) {
  if (!latest) return latest;
  return { ...latest, epistemic };
}

/**
 * A map audit adds findings; it never replaces the list, because the user may have decided earlier
 * findings while it ran.
 */
export function withNewAuditSignals(latest, added) {
  if (!latest) return latest;
  const signals = Array.isArray(latest.audit_signals) ? latest.audit_signals : [];
  return { ...latest, audit_signals: [...signals, ...(Array.isArray(added) ? added : [])] };
}

const drawing = bundle => JSON.stringify([bundle?.conversation_id, bundle?.full_transcript, (bundle?.edges || []).map(e => [e.id, e.from_node_id, e.to_node_id, e.relation_type]),
  (bundle?.graph_data || []).map(n => [n.id, n.semantic_level, n.node_name, n.summary || '', n.parent_id || null, n.source_ref?.utterance_ids || []])]);

/**
 * Stop rebuilds the map on screen from its nodes and edges, to mark it complete. What other passes and the user
 * added (cruxes, claims and their fact checks, audit findings) is still true of it, so it moves over. A map that
 * draws anything else, even of the same words, gets nothing: findings name the nodes of the map they were made on.
 */
export function withCarriedFindings(previous, next) {
  if (!previous || !next || drawing(previous) !== drawing(next)) return next;
  const missing = Object.keys(previous).filter(key => !Object.hasOwn(next, key));
  return missing.length ? { ...next, ...Object.fromEntries(missing.map(key => [key, previous[key]])) } : next;
}

const claimText = claim => String(claim?.note || claim?.statement || '').trim();

/**
 * The position of the one claim this id and text name, or -1. Maps saved before ids were unique can hold
 * several claims with one id; the text that was sent tells them apart, and if it cannot, none matches. A
 * claim with no written text is sent as its quote, which it does not hold, so only a lone id matches it,
 * and text tells claims with one id apart only when each of them has some.
 */
export function findClaimIndex(bundle, claimId, text) {
  const claims = bundle?.epistemic?.factual_claims;
  if (!Array.isArray(claims)) return -1;
  const sent = String(text || '').trim();
  const matches = claims.flatMap((claim, i) => (String(claim.id) === String(claimId) ? [i] : []));
  if (matches.length === 1 && (!sent || !claimText(claims[matches[0]]))) return matches[0];
  if (matches.length > 1 && matches.some(i => !claimText(claims[i]))) return -1;
  const exact = matches.filter(i => claimText(claims[i]) === sent);
  return exact.length === 1 ? exact[0] : -1;
}

/**
 * An external claim check owns one claim's `external_evidence`. Returns null when the claim is no
 * longer in the latest bundle, when it cannot be told apart from another (`evidence.claim_sent` is
 * compared), or when the claims were re-analysed since the check started (pass the `analyzed_at` seen
 * then): a new analysis may reuse the id for a different claim. The caller can then say so instead of
 * saving a result attached to the wrong claim or to nothing.
 */
export function withClaimEvidence(latest, claimId, evidence, options) {
  const index = findClaimIndex(latest, claimId, evidence?.claim_sent);
  if (index < 0) return null;
  if (options && 'analyzedAt' in options && latest.epistemic.analyzed_at !== options.analyzedAt) return null;
  return {
    ...latest,
    epistemic: {
      ...latest.epistemic,
      factual_claims: latest.epistemic.factual_claims.map((c, i) => (i === index ? { ...c, external_evidence: evidence } : c)),
    },
  };
}
