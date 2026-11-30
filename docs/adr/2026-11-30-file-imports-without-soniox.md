# Imported audio files never go to Soniox, and may be up to 4 hours long

- **Date:** 2026-11-30
- **Status:** Proposed. The rule is the owner's of 2026-11-30; the record is accepted when its PR merges. It replaces
  the Soniox and 20 MiB / five-minute parts of `docs/plans/2026-10-20-cloud-audio-import.md`.
- **Group:** integration

## Issue

An imported file was decoded in the tab and streamed to Soniox, so it was held to the Site's live session limit
(300 s on the live Site), and every engine, the owner's own M5 included, was held to 20 MiB. The owner: "5 mins
is too low, dont se soniox for uploaded files, rather use other options and keep limit closer to 2 hrs or 4".

## Decision

1. **No import reaches Soniox**: not first, not as a fallback, not from a saved order, not with a personal key. The
   import page no longer asks Soniox's status, so a closed or failing Soniox cannot block an import. Live
   recording is unchanged. A transcript that Soniox made earlier may still be reused from this browser.
2. **The engines are the saved speech order without Soniox and without engines that have no key.** When that leaves
   nothing, the M5. The page shows the list and the agreement names the same list; nobody else is tried.
3. **Each engine has its own limit, checked before anything is sent** (`importEngines.js`): M5 512 MiB and 4 hours
   (the server's own limits, less 64 KiB for the form around the file), OpenAI 25 MB and 1,400 s, Gemini 14 MiB,
   OpenRouter 20 MiB, and one hour for those two. The hour is this app's: it waits 180 s for them, and the model
   writes the whole transcript in one reply. An engine that cannot take the
   file is left out of the list and of the agreement, with the reason. When none can, Start stays off and the page
   says what to do. An unknown length is left to the engine, and so is one that
   cannot be right (under 4 kbit/s: a streamed WAV can report 37 hours). OpenAI's refusal of such a file hands it on.
4. **The M5 wait** is a minute, plus a tenth of the audio's length, plus the upload at 512 KiB/s: 25 min for 4 hours
   of small audio, 42 min for 512 MiB. An unknown length is taken from the size, as if it were 8 kbit/s.
5. **Large files are streamed, not read.** The M5 path neither decodes nor buffers the file. Files over 64 MiB are not
   hashed, so their transcripts are not reused. The browser copy of the original gets more time to be written.
   When it cannot be stored, for any reason but a newer copy in another tab, the transcript and the map are saved
   without it, the page says so (also when it is reopened) and offers to try again. The original is the
   user's own file. A recording's audio exists nowhere else, so that still fails and waits for a retry.
6. **A long transcript stays usable.** The M5 returns one passage per sentence; a fast four-hour conversation has more
   than the 8,192 a transcript file may hold, and a map request over its 512 KiB. Above 1,500 passages one person's
   consecutive sentences are joined into passages of at most 30 s. No word, speaker change or end is lost.
7. **A transcript that ends well before the file** (more than 10 % and a minute) is shown with a warning and not
   reused, because an engine can stop early without saying so.
8. **A browser with no Tailscale and no key** is told that no other engine is set up in it and what to do: connect, or
   which engine to turn on if its key is already saved, or where to add one.

## Positions considered

- **Splitting longer files for OpenAI, Gemini and OpenRouter** is a second change. Their speaker labels restart in
  each piece, and a missing piece must not pass for a whole transcript. Until then they refuse up front.
- **Adding the M5 to every order.** Rejected: it would add a recipient the person did not list. It is the default
  only when their list leaves nothing.
- **Asking at page load whether the M5 answers**, to say earlier that nothing is available. PR #289 adds that check
  without console noise for visitors; this change does not depend on it.

## Measured on the real M5 (2026-11-30, synthetic two-voice speech, load average 45)

| File | Time | Result |
|---|---|---|
| 40 min MP3, 27.5 MiB | 93 s | 555 passages, 2 speakers, to the last second; 10 MiB of page memory |
| 4 h 0 min 0.000 s WAV, 439.5 MiB | 278 s | 3,433 passages, 50,275 words, 2 speakers, to 14,399.9 s; original stored in the browser; 18 MiB of page memory |
| 4 h and 4 ms | not sent | refused on the page with the limit |

The server held 2.9 GB of memory after the last one and was healthy. Its limits are the source's defaults: its
LaunchAgent sets none. Measured on the M5 itself, not over a slow link or from a phone.

## Consequences

- A map of a multi-hour transcript is one request; its quality and cost beyond about 20 minutes are not measured.

- A visitor with nothing saved is offered the M5, which only the owner's tailnet can reach, and is told so when Start
  fails. With PR #289 the page can know before that.
- A person who chose Soniox alone gets the M5 for files, named in the agreement.
- Text appears when the M5 has finished, not while it works: no engine streams an import any more.
- OpenAI's 1,400 s is what developers report, not what OpenAI documents. A longer file that OpenAI would have taken
  is refused.
