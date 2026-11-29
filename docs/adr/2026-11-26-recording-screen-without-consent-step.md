# Recording starts directly, and the recording screen stays clean

- **Date:** 2026-11-26
- **Status:** Proposed; amended 2026-11-29 (the consent dialog stays, see the amendment at the end)
- **Group:** presentation

## Issue

Pressing Start opened a modal with a "I have permission to record everyone" checkbox before anything
began. While recording, the screen also showed a status line, an elapsed timer, "Keep this tab open", a
centre block ("Your threads will take shape here" with a "Set up live map" link) and two buttons that
looked alike: Stop and "Cancel session". The owner asked for all of that to go ("the friction that's
unrequired", "I don't see why we have two buttons").

## Decision

- **Start records at once.** The consent dialog, its checkbox and its remembered-introduction key
  (`lct.recording_intro.v1`) are removed. The browser's own microphone prompt remains the permission step.
- **One way to end.** The toolbar shows Pause and Stop. "Cancel session" is gone. Stop finalises the session
  (bounded at 10 s) and keeps the audio and transcript. Cancel aborted instead and kept the audio only
  as incomplete, so the one remaining button is the safer one.
- **Quiet recording screen.** The status line is kept for assistive technology (`sr-only`), the timer and
  "Keep this tab open" are removed, and the empty-map placeholder is not drawn while recording.
- **Disclosure moves to Settings.** A short note states that recording begins on Start, which mode is
  active (Soniox streaming, or local only) with the real limits, and links to `/privacy`.
- **The Sign in chip no longer carries a Privacy link.** The same link is still in the expanded panel.
- **Kept on purpose:** the "Start another recording?" confirmation, because starting over replaces an
  unsaved recording.

## Consequences

- No in-product step now asks the person to confirm they may record others. The owner chose this; the
  Settings note and `/privacy` carry the statement instead. If a deployment needs recorded consent,
  that is a new decision.
- Soniox still receives `X-LCT-Soniox-Consent: transcribe-v1` unconditionally, as before.
- A user who never opens Settings never sees the data-use note on this page.
- Mode no longer freezes when Start is first pressed, because pressing Start now begins recording. The
  switch follows availability until the user toggles it.

## Related

`tests/intent/sites-compact-recording.md`, `tests/intent/recording-screen-clean.md`.

## Independent review (2026-11-26)

Reviewed by OpenAI (`gpt-6.2-sol` through Codex) on the 50 KB code diff; Gemini was out of quota and Grok
returned nothing. Acted on: the blank placeholder leaked to the meeting, replay and audio-import pages (now an
opt-in `quiet` prop used only by the recording page); two quick presses of Start could create two sessions
(a synchronous `starting` ref guards it, test proven red without it); the Settings note regained the
keep-the-tab-open warning for ephemeral recordings and the Pause/Resume limit wording; a test for the
unavailable-transcription refusal came back. Not acted on: the missing in-page Cancel during finalization
(finalization is bounded at 10 s in `recordingSession.js`), and losing the previous recording when a start fails
after the replace-confirm (the previous flow also cleared it before the session started). Accepted as the
owner's choice: audio can stream to Soniox without a first-use disclosure, because the owner asked for the
checkbox to go. A persistent live region for the first screen-reader announcement was not added.

## Amendment 2026-11-29: the consent dialog stays

The owner reversed the first decision while consolidating the branches: "I won't delete the consent
dialogue, so it is my call. Please don't leave it out." This change merged into `main` with the consent
step kept:

- **Start opens the consent dialog, as before.** `RecordingConsentDialog.jsx` stays, including the later
  change that names the Soniox fallback when the M5 is the live speech provider. Its checkbox and the
  remembered-introduction key stay too.
- **No page-level `starting` guard.** It protected direct Start against a double press. With the dialog
  kept, the dialog is the only caller of `start()`, and its own `submitting` ref already stops a double
  confirm (a test fails with two sessions when that ref is disabled).
- **No Settings disclosure note.** Its first sentence ("recording starts as soon as you press Start")
  would be false, and the dialog already states the mode, limits and data use.
- **Everything else ships:** Pause and Stop only (Stop during microphone setup cancels with no audio,
  `recordingSession.js` `stop()`), the quiet recording screen, no placeholder while recording, and no
  Privacy link on the Sign in chip.
- **M5 live finalization is now bounded too.** The "bounded at 10 s" claim above held only for the Soniox
  session. On the M5 live path Stop waited for every queued slice upload and then retried each failed slice,
  each request allowed 60 s, so a hanging M5 server could keep finalization going for minutes with no Cancel.
  `M5_FINALIZE_MS` (20 s, from Stop) in `m5TailnetLiveSession.js` now ends it: whatever is not transcribed by
  then is abandoned (its request cancelled) and reported as a transcript gap, and the audio is kept.
