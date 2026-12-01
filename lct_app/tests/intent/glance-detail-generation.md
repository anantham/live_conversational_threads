# Glance → detail generation (2026-11-25)

- One whole-conversation call (task `skeleton`) writes arcs, themes and topics; topics cite one or more
  utterance ranges, so a subject the conversation returns to is one topic over separate stretches.
- Detail calls (task `detail`) map chunks and ideas for segments built from whole topics (sized by
  words, not clock); ideas file under the segment's real topics, which the server adds as stubs.
- Merged evidence flows up from primary children only: chunk ⊆ idea ⊆ topic ⊆ theme ⊆ arc, and a
  detailed topic's evidence is exactly its chunks.
- Nothing is silently dropped: uncovered turns become explicit nodes; boundary notes (missed topic,
  wrong boundary, unfiled) and skeleton-vs-detail boundary shifts are recorded in `audit_signals`.
- A truncated detail segment is halved (depth 2); `detail: 'none'` returns the skeleton, and
  `expandTopicDetail` details one topic on demand.
- Non-adjacent same-speaker turns in a segment never merge (one utterance per turn, asserted at merge).
- The overview is re-asked at most once (2026-11-27, from the finer-maps study): a structural refusal
  is asked again with the refused rule named (a second refusal fails the map; provider failures and
  truncation are not re-asked); an accepted overview whose topics leave turns out is asked again with
  those turns named, the reply leaving fewer turns out is kept, and any still left out stay under the
  "Uncovered turns" placeholder (also when the re-ask fails). A re-ask is paced like a detail call and
  a 429 admission refusal waits and tries again.
- The first accepted overview reaches the page before its coverage re-ask (2026-11-29): the same skeleton fields, once.
  A kept second reply replaces it whole; a kept first one is not emitted again. Detail starts only after the
  re-ask settles, on the kept overview. A cancel in the pacing wait, the 429 backoff or the call rejects with an
  AbortError that carries the first overview.
- An overview that arrives after the cancel (owner, 2026-11-30): with detail on it is kept as the stopped run's partial map
  (one skeleton event, then an AbortError that carries it) and nothing is sent on it, not even a coverage re-ask. With
  `detail: 'none'` it is not used, or the run would end as if it had not been stopped. A coverage re-ask answered after the
  cancel is never used: the first overview is kept. No map, the finished one included, is given to the page after the panel is gone.
  No call starts for a cancelled run. A cancelled pacing or admission wait ends at once. "Overview done in" times the whole step: waits, refused calls, re-ask.
- The import page shows that first overview while the re-ask runs, says so, and starts nothing on it (no audit,
  publishing or epistemic pass). A cancel keeps it and says it is kept. A replacement restarts the live canvas,
  and names streamed by a reply that is not kept are dropped. Before a run, the consent line says the
  transcript may be sent again and that a refused request may go to another model or to the next provider listed, for
  every detail choice, and the run still waits for consent.
- Wherever a run stops, the page says what is true (2026-11-29): before this run's overview, "before the overview
  finished" at 0%; after the overview and before the first detail call, "before detail started" with the overview
  kept, at 10%; from the first detail call, the count of topic groups. An earlier run's map never counts.
- What a refused overview streamed leaves the list and the live canvas at once, before the wait for its re-ask. When
  the re-ask is refused too, its names go as well (2026-11-30). A re-ask that ends in a provider error, a cut-off
  reply or a cancel keeps them, as a first call does.
- A run stopped once the coverage re-ask was sent, by a cancel or otherwise, drops the names that reply streamed. A stop
  before it was sent keeps the first overview's names, and a stopped detail run keeps its own (2026-11-30).
- Only a replacement restarts the canvas: the view chosen while names stream stays when the first overview arrives.
- Every overview call has its own admission budget. A coverage re-ask that runs out of it keeps the first overview.
  A shared-budget refusal (`budget_limit`, `budget_busy`) is not waited out on an overview: it ends the first
  overview at once, and on a coverage re-ask it keeps the first overview.
  The wait reported for a 429 is the one really waited, also when the pacing gap is longer than the backoff.
- Which errors are re-asked, retried or final is also checked with the errors the real browser client builds.
