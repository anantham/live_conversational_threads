import { explicitEdgeKind } from "../../services/edgeContract";

const NONE_HERE = "No direct semantic links at this level";

/** A relationship between cards: neither time order nor parent/child grouping. */
function isSemanticLink(edge) {
  const relation = String(edge?.relation_type ?? "").trim().toLowerCase();
  return Boolean(relation) && relation !== "member_of" && explicitEdgeKind(edge) === "semantic";
}

/**
 * Why a focused card shows no links. "This card has none" is only true of a map
 * whose links were looked for; `argument_topology` in the artifact records that.
 *
 * The links in the map outrank the marker. `not_run` covers maps nobody asked
 * for links and single-pass maps whose maker writes its own; `failed` also
 * covers a scan that never started; and an edit can remove every link a
 * `complete` scan found. So each sentence claims no more than the two together show.
 */
export function noLinksMessage({ semanticEdges, argumentTopology, projectionLimited = false }) {
  if (projectionLimited) return "Links at this level could not be drawn";
  // Views that do not supply the canonical list (live meetings, old maps) cannot tell.
  if (!Array.isArray(semanticEdges)) return NONE_HERE;

  const status = argumentTopology?.status;
  const partly = status === "incomplete" || status === "partial";
  if (semanticEdges.some(isSemanticLink)) {
    return partly ? "No direct links here; the link scan did not complete" : NONE_HERE;
  }
  if (status === "not_run") return "No links in this map; no link scan was run";
  if (partly || status === "failed") return "No links in this map; the link scan did not complete";
  if (status === "complete" && !argumentTopology.semantic_edge_count) return "The link scan found no links in this map";
  return "No links in this map";
}
