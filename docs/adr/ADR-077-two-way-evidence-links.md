# ADR-077 — Two-way evidence links between transcript and map

22 December 2026 · Accepted (owner decision 6, 2026-12-22). Group: presentation and generation.

## Issue

Owner ruling: "we need links between raw transcripts and summaries and back, so its two way links."
Two requirements follow. (i) Every link, thread and summary the Site's map shows must be backed by
cited transcript evidence. (ii) A reader can go from a summary or node to the exact lines it cites,
and from any transcript line to every summary or node that cites it.

## State before this decision (main at `dfa7e5e9`)

| Map element | Evidence before | Enforced by |
|---|---|---|
| Chunk (tier 1) | `source_ref.utterance_ids`, at least one, every id must exist | `recordingThreads.js` (`node_evidence`) |
| Idea / topic / theme / arc | union of primary children (`parentEvidence.js`); may be empty | not required |
| `source_excerpt` | must be a substring of a cited utterance | `node_excerpt` |
| Thread step | `evidence_utterance_ids`, every id must exist | `threadsArtifact.js` |
| **Link (edge)** | **none**: id, endpoints and type only | — |
| Executive summary | none | — |

Navigation before: node → transcript existed (NodeDetail "Source" buttons call
`openSourcePassage`, which highlights the cited run in the Passages list or seeks the YouTube
player). Transcript → map did not exist: no passage said which nodes cite it. Relations in
NodeDetail said "no direct turn citation" for every generated link.

## Decision

1. **A link stays only where a quote supports it** (`src/services/cloud/linkEvidence.js`, rule
   `quote-both-endpoints-v1`). The generated edge schema requires `evidence`: entries
   `{endpoint: "from" | "to", utterance_id, quote}`. A link is kept only if both endpoints are
   quoted, each quote is copied exactly, occurs once in its utterance, is at least 3 non-space
   characters, and the utterance belongs to that endpoint's own evidence. Otherwise the link
   alone is **dropped**, never the map, and the count is stored on the artifact
   (`link_evidence: {rule, kept, dropped}`) and always logged by the Worker (`unquoted_links`).
   A kept link stores `{node_id, utterance_id, quote, start, end}` with exact offsets, and a
   saved map re-validates in that form. Structural edge errors still reject as before.
2. **Transcript → map.** `citationIndex.js` maps each utterance to the nodes whose evidence
   includes it (lowest tier first, gap placeholders excluded) and the link quotes taken from it.
   Each cited passage in the text and YouTube source panels shows a small amber-dot marker,
   "cited · N", collapsed by default. Opening it lists the citing nodes and quoted links; choosing
   one selects the node on the graph, or focuses it in Discussion in other views.
3. **Map → transcript for links.** NodeDetail lists each link's quotes; a quote opens the exact
   turn it was taken from.

## Positions considered

- *Reject the whole map when one link lacks a quote* (the 2026-09 relation reviewer rejected the
  whole response). Rejected here: a paid map would be lost for one unsupported cross-link, and
  links are the least load-bearing part of the map. Dropping and counting keeps the evidence rule
  strict without that cost.
- *Allow utterance ids without a quote for links.* Rejected: an id says where, not what; a quote
  is checkable by a reader in one glance, which is the point of "traceable to the utterance".
- *Show citations on every passage inline.* Rejected (drill, don't dump): a long call would
  repeat five tier names under every turn.

## Consequences and limits

- Older saved maps keep their links; the viewer shows them as before ("no direct turn
  citation"). Only maps generated after this change are filtered.
- Higher-tier nodes may still have no evidence when they have no children (for example a detail
  stub topic that received no chunks). They are not dropped; this is a known remaining gap.
- The executive summary is still uncited. Citing it needs its own schema field and is left for a
  later decision.
- Link counts per map are expected to fall. The `link_evidence` counts let the owner see by how
  much before deciding whether the prompt needs work.

Related: ADR-073 (laminar evidence backbone), `docs/plans` 2026-09-07 interleaved memory (origin of
the quote-both-endpoints idea), DESIGN.md principles "traceable to the utterance" and
"drill, don't dump".
