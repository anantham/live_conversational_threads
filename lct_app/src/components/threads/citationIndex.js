// Test intent: lct_app/tests/intent/two-way-evidence-links.md (ADR-077)
// The transcript → map direction: for each utterance, the nodes and links that cite it.

const TIER = ['', 'chunk', 'idea', 'topic', 'theme', 'arc'];
const text = value => String(value ?? '').trim();

function citedIds(node) {
  if (Array.isArray(node?.provenance_utterance_ids)) return node.provenance_utterance_ids;
  return Array.isArray(node?.source_ref?.utterance_ids) ? node.source_ref.utterance_ids : [];
}

/**
 * Map of utterance id → { nodes, links }. Nodes come lowest tier first (the most specific claim
 * leads; its parents follow), so the reader drills outward rather than facing every tier at once.
 * "Uncovered turns" placeholders are not claims and never count as citing a turn.
 */
export function buildCitationIndex(nodes = [], edges = []) {
  const index = new Map();
  const entry = id => {
    const key = text(id);
    if (!index.has(key)) index.set(key, { nodes: [], links: [] });
    return index.get(key);
  };
  const names = new Map();
  for (const node of Array.isArray(nodes) ? nodes : []) {
    const id = text(node?.id);
    if (!id) continue;
    const level = Number(node.semantic_level ?? node.level) || 0;
    names.set(id, text(node.node_name) || id);
    if (node.generated_gap) continue;
    for (const utteranceId of new Set(citedIds(node).map(text).filter(Boolean))) {
      entry(utteranceId).nodes.push({ id, name: names.get(id), level, tier: TIER[level] || 'node' });
    }
  }
  for (const edge of Array.isArray(edges) ? edges : []) {
    for (const citation of Array.isArray(edge?.evidence) ? edge.evidence : []) {
      const utteranceId = text(citation?.utterance_id);
      if (!utteranceId || typeof citation.quote !== 'string') continue;
      entry(utteranceId).links.push({ id: text(edge.id), relation: text(edge.relation_type), quote: citation.quote,
        nodeId: text(citation.node_id), from: names.get(text(edge.from_node_id)) || text(edge.from_node_id),
        to: names.get(text(edge.to_node_id)) || text(edge.to_node_id) });
    }
  }
  for (const value of index.values()) value.nodes.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  return index;
}
