# ADR-073: Glance → detail generation on a laminar evidence backbone, with second-family audit

- Status: proposed (implemented on branch `claude/claude-map-failure-details`, 2026-11-25; awaiting live run and review)
- Group: data / generation
- Date: 2026-11-25

## Issue
A 93-minute Meet import failed at window 1 of 7: Claude stopped at 12,000 of 12,000 output tokens
(Anthropic `req_011ChNrTYYP6D7aVojqdY98S`). The prompt made every parent repeat all its children's
utterance IDs. Fixed 15-minute windows also produced seven independent readings, so the top tiers
(arcs, themes) described windows, not the conversation, which defeats zooming out.

## Decision
1. **Evidence is a laminar backbone.** Chunks cite one contiguous utterance range; every higher node's
   evidence is the union of its primary children's (child ⊆ parent; siblings disjoint). Secondary parents
   are cross-links that never widen evidence. A subject the conversation returns to is one node whose
   evidence is a union of separate stretches. Ranges on higher tiers are ignored and counted.
2. **Glance, then detail.** One call over the whole transcript writes arcs, themes and topics (topics cite
   one or more ranges), salience (core / supporting / aside) and an ASR glossary. Detail calls fill chunks
   and ideas for segments built from whole topics (word budget, not clock), filed under the glance's own
   topic ids, with an escape hatch (missed_topic, wrong_boundary, unfiled). Detail can run for all topics,
   core topics, none, or one topic on demand.
3. **Nothing is silently dropped.** Uncovered turns become explicit placeholders (excluded from coverage).
   Boundary notes, unfiled ideas and glance-vs-detail boundary shifts go to `audit_signals`.
4. **Semantic audit by another family.** The auditor reads spans independently first, then maps each point
   to a node or marks it missed; contradictions and name splits are listed. Findings keep their evidence
   and the owner's accept/dismiss decision; owner flags are labelled false positives.

## Positions considered
- Raise the output cap (16,384): treats the symptom; still repeats IDs; still seven readings.
- Smaller fixed windows: fewer truncations, more fragmented top tiers.
- Single-interval topics: break on callbacks (swallow the middle or split one subject in two).
- Numeric salience weights: models are poorly calibrated on scalars; a three-level tag plus counted turns is
  more honest.

## Consequences
- The saved `.threads` format is unchanged (ranges are expanded before saving); new optional fields:
  node `salience`, node `generated_gap`, bundle `glossary`, bundle `audit_signals`.
- The evidence-mismatch warning no longer fires for generated maps (parents contain their children by
  construction); authored maps are still counted.
- Privacy: the glance sends the whole transcript once to the map provider; the audit sends only the
  chosen spans plus node names and summaries to a second company, under its own consent naming that
  provider and the time spans.
- Cost: the transcript is read about twice (glance + detail), output is smaller; one extra call per import,
  plus audit calls when run.

## Open questions
- Viewer: one jump link per return to a revisited topic; flag buttons (irrelevant, misfiled) on nodes.
- Cross-run ledger of audit outcomes (precision/recall across conversations), beyond each file.
- Long recordings beyond one context window need a glance over overlapping windows plus a merge.
- Whether detail should send a short skeleton context of neighbouring topics.

## Review after one month
Compare audit recall (represented / independent points) and boundary-shift rates against the windowed maps.

