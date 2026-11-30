# Test intent: ranked evidence on landscape cards

UX fix plan (5 November review), "Rank the evidence": show the few lines that best support a
node's summary, with filler left out and the full passage one step away. Owner approved the
rule below on 2026-11-27.

## The rule (no model calls)

1. Candidates are exactly the lines the card's passages open to (`sourceVisitsById`): the lines a
   node cites (`source_ref.utterance_ids`, else legacy `utterance_ids`), or, for a node that cites
   none of its own, the lines its descendants cite.
2. Lines of five words or fewer are left out. The number is `BACKCHANNEL_WORDS` from
   `mapStructure.js`, which uses it for something else: there it counts the words of all of a chunk's
   lines together, and only to report backchannel chunks. The ranker applies it to one line at a
   time. Words are counted as `mapStructure.js` counts them (split on spaces, so "that’s" is one
   word), except that fillers such as "um" and "uh" don't count.
3. Lines are ranked by, in order:
   - salience: core, then supporting or unmarked, then aside. A line's salience is the best among
     the marked nodes in the card's subtree (the card included) that cite it, each node taking the
     nearest mark at or above it. Generated maps mark topics, and generated parents repeat their
     topics' citations, so an arc card still ranks by its topics' salience;
   - how many of the node's title and summary words they share;
   - length, up to 40 words (a longer line usually carries more of the point).
   Ties keep transcript order.
4. Lines next to an already chosen line (within two turns) are skipped on a first pass, so the
   picks come from different stretches when the node has them. If that pass finds fewer lines than
   the limit, the best remaining lines fill the gap, even near a chosen line: the owner asked for
   the top three, and spreading is a preference, not a reason to show fewer.
5. The chosen lines are shown in transcript order, verbatim.

## Behaviour to test

- A node that cites only filler shows no key lines, and nothing breaks.
- Filler and backchannel lines never appear, even when they are the only lines that mention a
  summary word.
- A line from a core topic outranks a line from an aside topic that shares more summary words.
- On maps without salience, summary overlap decides.
- An upper-tier node with no citations of its own gets lines from its descendants.
- Picks are spread out: two adjacent strong lines don't both appear when a third, distant line exists.
- Output is in transcript order and is at most the limit.
- Untrusted input (cycles in parent links, missing utterances, non-string text, values whose
  string conversion throws) does not throw.
- A line cited by both an aside and a core topic ranks as core, whatever order the topics are walked in.
- On a generated arc (citations derived upward by `deriveParentEvidence`), a core topic's line still
  outranks an aside's.
- Legacy top-level `utterance_ids` give key lines, as they give passages.
- The candidate lines are exactly the lines the card's passages open to, also when citations sit at
  several tiers.
- Contractions count as one word and an emoji counts as one (as in `mapStructure.js`); plurals
  match their singular ("rates", "houses", "buses", "statuses", "classes", "stories"); two-letter
  title terms ("AI") count; common false folds are avoided ("notes" is not "not", "uses" is not
  "us"). A final "s" comes off unless the letter before it is an "s"; "es" also comes off, but only
  after s, x, z, ch, sh or o; "ies" also becomes "y". A fold that lands on a stopword is dropped, and
  a stopword never folds. Plural folding is a heuristic and will miss some irregular words; it only
  orders lines that tie on salience.
- Speaker names come from the viewer's display-name Map; only string names render.
- On a card, the lines show in the detail area with speaker and time, and each opens the passage at
  that line through the existing `onOpenVisit`.
- Each clause of the rule is pinned on its own, one thing deciding at a time: core, supporting and
  aside in that order; unmarked level with supporting; the nearest mark wins; overlap before length;
  length up to exactly 40 words; transcript order on a full tie; five words dropped and six kept; one
  or two turns apart skipped and three taken, on either side of every chosen line; the fill takes the
  best remaining line; three by default.

## When a card shows them (owner approved 2026-11-29)

- **At rest** a card has no key lines in the page: no space, no tab stop, nothing read out. A card is at
  rest unless the pointer is on it, focus is in it, the arrow keys picked it, or it shows its detail at
  rest anyway (a lone card, or one an active lens matched).
- **One exception, for space only.** While the pointer is on the cards' area, a card that was open since
  it came there keeps its lines' space after closing, with `visibility: hidden`: no tab stop, nothing
  read out. Otherwise a card stacked below would move from under the pointer. It goes when the pointer
  leaves the area or the cards change.
- **Closing.** A card that focus opened closes when focus leaves it, unless the pointer is on it. One
  the arrow keys picked closes when they pick another, when the pointer goes to another card or leaves
  this one, when focus moves anywhere, or when it is no longer on screen (a page, a level, the
  Timeline). Arrow-key navigation is untouched: it goes on
  from the card it was on (`hoveredId`), open or not.
- **Focus is read from the document, not inferred from blur**, since a focused control that is removed,
  hidden or disabled reports none (the "+2 visits" expander, a claim's buttons, the boundary menu). A
  removed one is noticed before the next draw, a hidden or disabled one just after it. Known gap: a
  pointer that jumps off the card within about 10 to 20 ms of clicking a control that removes itself
  leaves the card open until it next crosses the cards (ISSUES.md, 2026-11-29).
- **Opening and closing never take focus away.** Lines close only in a card that does not hold focus:
  the pointer or arrow keys going elsewhere, a focus change within the card, or the window losing focus
  leave them open. Focus can still be lost to the page for other reasons, as on main: a control that
  removes itself, drilling or paging. The card then closes as if focus had left it.
- **Keyboard order.** Focusing the title opens them; Tab reaches them after the title and before the
  passages, and Shift+Tab from the next card reaches them too.
- **Pointing at a card never moves it, and closing a card never moves what the pointer is on.** While a
  reader has a card open, the stage keeps its resting top and grows downward, and kept space covers
  closing. It centres itself again when the cards, the lens or the stage's size change, and takes the
  resting top again if the size comes back while the card is still open. Not covered: in a stacked
  stage, opening a card above the pointer with the arrow keys or focus pushes the pointed card down by
  the lines' height (ISSUES.md, 2026-11-29).
- **Without hover** (`hover: none`) they sit behind a "Key lines" button with `aria-expanded`, closed at
  first on every card, a lone one or a lens match included. Taps and focus on the card don't open them;
  only the button does, and focus stays on it. A card with no key lines has no button.
- **`LiveConversationGraph` shows none** (`showKeyLines={false}`): its `onOpenVisit` only selects the
  idea, so a line could not open its source. Six pages render it: recording, meeting, audio import,
  transcript import, YouTube import and the replay trial. Their passage timestamps stay.

Not testable in jsdom, checked in Chromium instead: that focus really leaves a control in a closed menu
or a disabled one, where Tab goes from a removed control, and that nothing moves under the pointer.
