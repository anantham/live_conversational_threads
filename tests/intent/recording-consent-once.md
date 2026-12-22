# Test intent: the recording dialog is asked once per destination

Written 2026-11-29 for the owner's request to shorten the dialog and show it once
(docs/adr/2026-11-26-recording-screen-without-consent-step.md, second amendment).

- The dialog says in one sentence where the audio goes, for each of the four cases: audio only (nowhere),
  Soniox, the M5 server (named by its address), and that server with Soniox as the fallback. It has one checkbox. Limits and
  storage detail is still present, behind a closed disclosure, and the privacy link stays visible.
- The first recording to a destination opens the dialog. Nothing starts until the box is ticked and the
  dialog is confirmed. Ticking the box and cancelling agrees to nothing.
- Since 2026-12-01 it can have a second, optional tick about maps (tests/intent/map-words-permission.md), and it comes when
  only that question is open, then without the recording promise.
- After that, Start begins the same kind of recording with no dialog. Two quick presses of Start begin
  one session. The "Start another recording?" warning for unsaved audio is unchanged.
- The dialog comes back when a recording would send audio somewhere not yet agreed to in this browser:
  Soniox after audio only, the M5 after Soniox, a Soniox fallback after the M5 alone, an M5 server at
  another address, or Soniox as the main provider when it was agreed to only as a fallback. Agreeing to more never removes what was agreed to earlier, and a recording that sends
  audio to fewer places than were agreed to needs no new answer.
- It fails closed: the old "introduction seen" flag, a stored entry from another wording version, a
  malformed entry and blocked storage all mean "not agreed". Only the wording version, the destinations
  and a time are stored; no audio, transcript or names.
- A recording uses only what was agreed to when Start was pressed: the provider, the fallback and the M5
  address. A provider that becomes available while the dialog is open is not used (kept from the earlier
  consent-integrity tests), and an address saved in another tab meanwhile is not used either.
- A start that never settles (an unanswered microphone prompt, then Stop) does not block later recordings.
- A dialog that named Soniox closes when Soniox closes, even if the M5 keeps transcription available.
- While the indicator shows another provider, the page still learns when Soniox's shared limit is reached
  and when it lifts, so the fallback it names and the provider it uses follow without a reload.
- The status indicator describes the provider transcribing a recording while it runs or is paused, and
  the provider the next Start would use once it has ended or failed to start.

## Shared M5 Library export (2026-12-16)

- With a saved bridge token, Stop, reopening a local copy, late map updates and changing credentials send no recording data in either retention mode.
- Only an explicit Files & export action after Stop sends this recording to the displayed, validated origin. No redirect, alternate host, later revision or automatic retry inherits that choice.
- Upload all complete WebM parts in order or refuse the transfer before posting metadata. Require matching session and audio byte receipts. Say when a remote copy may be incomplete.