## Addendum — 2026-11-27: review fixes to the detail pipeline (code aligned to this ADR)
- **Higher-tier ranges in the overview.** Decision 1 says ranges on higher tiers are ignored and counted.
  The overview path refused a theme or arc that cited a range (`node_evidence/range_shape`), and an overview
  refusal ends the run, so a cosmetic extra (Claude's schema variant cannot enforce `maxItems: 0`) cost the
  whole import. The code now follows the decision: such ranges are ignored, counted in the overview's
  coverage (`higherTierRangesIgnored`) and named in the activity log. Other overview refusals still end the
  run: without a skeleton there is nothing to detail or keep, so this is unchanged by design.
- **Nested topics.** A topic whose turns another topic already claims (nested or wholly overlapped) is now
  offered as a segment topic wherever its turns are sent, and judged on what the model files under it
  (turns it loses are a `boundary_shift`). Previously it was left out of every segment, kept turns another
  topic's chunks covered, and could be detailed again on demand. Expanding a topic with no turns left now
  says so. Limit: under `detail: 'core'`, a non-core topic nested in a core one is not offered.
- **Split segments** start without the parent's re-ask note and with their own re-ask and admission budgets.
- **Admission retries** now wait (doubling, capped at 30 s) until they cover the Worker's stale-attempt
  cutoff (`STALE_ATTEMPT_MS`, 300 s), the longest a stuck or refused attempt can hold a concurrent slot;
  before, five linear retries gave up after 30 s.
- **Merging.** A detail result that cannot be merged fails its own segment and is left out; other
  segments' details, including calls still in flight, stay in the partial map.

## Addendum — 2026-11-29: the overview is re-asked once, and a usable first overview is shown before that (PR #281)
The text above is left as written. Where this addendum differs, it replaces it.
- **Refused overview.** The 2026-11-27 addendum says other overview refusals still end the run, unchanged by
  design. That no longer holds: a structural refusal is asked once more with the refused rule named. A second
  refusal, a truncated reply or a provider failure still ends the run.
- **Overview that leaves turns out.** When the first reply is accepted but its topics leave turns uncovered, it
  is asked once more with those turns named. The reply that leaves fewer turns out is kept, the first on a tie;
  what is still uncovered stays under the placeholder (decision 3). A failed second reply keeps the first.
  There is at most one re-ask per overview, so an overview accepted after a refusal is not asked again.
- **Early display.** The first accepted overview is sent to the page before its coverage re-ask, which can wait
  for pacing and, when the Worker keeps refusing admission, at least 300 s. A cancel from then on rejects with an
  AbortError carrying that overview, and the page keeps it, as it keeps a cancelled detail run's partial map.
  Detail starts only when the re-ask has settled, on the kept overview. A second overview replaces the first
  whole; the live canvas restarts at its top level then, because node ids of the two overviews are unrelated.
- **Privacy.** "The glance sends the whole transcript once to the map provider" no longer holds. Each overview
  ask sends the whole transcript: once, or twice when there is a re-ask. Within one ask the Worker may offer it
  to the next configured route or model when a provider refuses the request (as before this addendum), so more
  than one configured provider can receive it. A call the Worker refuses at admission (429) reaches no provider.
  The import page's consent line now says the transcript may go a second time.
- **Cost.** "The transcript is read about twice (glance + detail)" is now up to three times, counting the
  re-ask, before the epistemic pass. How often a re-ask fires or helps on real models has not been measured.

## Second addendum — 2026-11-29: review fixes to the overview re-ask (PR #281)
The text above is left as written. Where this addendum differs, it replaces it.
- **Privacy.** The import page's consent line now reads "the whole transcript for the overview, and again if the
  first reply is rejected or leaves turns out[, then the turns of each topic group for detail, then the whole
  transcript once more with the finished map for the cruxes, claims and assumptions lenses]. If a provider refuses a
  request, the same content goes to the next one listed." (owner's wording; the bracketed part only when detail is
  on). The Worker's fallback applies to the overview, detail and lens requests alike. The line is not exact in some
  cases; `ISSUES.md` (2026-11-29) lists them.
- **Refused overview.** The pipeline emits `glance_refused` before the refusal re-ask, so the page drops what the
  refused reply streamed at once. It does not change status or progress. (2026-11-30: also emitted when the re-ask is
  refused, before the run fails.)
- **Stopping.** A stop after the overview settled and before the first detail call now says that the overview is
  kept, at 10%. It said "before the overview finished", at 0%.
- **Not changed: the admission wait at the shared limit.** A 429 on an overview call is still retried for about
  300 s when the shared limit is reached, because the Worker's reply cannot be told from a busy Site (`ISSUES.md`).
- **Shared budget.** `main` (#294) gave the shared budget its own 429 codes while this PR was open. The overview
  retry does not wait them out: `budget_limit` and `budget_busy` end the overview at once, as on `main`, and a
  coverage re-ask they refuse keeps the first overview. Whether `budget_busy` should wait is open (`ISSUES.md`).

## Third addendum — 2026-11-30: the consent line's last sentence
The sentence quoted in the second addendum's Privacy point is replaced by "If a provider refuses a request, the same
content may go to another model or to the next provider listed." (owner's wording). The old one said the content
always goes on, and did not name another model of the same provider. What is sent has not changed. The other cases
in which the line is not exact (`ISSUES.md`, 2026-11-29) still stand.
