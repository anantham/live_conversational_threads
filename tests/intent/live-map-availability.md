# Live map: availability and the status pill

Tests: `sitesMapStatusPacing.test.js` (real Worker and client), `RecordingConversationMap.recheck.test.jsx`,
`liveMapHeartbeatModel.test.js`, `tests/e2e-sites/live-map-controls.spec.js` (real Chromium).

- What the map status says is what the next request would meet. An order made entirely of the visitor's own
  keys is paced as theirs (6 unfinished, 0.5 s apart); one that can reach the Site's key is paced as the
  Site's (2 unfinished, 10 s apart). Before 2026-11-30 one answer at the Site's pacing covered both, so a
  person on their own key read "unavailable" for 10 s after every map and for 5 minutes after two failures.
- An unavailable panel asks again by itself: every 10 s, every 60 s at the attempt limit, and at once when the
  tab comes back. Never while the tab is hidden, while a request runs, or once it is available.
- Asking again is quiet: no "Checking generation setup", no disabled buttons, no change to consent, to the
  attempt count, or to an error that is about something else. It never starts a map that was not scheduled.
- A refusal by the shared budget is not asked again: status tests the smallest request, so it would invite
  the same refused call. Only a deliberate check clears it.
- A check the user cancelled is not asked again. A failed one is, and its message goes when an answer comes.
- The pill is in the page's top bar, so it covers nothing on the canvas; "Graph view" and the lenses can be
  pressed, at desktop and phone width.
