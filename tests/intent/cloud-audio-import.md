# Cloud audio import test intent

Rewritten 2026-11-30 (docs/adr/2026-11-30-file-imports-without-soniox.md). Before that an import used one Soniox
session, at most the Site's live session limit (five minutes) and 20 MiB.

- MP3, WAV and M4A only. No import opens a Soniox session or asks Soniox's status, in any order, with any keys; live recording still uses Soniox.
- The engines are the saved order without Soniox and without engines that have no key, or the M5 when that leaves nothing. The list shown, the permission asked for and the engines tried are the same list.
- Each engine's own size and length limit is checked before anything is sent, on both sides of the limit: M5 512 MiB and 4 hours, OpenAI 25 MB and 1,400 s, Gemini 14 MiB, OpenRouter 20 MiB. An engine that cannot take the file is left out with its reason and is not named in the permission. When none can, Start stays off and the page says what to do. An unknown length is left to the engine.
- The M5 path never reads or decodes the file in the tab, and its wait covers the upload and the length, also when the length is unknown. The server's own refusal is shown with the server's figures.
- A browser with no tailnet and no key is told that no engine is set up in it, never a Soniox-shaped error. When several engines fail, each failure is shown.
- Files over 64 MiB are not hashed. An original that does not fit in the browser never costs the transcript or the map, and the page says it was left out; a recording's own audio is never left out.
- A transcript already in this browser, including one Soniox made earlier, is reused without sending anything.
- After successful transcription, one consented map uses the exact finalized source. Refusal and cancellation retain audio and transcript; no automatic cloud history or publication.
- Original audio, transcript and map save through the existing browser archive by default, survive reload and export with correct extensions. Ephemeral mode writes no conversation data; save failures stay visible and retryable.
- Decoding (the Soniox replay trial only) keeps its 20 MiB limit: unsupported, empty, oversized, corrupt or over-duration files refuse before a temporary-key request. Cancellation ignores late decoder results and never opens the microphone.

## Live replay acceptance — 27 October

- During a held import, explicit live-map consent can build two increasing source snapshots on the same canvas before transcription completes. Existing cadence/caps and partial-word exclusion remain. (Since 2026-11-30 no import engine streams words, so this holds for whatever words have arrived.)
- A live map attempt owns generation for that import: completion must not race it, double-dispatch or retry a refused/uncertain request. Without a live attempt, the existing single final map remains.
- Stop processing aborts the current map wait, ignores late results, disables future automatic calls and retains original audio/confirmed words. Reopening never restarts processing.
