# Opening a map again never replaces an edited copy

Every way of opening a map that is remembered here (a file, a file opened from the Library, a `?src=` link, Drive and its Refresh, and a reload of any of them) goes through one operation in the store, `openThreadsArtifact`, which compares and writes in one transaction. Decision record: `docs/adr/2026-12-01-reopen-keeps-edited-copy.md`.

- A map that is not here is saved. The same map again changes nothing but when it was last opened.
- The version a copy was made from, opened again (a reload included), shows the saved copy with its changes, says so, and offers the file itself. Nothing is written over.
- A version that is not known is a question: keep my copy, keep both, or replace my copy. Until it is answered nothing is written, so closing the page loses nothing. Keeping my copy is the first choice; replacing asks once more. A copy from before this rule has no known version, so it is a question too.
- "Changed" means that the copy is not what it was opened with. Opening a download of a changed copy does not make it unchanged. Where that is not known (a copy from before this rule), it counts as changed.
- Replacing refuses when the copy changed after the question was asked, and asks again about the copy as it is now.
- An edit of a copy that was removed or replaced in another tab, with something else stored in its place, goes beside that.
- "Use the file instead", and back, keeps what is on the screen. While an edit could not be saved, the file is not offered: the map is to be downloaded first.
- "Keep both" stores the version as a second copy with its own place in the library, and each of the two is found again by its own version. An edit always goes to the copy that is shown, never to the other one with the same conversation id. From then on the version opens the second copy, also when it was the version of the first.
- A version that was declined is remembered, so the same question does not come back on every reload.
- What another tab stored meanwhile counts: the copy that is kept is the one in the store now.
- If the library cannot be read or written, the file opens, and the page says that it is not saved.
- A slow library answer that arrives after another map was opened, or the page was left, shows nothing.
- A question about one Drive file does not stay under another one's address, and each Drive link finds its own saved copy.
- Saving an imported transcript's map again replaces the copy this page saved, unless that copy was changed since; then it asks.
- Not covered: two tabs editing one copy from different starting points (tests/intent/library-save-order.md).
