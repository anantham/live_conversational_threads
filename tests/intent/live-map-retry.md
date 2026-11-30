# Live map: a badly formed map is asked for again

Tests: `RecordingConversationMap.retry.test.jsx`, `sitesBadlyFormedMap.test.js` (real Worker and client).
Owner's ruling, 2026-12-01: retry a badly formed map automatically, up to twice. Each is a paid call.

- Before this, one bad answer from the model switched live updates off for the rest of the recording. In the
  2026-11-30 live test, about 7 of 45 map requests to `gemini-3.5-flash-lite` came back badly formed.
- "Badly formed" means the model answered in full and the answer broke a rule of the map. Not a refusal, a
  reply cut off or too large, an error inside the reply, or a rejection of unknown kind: asking again would
  most likely meet the same, and be paid for again.
- One the Site did not admit (its own `attempt_limit` 429) is asked again too, within the same two. Nothing was
  sent. A live check that started a moment earlier causes it, and it would otherwise use up the retry's point.
- Only while automatic updates are on and every route is the visitor's own key. The Site's key has two slots,
  a failed map holds one for five minutes, and its budget is shared, so it keeps the old behaviour.
- At most two in a row, and each counts against the 20 automatic attempts of the conversation. A map that
  works, or the user switching updates back on, gives the two back. After them: updates off and the reason
  shown, as before.
- Switching updates off, taking permission back or changing the model ends it, also while the map is being
  made. A pause holds it until the recording resumes. It sends the words there are by then.
  A recording that ended with a gap is neither live nor complete; a retry promised before that still comes.
- No new line on the recording screen. The pill counts down as usual, and the Map making status says what went
  wrong and that another try follows.
