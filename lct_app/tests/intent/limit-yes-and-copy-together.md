# The recording limit, the yes to map words and the saved-copy question, together

Three changes of 2026-12-01 meet on one page and in one browser library (`recording-says-its-limit.md`,
`tests/intent/map-words-permission.md` at the repository root, `reopen-keeps-edited-copy.md`). None may cover or skip another.

- The recording dialog says the limit and asks both questions, and all of it can be reached at 320 px. When only the question
  about maps is open, the limit is still said.
- After a no, no words go out for a map: not while recording, not at the stop the limit makes, not on Pause, Resume or a
  second recording.
- After a yes, a map that is under way when the limit ends the recording goes only to the recipients of that yes, and the
  limit is said in the footer while it is being made and when it failed.
- Opening the map of a recording ("Explore map") is not opening a file: the question about a saved copy does not come, and
  the edited copy of the same conversation in the library stays as it is.
