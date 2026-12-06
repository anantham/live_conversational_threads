# Who a map shows: test intent

Owner, 1 December 2026: "Show a speaker only when the app knows who it is: a name you typed, or at least two voices it
really told apart. Otherwise show just the time and the words."

- A typed name, or a person's name that came with the source, is always shown, on every map screen.
- `1`, `SPEAKER_00`, `A` and similar are shown as "Speaker 1" and so on, and only when one numbering holds two or more
  voices. `segment-N:x` and `tracker-N:x` say nothing about who it is, so without a name they are not shown. They are
  never merged by the number after the colon. "Speaker not identified" and `UNKNOWN` are nobody.
- The full transcript in Source is the source word for word: only labels of people with a name are replaced in it.
- A passage without a known speaker shows its time and words, with no filler.
- Speaking shares need two known people holding nine tenths of the measured time, and are never rescaled.
- Display only: ids in saves, names typed by a person, downloads, publishing and requests stay what they were.
