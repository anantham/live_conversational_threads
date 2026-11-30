// Test intent:
// - Each background pass replaces only the field it owns, and keeps every other field of the latest map.
// - A claim check for a claim that is no longer in the map returns null, so the caller can say so.
import { describe, expect, it } from 'vitest';
import { findClaimIndex, withClaimEvidence, withEpistemic, withNewAuditSignals } from './bundleFieldMerge.js';

const latest = {
  conversation_id: 'map-1',
  reaction_markers: [{ id: 'rx-1' }],
  audit_signals: [{ id: 's1' }],
  epistemic: { cruxes: [], normative_assumptions: [], factual_claims: [{ id: 'c1', note: 'One.' }, { id: 2, note: 'Two.' }] },
};

describe('bundleFieldMerge', () => {
  it('replaces only the epistemic field', () => {
    const lenses = { cruxes: [{ id: 'x' }], normative_assumptions: [], factual_claims: [] };
    expect(withEpistemic(latest, lenses)).toEqual({ ...latest, epistemic: lenses });
    expect(withEpistemic(null, lenses)).toBeNull();
  });

  it('adds audit signals and keeps the ones already there', () => {
    expect(withNewAuditSignals(latest, [{ id: 's2' }])).toEqual({ ...latest, audit_signals: [{ id: 's1' }, { id: 's2' }] });
    expect(withNewAuditSignals({ conversation_id: 'map-1' }, undefined).audit_signals).toEqual([]);
    expect(withNewAuditSignals(null, [])).toBeNull();
  });

  it('tells claims with one id apart by the text that was sent, and matches none when it cannot', () => {
    const twins = { epistemic: { factual_claims: [{ id: 'c', note: 'One.' }, { id: 'c', statement: ' Two. ' }] } };
    expect(withClaimEvidence(twins, 'c', { claim_sent: 'Two.' }).epistemic.factual_claims.map(c => Boolean(c.external_evidence))).toEqual([false, true]);
    expect(findClaimIndex(twins, 'c', 'Three.')).toBe(-1);
    // A twin with no written text was shown, and sent, as its quote, so text cannot say which one was meant.
    const quoted = { epistemic: { factual_claims: [{ id: 'c', utterance_ids: ['u1'] }, { id: 'c', note: 'The garden needs water.' }] } };
    expect(findClaimIndex(quoted, 'c', 'The garden needs water.')).toBe(-1);
    expect(findClaimIndex(quoted, 'c', '')).toBe(-1);
    // One id match is not enough when the text says it is a different claim.
    expect(findClaimIndex(latest, 'c1', 'Two.')).toBe(-1);
    // A claim with no written text was sent as its quote, which the claim itself does not hold.
    expect(findClaimIndex({ epistemic: { factual_claims: [{ id: 'q' }] } }, 'q', 'A quote.')).toBe(0);
    expect(findClaimIndex({ epistemic: { factual_claims: [{ id: 'c', note: 'One.' }, { id: 'c', note: 'One.' }] } }, 'c', 'One.')).toBe(-1);
  });

  it('attaches evidence to one claim, matching numeric and string ids, and keeps the rest', () => {
    const evidence = { status: 'supported' };
    const updated = withClaimEvidence(latest, '2', evidence);
    expect(updated.epistemic.factual_claims).toEqual([{ id: 'c1', note: 'One.' }, { id: 2, note: 'Two.', external_evidence: evidence }]);
    expect(updated.reaction_markers).toBe(latest.reaction_markers);
    expect(updated.audit_signals).toBe(latest.audit_signals);
  });

  it('returns null when the claims were re-analysed since the check started', () => {
    const analysed = { ...latest, epistemic: { ...latest.epistemic, analyzed_at: '2026-11-27T01:00:00Z' } };
    expect(withClaimEvidence(analysed, 'c1', {}, { analyzedAt: '2026-11-27T01:00:00Z' })).not.toBeNull();
    expect(withClaimEvidence(analysed, 'c1', {}, { analyzedAt: '2026-11-26T09:00:00Z' })).toBeNull();
    // Without the option there is nothing to compare against, so no re-analysis check is made.
    expect(withClaimEvidence(analysed, 'c1', {})).not.toBeNull();
  });

  it('returns null when the claim is gone', () => {
    expect(withClaimEvidence(latest, 'c9', {})).toBeNull();
    expect(withClaimEvidence({ conversation_id: 'map-1' }, 'c1', {})).toBeNull();
    expect(withClaimEvidence(null, 'c1', {})).toBeNull();
  });
});
