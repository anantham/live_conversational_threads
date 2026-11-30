# Opening a map again never replaces an edited copy without asking

- **Date:** 2026-12-01
- **Status:** Proposed. The rule (an edited copy is never replaced silently) was set for this work on 2026-12-01; the
  record is accepted when its PR merges.
- **Group:** integration

## Issue

This browser's library held one copy per conversation id, and every opening that is remembered wrote the incoming map
over it. Opening the same `.threads` file or `?src=` link again lost the reader's changes (speaker names, reactions,
boundary edits, paid claim checks). So did a plain reload after opening a file from the Library, because the file
travels in the browser's history entry. The page said "Saved on this device" meanwhile, and the loss cannot be undone.

## Decision

1. **The library decides, in one transaction** (`openThreadsArtifact`): compare the incoming map with what is stored,
   then write or not. The viewer shows a map only after that answer.
2. **Each copy remembers the versions it stands for**: a fingerprint of the map it was opened from, and of each version
   that was declined for it. The same version again shows the saved copy, with a line that says so and a way to the file.
   Apart from those it remembers the content it was opened with (`opened`), which is how a change is known.
3. **Another version is a question, and nothing is written until it is answered.** Keep my copy (first, focused), keep
   both, or replace my copy (asks once more). Closing the page answers nothing and loses nothing.
4. **"Keep both" gives the version its own record** (an id no other copy ever had; shown as "(copy 2)"). Edits go to the
   copy that is shown. Each copy has an `instance`, so an edit in one tab does not land on what another tab stored under
   the same id after a removal or a replacement; it goes beside that. Replacing checks, in its own transaction, that the
   copy is still the one the question was about.
5. **A copy from before this rule has no known version**, so opening its file again is a question once.
6. **The library failing, or not answering in eight seconds, does not hold a map back.** It opens, the page says that it
   is not saved, and a later edit is stored beside whatever is there.
7. **A refresh from Drive and the import page's save follow the same rule.** The import page still replaces the map it
   saved itself, unless that copy was changed since.

## Alternatives

- *Change the address to the saved copy after opening.* Fixes reload only; the file or link opened again still overwrites.
- *Compare times or an "edited" flag instead of contents.* Neither is in the records that already exist, and a flag must
  be set by every present and future way of editing. A fingerprint needs no cooperation from the editors.
- *Merge the two versions.* There is no common identity for edits to merge by, and a wrong merge is silent.
- *A key of each copy's own in a new database version.* Cleaner, but a migration of the only copy of the reader's work.

## Consequences

- A map is shown one library round trip later (a few ms here). A large map is fingerprinted on each opening.
- A fingerprint says that two maps are equal, not which is newer. The question says "different", not "newer".
- A map whose `conversation_id` is missing gets its id from its contents, so another version of it is another map.
- Two tabs editing one copy from different starting points still replace each other's edits (`library-save-order.md`).
- After-action: when the owner has met the question a few times, check whether "keep both" is ever chosen.

Intent and tests: `lct_app/tests/intent/reopen-keeps-edited-copy.md`.
