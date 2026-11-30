# Saving maps on this device, in order — test intent

`src/services/threadsLibraryStore.js` keeps opened maps in IndexedDB. Every save holds the whole map.

- Two saves of one map that overlap leave the newer one stored, however long the browser takes over each.
  Before: a save read in one transaction and wrote in another, so an older save could land last and drop
  the newer edit while the page said it was saved.
- A map removed after a save was started stays removed.
- Opening or listing maps in this tab waits for the saves and removals already asked for, so a map reopened
  right after two edits shows the second one (an edit made from a stale copy would drop it).
- A save that fails (or is refused before it starts) does not stop the next one, and reports its own error.
- Two tabs: a save's read and write are one transaction, so a save in another tab is wholly before or wholly
  after it, and the file name and Drive link that other tab stored are kept.
- A later save keeps when the map was first opened, its file name and its Drive link.
- A save given a function asks it when its write runs, so an edit queued behind the opening save knows how that ended.
- The same map open in two tabs from two files: an edit keeps the file name and Drive link that were stored last, in
  whichever tab. The tab's own are used only until one save that gives them is stored, or when nothing is stored any
  more (the map was removed meanwhile). They are never mixed into another stored copy: a Drive link would then open a
  local file's copy.
- Not covered: two tabs editing the same map from different starting points. Each save holds that tab's
  whole map, so the later save still replaces the other tab's edit.

Real Chromium and real IndexedDB, through the module's public functions
(`tests/e2e-sites/library-save-order.spec.js`). Delays are put on the browser's side only.
