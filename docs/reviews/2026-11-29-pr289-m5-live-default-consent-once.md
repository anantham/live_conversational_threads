# PR #289 review record: M5 live default and the once-only recording dialog

- Date: 2026-11-29 IST
- Author family: Anthropic (Claude).
- **Independent-family review: did not run.** The merge gate in `AGENTS.md` is not met by this record.

## Attempts at an independent review

| Reviewer | Route | Result |
|---|---|---|
| Gemini 4 Hydrogen (High) | Antigravity 1.5.20, `agy --mode plan --model gemini-4-hydrogen-high`, packet on stdin | 429 "Individual quota reached", resets in about 102 hours. Exit 0, empty output. |
| Gemini 4 Argon (High) | same, `gemini-4-argon-high` | 429, same message. Exit 3, empty output. |
| Gemini 3.8 Flash (High) | same, `gemini-3.8-flash-high` | 429, same message. Exit 3, empty output. |
| Grok 4.5 | `grok-review -m grok-4.5` | 402 "Grok Build usage balance exhausted". Empty output. |

Packet: a review brief, `git diff` of the code, tests, test intents and the decision-record amendment, and the
changed regions of `SitesNewConversation.jsx`. Code only; checked for secrets. First packet sha256
`a490109e…` (98,115 bytes, sent to Gemini Hydrogen only); second `f7eb309f…` (101,543 bytes, after two fixes
of my own, sent to the other three). Nothing came back from any of them.

## What was reviewed instead

1. **The author's own second pass**, before the first commit. Two defects, both fixed with a test that fails
   without the fix:
   - Settings saved in another tab (new in this PR) could change the M5 address while the dialog was open,
     so the recording would have gone to an address the dialog did not name. The address is now fixed when
     Start is pressed.
   - The double-press flag was cleared only when the start settled. An unanswered microphone prompt
     followed by Stop would have blocked every later recording. It is now also cleared when the first stage
     arrives.
2. **A fresh-context Claude review** of commits `731321be..58751d5f` from a frozen snapshot (changed files in
   full, their dependencies, and the diff), with no access to the author's reasoning. Same family as the
   author, so it is an extra net and not the gate. Verdict: no path found that sends audio to a destination
   the dialog or the stored agreement did not cover; three should-fix and six minor findings.

| # | Finding | Severity given | Decision |
|---|---|---|---|
| 1 | Once the page moves to the M5 at Soniox's limit, nothing checks Soniox again, so it stays on the M5 until reload; this PR made that reachable after a failed Soniox start too | should-fix | Accepted. `SonioxLimitWatch` keeps the Soniox check running while another provider is shown. |
| 2 | Agreeing to "or to Soniox if that server cannot be reached" was stored as agreement to Soniox, so a later switch to Soniox as the main provider would not ask | should-fix | Accepted. The fallback is its own destination, `soniox:fallback`; `soniox` covers it, not the reverse. |
| 3 | Agreement is keyed by the M5 address, but the address was shown only inside the closed disclosure | should-fix | Accepted. The sentence names the server's host and port. |
| 4 | The M5 token was read when the dialog was confirmed, while the address was fixed when Start was pressed | minor | Accepted. The token is fixed with the address. |
| 5 | An endpoint test result in Settings stayed on screen after another tab saved a different address | minor | Accepted. The result is dropped when the saved address changes from outside. |
| 6 | A dialog naming Soniox stayed open after Soniox closed when the M5 kept transcription available | minor | Accepted. It closes; Start asks again about the available provider. |
| 7 | If `begin` returns at its guard, the dialog stays with a dead Start button (trigger not confirmed) | minor | Accepted in part. The dialog now closes on confirm whatever `begin` does. No test: no trigger was found. |
| 8 | Start pressed before the Soniox status has loaded plans the M5 (pre-existing) | minor | Not changed. Logged in `ISSUES.md`. |
| 9 | "You are asked once in this browser" is false when storage is blocked | minor | Not changed. Logged in `ISSUES.md`. |

Test findings: a title that claimed a case its body did not cover (retitled); a title that overstated what an
M5 start test proves (retitled: the microphone is refused, so it shows the server was chosen and Soniox was
not contacted, not that audio was uploaded); the frozen-address test re-renders the context instead of
sending a `storage` event (kept, and now says so; the listener itself is tested in
`SitesRuntimeSettings.test.jsx`); no cases for a cleared store or another storage area (added); the recording
page tests did not pin `VITE_STT_EDGE_URL` (pinned).

Checked and found sound by that reviewer: the address the agreement names and the address the session and its
health probe use resolve to the same server for empty, valid and invalid input; the provider, fallback and
address reach the session unchanged on both the direct and the dialog path; unreadable, malformed or
other-version storage is never agreement; the double-press flag cannot stick or clear early enough to start
two sessions; evidence and metrics of one provider are not shown under another; the storage listener has no
stale closure and no save loop, and a typed address draft survives a sync.

Each accepted fix has a test, and each was broken on purpose to see the test fail (eight more mutations,
twenty in all for this PR).
