# Two-way evidence links (2026-12-22, ADR-077)

Generation rule (links only where a quote supports them):
- A generated edge is kept only when it cites BOTH endpoints, each with an exact quote that occurs
  exactly once in one utterance belonging to that endpoint's evidence. Anything else (no evidence,
  a paraphrase, an ambiguous quote, a turn outside the endpoint's evidence, one side only) drops
  that edge, never the whole map, and the drop is counted (`link_evidence.dropped`) and logged.
- A kept edge carries its citations as `{ node_id, utterance_id, quote, start, end }`, where
  `text.slice(start, end) === quote`; re-validating a saved artifact accepts that stored form.
- Malformed edges are still rejected with the existing rules (shape before evidence).

Two-way navigation:
- Node → transcript already exists (NodeDetail "Source" buttons, `openSourcePassage`); a link's
  quotes now open the exact turn they cite.
- Transcript → map: every passage that a node or link cites shows a calm "cited" indicator; it is
  collapsed by default (drill, don't dump) and expands to the citing nodes (lowest tier first) and
  links, each selecting that node on the map.
- A passage nobody cites shows no indicator, and an artifact without node evidence shows none.
