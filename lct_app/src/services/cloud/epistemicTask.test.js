import { describe, expect, it } from 'vitest';
import { EPISTEMIC_FORMAT, epistemicFromGeneratedText } from './epistemicTask.js';
import { DETAIL_FORMAT, detailNestedSchema, SKELETON_PROMPT } from './generationTasks.js';
import { expandTaskGeneration } from './rangeGeneration.js';
import { expandGenerationHierarchy } from './generationHierarchy.js';

const utteranceIds = ['utterance-0001', 'utterance-0002', 'utterance-0003'];

describe('epistemicTask', () => {
  it('parses valid cruxes, factual claims, and normative assumptions while dropping bad ranges and unknown nodes', () => {
    const content = JSON.stringify({
      format: EPISTEMIC_FORMAT,
      cruxes: [
        {
          node_id: '3:co-living',
          label: 'Solo funding vs shared buy-in',
          note: 'Whether financial constraints are a blocker or a catalyst for shared ownership.',
          provenance: 'stated',
          range: { from: 'utterance-0001', to: 'utterance-0002' },
        },
        {
          node_id: '3:missing-node',
          label: 'Should be dropped',
          note: 'Unknown node.',
          provenance: 'stated',
          range: { from: 'utterance-0001', to: 'utterance-0001' },
        },
      ],
      factual_claims: [
        {
          node_id: '3:co-living',
          statement: 'Retreat begins on the 25th.',
          provenance: 'disputed',
          range: { from: 'utterance-0002', to: 'utterance-0003' },
        },
        {
          node_id: '3:co-living',
          statement: 'Bad range claim.',
          provenance: 'stated',
          range: { from: 'utterance-9999', to: 'utterance-9999' },
        },
      ],
      normative_assumptions: [
        {
          node_id: '3:co-living',
          statement: 'Shared responsibility builds deeper community than solo sponsorship.',
          note: 'Implicit value behind preferring co-ownership.',
          provenance: 'stated',
          range: { from: 'utterance-0001', to: 'utterance-0003' },
        },
      ],
    });

    const parsed = epistemicFromGeneratedText(utteranceIds, content, ['3:co-living']);
    expect(parsed.cruxes).toHaveLength(1);
    expect(parsed.cruxes[0]).toMatchObject({
      node_id: '3:co-living',
      label: 'Solo funding vs shared buy-in',
      provenance: 'stated',
      stance: 'open',
      utterance_ids: ['utterance-0001', 'utterance-0002'],
    });
    expect(parsed.factual_claims).toHaveLength(1);
    expect(parsed.factual_claims[0]).toMatchObject({
      node_id: '3:co-living',
      statement: 'Retreat begins on the 25th.',
      provenance: 'disputed',
      utterance_ids: ['utterance-0002', 'utterance-0003'],
    });
    expect(parsed.normative_assumptions).toHaveLength(1);
    expect(parsed.unknownNodes).toBe(1);
    expect(parsed.droppedRanges).toBe(1);
    expect(parsed.malformed).toBe(0);
  });

  it('preserves explicit agreement/disagreement/open crux stances and defaults disputed cruxes to disagreement', () => {
    const content = JSON.stringify({
      format: EPISTEMIC_FORMAT,
      cruxes: [
        {
          node_id: '3:co-living',
          label: 'Shared lease length',
          note: 'Both agreed on a 12-month trial.',
          provenance: 'stated',
          stance: 'agreement',
          range: { from: 'utterance-0001', to: 'utterance-0001' },
        },
        {
          node_id: '3:co-living',
          label: 'Guest policy',
          note: 'Explicit pushback on quiet hours.',
          provenance: 'disputed',
          range: { from: 'utterance-0002', to: 'utterance-0003' },
        },
      ],
      factual_claims: [],
      normative_assumptions: [],
    });
    const parsed = epistemicFromGeneratedText(utteranceIds, content, ['3:co-living']);
    expect(parsed.cruxes.map(c => c.stance)).toEqual(['agreement', 'disagreement']);
  });
});

describe('detail stopping rule & nested schema compatibility', () => {
  it('encodes the stopping rule in SKELETON_PROMPT, builds per-segment nested detail schemas, and allows skipped levels in hierarchy expansion', () => {
    expect(SKELETON_PROMPT).toContain('Stopping rule:');
    const nested = detailNestedSchema(['logistics']);
    expect(nested.properties.ideas.items.properties.topic_id.anyOf[0].enum).toEqual(['logistics']);

    const detailReply = {
      hierarchy_format: DETAIL_FORMAT,
      nodes: [
        {
          id: 'cab-decision',
          semantic_level: 1,
          semantic_type: 'chunk',
          node_name: 'Book the cab for 6 PM',
          summary: 'Quick agreement on departure time.',
          source_range: { from: 'utterance-0001', to: 'utterance-0002' },
          parent_id: { semantic_level: 3, id: 'logistics' },
          secondary_parent_ids: [],
        },
      ],
      edges: [],
      boundary_notes: [],
    };

    const expanded = expandTaskGeneration(detailReply, utteranceIds, {
      topics: [{ id: 'logistics', node_name: 'Logistics', summary: 'Travel timing.' }],
    });
    const validated = expandGenerationHierarchy(expanded.graph);
    const chunk = validated.nodes.find(n => n.id === '1:cab-decision');
    expect(chunk.parent_id).toBe('3:logistics');
  });
});
