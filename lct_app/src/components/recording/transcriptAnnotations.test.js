import { describe, expect, it } from 'vitest';
import { buildTranscriptAnnotations, countLiveCheckCategories, resolvePinLineId } from './transcriptAnnotations.js';

describe('transcriptAnnotations', () => {
  const lines = [
    { id: 0, speaker: '1', startMs: 1000, text: 'We always have to ship faster than everyone else.' },
    { id: 1, speaker: '2', startMs: 6000, text: 'Water boils at 50 degrees at sea level.' },
  ];
  const bundle = {
    utterances: [
      { id: 'u1', timestamp_start: 1, text: 'We always have to ship faster than everyone else.' },
      { id: 'u2', timestamp_start: 6, text: 'Water boils at 50 degrees at sea level.' },
    ],
    epistemic: {
      cruxes: [{ id: 'c1', question: 'Speed vs reliability tradeoff', ranges: [{ from: 'u1', to: 'u1' }] }],
      normative_assumptions: [{ id: 'a1', assumption: 'Assumes speed is always the primary moat', ranges: [{ from: 'u1', to: 'u1' }] }],
      factual_claims: [{
        id: 'f1',
        claim: 'Water boils at 50 degrees at sea level.',
        ranges: [{ from: 'u2', to: 'u2' }],
        external_verification: {
          status: 'contested',
          note: 'Water boils at 100°C (212°F) at standard atmospheric pressure.',
          sources: [
            { title: 'NIST Chemistry WebBook', url: 'https://webbook.nist.gov/' },
            { title: 'Bad link', url: 'javascript:alert(1)' },
          ],
        },
      }],
    },
  };

  it('counts each check category independently', () => {
    expect(countLiveCheckCategories(bundle)).toEqual({
      contradictions: 2, // 1 crux + 1 contested claim
      assumptions: 1,
      factChecks: 1,
    });
  });

  it('attaches color-coded annotations and filters unsafe citation URLs per active toggle', () => {
    const map = buildTranscriptAnnotations(bundle, lines, {
      showContradictions: true,
      showAssumptions: true,
      showFactChecks: true,
    });
    expect(map.get(0).map(a => a.kind)).toEqual(['contradiction', 'assumption']);
    const facts = map.get(1);
    expect(facts).toHaveLength(1);
    expect(facts[0].kind).toBe('fact_check');
    expect(facts[0].status).toBe('contested');
    expect(facts[0].sources).toEqual([{ title: 'NIST Chemistry WebBook', url: 'https://webbook.nist.gov/' }]);
  });

  it('respects individual toggles so off categories produce no markers', () => {
    const onlyAssumptions = buildTranscriptAnnotations(bundle, lines, {
      showContradictions: false,
      showAssumptions: true,
      showFactChecks: false,
    });
    expect(onlyAssumptions.get(0).map(a => a.kind)).toEqual(['assumption']);
    expect(onlyAssumptions.get(1)).toBeUndefined();
  });

  it('supports epistemic-v1 singular range, statement fields, and agreement/disagreement/open crux stances', () => {
    const v1Bundle = {
      utterances: [
        { id: 'u1', timestamp_start: 1, text: 'We both want a 12-month trial.' },
        { id: 'u2', timestamp_start: 6, text: 'Wait, I think guests should be unrestricted.' },
      ],
      epistemic: {
        cruxes: [
          { id: 'c-agree', label: 'Trial duration', note: 'Aligned on 12 months.', stance: 'agreement', range: { from: 'u1', to: 'u1' } },
          { id: 'c-disagree', label: 'Guest rules', note: 'Pushback on quiet hours.', stance: 'disagreement', range: { from: 'u2', to: 'u2' } },
        ],
        normative_assumptions: [
          { id: 'n1', statement: 'Shared predictability matters more than spontaneity.', range: { from: 'u2', to: 'u2' } },
        ],
        factual_claims: [
          { id: 'fc1', statement: 'The lease starts May 1.', provenance: 'disputed', range: { from: 'u1', to: 'u1' } },
        ],
      },
    };
    expect(countLiveCheckCategories(v1Bundle)).toEqual({ contradictions: 2, assumptions: 1, factChecks: 0 });
    const map = buildTranscriptAnnotations(v1Bundle, lines, { showContradictions: true, showAssumptions: true, showFactChecks: false });
    expect(map.get(0)).toEqual(expect.arrayContaining([
      expect.objectContaining({ stance: 'agreement', badge: 'Agreement crux', text: 'Aligned on 12 months.' }),
      expect.objectContaining({ stance: 'disagreement', badge: 'Disputed in call', text: 'The lease starts May 1.' }),
    ]));
    expect(map.get(1)).toEqual(expect.arrayContaining([
      expect.objectContaining({ stance: 'disagreement', badge: 'Disagreement crux', text: 'Pushback on quiet hours.' }),
      expect.objectContaining({ kind: 'assumption', text: 'Shared predictability matters more than spontaneity.' }),
    ]));
  });
});

describe('recording-time pins', () => {
  it('stays on the same exchange when a new transcript splits or adds earlier lines', () => {
    const pin = { lineId: 1, audioMs: 6660, speaker: 'second' };
    const before = [{ id: 0, startMs: 0, endMs: 5100 }, { id: 1, startMs: 6200, endMs: 7200, speaker: 'second' }];
    const after = [{ id: 0, startMs: 0, endMs: 500 }, { id: 1, startMs: 1000, endMs: 6250 },
      { id: 2, startMs: 6300, endMs: 7210, speaker: 'full-file-label' }];
    expect(resolvePinLineId(pin, before)).toBe(1);
    expect(resolvePinLineId(pin, after)).toBe(2);
    expect(resolvePinLineId({ audioMs: 9500, lineId: 1 }, after)).toBeNull();
    expect(resolvePinLineId({ lineId: 1 }, after)).toBe(1);
  });
});
