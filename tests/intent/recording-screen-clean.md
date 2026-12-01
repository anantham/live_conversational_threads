# Test intent: clean recording screen (consent dialog kept)

Amended 2026-11-29: the owner kept the consent dialog (docs/adr/2026-11-26-recording-screen-without-consent-step.md).

- Pressing Start opens the consent dialog; no session starts until the checkbox is ticked and the dialog is confirmed. Confirming twice starts one session (the dialog's own guard).
  Amended 2026-11-29 (later the same day): the dialog is asked once per destination, then Start records directly; see `recording-consent-once.md`. Two quick presses of Start begin one session (a page-level guard, because Start can now begin a recording without the dialog).
- While recording, exactly Pause and Stop are offered; there is no Cancel; elapsed time and status are not visible text, but the status is still announced.
- Stop during microphone setup cancels with no audio, so leaving afterwards does not warn about unsaved work.
- The empty-map placeholder and "Set up live map" are not drawn while recording.
- A map that arrives adds no line to the screen (owner, 2026-11-30): it shows on the canvas. It still clears a notice already there, such as the one about a saved map that could not be read.
- Once open, a saved conversation adds no line to the screen (owner, 2026-11-30, about the line "Opened from this device. Your microphone is off."). It is announced to assistive technology, like the status while recording, and it takes no room. Everything else that place says still shows: "Opening saved conversation…" while it is read, a slow connection check, a private save, a saved map that could not be read, any error, storage, browser or transcription line, and what the next recording says when it ends.
- A saved recording with audio and neither words nor a map (audio only, or cut off before its first word) opens its audio in Files. It has nothing on the canvas, and without the line it was drawn exactly like a new, empty page.
- Starting over an unsaved recording still asks first, and declining keeps the audio.
- The Sign in chip has no Privacy link; the expanded panel still does.
