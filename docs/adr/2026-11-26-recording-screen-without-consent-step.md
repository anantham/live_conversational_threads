# Recording starts directly, and the recording screen stays clean

- **Date:** 2026-11-26
- **Status:** Proposed; amended 2026-11-29 (the consent dialog stays, see the amendment at the end); second amendment proposed 2026-11-29 (the dialog is asked once per destination; accepted when its PR merges); third amendment proposed 2026-12-01 (a recording that has a limit shows it)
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

## Amendment 2026-11-29 (second, proposed): asked once per destination, and shorter

Written 2026-11-29 15:50 IST. Accepted if the owner merges the PR that carries it.

The owner, after using the dialog on the live Site the same day: "remove this prompt, it can show up
once and be much shorter and clearler". This does not undo the first amendment. The dialog stays; it is
shown less often and says less.

- **One sentence, one checkbox.** The dialog states where the audio goes (nowhere for audio only; Soniox;
  the M5 server, named by its address; or that server with Soniox if it cannot be reached) and asks for
  one tick: "I will only record people who have agreed to this." Limits and storage detail moved into a
  closed "Limits and storage" disclosure. The privacy link stays visible.
- **Asked once per destination, per browser.** `recordingConsent.js` keeps one `localStorage` entry,
  `lct.recording_consent.v1`: the wording version, the destinations agreed to (`soniox`,
  `soniox:fallback`, or `m5_tailnet:<server origin>`) and a time. `soniox:fallback` is what "or to Soniox
  if that server cannot be reached" agrees to; it does not cover recording straight to Soniox, while
  `soniox` covers both. Start skips the dialog only when every destination of the new
  recording is in that list. It is shown again for a destination not in the list (another provider, a
  Soniox fallback not named before, an M5 server at another address), when `RECORDING_CONSENT_VERSION`
  is raised, and whenever the entry is missing or unreadable (blocked storage asks every time).
- **The checkbox changed meaning.** It used to attest to one conversation ("I have permission to record
  everyone in this conversation"). Asked once, it can only be a standing promise, so it now says so. No
  step asks about the people in each later conversation; the owner chose that. A deployment that needs a
  per-recording attestation needs a new decision.
- **The old `lct.recording_intro.v1` flag is not consent** and is no longer written. Everyone sees the
  new dialog once.
- **The page-level `starting` guard is back.** The first amendment dropped it because the dialog was the
  only caller of `start()`. Start can again begin a recording directly, so two quick presses are guarded
  (test fails with two sessions without it). The flag is cleared when the first stage arrives as well as
  when the start settles, so a start that never settles cannot block later recordings.
- **Consent integrity is kept, and now covers the M5 address.** A recording uses only the provider,
  fallback, M5 address and M5 token that were fixed when Start was pressed. The address had to be frozen as
  well because settings saved in another tab now reach an open page (`SitesRuntimeProvider.jsx`).

Positions considered: ask before every recording (the state before this; the owner found it too much);
remember one yes for everything (rejected: a silent switch from the owner's own server to a third party
is the case the dialog exists for); ask again on every change, including a change back to a destination
already agreed to (stricter, more prompts; the owner can choose it by storing only the last answer).

## Amendment 2026-12-01 (third, proposed): a recording that has a limit shows it

Written 2026-12-01 02:44 IST. Accepted if the owner merges the PR that carries it.

Through Soniox and for audio only a recording ends by itself (the Site's session limit, 300 s on the live Site; 300 s;
or 2 MiB a stretch). The limit stood only in the closed "Limits and storage", in a dialog that is shown once, and at the
end the page said "Recording complete." Almost every conversation is longer, and the rest cannot be recorded again.

- **The time left is shown by the controls while recording and paused.** The second decision above removed the elapsed
  timer. This is not that timer: it is there only when there is a limit, it is one small grey line, and it counts down.
  In the last minute it is amber and says that recording then stops.
- **The dialog has one more sentence**, the limit, above the checkbox. No one is asked again for it: what the checkbox
  says is unchanged. The lines that offer audio only, and the notice that Soniox takes over, say the limit as well.
- **A stop at the limit says so**, in amber, and that nothing after it was recorded. "Recording complete." is now said only
  of a recording that a person ended.
- **The limits themselves are unchanged.** On the M5 there is none, and nothing is shown.

Positions considered: raise the limit or go on in a new stretch by itself (the owner's decision: spending, session
counts and file sizes depend on it); show the limit only in the last minute (a person planning an hour learns it too
late); a dialog at the warning (takes the screen from someone who is talking).

## Amendment 2026-12-01 (fourth, proposed): one more tick, only with the visitor's own map keys

The dialog of the second amendment has one checkbox, and Start skips it once its destinations are agreed. With a map order
of the visitor's own keys only, it has a second, optional tick about making maps, and it also comes when only that question
is open. Reasons and rules: the 2026-12-01 amendment of `2026-10-03-recording-map-client.md`.
