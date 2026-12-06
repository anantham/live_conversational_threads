# Leaving a recording pauses it, and the same address resumes it

- **Status:** proposed (draft PR), 2026-11-30. Branch `claude/pause-on-leave-resume`.
- **Issue:** the owner pressed Back during a recording: "am I fucked? can I have caching auto pause so resume is possible if I go back to the same url". Until now leaving cancelled the session. What was in the browser's store survived, but the recorder's last data was dropped (up to 6 s on the M5, whose recorder handed its data over only at the end of a slice), slices not yet transcribed lost their words, and nothing could be resumed.
- **Intent and rules:** `lct_app/tests/intent/pause-and-resume.md`.

## Decision

1. **Leaving pauses.** On unmount and `pagehide` the session's `leave()` turns the microphone off at once, takes the recorder's last data, gives up running uploads and reports "paused". The archive outlives the page, so what arrives afterwards is still stored. The M5 recorder hands its data over every second.
2. **The session says what a resume needs, and it is stored with every chunk** (`resume`, `recordingResume.js`): used time, highest part begun, parts without words and their place in time, whose words may be moved, speaker tracking, time counted against Soniox's limit. A crash therefore loses about a second, and nothing has to be guessed.
3. **Part numbers go on after everything stored or begun, and the store refuses to write over a chunk** (`addOnly`). The number is the first guard, the store the second.
4. **One writer: the browser's Web Locks** (`recordingOwnership.js`). The lock is held from Start, or from opening, until the last save of a page that was left has ended. Another tab shows the conversation read-only and takes over when it is free. Without Web Locks the store's revision check refuses the second writer, and Resume compares revisions before it opens the microphone.
5. **Consent belongs to the recording.** The destinations agreed to are stored with it (`recording.recipients`). Resume, Finish and Transcribe go only there; anything else asks, even if this browser agreed to it for another recording. The same provider is preferred, whatever is first in Settings now.
6. **The leave question stays** (it came with #293) while a recording runs, because an accidental Back would turn the microphone off. It now says that the recording pauses. A paused, saved recording is left without a question. With saving off it warns that everything is lost, as before.
7. **Finish never writes words off by itself.** Parts that could not be transcribed are asked about, and a page that is going is not asked: the recording stays paused.

## Positions considered

- **Keep recording in the background after leaving:** out of scope, and a microphone that is on while no page shows it is worse than a pause.
- **Keep the session alive across pages (a singleton outside the page):** survives Back, but not a reload, a closed tab or a crash, and it would still need everything above for those.
- **Transcribe the last slices in the background after leaving:** the page's script may go on after an in-app leave, but then two writers exist when the person comes straight back. Transcribing on return is the same for every way of leaving.
- **A lock in the store (a lease with a clock):** a crashed tab would hold it until it expires. Web Locks end with the tab.
- **Soniox for stored audio:** not possible on the live connection, and audio files never go to Soniox (decision of 2026-11-30). The gap is said.

## Consequences

- A record from before this change opens as "Interrupted". Its used time is estimated from its stored chunks and never less than its words reach; its destination was not kept, so Resume asks; the speakers of a new tracker are never taken for earlier people.
- The store is written about once a second during an M5 recording (Soniox: four times a second, as before).
- A resumed M5 recording that falls back to Soniox keeps the M5's untranscribed slices for later. They are gaps if it is stopped first, and that is said.
- Pins and which live checks are on are still only in the page, and are gone on return.
- `SitesNewConversation.jsx` grew from 720 to about 860 lines (`docs/TECH_DEBT.md`).
