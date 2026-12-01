// The lens pass works on a recording and cites its passages by the numbers createRecordingTranscript gives them
// (utterance-0001, utterance-0002, ...). The map viewer holds a finished map instead. This builds a recording
// whose passages are the map's own, one for one, and translates between the map's passage ids and those numbers:
// for the nodes that are offered, and for the findings that come back.
// Test intent: lct_app/tests/intent/lens-passages.md (ThreadsViewer.lensPassages.test.jsx).
import { createRecordingTranscript } from './recordingTranscript.js';

const FINDINGS = ['cruxes', 'factual_claims', 'normative_assumptions'];

/**
 * { source, bundle, restore } for runEpistemicAnalysis({ source, bundle }): `bundle` is the map with numbered
 * passages, for the request only, and restore() puts the map's own passage ids back into what it returned.
 */
export function viewerLensRequest(map) {
  const rows = Array.isArray(map.utterances) ? map.utterances : [];
  const source = {
    recordingId: String(map.conversation_id || 'viewer-map').slice(0, 80),
    startedAt: Date.now(),
    complete: true,
    // One label per passage, as a detail segment does (glanceDetailPipeline.js): two neighbours under one label
    // would be sent as one passage, and every later number would be off. The model is not given speakers, so no
    // name or id is needed.
    finalTokens: rows.map((row, index) => ({
      text: (index ? '\n' : '') + String(row.text || '').trim(),
      speaker: `turn-${index + 1}`,
      startMs: Number.isFinite(row.timestamp_start) ? Math.round(row.timestamp_start * 1000) : null,
      endMs: Number.isFinite(row.timestamp_end) ? Math.round(row.timestamp_end * 1000) : null,
    })),
  };
  const numbers = createRecordingTranscript(source).document.utterances.map(passage => passage.id);
  // Never a guess: a finding on the wrong words is worse than none.
  if (numbers.length !== rows.length) throw new Error('The passages of this map could not be matched for the analysis. Nothing was sent.');
  const numberOf = new Map(rows.map((row, index) => [String(row.id), numbers[index]]));
  const idOf = new Map(numbers.map((number, index) => [number, rows[index].id]));
  const numbered = node => (Array.isArray(node?.source_ref?.utterance_ids)
    ? { ...node, source_ref: { ...node.source_ref, utterance_ids: node.source_ref.utterance_ids.map(id => numberOf.get(String(id))).filter(Boolean) } }
    : node);
  const bundle = { ...map, utterances: rows.map((row, index) => ({ ...row, id: numbers[index] })),
    graph_data: Array.isArray(map.graph_data) ? map.graph_data.map(numbered) : map.graph_data };
  const restore = epistemic => ({ ...epistemic, ...Object.fromEntries(FINDINGS.map(kind => [kind,
    (epistemic[kind] || []).map(finding => ({ ...finding, utterance_ids: (finding.utterance_ids || []).map(number => idOf.get(number)).filter(id => id != null) }))])) });
  return { source, bundle, restore };
}
