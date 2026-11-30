# PR #289, the M5 as default on the tailnet: review record

- **Reviewed:** `f9dd4bb9..9696273d`, 2026-11-30, by a fresh-context Claude agent that was given the requirements and the
  code, not the author's conclusions. Same family as the author, so it does **not** meet the independent-family gate.
- **Independent family:** not done. Gemini through Antigravity answered 429 "Individual quota reached" (resets in about
  81 h) on a code-only packet (sha256 `129008ff…`, 85 KB, no text sent back). Grok 4.5 returned nothing in 120 s.

| # | Finding | Severity | Decision |
|---|---|---|---|
| 1 | With Soniox closed Start never asks, so a recording is audio only, and an audio-only dialog that was cancelled sticks | blocking | Fixed. Start asks unless the person chose audio only; the mode Start found is kept apart from the person's choice |
| 2 | Turning transcription off during Start's wait is ignored and recording starts | blocking | Fixed. The switch is disabled during the wait, and the mode is decided after it |
| 3 | Import page says "Your file has not been sent" during a run when the order changes | should-fix | Fixed |
| 4 | A ticked import permission is cleared by an answer that changes nothing it named | should-fix | Fixed. The answer lives in its own context |
| 5 | `navigator.connection` "change" restarts the question without limit | should-fix | Fixed. Not listened to |
| 6 | Privacy text unconditional, and silent about files and about not asking twice | should-fix | Fixed |
| 7 | A stale saved address hides its own cause and remedy | should-fix | Fixed. Named, with "Use the default address" |
| 8 | Settings says "Checking" when nothing is asked, and "did not answer" when it was never asked | should-fix | Fixed |
| 9 | A drop that moves nothing, a tick before the answer, or an answer during editing corrupts the list | should-fix | Fixed, except a click in the very moment rows change after the first answer |
| 10 | 14 mutations survive | should-fix | Tests added; all 14 and 19 others now turn a test red |
| 11 | Leaving the page does not stop the question | minor | Fixed |
| 12 | "One prompt per browser" is not always true; a non-canonical build address makes leaving the field a choice | minor | Text corrected; compared in canonical form |
