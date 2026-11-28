import { describe, expect, it, vi } from 'vitest';
import { countEpistemicFindings, countVerifiedClaims, runParallelLiveChecks } from './liveChecksRunner.js';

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
    expect(verifyClaim).toHaveBeenCalledWith('The Eiffel Tower is in Paris.', undefined, routes);
    expect(countVerifiedClaims(res.bundle)).toBe(1);
  });
});
