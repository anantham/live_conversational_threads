# A recording that has a limit says so, before, during and after

Recordings through Soniox stop at the Site's session limit (300 s on the live Site) and audio-only recordings at 300 s; a
stretch of audio also stops at 2 MiB. The limits stay. What is tested is that nobody is surprised by them.

- Before: the recording dialog says, outside the closed details, after how long or how much audio it stops by itself. The dialog can be
  skipped (asked once), so the lines that offer audio only, and the notice that Soniox takes over from the M5, say it too.
- During: the time left is on the screen, by the controls. It counts recorded time, so it stands still while paused and while
  the computer sleeps, and a Resume does not start it again. It is whichever ends first, the time or the 2 MiB at the rate
  the audio is arriving (while paused the time alone: 2 MiB is per stretch).
- In the last minute it is amber and says that the recording then stops. A screen reader hears this at one minute and at
  fifteen seconds, not every second.
- After: the status says that the recording stopped at its time (or size) limit and that nothing after that was recorded,
  in amber, in the footer, where neither a full-screen transcript nor the tools can cover it. It does not say "complete". A recording that a person stopped still says "complete".
- A stop by a person just before the limit is a person's stop. Trouble with the provider while the limit stop is being
  finished is said beside the limit, not instead of it.
- The M5 has no such limit, so nothing is shown there.
- The provider's own cut at the same limit counts as the limit, also when our timer is late. A microphone that goes away
  is not the limit: the recording ends there, and says so.
- Resume with too little left ends the recording and says that, not that the limit was reached.
- Not covered: a saved recording opened later does not say that it ended at a limit.

Tests: `recordingSession.test.js`, `cloudConversationSession.test.js`, `SitesNewConversation.limit.test.jsx`, and in a real
browser `tests/e2e-sites/recording-limit.spec.js`.
