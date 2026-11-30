# Conversation controls and service indicators

- Keep home navigation icon-only; More contains library destinations, files/export and settings with keyboard/Escape/outside dismissal and restored focus.
- Keep map controls reachable before and during recording; provider changes must immediately invalidate prior-provider health and consent.
- Two quiet indicators expose check latency, freshness, credit uncertainty and real-session success. Disabled/refused/timed-out/malformed responses cannot produce green; stale evidence expires.
- Read-only provider checks use fixed URLs, short deadlines, bounded JSON, single-flight caching and no quota mutation, session minting, generation, user content, secrets or numerical account balance in responses.
- Preserve consent, capture/pause/resume/cancellation, source traceability, downloads/private-save boundaries and navigation-loss warnings. Verify desktop/phone layout and focused plus combined regression suite.

- 16 October: Live transcription belongs in Settings; changing it never starts capture and it stays locked during active/paused recording. Start retains selected-mode consent and unavailable-provider refusal. Reuse the existing journey tests for this placement-only change.
- Signed-in access shows an accessible icon-only Sign out, no redundant Signed in label or guest sign-in instructions. Existing logout ordering, failure/retry, cancellation and guest reset checks remain authoritative.

- Profile opens the existing access panel from More on the recording page; no standalone account icon, no navigation or new recording, and closing returns keyboard focus to More. Existing sign-in/sign-out behavior stays unchanged.
- Routine browser-saving information and its library link live in Settings; browser-save failures stay visible with retry. Start is visually centered independently of the left status indicators; active controls remain usable on narrow screens. Verify placement visually rather than asserting CSS implementation.

- 17 October: the same OpenRouter health check also attempts fixed read-only /credits
  using the existing restricted server key, without a new management key or inference.
  Validate real response schema and distinguish available, exhausted, refused and
  timed-out/malformed balance checks. Preserve key reachability when only balance
  fails; cache both probes together and consume no reservation. Public responses
  contain coarse state only, never account amounts, key labels or credentials.
  This extends the earlier key-only check; no generation-success claim follows.

- 5 November (UX review): indicators speak to a visitor first. "Available" (a quiet ring) means reachable but not yet confirmed; red is kept for a real failure or a key that cannot authenticate; a shared limit is amber "Not available right now". A Soniox key that cannot list models is not a transcription failure. Provider detail, latency and balance stay available under Details. A connection check that finishes within 2 s shows nothing, and no "not available" line appears before the check answers.
- The account panel waits to be asked (chip, `#site-access` link, private files). A Privacy link stays beside the chip.

- 5 November: the map panel is usually closed, so map state must be visible on the map button on every page that
  shows a map (new conversation, meetings, audio import): "Updating" while a map request runs, "Needs attention"
  with a rose dot and one screen-reader announcement when a request fails, and plain "AI map" again after a
  successful retry. Updating takes precedence over an older error. Tests check this with the panel closed.

- The reason a map failed (30 November, owner: the box should show the actual error): the status box gives the
  same sentence as the AI map panel, from one value, for every failure. An attempt that was stopped or that the
  browser gave up on is not called a failure; its sentence shows as "This session", also on a personal key, where
  there is no Site check and so no Details. The next map that works replaces it. The box never shows transcript
  words. As before, evidence older than two minutes leaves the box; the panel keeps the reason.
