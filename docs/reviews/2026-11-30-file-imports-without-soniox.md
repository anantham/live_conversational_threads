# Imports without Soniox: review record

Reviewed `d82e6093..28b7d932` (plus one 2-line edit), 2026-11-30, by a fresh-context Claude agent given the requirements and
the code. Same family as the author, so it does **not** meet the independent-family gate. The fixes below have not
been reviewed again. Independent family: not done (Gemini 429, resets about 3 December; Grok gave no answer).

| # | Finding | Severity | Decision |
|---|---|---|---|
| 1 | An original left out of the saved copy is not mentioned on the page or when reopened; a replay would lose its audio the same way | blocking | Fixed. Shown, with a retry, and remembered; only a file marked as the user's own may be left out |
| 2 | "Add a key" does not put the engine in the order, and then the advice disappears | blocking | Fixed. Names the engine to turn on, or where to add and turn one on |
| 3 | A long, fast conversation exceeds the transcript file's 8,192 passages and the map request's 512 KiB | should-fix | Fixed. One person's consecutive sentences are joined above 1,500 passages |
| 4 | Nine mutations of consent and key loading survive | should-fix | Tests added; all nine now turn a test red |
| 5 | OpenAI's refusal of a file of unknown length ends the chain without its limit | should-fix | Fixed for refusals. Server errors and timeouts still end it, now stated in Privacy |
| 6 | Gemini and OpenRouter list 4 h; a reply that ends early is shown and cached as whole | should-fix | Fixed. One hour; a transcript that ends well before the file warns and is not reused |
| 7 | A write failure other than "full" still costs the transcript | should-fix | Fixed |
| 8 | A slow small write drops the audio for good | should-fix | Fixed. Retry stores it |
| 9 | A stalled 413 reply ignores the deadline and Skip | should-fix | Fixed |
| 10 | An impossible length refuses the file; 512 MiB to the byte is refused by the server | minor | Fixed |
| 11 | The wait is too short for very low bitrates of unknown length | minor | Fixed |
| 12 | Stale or false text | minor | Fixed, except a comment in `main.swift` (logged) |
