# The M5 is the default speech engine on any device on the tailnet

- **Date:** 2026-11-30
- **Status:** Proposed. The rule itself is the owner's ruling of 2026-11-30; the record is accepted when its PR (#289) merges.
- **Group:** integration

## Issue

Live recording and file import defaulted to Soniox in every browser until the M5 was ticked in Settings. Saved
settings belong to one origin and one browser, so the owner's choice on the Site did not carry over to a
preview on `http://127.0.0.1:4173` or to another device, and a recording there failed with "Recording
authorization failed." The owner ruled: "on ANY device if its on my TAILNET it needs to be default man". This
replaces "a fresh browser gets Soniox alone" from the first version of PR #289.

## Decision

**On a device the M5 server answers, the M5 comes first and the rest of the order follows; everywhere else the order
is as saved, which for someone who saved nothing is Soniox alone.** It holds for live recording and file import, on
every origin. A chosen order is used as chosen.

1. **On the tailnet means the server answers.** Its name resolves only on the tailnet (NXDOMAIN on public DNS,
   and `tailscale serve` marks the port "tailnet only"). `tailnetReach.js` sends one `GET /health` to the
   address the M5 would be used at: no key, no cookies, no audio. Only `status: healthy` with an engine name
   counts, because a 200 does not identify a service. Every recording and import still does its own check
   before audio leaves the page.
2. **The question is asked from a dedicated Worker.** Measured in Chrome 158 (below): it is the only way that
   leaves a visitor's console clean. A browser that cannot start one is treated as off the tailnet; the page
   never asks instead.
3. **It is asked only where the answer is used**: the recording page, the import page and Settings, and only
   while the order is the default one. Reading a shared conversation asks nothing. It is asked on opening the
   page, on returning to it (at most every 5 s), when the browser comes back online, when its permission is
   answered, on "Check connections", and on Start when the last answer is over 15 s old. Start waits at most
   0.6 s for it. An open question is given up when the last of these pages is left. `navigator.connection` is
   not used: its "change" also fires for every new estimate of the link's speed.
   Start asks unless the person chose audio only. With Soniox closed the page is on audio only by itself, and the
   M5 may be what makes transcription possible; whether a recording is transcribed is decided after the answer.
4. **A chosen order is marked** (`speechChosen` in the saved preferences). Every save used to write an order, and
   ticking the M5 put it last, so an unmarked order with Soniox first is not a choice of Soniox: on the tailnet the M5
   goes in front of it and its other engines stay (owner's ruling, 2026-11-30, asked and answered "Yes, switch
   them"). An order with another engine first can only have come from the Settings list and counts as chosen.
   What the default resolves to is never saved. Saving an order in Settings, or pointing the M5 at
   another address, is choosing (a drop that moves nothing is not); "Use the default order" goes back.
5. **Consent is unchanged and still exact.** The provider, fallback and address are fixed when Start's question
   has been answered and are what the dialog names. A later answer changes none of them. Agreement to Soniox
   does not cover the M5, and agreement to "the M5, or Soniox if it cannot be reached" does not cover Soniox
   alone. Start cannot be pressed twice while it waits, because a second press would have replaced the named
   plan underneath a ticked box. On the import page a changed order clears the tick.
6. **Settings says which it is and why**, and claims only what is known: the M5 is first because this device is on
   the tailnet; the server is being asked; this device could not reach it (naming the address if one is saved, with
   a way back to the default one, and saying so if the browser blocks local network access); or the person
   chose the order. The list cannot be changed before the first answer, and an answer that arrives during a drag
   or while the address is edited does not move it.
7. **An answer is kept apart from the settings object** (`SpeechDefaultContext`): permissions ticked on a page are
   tied to that object's identity, and must fall only when the order they named changes.

## Measured (2026-11-30, on the M5, Chrome 158.0.8127.88, throwaway profiles)

| Question | Result |
|---|---|
| Failed lookup by the page (fetch, no-cors fetch, beacon, prefetch, preload, modulepreload, image, audio, font, CSS image, WebSocket) | red console error, each one |
| Failed lookup by an iframe | silent, but cannot be told from success |
| Failed lookup by a dedicated Worker | silent in the page's console and in the Worker's own log |
| Permission for 100.64.0.0/10 from a public https page | needed ("local" address space, permission `local-network`) |
| The same from `http://127.0.0.1` | not needed |
| Worker request, permission undecided | raises the prompt: the request stays open until it is answered |
| Worker request, permission granted | answers 200 |
| Public https page, name does not resolve, undecided | no prompt: the lookup fails first |

So an ordinary visitor gets no prompt, no console line and no wait. A tailnet device on the public Site gets
one local network prompt; refusing it leaves Soniox, and Settings says so. Closing the prompt without answering
leaves the permission undecided, so returning to the page raises it again until Chrome stops showing it.

## Positions considered

- **M5 first on localhost only.** Proposed to the owner and overruled.
- **M5 first everywhere, falling back when unreachable.** Tells strangers their audio goes to "your M5 server"
  and makes each of their recordings wait for a failure.
- **Ask from the page.** Simpler; puts a red console error in front of every visitor.
- **Keep every saved order but a bare Soniox.** The first version of this record. An older `["soniox","m5_tailnet"]`
  cannot be told from a preference for Soniox, so it was kept and put to the owner, who chose to switch it.
- **Remember the last answer in storage** to avoid the first moment on Soniox. Rejected: it would be wrong
  exactly when the device has moved, and saving it adds something to clear.

## Consequences

- With `2026-11-30-file-imports-without-soniox.md` on `main`, the import page uses this order without Soniox. Where
  nothing is saved that leaves the M5, so a visitor off the tailnet is offered the M5 for files and told at Start that
  it cannot be reached and what would be needed. "No mention of the M5 off the tailnet" holds for the recording page.

- The M5 becomes the owner's default on every device, so its known weaknesses matter more. Parakeet loses words
  on isolated 6 s slices (about 75% recovered, measured 2026-11-29). PR #291 marks live slices so that the
  server takes their text from Whisper; the running server supports it, but this branch does not send the mark,
  so until #291's browser change lands live recordings still get Parakeet text. Not fixed here.
- The playlist-read hole is closed on the running `:5096`, `:5095` and `:5099` services (fleet notes of
  2026-11-30); their fixes are not all on `main` (#291, #297, TemporalCoordination #562).
- Any device on the tailnet counts, including one belonging to someone the owner has shared the tailnet with.
- A visitor's browser looks up the server's name on the three pages. The name was already in the bundle. The
  Privacy page says so.
- A tab still running an older build drops the `speechChosen` mark if it saves settings, so "M5 switched off"
  or "Soniox first" is forgotten by that browser. An order with another engine first survives.
- Adding a file-only provider while off the tailnet saves an order, which is then used everywhere until "Use the
  default order" is pressed.
- With transcription wanted, Soniox closed and the M5 not answering, Start is disabled, so it cannot ask. Returning to
  the page or "Check connections" does.
- A Soniox start that fails still does not move to the M5 (unchanged; it would need to be named in the dialog).
- Not tested: Safari, Firefox, iOS and Android, and a phone on the tailnet; Chrome's prompt was seen as a held
  request, and nobody clicked Allow on the real Site.
