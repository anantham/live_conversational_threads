# From a note to its words and its audio (2026-12-01)

Owner: "whenever I'm clicking on any of notes, it's not letting me see the corresponding part of the audio. You know how the
script does it? We can see the raw data that led to it and quickly navigate."

- A note on the live map opens the passages it was made from, in spoken order: time, speaker as the transcript names them, words.
  Opened from one visit, it lists that visit; otherwise all. Long notes show 12 and offer the rest.
- Each timed passage can be played from its moment, and found in the transcript: its lines are marked and brought into view, the
  transcript is expanded if it was minimized, and new words do not pull it away until the reader is back at its end.
- Nothing plays while the microphone is on: it would be recorded. The panel says to pause or stop. Nothing is joined, and no
  object URL exists, before play is pressed; it is released on new audio and on leaving.
- A live M5 recording is one file per six seconds and a paused one is one file per stretch. Each part's place in the transcript is
  stored with it, so a moment is played from the right part, also after a pause. A moment nobody recorded plays from the next part.
- Recordings saved before that: M5 slices follow each other without a gap, so they play; stretches between pauses have no known
  place, so they do not. Parts that cannot be joined (Safari's MP4) do not play, and the panel says so; the words are there.
- The map viewer plays the same audio, for conversations saved in this browser, with the playhead in the transcript's time.

Tests: `playableAudio.test.js`, `NoteSource.test.jsx`, `ConversationTranscriptPanel.locate.test.jsx`, `useLocalConversationAudio.test.jsx`,
the session and store tests, and `tests/e2e-sites/note-to-audio.spec.js` (real recorded slices, heard at the right place).
