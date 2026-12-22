// Test intent: lct_app/tests/intent/two-way-evidence-links.md (ADR-077)
// A link between two map nodes is kept only where an exact quote from each endpoint's own
// cited turns supports it. Idea from the 2026-09 relation review (both endpoints, exact and
// uniquely occurring quotes); rewritten for the Site's generated maps.

export const LINK_EVIDENCE_RULE = 'quote-both-endpoints-v1';
const MAX_CITATIONS = 6;
const MIN_QUOTE_CHARS = 3;
const MAX_QUOTE_CHARS = 400;

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Exact, uniquely occurring position of `quote` in `text`, or null. */
function uniqueSpan(text, quote) {
  if (typeof text !== 'string' || typeof quote !== 'string') return null;
  if (quote.trim().length < MIN_QUOTE_CHARS || quote.length > MAX_QUOTE_CHARS) return null;
  const start = text.indexOf(quote);
  if (start < 0 || text.indexOf(quote, start + 1) >= 0) return null;
  return { start, end: start + quote.length };
}

/**
 * Citations of one edge as stored on a kept link, or null when the edge is not quote-supported.
 * A citation names its endpoint as `endpoint: 'from' | 'to'` (generated wire form, since node ids
 * are local to a tier there) or `node_id` (stored form, so a saved map re-validates).
 */
function supportedCitations(edge, nodeById, utteranceById) {
  if (!Array.isArray(edge.evidence) || !edge.evidence.length || edge.evidence.length > MAX_CITATIONS) return null;
  const endpoints = { from: edge.from_node_id, to: edge.to_node_id };
  const cited = new Set(), seen = new Set(), kept = [];
  for (const citation of edge.evidence) {
    if (!object(citation)) return null;
    const nodeId = citation.endpoint != null ? endpoints[citation.endpoint] : citation.node_id;
    if (nodeId !== edge.from_node_id && nodeId !== edge.to_node_id) return null;
    const node = nodeById.get(nodeId);
    const utteranceId = citation.utterance_id;
    if (!node?.source_ref.utterance_ids.includes(utteranceId)) return null;
    const span = uniqueSpan(utteranceById.get(utteranceId)?.text, citation.quote);
    if (!span) return null;
    const key = `${nodeId}\u0000${utteranceId}\u0000${span.start}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cited.add(nodeId);
    kept.push({ node_id: nodeId, utterance_id: utteranceId, quote: citation.quote, ...span });
  }
  return cited.has(edge.from_node_id) && cited.has(edge.to_node_id) ? kept : null;
}

/**
 * Keep only quote-supported links. `edges` are already structurally valid (shape, endpoints);
 * nodes carry their final evidence (`source_ref.utterance_ids`, parents derived).
 * Unsupported links are dropped and counted, never silently: the caller logs `dropped`.
 */
export function retainQuoteSupportedLinks(rawEdges, edges, nodes, utterances) {
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const utteranceById = new Map(utterances.map(row => [row.id, row]));
  const kept = [];
  edges.forEach((edge, index) => {
    const evidence = supportedCitations({ ...edge, evidence: rawEdges[index]?.evidence }, nodeById, utteranceById);
    if (evidence) kept.push({ ...edge, evidence });
  });
  return { edges: kept, linkEvidence: { rule: LINK_EVIDENCE_RULE, kept: kept.length, dropped: edges.length - kept.length } };
}
