## 2026-12-22 · #344 live capture: merged gated; open until TalkMap ships capture_id_v1

Issues are disabled on this GitHub repository, so these are tracked here (anchors #lc-1 … #lc-7).

### <a id="lc-1"></a>lc-1 · Re-review live capture in full when TalkMap ships capture_id_v1 (OPEN, release gate)

Owner decision, 2026-12-22: PR #344 is merged with Site-side live capture **gated**. The Site starts a TalkMap live capture only when the person opts in (the "Use TalkMap Mac helper" checkbox starts unchecked) and only against a TalkMap whose `/health` lists `capture_id_v1` with a valid `captureEpoch`. No shipped TalkMap does yet, so today every capture is refused before any capture command is sent, with "Update TalkMap". Tests: `talkMapCaptureProtocol.test.js` ("refuses live capture on a TalkMap without capture IDs, before any command") and `SitesNewConversation.test.jsx` ("leaves the TalkMap helper off by default and sends no capture command to a TalkMap without capture_id_v1").

**When TalkMap ships `capture_id_v1`, before turning live capture on for real use:**
1. Run a full independent review of the live-capture path: `lct_app/src/services/cloud/talkMapLocalLiveSession.js` and the contract in `docs/TALKMAP_BRIDGE_API.md`, together with the TalkMap implementation. Thirty-one Codex rounds reviewed the Site side alone; each of rounds 28–30 still found a new major, mostly replies that stall or keep trickling in.
2. Close or re-judge the open minors linked below.
3. Resolve the items that need TalkMap and the Site together:
   - the emergency-Stop vs pending-Start race;
   - a page that disappears after TalkMap accepted Start can leave an untracked recording (the contract proposes a renewable recording lease).
4. Test against the real TalkMap build, not only the fake Mac in the tests.

Related items: lc-2 to lc-7 below.

### <a id="lc-2"></a>lc-2 · A JSON-typed poll reply that keeps arriving can block polling (OPEN, minor, gated)

From the round-30 Codex review of PR #344 (head `540545c3`). Minor; in the live-capture path, which stays gated behind TalkMap `capture_id_v1`.

**What happens:** a proxy answers a snapshot poll with HTTP 200 and `Content-Type: application/json`, then keeps sending whitespace while its upstream is unavailable. Each chunk restarts the stall deadline, and `_pollOnce()` has no total cap, so every later poll sees `pollInFlight` and returns at once. The 30 s stale warning still appears, but it says the page keeps trying, and polling never recovers even after the bridge is healthy again. Separately, `isJson` matches `/json/i`, which also accepts streaming types such as `application/x-ndjson`.

**Where:** `lct_app/src/services/cloud/talkMapLocalLiveSession.js`: `readReceipt`, `isJson`, `_pollOnce()`.

**Suggested fix:** give each poll a total cap (`maxMs`) and match `application/json` exactly, allowing parameters such as `charset=utf-8`. Add a test with a JSON-typed reply that keeps arriving.

Round 31 (Codex) added: `readSmallJson` uses the same `isJson`, so `text/html; profile="json"` also passes. Its whole-reply deadline still bounds it. Match the media type before its parameters.

### <a id="lc-3"></a>lc-3 · An archive-only 410 still suggests the Mac may have the audio (OPEN, minor, gated)

From the round-30 Codex review of PR #344 (head `540545c3`). Minor; live-capture path (gated behind TalkMap `capture_id_v1`).

**Sequence:** a capture ended on the Mac nearly an hour ago and another has started. The page gets a valid repeated Stop receipt (200) while the old capture is still kept. The retention period runs out before the archive request reaches the Mac, and TalkMap answers `/audio` with 410, as the contract allows.

**Problem:** `_readCaptureMedia` turns that 410 into `null` like any other download failure. `captureGone` was never set, because Stop returned 200, so the warning says "the Mac may still have it", which is wrong for deleted audio.

**Where:** `_readCaptureMedia()` and `_fetchAndEmitSessionAudio()` in `lct_app/src/services/cloud/talkMapLocalLiveSession.js`.

**Suggested fix:** keep the archive endpoint's 410 apart from generic download failures and use the "no longer has it" wording for it.

### <a id="lc-4"></a>lc-4 · A late Cancel refusal can mark a newer recording's token as refused (OPEN, minor, gated)

From the round-30 Codex review of PR #344 (head `540545c3`). Minor; live-capture path (gated behind TalkMap `capture_id_v1`).

**Sequence:**
1. Capture A's original Stop succeeds, but its receipt is delayed.
2. Cancel sends another scoped Stop, which gets a 401 that is also delayed.
3. The original receipt arrives and `_confirmOff()` clears A's unresolved identity.
4. Capture B starts with accepted credentials.
5. A's late 401 arrives. `_post()` correctly ignores the old generation for refusal tracking, but the unconditional `this.tokenRefused = true` in `_settleUnresolved()` sets the flag anyway.
6. B's Stop then hits an ordinary network failure, and the page tells the person to pair again.

**Suggested fix:** apply the cross-generation refusal override only while `same(this.unresolved)` still holds. That keeps the round-29 fix for a Start that shares the pending Cancel.

### <a id="lc-5"></a>lc-5 · An unknown endedReason first seen at Stop is not shown (OPEN, minor, gated)

From the round-30 Codex review of PR #344 (head `540545c3`). Minor; live-capture path (gated behind TalkMap `capture_id_v1`).

**Sequence:** TalkMap ends a recording with `endedReason: "device_disconnected"`, and the person presses Stop before the next poll. TalkMap returns a valid terminal snapshot that names the reason.

**Problem:** `_stopBridge()` reports only reasons in `AUTOMATIC_ENDINGS`, so this one is silently dropped, although the contract (`docs/TALKMAP_BRIDGE_API.md`) promises that other values are shown as reported. The same reason arriving through a poll is shown correctly.

**Suggested fix:** suppress only the known person-initiated endings and use the neutral `endedMessage()` fallback for any other non-empty reason.

### <a id="lc-6"></a>lc-6 · Earlier open minors: library recovery wording, Stop after 410, repeated stale warnings (OPEN, minor, gated)

Left open from the Codex review rounds of PR #344 (round 27 and later). Minor; live-capture path (gated behind TalkMap `capture_id_v1`).

- **Library recovery is not guaranteed by the contract.** When an archive download is refused or fails, the warning points the person to the TalkMap library, but `docs/TALKMAP_BRIDGE_API.md` does not promise that the library keeps the audio. Either state that guarantee in the contract or soften the wording.
- **Stop after a 410 may still retry.** Once Stop has answered 410 `capture_unknown`, a further Stop for the same capture should not be sent. Check `_stopBridge` and the retry path.
- **Repeated stale warnings under continuously slow polls.** If every poll is slow but succeeds now and then, the 30 s stale warning can fire again after each good snapshot resets it. Consider warning once per stretch of trouble.

### <a id="lc-7"></a>lc-7 · Capture tests: STOP_MAX_MS and two poll tests no longer exercise their conditions (OPEN, tests only)

From the round-30 Codex review of PR #344. These are test-only gaps: the code is believed to be correct, but these tests no longer prove it.

- The trickling-200 Stop test (round 29) uses only an HTML reply, so it would still pass if `STOP_MAX_MS` were removed. Add a JSON-typed reply that keeps arriving for more than 180 s and assert that Stop becomes retryable.
- The round-26 stalled-poll test and the round-19 retired-poll test build HTTP 200 replies without a JSON content type. Since round 29, `readReceipt` drops those bodies at once, so the tests no longer reach the in-flight conditions they were written for. Give them `Content-Type: application/json`.

File: `lct_app/src/services/cloud/talkMapCaptureProtocol.test.js`.

## 2026-12-18 · Left open by the mlx-stt idle recycle (branch `feat/mlx-stt-memory-recycle`)

- **A stalled upload holds the recycle off forever (FIXED 2026-12-18, same branch: `upload_guard.py`, 408 after 120 s without bytes or 2 h in total).** Was: The drain counts a request from header arrival until its response, so an upload that stops sending keeps the process "busy" and it never recycles. Safe direction (no cut uploads), but the leak is then unbounded again. Next: an upload idle timeout like SraVaani's `SRAVAANI_UPLOAD_IDLE_SECONDS` (ADR-105 §3.1 item 3), with the bounded-windows work (LCT ADR PR #346).
- **TemporalCoordination's M5 upload waits up to 4 h per write (OPEN, TC change).** `transcribe_with_m5` (`grimoire/IndrasNet/core/transcription_service.py`) posts with `httpx.Timeout(14400, connect=30)`, so write and pool also wait 4 h, and nothing retries on the new 408. Next, in TC: a write timeout of about 120 s (separate from the long read timeout), treat 408 as retryable, and TCP keepalive on the client socket.
- **`server.py` is ~900 lines (OPEN, older).** The new code went into `memory_counters.py` and `idle_recycle.py`; the split in `docs/TECH_DEBT.md` still applies.

## 2026-12-17 · Draft #344 release checks and Calendar request

- **TalkMap change needed (2026-12-22).** The Site now requires TalkMap `capture_id_v1`
  (`docs/TALKMAP_BRIDGE_API.md`, "Live capture") and refuses live capture through the Mac until a
  TalkMap build lists it. Also expose `X-TalkMap-Session-Id` in CORS. Library, export, maps and
  speech are unaffected.
- **Review before release.** Mixed M5/cloud map orders in
  `openRouterClient.js` advance on a non-abort failure even after an uncertain
  response. Exercise a lost reply with synthetic text, verify destinations
  and reconcile this with the cloud-only stopping rule before release.
- **Review before release.** The saved-pause plan in `SitesNewConversation.jsx`
  rebuilds the ordinary M5 endpoint without the Malayalam selection. Test
  reload and resume with synthetic speech and reconfirm the recipient.
- **Review before release.** A saved token can accompany a changed allowed
  address. Verify intended host binding and rotation. TalkMap’s HTTP reader
  also has a 64 MiB completion threshold. Test larger synthetic audio on an
  isolated receiver and verify complete playback or clear refusal.
- **Feature request, separate from #344.** Offer an opt-in Calendar title when
  a scheduled event overlaps web recording, including starts before the event.
  Compare start-time matches with full recording overlap. Prefer a minimal
  authorized title and time lookup, require selection for collisions, preserve
  manual names and keep attendees, descriptions and model context separate.
  No account linking or new disclosure is authorized by this note.

## 2026-12-18 · mlx-stt uploads that end in 400 after minutes to hours (FIXED by `upload_guard.py` on M5; Asus client follow-up OPEN above)

- **Summary:** in `~/Library/Logs/mlx-stt.log` on the M5 (28 Sep – 17 Dec), 51 of 7,832
  `POST /v1/audio/transcriptions` ended in 400. 48 of the 51 took over 60 s (median 412 s, longest 64.6 h),
  and none reached the handler (no `transcribe request` line). The body was still being received or parsed.
  The 17 Dec investigation saw them from the Asus reprocessing worker.
- **Impact:** those recordings are not transcribed. Each holds a connection and a spooled temp file. A stalled
  upload would also block the idle-recycle drain proposed in TemporalCoordination ADR-105.
- **Blocker:** no. **Next:** an upload idle timeout (SraVaani uses 15 s — implemented in `upload_guard.py`, 408 after 120 s without bytes), and on parse failure, log the client,
  bytes received and elapsed time. Then check the Asus side for why the upload stalls.
  See `docs/adr/2026-12-18-mlx-stt-bounded-windows.md`.

## 2026-12-12 · Voice enrollment controls

The old installed M5 paired-audio fixture can produce only a suggestion with
independent ECAPA qualification. This blocks using that single example as
a positive gate for service replacement. Keep its legacy check and verify
both accepted and refused public controls before upgrading.

## 2026-12-01 — Left open by the loopback default (branch `fix/selfhost-listen-on-this-computer`)

- **`start_services.ps1` still binds the backend to `0.0.0.0` (OPEN).** Windows; its two servers are not changed here. Next: give it `scripts/listen_host.py` too, on a machine where it can be run.
- **With `AUTH_TOKEN` alone the web page cannot reach the backend (OPEN, older).** It has nowhere to type the token. `VITE_AUTH_TOKEN` puts it into the page. Next: a login field, which is the owner's decision.
- **The web page of `start.command` and `dev.js` works on this computer only (OPEN, older).** They set `VITE_BACKEND_API_URL` to `localhost`. `start.sh` unsets it, so its page goes through Vite's proxy and would also work behind Tailscale Serve. Next: do the same in the other two, after trying recording and import through the proxy.
- **`AUTH_TOKEN` alone leaves recordings open (OPEN, older).** The launchers now refuse to open the network without `AUDIO_DOWNLOAD_TOKEN`; a backend started by other means only logs a warning (`middleware.py`).
- **`lct_app/playwright.config.ts` starts its dev server on `0.0.0.0` (OPEN, small).** Only while those tests run.
- **Six backend unit tests fail on the M5, not in CI (OPEN, older).** `test_egress_chokepoint`, two in `test_egress_redaction_gate` (a proxy in the environment answers), two in `test_otel_telemetry`, one in `test_semantic_authoring_consolidation`.

## 2026-12-01 — Left open by the question before re-transcribing (branch `fix/ask-before-retranscribe`)

- **There is no snapshot or undo (OPEN, the owner's decision).** The calls in `docs/API_DOCUMENTATION.md`, "Calls That Overwrite", delete at once, and an API client is not asked.
- **Approving a revision does not apply it (OPEN, older).** The recording is transcribed again instead (TODO in `revisions_api.py`).
- **Approving without a stored recording loses the revision (OPEN, older).** It is marked approved, then the re-transcription is refused (404) and the page does not say so: the call is fire-and-forget, so any failure of it is silent and the page is not reloaded.
- **An approval and "Re-transcribe" can run at the same time (OPEN, older).** Nothing stops two runs of one conversation.
- **A re-transcription rewrites the participants (OPEN, older).** The people picked become speaker labels, and "voice clip stays local" goes with them.

## 2026-11-30 — A sliver of audio reported as lost speech (branch `fix/tiny-last-slice`)

- **Update to "audio under 300 ms gets a 500 from FluidAudio" below (2026-11-29, M5 speech server, "Smaller").** In the browser's live session that refusal for a slice recorded under 0.5 s, or a 415 for one under 0.1 s, no longer counts as a gap. The server still answers 500, and other callers still see it.
- **The check matches the server's wording (OPEN, small).** It looks for FluidAudio's "Must be at least … ms" in the error text, because the reply has no error code. If the wording changes, the false gap comes back; nothing is hidden. A code in the server's reply would be better, the next time that server is changed.
- **The 0.5 s and 0.1 s limits were measured in Chromium only (OPEN, small).** A browser whose recorder runs further ahead of its audio would still show the false gap; one that returns almost no audio for a slice under 0.5 s would lose it without a message.
- **An empty slice the server heard nobody in is not reported (OPEN, older).** Parakeet drops some speech without its diarizer noticing either. The live-text engine (#291) is the remedy; a page built before it still gets Parakeet's text.
- **The canvas offers "Try again" when the attempt limit is used up (OPEN, not from this change).** "Last map did not finish · Try again" and the popover's "Map generation did not complete" read the same for a 429 that retrying cannot clear; the reason is only in the map panel. Seen on 2026-11-30 on a local preview with a lifetime cap of 30, by elimination (its counter cannot be read).
- **Parakeet may invent a word for near-silence (OPEN, older).** Half a second of synthetic noise came back as one word, marked or not: with an empty live-text reply the server falls back to Parakeet's words.

## 2026-11-30 — Left open by imports without Soniox (branch `fix/import-without-soniox-4h`)

- **OpenAI, Gemini and OpenRouter refuse long files instead of splitting them (OPEN, second change).** Speaker labels restart in each piece, so joined pieces must say "not identified" rather than reuse a number, and a missing piece must not pass for a whole transcript.
- **A map of a multi-hour transcript is one request (OPEN).** The import page has no windowed path; `SitesTranscriptImport` does (`longTranscriptPipeline.js`). A four-hour transcript now fits the request, but quality, cost and the output cap past about 20 minutes are not measured.
- **OpenAI still ends the chain on a server error or a timeout (OPEN, older).** It hands over on a refusal only, because the outcome is uncertain otherwise. The Privacy page now says so.
- **A comment in `fluidaudio-stt/main.swift` says browsers send at most 20 MiB (OPEN, text only).** Not touched here: the file is the speech server's.
- **Someone who chose Soniox alone gets the M5 for files (owner's rule, stated here).** It is named in the agreement.

## 2026-11-29 — Left open by the review of the overview re-ask (PR #281)

A fresh Claude review read `1b144d99` (reported by the session that ran it: no P1). The findings the owner approved fixing are fixed in PR #281. These are open. None blocks the PR.

- **A 429 at the shared limit is retried for about 300 s (checked).** A first overview call refused because the shared attempt limit is reached waits out the whole admission backoff, which cannot help. It cannot fail at once: with the attempt limit on, the Worker sends one code (`attempt_limit`) and one message for "limit reached", "every slot is busy" and "another attempt just started" (`lct_app/sites/openRouter.js:51` and `:387`), and the browser client drops the code and the text of that 429 (`failure()` in `lct_app/src/services/cloud/openRouterClient.js`). Detail calls behave the same. The shared-budget 429s that #294 added carry their own codes and are not retried on an overview. Next step: give the limit its own code in the Worker, pass it through the client, and fail at once on it.
  - **The waits add up (reviewer, fake timers; the figures were recomputed here from the backoff and pacing).** If every call after an accepted first overview gets a 429, the coverage re-ask waits out its whole admission budget and the first detail call then waits out its own: 656 s and 29 requests before the run stops, against about 300 s on `main`. "About 300 s" above is one call's wait.
- **Decided 2026-11-30 (owner: "keep it"): an overview that arrives after the cancel is kept when detail is on.** Implemented in PR #281: a run with detail on shows it and rejects with it as its partial map; an overview-only run still does not use it. The owner was asked with the history (`main` kept it with detail on; `1262cbe8` discarded it). It cannot be reached by a click in the browser as far as a probe shows: see the WORKLOG entry of that day. A cancel that does stop the request still loses an overview the provider may bill for.
- **Where the import consent line is not exact (checked by reading).** Owner's wording, kept as approved.
  - It undercounts detail: a topic group whose reply is refused is sent once more, and one cut off at the output limit is sent again in halves.
  - "Refuses" is narrower than it reads: the Worker moves on only for HTTP 401, 403, 404 and 429, and for 503 only between models of the OpenRouter route. Any other refusal ends the request.
  - "The next one listed" can be another model of the same provider, which the line does not list. After a 401 or 403, routes with the same key are skipped, and a route on the Site's key is passed over when the shared budget cannot cover it. The last route listed has no next.
  - For a route on the Site's OpenRouter key, the page shows neither the model nor its fallback models, so "the next one listed" has no list there (reported by the reviewer, read here; already on `main`).
  - It does not say that the owner's guidance from Settings goes with each request; only learned preferences are shown on the page (reported by the reviewer, read here; already on `main`).
- **`budget_busy` on an overview (owner decision).** #294 shows it at once on the overview ("This matches the admission refusal, as asked"). This PR makes admission refusals on an overview wait, so the two no longer match. The merge kept what `main` tests: `budget_busy` is still shown at once, and on a coverage re-ask it keeps the first overview. The alternative is to wait it out as detail segments do: drop `isSharedBudgetBusy` from the check in `glanceWithReask` and change the tests that pin it.
  - **A run can be refused `budget_busy` by its own reservation (by reading only, not run).** A site-key call whose provider reports no cost is never settled (`reconcileSharedBudget` in `lct_app/sites/openRouter.js`), so its full reservation counts as held for five minutes, longer than a Worker can run (`held`, `heldOnly` in `lct_app/sites/sharedBudget.js`). If the budget has no room for a second one, a re-ask soon after is refused `budget_busy`. After a refused overview that fails the map; on a coverage re-ask the first overview is kept. This belongs to the same decision.
  - **`lct_app/sites/README.md:101` says the browser waits on `budget_busy` and tries again.** That is true only of detail segments. Correct it with the decision.
- **The stop alert is untrue before the first overview (checked by reading; already on `main`).** A cancel before any overview shows "The overview and any detailed topics are preserved in your partial map" beside the correct "Stopped before the overview finished".
- **Overview-only runs end on "Preparing detail…" at 10% (checked by reading; already on `main`).** With detail set to "Overview only" the pipeline sends no `done` event.

Confirmed by the second fresh Claude review (it read `eb2e63d4`; reported by the session that ran it: GO, no P1 or P2):

- Regenerating while drilled into the live canvas shows "No nodes at this level yet" (already on `main`). The canvas key (`overviewVersion`) changes when an overview is replaced, not when a new run starts, so a new run keeps the old drill-down (cause by reading, not reproduced here).
- The rule for keeping the second overview counts uncovered turns only, so a worse map that covers one more turn wins.

Found while fixing that review's findings, left as it is:

- A run stopped before any overview (by an error or a cancel in the first call, or while a refused overview is asked again) keeps the names that call streamed in "Live nodes emerging" and on the draft canvas, beside "Stopped before the overview finished" (checked by reading; the first-call case is already on `main`). A test pins the first-call case as it is. **Narrowed 2026-11-30:** an overview that is refused twice no longer leaves its names. A re-ask of a refused overview that ends in a provider error, a cut-off reply or a cancel still does; tests pin those as they are.
- **Fixed 2026-11-30 (owner: "Yes, fix it"): a finished map could reach the page after the panel was gone, in a window of 4 microtasks (reproduced; already on `main`).** Kept as found: `publishBundle(result.bundle)` in `SitesTranscriptImport.jsx` is not behind the run-id check that the partial maps have. Unmounting at microtask 0 to 60 after the last detail reply published the finished map at 4 of 61 timings (3 to 6); with `if (runIdRef.current === runId)` before it, at none. Unmounting by a timer, as a click is, gave 0 of 40. Found by free OpenRouter models (`nemotron-3.5-lightning`, `particle-1`), confirmed with a probe.

Reported by the first reviewer, not checked for this entry:

- A rejected reply can hold one of the Worker's two slots for up to 300 s, so its own re-ask can wait that long.
- The import page's intro says "One overview call reads the whole conversation".
- A copy saved while the re-ask runs stays the first overview until it is saved again.

## 2026-11-29 — Left open after merging `codex/anthropic-sites` `bcba7a5d` (shared budget, OpenRouter audio, live speaker tracking, M5 speech server)

What was fixed is in `docs/WORKLOG.md` (2026-11-29 19:03 IST). These are not fixed. Sources: the seventh review (one Gemini round, packet `61c4415c…`, and six lenses of agents, each finding challenged by a skeptic), a second agent review of the budget fixes (three lenses), and two rounds of source mutation against the budget tests.

**No outside-model review of the fixes.** Gemini through Antigravity ran out of quota (every model; resets about 3 December) and Grok returned `402 usage balance exhausted`. Everything after the seventh review's Gemini round was reviewed by fresh-context Claude agents only. A Gemini or Grok round on `c387d9ab..HEAD` is still owed.

**Shared USD budget**

- **The reserve is an estimate, not a worst case (owner decision).** A site-key map request reserves $5 per 1M input tokens and $25 per 1M output tokens at four characters a token. It is corrected only when the provider reports a cost (OpenRouter). Direct Gemini and Anthropic requests keep the estimate, so a site model priced above it, or a script that takes more than one token per four characters, can spend past the cap without the ledger showing it. Options: owner-set prices per site model, or refuse to switch the budget on for a route whose price is unknown.
- **The cost rules come from OpenRouter's documentation, not from a real reply.** The docs say every reply carries `usage.cost` without being asked, and that on an account using the owner's own provider key `cost` is only OpenRouter's fee, with the provider's charge in `cost_details.upstream_inference_cost` (now added). Check one plain and one streamed reply on the owner's key. If OpenRouter also reported a provider charge on an ordinary account, calls would be counted high, never low.
- **An uncertain outcome keeps the whole reservation** (a server error, a dropped connection, a reply without a cost). With no window the unused part never returns. In two rare cases a known cost above the reservation is lost: the settle statement fails, or a stream breaks after its cost chunk.
- **A Soniox session is never settled.** It reserves its full allowed length at $0.12 an hour (hard-coded, not checked against a bill), every Resume reserves a full session, and a request cancelled after its session row is written keeps its reservation. `spent_usd` therefore means "reserved or spent". A safe later step: settle to zero whenever the temporary key was never returned to the browser.
- **The owner replay trial is outside the budget.** It spends on the shared OpenRouter and Soniox keys (up to 28 map calls and a 21-minute session).
- **The status routes show the cap and the running spend to anyone** (`budget` in `/api/cloud/map/status` and `/api/cloud/soniox/status`). `shared_budget_available` carries the coarse state, so the figures could be limited to the signed-in owner (owner decision).
- **Pacing changed for mixed provider orders (please confirm).** An order that can reach the site key is now admitted at the site key's pacing (two at a time, 10 s apart) whichever route is first. Before, a made-up "personal" key listed first got the site key called six at a time, 0.5 s apart. The browser already paced mixed orders this way; a visitor whose own key is first with the Site's as fallback now also waits for that pacing in the Worker.
- **Status is exact only for the smallest request.** It tests the smallest request that starts a map. A longer transcript reserves more and can be refused after status said yes; the refusal is clean and the map and import panels then stop inviting the call until setup is checked again. A follow-up check on an existing map (an audit, a claim check) reserves slightly less than a map start, so in a band about a cent wide status says no while such a check would pass.
- **Not checked:** whether the Site host applies migration 0021 before the new Worker serves. With the budget unset nothing reads the table. With it set and the table missing, site-key calls are refused with `503 budget_unavailable`.
- **Old tabs.** A browser tab opened before this version reads a budget refusal as the attempt limit and may retry it, at no cost, until it is reloaded.

**OpenRouter audio import**

- **Never run against the real service.** Nothing shows this path has made a real request. One synthetic clip per format on the owner's key is needed before relying on it. OpenRouter's documentation does not say when it sends the status line of a long non-streamed request; the code no longer depends on that (one 180 s deadline for request and reply).
- **HTTP 400 and 404 end the provider chain** for OpenRouter Audio and for Gemini direct (owner decision, open since the Gemini provider). With `data_collection: deny` a 404 "no endpoint matches your data policy" would stop every import where OpenRouter Audio is first. It fails with a message; it does not hand over.
- **The 20 MiB OpenRouter size guard cannot fire**, because the import-wide 20 MiB check runs first. The real inline-audio limit is not measured.
- **The direct audio POSTs do not refuse redirects** (`redirect: 'error'`), for OpenRouter and Gemini.
- **Gemini siblings of two fixes are not done:** its parser does not shorten a speaker label over 128 characters, and Settings → Prompts has no row for the Gemini audio request.
- **Speech rows in the cost log carry no tokens or cost.**

**Live speaker tracking (browser)**

- **"Not identified" follows what the session asked for, not the server's `_diarized` flag (owner decision).** Against a server that never names speakers (diarizer not loaded, or another server at that address) every live line now reads "Speaker not identified" and merges into long passages; before it read "Speaker 1 · part N" per slice. Switching to the server's flag is one line in `m5TailnetLiveSession.js` and one test.
- **A pause over five minutes renumbers every speaker.** The server forgets a tracker idle for 300 s and the browser sends nothing while paused. Later speakers show as "Speaker 1 · after reset 1", and names typed before the pause do not apply to them. Options: a longer idle limit, a keep-alive while paused, or accept it. The wording "after reset N" has not been approved.
- **A 200 reply that is JSON but not a transcription** is counted as a transcribed, silent slice (older than this merge).

**M5 speech server (`fluidaudio-stt`)**

- **Not deployed, and the live service still has the playlist hole.** The running binary was installed by another session from `bcba7a5d` at 14:26 IST on 2026-11-29. Until it is rebuilt from this branch, an uploaded `.m3u8` playlist can make it transcribe another audio file on that Mac and return the words (reproduced end to end on a loopback copy of that build, synthetic files only). The server has no authentication and answers browsers from any site (`CORS *`).
- **Deploy gate: TemporalCoordination uses this server as a fallback speech tier** (`grimoire/IndrasNet/core/compute_router.py:170`) and treats a 4xx it cannot retry as final (`core/reprocessing/worker.py:374`). The new limits are 512 MiB per upload and 4 hours of audio. An original WAV over 512 MiB (44.1 kHz stereo passes that at about 50 minutes) or a recording over 4 hours that reaches this tier gets 413 and is marked failed for good. Before deploying, raise `FLUIDAUDIO_STT_MAX_UPLOAD_MB` / `FLUIDAUDIO_STT_MAX_AUDIO_SECONDS` or make that caller treat a 413 from this tier as "try another tier".
- **The accepted containers are narrower.** WMA/ASF, MPEG-TS and AVI returned 200 before and return 415 now. The app's own clients send WebM, Ogg, MP4/M4A, MP3 and WAV.
- **The default bind is still every interface, with no authentication** (owner decision; other machines reach it on its tailnet address).
- **The connection loop was replaced** (about 150 lines; the upload limits need control of the read before the library allocates). It was exercised on loopback only: not through Tailscale Serve, not from a real browser, not under launchd or the watchdog, and not with Safari's real recorder output.
- **Still unbounded:** a caller that opens connections and sends nothing holds a worker each (no read timeout); concurrency is not limited; a 512 MiB body is held about three times in memory.
- **The watchdog (`fluidaudio_stt_watchdog.sh`) uses `pgrep -f "fluidaudio-stt"`,** so any process with that text in its command line, even a build, stops it restarting a dead service.
- **Smaller:** if the server stops during a conversion, ffmpeg and its temporary files are left behind (for at most 120 s); audio under 300 ms gets a 500 from FluidAudio; a FLAC written to a pipe (no sample count in its header) is refused with 415; when ffmpeg fails for the server's own reasons the caller is told "not audio"; no codec allowlist; `speaker_embeddings` has a different shape from the Python server under the same key (ADR-058 decision). 22 `fa-stt-raw-*.aiff` files from 15:37 to 15:45 on 2026-11-29, not from this work, are still in the user's temporary folder.
- **Update to the entry below ("M5 speaker reset changes the Python live path").** Since `bcba7a5d` the reset is skipped for a request that carries `session_id`, which the browser's live session sends. The Python live path sends none, so its speakers still restart at "1" on every chunk once the server is rebuilt.
- **Update to the entry below ("Live M5 path and the marker").** Fixed for new recordings: the marker is never prefixed. Recordings saved before this keep the prefixed form.

**Browser pages (from the second review of `fix/r9-browser`; see also the next entry)**

- **The seams that entry asks to confirm were checked at integration** by tests on the merged tree: the paused health reply keeps `service`, `enabled`, `reachable` and `checked_at`; the Soniox session route sends `budget_busy` with status 429; status keeps `shared_budget_available` true while the budget is only held; the README names `budget_busy`.
- **The import panel's latch can be lost in one narrow race.** If saved keys are re-read during a run and that setup read is still on its way when the budget refusal lands, the late reply replaces the latched status, so "Build map" is enabled again and one more click is refused (reproduced by the reviewer in a scratch test, not in the repository's tests).
- **"Check again" on the import panel has no deadline.** A setup read that never answers leaves it on "Checking…". The read had no deadline before either; the button is new.
- **"Check again" clears the alert of any stopped run**, not only a budget refusal. The run log keeps the reason, and publishing follows how the run ended (`238c3476`).
- **On `/import-audio` the map panel keeps its own earlier status,** so after the automatic map is refused for the budget the visitor can get one more refused click before the panel latches.
- **Wording to approve:** "Speaker 1 · after reset 1"; "Available with your key"; both map sentences now end "You can still record audio."; session refusals end "No audio was sent for this attempt."; the new Privacy sentence about audio imports.

## 2026-11-29 — Left open by the shared-budget browser fixes (branch `fix/r9-browser`)

Found while fixing the browser side of the shared USD budget review (rounds 8 and 9). None blocks that work; none is fixed there.

- **"Personal key set" on a row that uses the Site's key (older than this branch).** `SitesNewConversation.jsx` passes `personalInference={Boolean(runtime?.keys[backend])}` to the map indicator. `configuredMapRoutes` uses a saved key only when its row names a model; a row on "Site default" uses the Site's key. With a saved OpenRouter key and the row on "Site default", the indicator reads "Personal key set", makes no health check, and so never shows a used-up or paused shared budget, although the request spends the Site's budget. Next step: derive it from the first route (`Boolean(route.key)`) and add a page test.
- **"The check could not reach map making. Recording and the transcript still work." (older than this branch).** Same fault as the two map sentences fixed in `157e18fb`: when the browser is offline both checks fail, and the neighbouring indicator says live transcription could not be reached. It is not a budget sentence, so it was left alone. Next step: end it "You can still record audio." like the others.
- **A re-read of saved keys during a transcript-import run (read from code, not run in a browser).** The panel reads setup again when the order is rebuilt. The Worker counts the visitor's own run as capacity in use, so the panel can show "Shared generation capacity is unavailable…" during that run and keep "Build map" disabled afterwards until "Check again" is pressed.
- **`budget_busy` on the overview call and on the single-call map panel** is shown at once and not retried by the browser; only detail segments wait and requeue. This matches the admission refusal, as asked. On the map panel a busy refusal from the automatic timer switches "Update map while I speak" off, again as for admission.
- **To confirm when the Worker branch is merged:** (a) the paused health reply keeps `service`, `enabled`, `reachable` and `checked_at`, or the indicator falls back to "Not reachable"; (b) the Soniox session route sends `budget_busy` with status 429, because the browser reads the code only there; (c) status does not report `shared_budget_available: false` while requests in progress merely hold the budget, or both panels will say "has been reached or is paused", which is untrue for a hold; (d) `lct_app/sites/README.md` "Refusals" names `budget_busy` and says the browser retries it (this branch could not edit that file).

## 2026-11-29 — Left open by the third and fourth consolidation reviews

Each finding of the fourth Gemini review (packet `d557c16d…`) was reproduced by a verifier and challenged by a skeptic (24 agents; evidence under the session scratchpad, not committed). The fixed ones are in the branch history. These remain:

- **M5 speaker reset changes the Python live path (deploy gate, owner's call).** `main.swift` now resets FluidAudio's speaker clusters for every request. That is right for browser file imports and live slices, which before inherited speaker ids and voice clusters from unrelated earlier conversations. But the Python live WebSocket path sends a 1.2 s chunk per request to the M5 (`stt_ws_session.py` aggregation around lines 2070-2092, the second-speaker nudge around 1779-1797, the 120 s refinement windows). After a rebuild, every one of those requests labels its speaker "1". Nothing changes until the M5 `fluidaudio-stt` binary is rebuilt from this branch and restarted. Options: an opt-in `diarization_session` field that keeps a bounded per-session speaker manager inside the actor, or stop requesting M5 diarization on 1.2 s live chunks.
- **Three-way overlaps.** Overlaps are measured against the turn that ends latest, so when a third person joins two people already talking, the count credits only one of them. Fixing this needs each speaker's latest turn and a choice of wording for the panel (owner).
- **Waterfalls are approximate in two ways.** First, a reopened or resumed conversation reuses its id, so "first call to last" can span days; splitting a conversation into sessions on long gaps is a definition question. Second, live recordings, YouTube imports and the meeting view write no transcription entries, so their waterfalls start at the map. That needs a definition of a live STT stage (wall time or audio heard; may an estimated cost be stored?).
- **Cache hits in the call totals.** A local transcript-cache hit still counts in `calls`, the success rate, average latency and the "full cost known for X of Y calls" denominator.
- **Speed from the last word.** `transcriptAudioSeconds` uses the last token's end, so a recording that ends in silence understates its length and its real-time factor.
- **Live "Tokens in/out" on the recording page** comes from inference-health events and still uses Anthropic's cache-exclusive input count.
- **Stop's final map drops earlier claims.** The completion map and regenerated maps are built without `epistemic`, so claims from an earlier analysis vanish on Stop and are not re-analysed (the length already counts as analysed). Not reproduced; reasoned from `RecordingConversationMap.jsx`.
- **Toggle back to the same checks.** Turning a check off and on again (without passing through all-off) is not "a change of checks", so it does not retry a failed analysis.
- **`.threads` files may carry `diarization`.** Private downloads now include the M5's speaker intervals (times and speaker ids, no text). Public copies drop them (allowlist). `validateThreadsArtifact` neither validates nor strips the field.
- **Release guard and `GIT_CEILING_DIRECTORIES`.** Removing it widens git's repository discovery. The stricter rule is to refuse unless `git rev-parse --show-toplevel` (realpath) equals the checkout the exporter runs from.
- **Consent, reverse direction.** There is no page test for "Soniox named, then the M5 becomes preferred while the dialog is open" (the code is correct; the strict provider check was verified against the only caller).
- **Third speech provider.** The dialog and `start()` both treat any provider other than `m5_tailnet` as Soniox; adding a third must change both together, with a fail-closed guard.
- **Live checks: a map update that throws hides a finished analysis (2026-11-29, non-blocking).** `runLiveChecks` calls `onEpistemicDone` before `onBundle`. If `onBundle` throws (no known way today), the transcript counts as analysed but the result is not on the map, and that analysis is not run again until the transcript grows. Swapping the two would instead pay for it again on retry. Found by the review of the #283 follow-up; it was there before. Next step: decide which is preferable if a throwing path ever appears.
- **Benchmark script.** `benchmark_synthetic_convos.mjs` cannot run in plain node (an extensionless import in `spatialLandscapeModel.js`) and calls the live M5; its `d.speaker || "1"` default is left as is.
- **Live M5 path and the marker (fixed 2026-12-01 by `services/mapSpeakers.js`).** Live slices namespace each speaker (`segment-N:…`), so the marker becomes `segment-N:Speaker not identified`; the panel shows it correctly, but speaking dynamics does not recognise the namespaced form as unknown.
- **Other "Speaker 1" fallbacks.** `geminiFileSession.js` has its own 'Speaker 1' fallback (in Gemini's namespace), and transcripts imported or cached before this change keep 'Speaker 1' until re-imported.
- **Viewer display names (fixed 2026-12-01 by the reading copy).** `ThreadsViewer.jsx` passes a `Map` as `speakerDisplayNames`, while the timeline and dynamics index it as a plain object, so renamed speakers do not reach the viewer's dynamics (pre-existing).
- **Ledger key length.** The viewer files claim checks under `conversation_id.slice(0, 80)`, other calls under the full recording id; they differ only for ids over 80 characters (recording ids are UUIDs or `import-<hash>`).
- **Merged-turn quote.** With the 0.5 s same-turn rule, an overlap can quote words the incoming speaker began a fraction of a second after the earlier speaker stopped, because they belong to the same turn (fifth review, finding 4; consistent with the rule, recorded as a definition note).
- **Cache counts from OpenRouter and Gemini streams** are assumed to arrive in `prompt_tokens_details.cached_tokens` of the final usage chunk and to be included in `prompt_tokens`; not checked against a live provider. The Worker side of the cache fix takes effect only when the Site is redeployed; streamed entries recorded before that stay cache-exclusive.
- **A claim check made days later** in the viewer joins that conversation's old waterfall and moves it up the top-10 list.
- **Reviews:** Grok was attempted for the fifth round and returned `402 usage balance exhausted`, so it did not review; every round is Gemini (`gemini-4-hydrogen-high` via agy).

## 2026-11-29 — Left open by the consolidation reviews (nits and owner decisions)

From the 2026-11-29 Gemini and adversarial reviews of the consolidation, not fixed there:
- **Owner decisions:** a GitHub ruleset so only `main` accepts merges (pr-base.yml flags, it cannot block); the YouTube routes ship as an unauthenticated, unthrottled fetcher of YouTube data when the audience is public (accepted in the Proposed 2026-11-25 ADR; a per-IP limit is the fallback); Vercel production's role.
- **Caption parser:** `parseCaptionXml` (lct_app/src/services/youtubeImport.js) is quadratic on unclosed tags; input comes only from YouTube's own timedtext endpoint, so it is hardening, not a live risk.
- **Annotations:** a live-check annotation or pin whose line is gone is badged on the last transcript line (transcriptAnnotations.js) instead of an unanchored list; overlap labels and pins are not saved.
- **Benchmark:** `benchmark_synthetic_convos.mjs` builds the expected text and discards it; no recall is measured.
- **Lint:** two new `no-undef process` errors in serverless tests that CI lint excludes on purpose; two `exhaustive-deps` warnings for `archive.update` (stable, harmless).
- **Naming:** an oversized YouTube player or playlist page reports `captions_too_large`.
- **From the second review (not fixed):** `onStop`/`onPause` have no `.catch`; Resume moves focus to Stop; Gemini HTTP 404/408/415 still end the provider chain (the M5 session hands over on them; owner's call); `--preview` still tries ls-remote; `speakingDynamicsModel` counts an interrupter who outlasts the prior speaker as "prior continued" when the prior speaker answers next (definition question).

## 2026-11-28 — Found by the 2026-11-28 feature and observability audit (open unless marked)

Read-only audit of every feature across `main`, the live Site, `codex/anthropic-sites` and the uncommitted tree (inventory published to the owner). Items not fixed by the consolidation:
- **No owner-side record of AI calls or transcription.** Provider, model, tokens, cost and outcome live only in the visitor's browser (localStorage cost ledger); the Worker's attempt ledger keeps id, time and token cap. No audio minutes or STT cost anywhere. Dollars only for OpenRouter. Next: a content-free, server-side call record (provider, model, task, outcome, tokens, cost) readable by the owner.
- **Status endpoints disagree** (checked live 2026-11-28): `/api/cloud/soniox/status` says live transcription is available while `/api/cloud/health/soniox` says the shared attempt limit is exhausted. No screen shows usage against any limit.
- **All Site-funded map providers are disabled** (checked live), so every AI feature needs a personal key; the home and import pages do not say so up front.
- **Logs and errors:** server detail needs an `LCT_*_DEBUG` flag and a republish; the Sites build strips `console.log`, so the documented debug switches do nothing live; no error boundary, error reporting or alerting.
- **Silent quality loss:** dropped-citation and unknown-node counts are discarded; a failed background epistemic pass shows as "skipped"; no evaluation of crux, claim or assumption quality.
- **Fact-check wording:** the Sites check uses the model's memory, but the UI says "Claim checked externally" and the live markers say "Verified". The retrieval-based Perplexity check exists only in the Python backend.
- **Naming:** `liveChecksRunner.js` calls its pass a "fallacy check" but extracts cruxes, disputed claims and normative assumptions; the 27-type fallacy taxonomy exists only in the Python backend.
- **Likely defect, not checked in a browser:** ThreadsViewer passes renamed speaker names as a Map that the Landscape and Timeline read as a plain object, so renamed speakers may show raw ids and reactions may all be credited to "Me".
- **79573178 MUST-FIX status:** the cost item (cache breakpoint on the per-request transcript) is fixed by `7a0f1902`. Still to confirm: `cache_read_input_tokens > 0` on two real consecutive calls before relying on the system breakpoint, and that cached tokens reach the cost ledger.
- **#267** (clean recording screen) is merged with the consent dialog kept (owner, 2026-11-29): Pause and Stop only, quiet screen, no placeholder while recording; the dialog and its double-confirm guard stay. Its accidental machine-local `local-preview.mjs` (another session's scratch paths and the private tailnet host) was not merged.

## 2026-11-26 — Graph level tabs change their names when "moments" is chosen

Found while restyling the Graph view (critique issue 5, branch `fix/graph-calm`). In the Graph, the level tabs read "moments / ideas / topics / themes / arcs". Choosing "moments" switches the graph to its older grouped display, and the tabs become "nodes / sentences / topics / themes" (`MinimalGraphHud.jsx` holds two label sets; `MinimalGraph.jsx` `clusterViews` labels "sentences"). The same control changes its own vocabulary under the reader. Impact: confusing, not data-affecting. Not a blocker. Next step: decide whether the older grouped display should stay reachable from the Graph at all, then give both modes one set of level names; fix red-first with a Playwright check on the tab labels.

## 2026-10-27 — Runtime receives hosted secret with an unsupported length

Refined diagnostics0b16467/nativef52e9e7 served62/env73 after32focused/1248combined/build/GooglePASS. Actual authenticated owner UI reaches length-outside20–512 message; unavailable binding, empty value and whitespace are not the observed branch. Actual value/length/source remains unknown and undisclosed. Published upstream generates32-character API keys, within the retained validator; hosted authentication still untested. Private existing-value correction is now supported by decisive field evidence, after dismissal of Chrome's settings-page extension UI. Do not create another key or relax validation by inference; if original one-time value is unavailable, get a specific replacement decision. No provider/bot/STT/map/reservation. Settings and trial remain open. See docs/reviews/2026-10-27-hosted-configuration.md.

## 2026-10-27 — Hosted runtime key format remains unresolved after private save

The settings handoff is resolved: exact supported web route works in existing Chrome, key privately saved/is_secrettrue in73, owner sign-in restored. Source057343e/native7ff40d2a served61/env73 with1242tests/build/independent GooglePASS. Owner-only status now identifies only runtime key missing/format failure; room/owner pass. No key value read or provider authentication attempted; exact input versus mapping cause remains unknown. Chrome extension UI blocks normal Replace before input; no retry/workaround. Private correction/extension dismissal requested, with lost-value alternative; no new credential inferred. Blocks provider pilot, not reviewed deployment. One180second allowance unused. See docs/reviews/2026-10-27-hosted-configuration.md.

## 2026-10-27 — Hosted status hides which configuration field is invalid

Key is now privately saved/is_secrettrue and deployed on existing Site60/env73; owner Google session restored. Owner-only status still reports configuredfalse without field evidence. This blocks even read-only provider preflight. Do not infer bad credentials or ask another blind paste. Prepare fixed redacted key/room validation diagnostics with unchanged validators/gates; test no disclosure/outbound/row changes and independent review before publication. Native metadata presence and deployment success do not prove runtime key validity.

## 2026-10-27 — Same-hash sign-in link does not reopen closed account panel

Nonblocking: current trial URL already ends #site-access while its panel is closed. Clicking its Sign in link leaves state unchanged; the ordinary account Sign in button opens it and permits successful Google flow. Impact: confusing account reentry link; next separate UI repair should use the shared open-panel event/action rather than rely solely on hash change. Do not derail current hosted configuration/provider test.

## 2026-10-26 evening — Requested hosted room is active; key still absent

New user-selected room is configured/deployed on same Site60/env72, hosted admissionOFF. Fresh trial-table read empty. Key-name LCT_HOSTED_ATTENDEE_API_KEY remains absent. Actual pre-join reports an active Workspace call with another participant; empty-room synthetic precondition is unmet. No call transfer/join/recording/bot dispatched. Automatic approval rejected pre-join mic control as live-call actuation; no retry. Blocking next provider proof, not completed source delivery. Next: private key handoff/positive server check and genuinely empty synthetic room; keep all previous caps/privacy and owner identity. Current trial owner attempt expired after the existing chooser; no success/root-cause claim or repeated sign-in, and no credentials inspected. Establish owner readiness before activation.

## 2026-10-26 — Hosted Site trial deployed; private secret entry remains

Reviewed/pushed5072b4a, exact GooglePASS, final1236/1236checks and native build. Existing Site60/env71 deployed successfully; actual custom-domain trial and Google owner session verified. Hosted admissionOFF, no deadline/key entry, new trial table empty, all seven old table names retained. No bot/provider check/STT/map dispatched. Blocking only the protected provider pilot: private LCT_HOSTED_ATTENDEE_API_KEY entry in existing Site settings, followed by positive server check and fresh synthetic host readiness. Terminal/desktop-settings computer control is denied; no workaround or replacement credential. Old Asus secret/data untouched. Later guest live threads/local archive acceptance remains incomplete. Exact receipts: docs/reviews/2026-10-26-hosted-attendee-site.md.

## 2026-10-26 — Existing locked dependency audit needs separate triage

Native installer reports16 locked-package audit findings (6moderate/8high/2critical). No dependency/lockfile changes or audit-fix were applied; task/native package inventories agree and full tests/build pass. Runtime exploitability is unassessed, so report metadata rather than inferred exploit/security clearance. Not established as a blocker for this default-off owner trial; recommended next step is a focused runtime-reachability/available-patch audit in a separate slice. Installation/link incident was recovered and documented in the same review receipt.

## 2026-10-26 — Hosted Site trial implementation and combined-check findings

Selected Site-secret route is in progress, no deployment/key/bot yet. First focused run exposed returned async create/audio promises escaping the JSON error catch; awaited boundaries repair it,50focused/adjacent checks pass. Full runner initially lacks the already documented Node26 inherited webstorage flag (190browser-fixture failures), plus one historical journal-equality assertion incorrectly disallows any future schema append. Unchanged PrivateFiles suite passes10/10 with inherited NODE_OPTIONS; CI launcher now supplies that test-only guard on Node25+, with no product storage change. Historical17entry prefix and immutable0016proposal/SQL/snapshot still checked exactly; new migration test verifies every old schema definition and retained old row, and one-lifetime singleton enforcement. New schema-only0017 does not release/reset old holders. Full guarded acceptance/review still pending; do not call provider capture delivered.

## 2026-10-26 — Hosted trial private credential entry needs user input

08:40IST update: latest reported failure is local key-format refusal, not another API401. Command+V confirmed; current clipboard acceptance flags cannot diagnose past input. Same occupied root appears in the supplied command. Helper now gives exact redacted refusal classes and rejects occupied paths before any key prompt;14 synthetic regressions pass, review pending. Blind live entry retries stopped. Existing-Site server-secret/hosted-adapter alternative is verified feasible and proposed only; no selection, secret write, deployment or bot inferred from the question.

Update: user runs hidden entry; first list-bots preflight returns HTTP401 before any create marker. Fixed URL/Token header agree with official docs, so precise credential/copy/account cause is unknown. Preserve first run; one fresh-root private preflight requested using the user-created second key, without generating another credential or authorizing a replacement bot. Terminal control restriction remains; no secret or bot was sent through browser API tester.

Impact/blocker: yes for the single <=180second hosted provider pilot, not a missing product approval. Reviewed source6ef5a40 passes12 isolated cases and independent Gemini review. User explicitly authorizes the dedicated key; it is created/copied using the provider's UI and the one-time display closed. No key is exposed in chat/log/file/tester. Computer use explicitly denies Terminal.app; alternate-app/input/clipboard extraction is not a permitted workaround. The prepared direct client accepts a hidden key, verifies an empty project and waits ten minutes without dispatch. Next: user runs the supplied command and pastes privately; agent requires its preflight receipt plus freshly empty approved host/synthetic sharing before START. No bot or Site change yet; live captions/audio and the later LCT adapter remain unproven.

## 2026-10-26 — Temporary acceptance helpers require recovery before activation

The Mac /private/tmp/lct-final-acceptance-20261022 copies of read_only_preflight_oct22.ps1, preflight_after_guard.py and start_guarded_worker.py are absent. Retained Asus staging copies are not currently readable. Blocking activation readiness; do not run the tracked older verify_acceptance_ready.py against the current eight-record runtime because its fixture expects five bots. Recover/hash-check the existing host scripts after access returns, or reconstruct and review exact current preconditions before any timer/worker/bot start. No data or guard namespace was altered.

## 2026-10-25 — Native Sites control read unavailable

Resolved 26 October: normal native Site/environment reads succeed; Site59 active/public and env70 freshly confirmed, with test window expired/closed. No configuration write or deployment. The old transport failure is historical.

Latest environment read fails at ChatGPT MCP HTTP transport before a Site response. Impact: fresh hosting/environment confirmation is unavailable; do not infer an application failure, change cloud state through an unreviewed route, or state last-knownSite59/env70 as freshly verified. No env mutation/deploy was attempted. Blocker for future live-window activation; use the normal native read again only after control connectivity returns. Current exact task branch checkpoint is verified remotely; preserve the existing Site and data.

## 2026-10-25 — Asus runtime access unavailable after bounded recovery

26 October update: peer Online/Active does not restore access. Both existing SSH addresses time out TCP connection in about10 seconds; saved RustDesk reports WebRTC/fallback rendezvous failure. No authenticated command or Windows desktop reached, no Docker/runtime mutation. Access methods stopped after three failures; local service/listener handoff requested. Operator asks cloud alternatives; no new hosting/account/spend decision inferred.

07:35 update: exact Asus peer is freshly Online/Active in the running Tailscale client, handshake07:27:37IST; earlier default-sandbox preferences refusal is not a client failure. IPv4 SSH still fails banner exchange (19.906s), IPv6 SSH times out without a hostname receipt (30.006s), and saved RustDesk reaches Connection error/no desktop. Current RustDesk cause was not exposed; screenshot call reports App quit. Blocker is Windows control, not established host power/network absence. Stop these bounded attempts; preserve the same unused bot/map authority and obtain fresh runtime proof only once an existing access path works. No runtime or Site mutation in this check.

Current blocking dependency for Meet; completed imports remain separate. One approved Desktop restart timed out; read-only postflight proved stopped Desktop/missing engine pipe. One reviewed start-phase completion returnedCLI0; no second stop/restart/reset. Current engine/source/data state remains unverified after execution gap: IPv4SSH banner timeout, IPv6TCPtimeout, RustDesk rendezvous/fallback failure, native Tailscale inspection stall. Do not infer host power, cause, healthycontainers or currentstoppedworker. Last passing preflight retains8terminal records and applied f9d671d4 guard; current source eedf0e8 pushed. Joins remain closed/no bot/map used. Next step is restoration of one existing host access path, fresh exact postflight and same unused one-bot/one-map validation. No new product approval is missing. See docs/plans/2026-10-24-docker-engine-recovery.md.

## 2026-10-24 — Asus Docker engine refuses inspection; live Meet gate stopped

Blocking current Meet slice. After the overnight gap, first guarded preflight gets Docker engine HTTP500 and exits before worker/timer start; alternate inspect and bounded version queries time out. Windows SSH/Tailscale and Desktop/WSL report running, so SSH reachability alone does not prove engine health. Low host free memory is correlation, not a confirmed cause; no API-version override. Stop repeated engine queries. Reviewed terminal-task guard eedf0e8 is already installed/read back in the stopped worker and original data/source retained. Existing one bot/map remain unused; Site59/env70 testing window stays closed. Operator explicitly approves one reviewed graceful Desktop restart, currently dispatched/result pending; no reset/delete/reinstall or repeat restart. Next: bounded exact-container/source/data reconciliation before any timed guest test. See docs/plans/2026-10-24-docker-engine-recovery.md.

## 2026-10-22 — Export observation falsely treated as missing browser handoff

Resolved acceptance-tooling class: event timeout plus narrow filename lookup missed completed numbered (2) audio/transcript exports. Exact current-window bytes/format now verify; local transcript/audio restores in Chrome. New audit_export_copies.py and six isolated tests distinguish verified/unverified/not_observed without origin claims or browser internals. Old Mac Save request withdrawn. Cloud-readback provenance and generated map still unverified; see export review receipt.

## 2026-10-22 — Soniox model-metadata check refuses access; actual transcription not re-tested

Update: resolved diagnostic ambiguity in reviewed/pushed product40655fd, servedSite57/env64. Actual Chrome now specifically reports model-listing permission refusal; this does not establish STT/temporary-key failure. Existing credential/permissions unchanged. Source25health +full1201checks/build/independent GeminiPASS, sameSitepublication and actual UI proof recorded in docs/reviews/2026-10-22-soniox-model-health.md. No live STT/recovery/model/bot test yet.

Live custom-host /api/cloud/health/soniox reports enabled/available=true but reachable=false, Provider access was refused, at22October. Source performs GET /v1/models, not transcription or temporary-key minting. Last actual successful import transcription is older; do not infer an invalid credential or a paid STT failure from this health result alone. Required readiness investigation: compare current official endpoint/auth/response contract, then gather bounded technical refusal evidence without exposing a key or minting a new session. Existing capped import-test decision remains pending. No credential/permission/provider changes are authorized by this issue.

## 2026-10-22 — Meet caption-language selection can target another control

Pinned public helper used a document-global locale selector; duplicate caption-bar/Settings options make it click the wrong owner and report success. Source repair now scopes/awaits visible Settings, confirms selected locale and closes only its own control. Finalc2c2185/pushed and actual stopped-worker sourcefb0e59ab applied with exact ACL/attributes and immutable original backup.21DOM,9source/method,9installed-runtime and6Windows checks plus final independent GeminiPASS; all8recording records retained/terminal. Sustained real Meet acceptance is still open and no new bot is authorized. See docs/reviews/2026-10-22-meet-language-scope.md for failures, limits and actual receipt.

## 2026-10-21 — Audio import omits optional private cloud saving

The import page hard-coded localOnly and privateEnabled=false for audio/transcript/map, so signed-in users could not save exports to existing private history. Resolved in productacd588c / servedSite56 with explicit per-file private saves, fresh validated session, exact ready/private acknowledgement, retained2MiB cap and unchanged local/ephemeral archive. Full1188checks/build and independent GeminiPASS. Actual approved Google owner sign-in, separate original-audio and timed-transcript saves, ready/private history reload and signed-out refusal of both exact content URLs pass. No auto-upload/publication. Map save awaits a real generated map; fresh download observation awaits the existing Mac handoff, and full import/Meet acceptance remains open in the milestone board.

## 2026-10-21 — Import duplicates account entry outside More

Actual mobile import shows a floating Sign in control and More -> Profile. The account-route grouping omits the new import route. Impact: contradicts approved compact navigation and competes with the footer on narrow screens. Resolved in sourceaa14b98 / servedSite55; four new route/session regressions, independent GeminiPASS and actual390px custom-host More/Profile/Close/focus checks pass. Generation live-test ruling remains separate. Preserve account/session semantics; add exact import route parity and reuse existing focus/open/close regression cases.

## 2026-10-17 — Node26 test Web Storage global collides with jsdom

Unflagged combined tests fail155/1060 at localStorage setup across15files while
905pass; product behavior is not exercised in those setup failures. Installed
Node26.0.0 emits localStorage unavailable without --localstorage-file. The unchanged
10PrivateFiles checks pass with NODE_OPTIONS=--no-experimental-webstorage, then all
1060checks pass under that compatibility flag. No test or storage implementation
changed. Nonblocking for balance-check delivery using that verified invocation;
recommended separate tooling task: declare the supported Node LTS/test runtime.

## 2026-10-17 13:10 IST — Runtime image/storage/sandbox readiness, preserved recovery

The earlier room cutoff is superseded by explicit user approval to test the same
empty room after11; the scheduled call was cancelled. ACL repair is applied and
actual limited-account readability/Compose validation pass. Image recovery has
progressed via the exact original Ubuntu digest from Docker's official ECR mirror;
the unchanged Attendee image is building through media dependencies. Configured
MinIO registry image is unavailable; reviewed same-release official checksum-pinned
local packaging and fail-closed Compose source are committed, not yet runtime-ready.
A full package transfer timed out; bounded chunks now transfer successfully.

Actual non-root Chrome sandbox probe fails namespace creation under default Docker
restrictions, despite enabled kernel user namespaces. No sandbox-disable or broad
privileges were added. Reviewed inactive worker-only namespace proposal requires
explicit H1 permission, currently pending, for isolated probe/one five-minute test.
Exact Google private-recording owner choice is also pending. These block live Meet
acceptance, not independent build/storage preparation. Next: actual verified images,
API/private-S3 and approved sandbox proof, then caption/thread/audio and reconnect
checks. No meeting, recording, inference request, route or live Site change yet.

## 2026-10-17 10:41 IST — Asus source/engine recovered; runtime and cloud bridge still incomplete

The original dirty source and Docker data are preserved. A separate exact500168b Attendee worktree and hash-verified stopped-Docker backups exist on Asus. Offline filesystem inspection found zero saved containers and one retained anonymous volume. Docker29.5.3 is now responsive after an interactive-session launch; the source/engine part of the09:40 blocker is resolved. Native image build is downloading dependencies in a one-time desktop task. Its earlier SSH credential-helper failure is bypassed by using the normal authenticated desktop session, not by changing credentials.

Reviewed isolated-stack preparation passes on both Mac and Asus. Compose parses with fresh owner/SYSTEM-protected local credentials, and all three proposed volume names are unused. No containers, meeting, public ingress, Site configuration or provider request has been created by preparation. Blocker remains image/runtime readiness, then owner-scoped cloud connection, real captions/audio/threads and reconnect testing. The supplied meeting room is authorized only before11:00IST; bot leave cutoff10:55. Do not join later or claim full E2E from source/config tests. Continue independent integration work if the window is missed; a later live test needs a newly authorized empty room.

## 2026-10-17 09:40 IST — Existing Asus meeting stack is not ready for the selected test

Read-only SSH preflight finds no listener at the configured LCT port 43181 or Attendee port 8088, Docker's Linux engine unavailable/service stopped, and 416 tracked deletions in the known Attendee checkout with its compose/environment files absent. Docker data/settings directories remain; their contents and recoverability were not established. Preserve all deletions, the four dirty LCT files, credentials and data. Impact: blocks the real Meet test, not the existing cloud microphone page. Recommended next step: locate the prior configuration/runtime and prepare isolated recovery before any startup; do not reset source or blindly resume queued meeting jobs. Sampled free memory 3.8–4.1 GiB also needs a capacity check before bot startup.

Source confirms separate integration work: closed-captions mode disables recording, and the Sites Worker has no meeting relay. Existing meeting UI tests use a fake socket. The user approved Asus-first testing, not a claim that the live cloud journey already works or that both computers can be off. No runtime/configuration or provider action was performed during this preflight.

## 2026-10-16 23:09 IST — Provider diagnostics: scoped Soniox refusal and invalid AI hierarchy

Soniox health GET models remains refused while one real temporary-session authorization succeeds201. This proves the configured credential is accepted for session minting, not that live audio or balance is verified. Official Soniox permissions separate Model listing from Temporary API keys/real-time STT; missing listing permission is the leading hypothesis, not confirmed because the health endpoint groups401/403 and the account Console stalls loading. Recommended repair is precise permission-aware health classification after exact refusal evidence, not broader credentials. Existing local recording/UI is not blocked; reliable readiness indication remains unresolved.

One authorized synthetic OpenRouter generation at23:01:36IST failed502/invalid_completion; Worker request e0b318d563f0072e7f81e9b2db175fc4 records hierarchy/child_level. The configured google/gemini-2.5-flash-lite via google-vertex returned a completion but its child/parent semantic levels violated the strict map contract. No map saved; the single attempt remains counted, with no automatic retry or ledger reset. Prompt already specifies parent level ordering; source validation rejects malformed hierarchy intentionally. Existing prior successful acceptance does not prove current generation reliability. Next: bounded provider-output reliability repair preserving provenance/strict validation; any further paid diagnostic must respect existing caps/authority. Account-wide balance remains unknown: credits API requires a management key, and the existing dashboard currently needs sign-in. No new key, credential widening, purchase, limits change or billing change was made.

## 2026-10-16 14:46 IST — Soniox read-only health probe refused

After Site43 publication, fresh live UI shows Provider access was refused for the fixed GET /v1/models check (722ms then254ms); OpenRouter key probe succeeds. Health code groups401/403, so exact status and cause are not yet known. Existing temporary-key route/configuration is unchanged, and no live transcription or paid session test was made. Official Soniox Get models endpoint/header match the implementation; separate permissions can restrict calls, so this evidence does not prove live transcription failure. Impact: voice readiness is not independently verified and the indicator correctly remains non-green. Not a blocker for local recording/storage delivery. Next: inspect provider key scope through an authorized read-only account view or add a narrowly sanitized refusal class before any credential change; do not widen permissions, buy credits or retry paid sessions on this evidence.

## 2026-10-15 22:18 IST — Google login accepted; private upload automation prerequisite

Google audience is verified External/In production after the user's explicit production approval, and the real Site browser shows Signed in with authenticated empty-list readiness. The prior org_internal blocker is resolved. Private save/reopen/delete/logout/isolation is still unaccepted because the Chrome extension refuses supported synthetic file selection until Allow access to file URLs is enabled. No upload or extension privilege change occurred. Next: owner enables that extension setting or selects /private/tmp/lct-generated-map.threads manually, then root completes the bounded private-file journey. Gemini billing remains a separate unchanged blocker; OpenRouter's prior real generation/public-reader acceptance remains valid.

## 2026-10-15 20:50 IST — OpenRouter repaired; Google audience and Gemini billing remain

OpenRouter real one-request acceptance now passes:200, strict artifact reader and Discussion model,5nodes/2linked moments/2utterances/1thread, ledger9records with zero unresolved holds. The two specifically approved diagnostic releases changed only release timestamps; all prior history/caps remain. Saved39/native2e97cab455c241f12eddac7dc96159fec6b13e51/env37 is served with OpenRouterON and GeminiOFF. This supersedes earlier no-generated-map claims for provider/file-consumer acceptance; actual guest Graph and Discussion now render the generated artifact and both source sentences. The temporary public copy was removed200 and content404 verified.

Google's origin_mismatch is resolved after owner origin save. The next actual error is403/org_internal. User confirmed importTranscripts is dedicated to LCT and approved External audience; precise Console access now requires organization-account reauthentication before settings. Blocking full Google/private acceptance, not further permission to change Audience. Direct Gemini402/RESOURCE_EXHAUSTED remains an account billing dependency; no purchase or retry. Chrome file-chooser automation is unavailable without extension file-URL access; no permission change performed. Native broad Chrome inspection was auto-review rejected; use only the specific Console tab. Recommended next step: owner account verification, agent audience change and actual Google/private cycle; use the authorized synthetic public route for generated-map rendering and cleanup.

## 2026-10-15 — Live Google origin and direct Gemini billing blockers

Actual Google sign-in fails400/origin_mismatch for the cloud Site origin. Owner must save that exact origin under the existing supplied Web client's Authorized JavaScript origins. Google is configured and its button visible; successful account/private storage acceptance is still absent. Direct Gemini returns upstream402/RESOURCE_EXHAUSTED. Inspect the key project in AI Studio Billing; no credit purchase or billing change has been made. Current Google billing docs distinguish eligible Cloud credits from required positive Prepay balance (https://ai.google.dev/gemini-api/docs/billing#prepay). These account dependencies block full E2E but not the authorized OpenRouter parent-link repair. No generated-map success is claimed.

# ISSUES

Last updated: 2026-11-09

## 2026-11-09 - Viewer bugs from the PR #218 Gemini review, re-checked on main after #238 (OPEN, NON-BLOCKING)

PR #218 (main into the Sites migration) was superseded by #238, which consolidated the Sites line into main with its own conflict resolutions. #218's review found these pre-existing viewer bugs; they were logged only on #218's branch, so they are carried here. Each was re-checked against main at `19c9e89e`. Line numbers are main's `lct_app/src/pages/ThreadsViewer.jsx`. Review receipt: `docs/reviews/2026-11-03-pr218-merge-resolution-agy.md` (its line numbers refer to #218's tree).

- **FIXED on `fix/reopen-keeps-edited-copy` (2026-12-01; it was also true of files, of a reload after opening a file from the Library, and of every kind of edit; `docs/adr/2026-12-01-reopen-keeps-edited-copy.md`). Was: `/view?src=` reload overwrites speaker renames.** `renameSpeaker` (l.524) saves the renamed map to the device library under `threadsArtifactId` (the conversation id or name, or a content hash when the map has neither). On reload, the `?src=` effect (l.331) re-fetches the remote file and calls `ingest(data, { sourceName: src })` with `remember` defaulting to true. That overwrites the saved record with the unedited remote copy, although the source editor says "Edits stay in this browser". The `?driveFile=` effect (l.242) checks the library first; `?src=` does not. Next step: look up the library record before ingesting, as `?driveFile=` does, or change the caption for `?src=` maps. There is no library lookup by source URL yet, and `?src=` has no explicit refresh action, so a lookup-first fix needs both.
- **Still present: in compact `cards` view the toolbar's Source toggle does nothing.** The cards branch (l.711) renders `{sourceNotice}{header}{toolbar}` and `MobileConversationDeck`, never `renderSourcePanel`, so `sourceOpen` has no visible effect. The deck always mounts `YouTubeSourcePanel` with its own collapse state, which renders nothing without a video. A text-only map in cards view can't open the transcript or rename speakers there, except by jumping to Discussion through a search result. For any map, the toggle still flips `sourceOpen`, adding a no-op back/forward step, and the panel then appears unexpectedly after switching to graph or Discussion.
- **Still present (edge case): the `?src=` and `?driveFile=` effects don't check `generatedMapId`.** Both guard `location.state?.threadsBundle` (l.243, l.333) but not `generatedMapId`, so a generated-map handoff whose URL also carries `?src=` or `?driveFile=` could have the generated map replaced. Unlikely in practice, but worse when it happens: `releaseGeneratedMap` has already evicted the generated map, and `ephemeral` (l.82, derived from router state) stays true. The viewer then shows the generated-map notice, disables Discussion links and refuses to save renames for a map that `?src=` has just saved to the library.
- **Low, partly addressed by #238: `DiscussionView` still opens a `#discussion=` branch in private and ephemeral views.** #238 stops the viewer switching to Discussion from the hash in private mode (l.96, l.149, l.185), but `DiscussionView`'s `openLinkedBranch` effect still reads the hash whenever Discussion is shown, ignoring `linkBase === null`. Those viewer guards check only `privateMode`, so an ephemeral generated map still switches to Discussion from the hash. Nothing reaches persistent storage and no node ids enter `window.history.state`, but expanding the branch changes `discussionExpanded` (and, in ephemeral views, `viewMode`), which adds an opaque back/forward step through `useViewerHistory`.
- **Minor, still present: the `useViewerHistory` scroll listener can stay on a replaced root.** The effect in `lct_app/src/hooks/useViewerHistory.js` (l.106) depends on `[enabled, rootRef, state.viewMode]`. `rootRef` is a stable ref object, and, unlike the hook's other effects, omits `sessionKey`. So when the element behind `viewerRoot` is replaced without a view-mode change, after a cancelled or a completed Drive refresh, the listener stays on the old element and the new root gets none until the view mode changes. Scroll is still read whenever the next state change is recorded, so only scrolling after the last change is lost.

## 2026-11-04 - Asus backend restart docs are stale; CI does not run production Python (OPEN, NON-BLOCKING)

- AGENTS.md "Backend (Asus) — restart + deploy" says the backend is launched by
  `logs/start_lct_backend.ps1`, "NOT a Scheduled Task", logging to
  `logs/lct_backend.manual.*.log`. Observed live 2026-11-04: the :43181
  process is a child of `scripts/start_all.py --autostart`, started by Task
  Scheduler, which restarts the backend by itself after it is stopped; the
  live log is `logs/backend.log` (the manual logs were last written
  2026-09-25); and `start_lct_backend.ps1` refuses to run from an elevated
  shell, which an SSH session to the Asus is. Impact: an agent following the
  doc checks the wrong log (this caused a false "no import activity" reading
  during the #224 deploy) and may race the supervisor. Next step: update the
  section to "stop the listener; start_all.py restarts it; verify with
  /api/version", and name `logs/backend.log`.
- Production runs Python 3.9.21 (Asus `.venv`), but CI and the M5 run newer
  versions, so 3.10-only syntax passes CI and breaks on production. Seen with
  `test_stt_saturation_wait.py` (fixed in PR #229). Next step: run the backend
  unit suite on Python 3.9 in CI, or add a `python_requires`/lint check.
- The Asus Tailscale link was degraded on 2026-11-04 (DERP relay, ~4 s, dropped
  SSH sessions, a transient DNS failure for github.com) and the machine was
  unreachable entirely from ~02:03 to ~03:50. Not investigated further.

## 2026-11-04 - Waiting STT jobs can starve behind a long import (OPEN, NON-BLOCKING)

- PR #224 makes the backend wait (up to 900 s) for the local STT's busy
  signal instead of failing after ~22 s. Remaining limit: a long import sends
  its next chunk the instant the previous one returns, while a waiting job
  polls every 30 s, so the waiter rarely wins the gap and can wait until the
  whole other import finishes. Past the budget it raises `SttSaturatedError`
  and falls back or fails (still retryable). Impact: only when two jobs use
  the M5 Whisper STT at once. Next step: a short FIFO wait queue on the
  server (a change to its admission/liveness contract, so a deliberate
  decision), or jitter plus a brief yield between chunks.
- Review side note (pre-existing, not changed): `attendee_audio_downloader`
  holds its DB session open across a slow-pass STT call of up to 600 s. It
  targets IndrasNet `:7777`, so PR #224's wait never triggers there.

## 2026-11-04 - M5 local STT now admits one request at a time; backend retries may give up first (OPEN, NON-BLOCKING)

- Owner ruling 2026-11-04: `MLX_STT_MAX_CONCURRENCY` on the M5
  `com.aditya.mlx-stt` LaunchAgent was lowered from 4 to 1. This removes the
  shared-Silero-VAD interleaving risk from the 2026-11-03 entry at its source
  (no two requests run at once); the VAD lock suggested there is now optional.
  Verified live: an overlapping request got `503` + `Retry-After: 30` +
  `code: local_stt_saturated` in 17 ms while the first completed normally.
  The value lives only in `~/Library/LaunchAgents/com.aditya.mlx-stt.plist`;
  the code default is still 2.
- Knock-on (from reading the code, not observed live): the backend's chunked
  path (`services/audio_transcriber.py` `transcribe_audio_chunked`) retries a
  503 with exponential backoff, 5 attempts from 1.5 s (about 22 s of waiting
  in all, settable via `STT_CHUNK_MAX_RETRIES` / `STT_CHUNK_RETRY_BACKOFF_S`),
  and does not read `Retry-After`. A chunk usually takes longer than that, so
  when two jobs use the M5 STT at once the second job can exhaust its retries
  and fail. The single-shot and `transcribe_audio_file_detailed` callers
  (`file_transcriber.py`, `attendee_audio_downloader.py`) were not checked for
  503 handling. One job at a time is unaffected, because chunks run
  sequentially. Next step: make the client honour `Retry-After` for
  `local_stt_saturated`, with a total wait budget instead of a fixed attempt
  count.

## 2026-11-03 - Local STT enrichment follow-ups found while porting M5 fixes (OPEN, NON-BLOCKING)

- ECAPA speaker embeddings still decode through `torchaudio.load`, which uses
  TorchCodec. It loads on the M5 only because the `com.aditya.mlx-stt`
  LaunchAgent sets `DYLD_FALLBACK_LIBRARY_PATH=/opt/homebrew/opt/ffmpeg@8/lib`;
  from a plain shell (Homebrew default FFmpeg 9) the same call fails with
  "Could not load libtorchcodec". VAD and diarization no longer depend on that
  variable. Impact: removing the variable or ffmpeg@8 would silently degrade
  `include_embeddings` to an `embeddings.error` field. Next step: reuse
  `_decode_audio_for_model` in `_embed_segments`.
- The live log since 2026-09-28 shows 271 embedding successes and 2
  failures, both `Padding size should be less than the corresponding input
  dimension ... input [1, 80, 1]`. Hypothesis (unverified): a Whisper segment
  end past the decoded audio length, so the tensor slice is shorter than the
  0.2 s guard computed from timestamps. The transcript is returned; only vectors
  are lost. Next step: reproduce, then check the actual slice length.
- 17 `VAD check failed` lines in the same window are FFmpeg CLI decode errors;
  the log keeps the command but not FFmpeg's stderr, so the cause of each is
  not recorded. The gate fails open as designed. Next step: include a bounded
  stderr excerpt in the decode error.
- The local STT suite's async tests needed `pytest-asyncio`, which is not in
  `requirements.txt`; they now use the `anyio` plugin that Starlette already
  installs (fixed in the port PR).
- Independent review (Gemini 4 Argon High via Antigravity, 2026-11-03) raised
  these against code that is identical in the deployed file and on main, so the
  port left them unchanged. Each is a hypothesis until reproduced:
  - Shared model objects across worker threads. The M5 LaunchAgent sets
    `MLX_STT_MAX_CONCURRENCY=4`. One Silero VAD model is shared and its
    recurrent state is reset per call, so two requests' VAD calls could
    interleave. The risky outcome is wrong regions on a file with speech, which
    the gate could then drop as silence. Lazy model loaders have no lock, and
    `mx.clear_cache()` runs while another request is mid-inference. Next step:
    a lock around VAD inference (cheap), then decide the concurrency default
    deliberately. That is an owner decision because it changes throughput.
  - If the handler task is cancelled (server shutdown; whether Uvicorn cancels
    it on client disconnect here is unverified), the `finally` frees the slot
    and unlinks the temp file while the worker thread is still running.
    Next step: reproduce, then shield the worker future and wait for it before
    releasing the slot.
  - `ffmpeg` subprocesses have no timeout, so a hung decode holds a slot
    indefinitely. Decoding a long file holds several full-length float32 copies,
    and diarization decodes the file a second time.
  - `/health` is a plain `def`, so it runs in the same AnyIO threadpool as the
    compute work; `async def` would answer on the loop. A health probe
    cancelled before it responds is not logged.
  - A failed model load (`_get_vad`, `_get_diarizer`, `_get_ecapa`) is cached
    until restart, and `/health` reports no VAD status. `_embed_segments` leaks
    its `.ecapa16k.wav` if FFmpeg fails mid-write.

## 2026-10-14 10:08 IST — Sites Windows package-manager launch fails before build

Resolved10:15IST: a materially different version-only official-manager probe with complete existing Node22.18/npm11.12.1 image first in task-local PATH passes; official build/helper/package then succeeds. Diagnostic source is served public33/env29 with exact data/settings preservation. No install, plugin/system/source workaround or new provider call. Keep absolute path/toolchain preflight for future helper launches. Browser attachment and actual live map acceptance remain separate incomplete issues.

Reviewed OpenRouter diagnostic source73d88f9 is committed/pushed and all896tests106files pass; current public32/env29 remains unchanged. Official installed Sites1.0.1 helper opens successfully and verifies the two-file native projection, but build-site.mjs→package-manager.mjs's quoted cmd invocation fails with MODULE_NOT_FOUND for nativecwd/npm-cli.js. Direct PowerShell npm and cmd /d /c npm --version both report11.12.1. The corrected version-only official-manager probe decisively reproduces the failure; two earlier probe launches failed before reaching it because a Windows ESM path lacked a file URL. A task PATH pointing at nodejs selects Node18.15, so it is not a compatible solution. Impact: publication of this diagnostic slice blocked on local build tooling; no production or data loss. Do not repeat the failed launch/probe method. Next: read-only installed-toolchain/shim investigation, then a materially different verified task-local path or supported existing build invocation; no dependency installation, plugin/source patch, extra provider request or new user authority. Existing public Soniox remains available; full migration is incomplete.

## 2026-10-09 19:38 IST — Cloud recording page loses the established visual layout

User screenshot confirms dissatisfaction with the basic cloud form in place of the familiar graph screen and bottom recording toolbar. Instrumented source evidence: AppRoutes.jsx35 switches `/new` to SitesNewConversation in Sites mode; original NewConversation remains intact with edge-to-edge graph/empty state and bottom AudioInput toolbar at1298+. The cloud page isolates the new RecordingSession/provider/storage contracts but unnecessarily couples that backend migration to a different presentation. Last compact-controls fix removed persistent clutter on this separate page; it did not restore original layout parity. Functional/source tests and served-asset proof do not establish that parity; browser inspection remains unavailable. Impact: a visual/workflow regression against the user's familiar product. Not a provider/domain blocker. Recommended next slice: reuse/extract the original recording layout and bottom mic controls, connect them to the cloud recording lifecycle and existing permission dialog, retain explicit saves and honest capability status, verify desktop/mobile and idle/active/failure states against the original UI. User asked for explanation here; no product code or deployment changed. UI restoration implementation is proposed, not yet completed.

## 2026-10-09 19:12 IST — Compact UI published; rendered acceptance still unavailable

The persistent consent/access clutter and second-recording crash are repaired in source133d2aa and served cloud preview29/native35e4899/env27. Final AGY/Anthropic PASS,850/850full tests, actual build/payload preservation and hosted client/status/refusal checks pass. Participant consent is fresh per recording; introduction/display preferences only are remembered, access notice closes/reopens and identity stays intact. This closes source/publication work for the issue below. Remaining verification blocker is CUA webview attachment/navigation/CDP failure; no desktop/mobile screenshot or actual browser interaction is claimed. Local preview responds200 and was stopped after bounded failed control attempts. Next: one bounded browser confirmation once the controller works; no duplicate source/privacy/provider approval is needed. Full migration/provider/private/domain issues remain separate and unaccepted.

## 2026-10-09 18:55 IST — Persistent recording/access clutter; replacement crash

User reported consent and access explanations permanently occupying screen space. Approved repair is implemented locally: fresh per-recording dialog, remembered general intro and dismissible/reopenable access notice. New replacement regression additionally reproduces a stale playback URL rendering after its audio object is cleared, causing a null read; requiring audio and URL together fixes the crash. Impact is a second local recording failing to start; it is covered in the same finite recording journey. These fixes still await independent review and inactive preview publication; no full migration completion is claimed. Next: exact bounded review/build/publication with existing provider, private-storage and identity boundaries unchanged.

## 2026-10-09 08:31 IST — Source refinement delivered; real generated map remains unaccepted

The supported request clarification is independently reviewed AGY/Anthropic PASS/no findings/zero tools, committed/pushed `9addbef134441556f4373983cdfa5e3d9540d3af`, full gate840/840 tests104files30.64s. Native source `1f47fda3b1801b73caf235974c125167d3ca28cf`/saved28/environment27 is served OFF by deployment `appgdep_6ac858a5337481918ac0ff8284a4a6a6`. Hosted status/refusal/private boundaries pass03:01:03.071UTC; full row/environment preservation passes03:01:06.949UTC. No further provider requests or recoveries: inference4 lifetime rows/2 released/2 held, Soniox4/2 unknown leases, all other records and19 settings intact. This closes the pending inactive source-publication issue below. Impact/blocker remains real provider/map/public-reopen acceptance; latest diagnostic names hierarchy only and cannot prove the actual defect. Next: bounded evidence against reviewed source after resolving the distinct held reservations under applicable authority; preserve counts and strict validation, never blindly replay or erase records. Browser interaction, STT, Google/private and domain acceptance remain incomplete. No full-goal ETA is supported. Goal-controller blocked status is stale relative to fulfilled recovery approval; available goal tools cannot set active, so do not request the same approval again.

## Historical checkpoint — 2026-10-09 08:26 IST — Original-pilot generation still fails strict hierarchy validation

After the exact approved recovery and first bounded request repair, a single original-pilot synthetic call at `2026-10-09T02:47:49.225Z`–`02:47:59.171Z` (9,945ms) returned `502 invalid_completion` with no artifact. Diagnostic stage `hierarchy` timestamped02:47:59.110Z was captured02:48:39.133Z before rollback. Raw content was not retained, so this identifies the validation stage only, not an exact output defect or model cause. No retry, save, or recovery followed. Root audit found missing primary/secondary membership guidance in the prompt; the three-path refinement supplies it while keeping validator/schema/runtime unchanged. Acceptance: valid overlapping graph-reader and Discussion relations pass; four invalid relationships refuse. Baseline34/35 expected missing-prompt failure; refined tests66/66 and combined159/159 pass, scoped lint passes. AGY/Anthropic exact-diff review PASS/no findings/zero tools. Source `9addbef` is committed; full push hook and native publication remain pending. Impact: no valid map/public reopen; technical cause remains unknown. Blocker: root's OFF-only source publication and hosted acceptance. Four lifetime inference rows now include two released and two held (the new failed8192-token attempt); four Soniox rows/two unknown leases and the four other cloud tables are unchanged. Saved27/env27/deployment `appgdep_6ac8561153f881918760cfe11b2ff5c0` is OFF and fresh readback passes. No further live generation is authorized while two slots are held; no new recovery/provider experiment is authorized by the prior exact two-row approval. Next: complete the mandatory push hook, publish OFF only, verify exact settings/rows/tables and refusal cases. Estimated10–20minutes for OFF publication, about22s measured build, deployment wait unknown. The previous20–40-minute forecast remains historical; inactive serving completed by08:16IST.

The 08:05 checkpoint below is historical and superseded for current runtime/test/review status; its exact recovery evidence and failure record remain valid.

## Historical checkpoint — 2026-10-09 08:05 IST — Synthetic generation still returns invalid_completion after approved recovery

The exact approved reservation recovery is delivered in native source `5ba36b7e305115c0a418916bef4677be69ae7623`/saved26. Postflight `2026-10-09T02:21:06.926Z` confirms only the two old failed rows were recovery-marked; their original fields and lifetime counts remain, and all other tables are preserved. One subsequent synthetic generation (`02:25:52.227–02:26:03.371Z`, 11,143ms) returned `502 invalid_completion`. Static diagnostic stage `threads` was retrieved before rollback; no output content was retained, so exact defect and model cause remain unknown. No valid map or public save resulted. Providers/budgets/debug are OFF; rollback deployment `appgdep_6ac8511f781881918197ff45266bffad` and fresh OFF readback `02:33:12.660Z` pass. Three inference lifetime rows (two released, one held), four Soniox rows (two unknown leases), and all other tables remain intact. Impact: requested generation/public reopen is still unaccepted. Blocker: technical source repair review/publication, not another recovery approval. Root owns canonical branch `codex/lct-sites-serverless` at `795d0f2`. The narrowly scoped three-path repair requests `steps.minItems: 1` and states that requirement in the prompt; the validator is unchanged. Combined acceptance153/153 across8files in4.21s. Next: independent AGY review, then guarded inactive publication and hosted refusal/identity/status checks. Estimate20–40minutes for review plus publication; measured build22s, review/deployment waits unknown, next pilot result unknown. No automatic retry or future/broader recovery is authorized.

The following 03:56 preservation/rehearsal note and the older pending-recovery issue below are historical; the exact recovery has since been approved and delivered. The browser-control limitation below remains independently unresolved.

## 2026-10-09 03:56 IST — Browser input control limits hosted guest verification

Existing public preview accessibility state identifies Public access, Browsing as guest and optional sign-in. Browse is present and enabled, but documented input calls time out with the browser hidden and again after showing it; screenshot capture also fails. This is an instrument/control failure, not evidence of a product Browse defect. Impact: interactive guest browsing/rendered acceptance remains unverified. Blocking for browser acceptance, not for authorized isolated source/build work. Stop repeating this method; next step is recover the connected browser input path or obtain user-observed guest interaction without pretending API/AX evidence proves that action. No user data/provider request is sent by these attempts.

Historical 03:56 status: Reviewed generation repair/recovery sourcef1369ee was committed/pushed with829/829tests and AGY/AnthropicPASS. Local native rehearsal preserved298unrelatedfiles/prior8migrationpairs and built31files/9migrations. Native25/env23/data were unchanged. The concrete one-time production recovery decision was pending at that checkpoint; routine source/test/review preparation needed no renewed approval.

## 2026-10-09 — Current generation slots need truthful owner recovery

Both existing inference attempts remain counted and unresolved after completed HTTP responses failed artifact validation, holding2/2concurrency slots. Their completed_at field denotes valid-artifact acknowledgment and must not be forged to clear the slots. Prepared append-only0008 adds a separate recovery_released_at field and releases data only when the full table has exactlytwo old(15minutes), still-unresolved8192-token pilot receipts. Records/lifetime counts/all original fields/caps and Soniox/private/public data are preserved; drift/replay/missing-schema/refusal and actual post-recovery lifetime tests pass. This is a one-time candidate, not automatic expiry. Source quote request also uses existing empty optional excerpts with exact transcript evidence through source IDs; authored exact quotes remain valid, contradictions still fail. Combined148focused/lint/build and AGYAnthropicPASS/no findings prepare the change; native25/env23 remains off/unmodified. Blocker on human: only applying the new production schema/data recovery needs a specific ruling under the authority policy; routine preparation/source review does not. Next step: preserve reviewed source, present exact bounded owner packet, then verify real release before another originally approved single synthetic test. Do not claim a valid map or overall goal completion yet.

## 2026-10-09 — First real OpenRouter completion rejected by validation

2026-10-09 diagnostic amendment: validation boundary is now identified. Reviewed/pushed5cd2c23/servednative7eae7f6c/saved25 static diagnostics classify the second single synthetic completion as node_excerpt. A nonempty quote fails exact-substring matching against all cited utterances; its construction is unknown because content was not retained. Artifact validator correctly refuses it; do not relax that oracle or silently normalize contradictory output. Scope: generation request should use existing supported evidence representations to reduce invalid quote output. Diagnostics102focused/requiredfullpushgate/AGYAnthropicPASS and hosted inactive/refusal/client acceptance pass; no finding or overclaim. Providers/budgets/debug actually offenv23; two inference attempts now remain unresolved, Soniox4rows/2unknown unchanged. No human input blocks local request repair/review, but another live attempt needs concrete separately approved admission-slot recovery with lifetime count/caps preserved. Original redirect issue below is resolved in served source; original model/private/domain issues remain deferred. No automatic retry/cleanup or cost/identity expansion.

The independently reviewed edge-redirect repair is pushed03f8862 and served native43ead51c/saved24. One synthetic request returned502/invalid_completion after upstream200 and bounded JSON read; no completion content was retained, so carrier versus JSON/graph validation remains unknown. No usable map/save/publication/retry. Both providers are actually served off in env21; one counted inference attempt remains unresolved and four Soniox rows/two unknown leases are preserved. Impact: actual cloud generation/public reopen is unaccepted. Blocker on human: no for adding/testing/reviewing static diagnostics inside the approved pilot. Next step: classify validation with allowlisted off-by-default labels, prove unchanged refusals and no content leakage in isolated public-Worker fixtures, then independently review before inactive publication. No validator relaxation, lease cleanup, cap reset or new provider/model/spend.

## 2026-10-09 — Approved pilot model retirement after the current key expiry

Read-only provider preflight finds that the [official Gemini Flash Lite model page](https://openrouter.ai/google/gemini-2.5-flash-lite) announces retirement on2026-10-20. The existing restricted pilot key expiresOct14, before that date. Impact: current pinned-model pilot can proceed, but a lasting production deployment needs a supported replacement before retirement. Blocker: no for this generation slice; yes for claiming long-term model availability. Next step: after actual current-pilot acceptance, prepare a measured replacement comparison and the reserved model/provider/cost ruling. No model change or new spend is inferred here. Specific Google Vertex acceptance of the current strict schema and deny policy still requires the bounded live test.

## 2026-10-09 — Adjacent OpenRouter edge redirect incompatibility

Read-only scan after the captured Soniox failure finds the same unsupported `redirect:'error'` in `lct_app/sites/openRouter.js:42`. Cloudflare workerd accepts follow/manual; native Soniox instrument evidence rejects error before an HTTP response. Impact: the existing OpenRouter server call is expected to fail at its fetch boundary when activated, despite Node tests accepting the standard mode. No OpenRouter request was made; this is a static same-class prediction, not observed provider failure. Blocker: no for the current Soniox capture/repair slice; later live inference acceptance needs the same minimal manual/no-follow repair with its existing strict200 status gate and focused regression checks. Browser fetch uses of error are valid in their different runtime and are outside this defect. Next step: finish independently reviewed inactive Soniox repair, then repair the bounded OpenRouter server call. No automatic scope expansion, provider call or new spend.

## 2026-10-07 08:43 IST — Keys ready; actual Soniox mint stops after reservation

2026-10-09 amendment: actual captured mint cause RESOLVED. Current-deployment marker shows provider_fetch/TypeError rejecting redirect:error before HTTP, matched by primary workerd implementation. Minimal manual/no-follow repair passes38focused+800full and eligible AGY/Anthropic exactdiff review, pushed52c6ab9 and served inactive23/nativebcd8ac938e63c458a44cfb85d1226ab18528ea8b/env19. Guest/private401/consent/inactive/client acceptance passes. Four lifetime rows/two unknown leases are preserved; inference0/no audio. Live Soniox issuance remains unaccepted because both conservative slots are held; no automatic cleanup or retry. Independent next work: tracked OpenRouter same-class repair; no human input needed for it. Earlier missing logs/root-cause claims are superseded; docs/reviews/2026-10-07-soniox-observability.md records exact evidence.

21:53 IST review/publication amendment: priorreviewblockerRESOLVED. Freshhooksverified and fullAnthropicClaudeSonnet5.5-low exactcommitteddiff review PASS/findings[]/zero tools, strictvalidator retained. Supportedlog-sinkrepair is nowservedSite22/sourcee055f88345fdc37622308cd8192854fb6b627e7d/env17; publicguest/private401/consent403/providerinactive503/clienthash and exact3attemptrows1unknown/inference0 acceptance pass. Providers/budgets/debug remainOFF; no paid call or cleanup. ActualSonioxmintcause stillunknown and liveSTT/map remainsblocked. Next: separatelyboundedcapturedrealrequestafterlaterauthority, not another reviewer/account approval for the deliveredrepair. docs/reviews/2026-10-07-soniox-observability.md appends fullproof; browserwebviewhandoff unavailable does not invalidateAPIdeployment evidence.


21:23 IST no-provider amendment: harmless status marker capture is proved before rollback after about87seconds; a180minute post-rollback query omits it. No deletion/retention mechanism or live mint cause is established. Four isolated Worker tests expose a separate logger exception overriding503; guarded source passes32/32+ESLint but is unserved. Independent review is BLOCKED: two Gemini responses omit required findings; alternate Claude/AGY fails read-only hook verification before disclosure; directClaudeCLI is signed out. Three failed review attempts trigger stop. Site21/sourcebadbd71/env17 remains publicactive with providers/budgets/debugoff, exact3attemptrows/1unknown unchanged and inference0. Blocker: accepted independent review then inactive publication; real mint diagnosis remains unknown. No renewed approval or paid retry under this checkpoint. Evidence: docs/reviews/2026-10-07-soniox-observability.md.



11:24 IST recovery amendment: the user-approved one-time custom0007 is independently Gemini-reviewed and actually served at21/sourcebadbd71c4f3cfa9a62a9efc39610a1beead08362. Exactly two old lease fields close, allotherfields/rows/lifetime2 remain. The single diagnostic retry still503/session_failed, noaudio/inference; pre-rollback errors-only query and post-rollback wider query both0events. Root failed to widen while current, so log capture/root cause are unproved. Both providers/debug are actuallyoff21/env15 with hosted rollback checks passing. Final lifetime3, two recovered rows unchanged, one new unknown lease, inference0. Impact/blocker: live STT/map still unavailable; completed recovery is not awaiting human authority. Next: safe native-log/local causal investigation; no further paid retry or automatic cleanup under this ruling. The normal Sites schema-only guideline was explicitly excepted for this approved data-only recovery, and the platform accepted it. Full trace: docs/plans/2026-10-07-soniox-pilot-recovery.md and WORKLOG.

09:08 IST final amendment: served Site20/env13 has both providers/debug OFF; custom status logging is directly observed before rollback, with Request/AbortController listener methods present. Final source passes34focused/adjacent checks and exact eligible Gemini review. The mint root cause is still unknown, and both uncertain leases occupy concurrency. Root prepares guarded one-time recovery SQL/five isolated cases; no live release or quota expansion. Next dependency: reserved human production-data/uncertainty ruling in docs/plans/2026-10-07-soniox-pilot-recovery.md, followed by independent migration review/native acceptance and one log-captured diagnostic. Guest access and stored keys remain ready. Earlier account/publication/log-presence blockers are superseded.

08:52 IST amendment: diagnostic source is now served as19; one controlled diagnostic mint reproduces503 and both concurrent slots have uncertain leases. Both providers/debug are restored off in served environment11 and actual public checks pass. The native log tool returns only rollback requests, not the diagnostic failure; root cause is unknown. No more live retries or lease resets. Next safe method is a no-provider status/capability-log boundary probe. This runtime/observability blocker supersedes the earlier pending source publication dependency; no new human product decision is missing for the safe probe.

The account-code and key blockers below are fulfilled: both restricted pilot keys are created and stored as redacted server secrets. One controlled synthetic live attempt produces a Soniox503 after one durable reservation with an uncertain null lease; no audio or OpenRouter request is sent, and inference admission remains zero. Both providers are restored off and that rollback is actually served in environment9/version18. Impact: blocks live STT/map acceptance, while guest browsing remains available. Saved key permissions are correct;54ms latency does not establish the cause. Recommended next step: publish the exact independently reviewed off-by-default phase diagnostic, make one controlled mint observation, restore flags off, and diagnose from that evidence. Preserve unknown leases/lifetime counts; do not loop or widen limits. Receipt: docs/reviews/2026-10-07-pilot-mint-runtime.md. No further human product approval is missing for this bounded diagnostic work.

## 2026-10-07 00:44 IST — Browser and checkpoint push recovered; OpenRouter verification pending

The extension-control and memory/push blockers below are superseded for the current retry: supported Chrome now works and exact56451070 is pushed after774/774 required tests across100 files. OpenRouter's approved restricted form is restored, but creating its key requires a fresh email code; no pilot row exists yet. Soniox caps and its cloud secret remain saved, both providers disabled. Impact: only the remaining credential/account prerequisite blocks the next funded pilot checkpoint. Root asks for account-code entry, not duplicate product approval. The prospective four-flag activation proposal is locally validated and independently reviewed by Google Gemini PASS/no findings; actual provider/key/readiness and synthetic hosted acceptance remain required. No source,private/domain or paid usage change. Next step: complete the open OpenRouter account check, save the restricted key solely as a cloud secret, verify native redaction/caps and continue the approved bounded pilot.

## 2026-10-06 23:41 IST — Restricted pilot partial setup; account verification and browser update

The human's explicit two-key creation approval is recorded. Soniox's restricted project key is created, saved permissions reopened, and its sole credential value stored as a server secret; unchanged Site18/source53f8a6 now serves env5 with both providers disabled. OpenRouter stops before key creation at an email-code account check. Browser control then requires a Chrome extension update; further UI work stopped after a different supported preservation method returned the same requirement. Impact: blocks the second credential and synthetic funded acceptance; guest browsing stays available. This is a tooling/account dependency, not an observed LCT defect or missing product approval. Next step: human completes OpenRouter's account check and updates the extension, then root revalidates the saved limit/expiry, securely stores the second key and continues the approved bounded pilot. No purchase/recharge/paid call/private/domain activation.

## 2026-10-06 22:36 IST — Soniox auth compatibility repair served; pilot remains inactive

The deprecation item below is repaired in the exact independently reviewed source slice: browser authentication now uses the documented protocol list, with a key-free start configuration. Google Gemini PASS/no findings and 27/27 focused/adjacent tests precede native source `53f8a6bed36060cf0ba319344af040e8d3801c70`, public Site version18/deployment `appgdep_6ac52a3ddc708191ad32470b8e0bbb21`. Served client bytes match the build; both provider status endpoints still report disabled. Actual provider handshake, funded smoke and hosted import/path/source/reload remain unverified. Blocker:no for the delivered compatibility repair; pending action-time restricted-key approval and supported browser file selection for pilot acceptance. Recommended next step: complete the prepared credentials inside the approved small-pilot envelope, then synthetic live acceptance. No purchase, recharge or paid call occurred.

## 2026-10-06 22:04 IST — Soniox WebSocket authentication deprecation

`lct_app/src/services/cloud/sonioxStream.js` opens an unauthenticated socket and sends `api_key` in its first configuration message. Current [Soniox migration documentation](https://soniox.com/docs/guides/migrate-websocket-authentication) deprecates this method in favor of the browser WebSocket protocols list, while explicitly retaining the old method until retirement. Impact: medium future compatibility risk for live transcription; no retirement date or present provider failure is demonstrated. Blocker: no for the inactive preview or this read-only account preflight. Recommended next step before funded activation: migrate the existing adapter's authentication transport with synthetic success/refusal/cancellation tests and eligible independent review, preserving provider duration, consent, audience and funding gates. No repair or paid smoke is performed in this slice.

The [temporary-key API](https://soniox.com/docs/api-reference/auth/create_temporary_api_key) separately confirms the issuer's existing `max_session_duration_seconds` is provider-enforced. The key's start expiry and browser timers do not substitute for that bound. Monthly spending-limit enforcement can be delayed; exact dollar settlement and real stream cutoff remain funded-acceptance checks.

## 2026-10-05 23:33 IST — Preview repair served; browser file recheck pending

Version17 now serves the reviewed reader/account-overlay and generated-speaker repairs. Live320px `/view` has no account panel or overflow; exact served client matches the locally accepted build. Full hosted fixture import, authored-path pointer/source and saved reload recheck is blocked by this Chrome session's file-URL permission; the old IAB session is unavailable and Codex handoff queued. This is a verification limitation, not evidence of a product failure. No browser permission was changed. Recommendation: continue the remaining synthetic hosted recheck in the supported in-app browser or after the human enables the extension's bounded file access. The publication approval is fulfilled. Historical locally-repaired status entries below are superseded for deployment status, with their original evidence retained.

Captured browser warnings originate in another Chrome extension (24 entries); site warning/error entries0. Impact: verification noise only; no LCT source fix or extension setting change proposed. Full provider/account/domain rollout remains separately gated.

## 2026-10-04 03:04 IST — Served cloud mobile reader account overlay (REPAIRED LOCALLY)

At an observed320px viewport on served Sites v16, the fixed213px account panel covers the center of Next moment. `elementFromPoint` resolves to Reset sign-in; an actual pointer click resets guest sign-in and reloads the reader, while keyboard Enter advances the authored path. Impact: public guest pointer navigation is interrupted on narrow screens. Blocker: yes for the affected served guest reader, not for local synthetic path verification. The bounded App route repair and three-route regression are committed locally as `27c92f8389aa9d9fa400711e1fb99577dc53b5b9`; pre-fix3/3fail, post-fix focused/adjacent79/79pass, scoped lint/build, actual local320px pointer acceptance and full772/772tests/100files pass. Independent Gemini3.1Pro-low PASS/no concrete findings on the exact bounded packet. Native v16 remains unchanged; refreshed package, branch preservation and separately authorized publication are next. The account panel remains reachable from Library/private files in local acceptance.

## 2026-10-04 — Generated source-speaker gap repaired locally

Strict model output references utterance IDs and omits node speaker fields. An actual adapter/file/normalizer/color regression demonstrates empty palette despite canonical two-speaker transcript (22other contracts pass). Impact:generated moments/legend lost who-said-what color agreement; blocker:no for inactive packaging. Repaired in sourcecec22f3 using existing provenance traversal/shared palette,82focused/adjacent checks and actual synthetic browser proof; independent Google Gemini PASS. The old generated viewer fixture had an explicit node speaker field the strict model cannot return; fixture now exercises the real shape. Native16 is unchanged. Next:project reviewed repair into the inactive candidate before its separately authorized publication; actual provider quality/account/domain acceptance remains later.

## 2026-09-28 - Per-utterance idea attribution is not available

- The inspected bundled conversation has 56 moments; 11 belong to two authored
  idea parents, while each of its 1,263 utterances is linked to one moment.
  Impact: the Discussion tree can revisit an exchange under several ideas, but
  cannot show which phrase within that exchange advances each idea. This is not
  a blocker for the existing hierarchy view. If users need phrase-level overlap,
  validate an extraction contract with exact provenance before adding UI or
  inventing attribution from neighboring text.

## 2026-09-25 - Audio library nonblocking follow-ups

- Reopening an already imported recording currently fetches its turns from
  IndraSNet before the local conversation lookup. Impact: an avoidable transfer
  and a failed reopen if the sibling service is down. Not a blocker for normal
  browsing; move the owner/group lookup before the sibling request in a small
  follow-up.
- A simultaneous first import from two clients is protected by the existing
  unique owner/group index, but the losing request may return an error rather
  than opening the winner's conversation. Follow up if real concurrent use
  warrants a retry.

## 2026-09-11 — Orphaned Grafana datasource-plugin processes exhausted host commit (RESOLVED IN WORKING TREE; PR PENDING)

**Evidence:** 741 `gpx_grafana-*-datasource_windows_amd64.exe` processes held
37.15 GB of private commit on the Asus host. 60 of 61 parent PIDs were gone;
only the live `grafana` PID remained. Host commit charge reached 98.6%, and an
unrelated RAM watchdog killed IndrasNet processes while the real consumer was
invisible to it.

**RCA:** On any health-watchdog failure, `start_observability.ps1` stopped only
Grafana's top-level PID (`Stop-Process -Id $process.Id -Force`), orphaning the
per-datasource backend plugin children it spawns (~13 per launch). Because
Grafana was health-killed repeatedly, orphans accumulated; their commit then
starved the host, prolonging the probe failures that caused the kills.

**Mitigation:** `Stop-ProcessTree` (descendant snapshot, then reap) replaces the
single-PID stop at both stop sites, and `Remove-OrphanedRuntimeProcesses` sweeps
dead-parent processes under the runtime root before a new component launches.
728 orphans were reaped live (13 in-use kept); commit 88.7% -> 57.8%.

**Blocker status:** Resolved in the working tree; pending PR review before it
reaches `main`. Grafana's underlying health instability (503/timeouts) remains a
separate open follow-up.
## 2026-09-08 — Production pipeline: word-level audio alignment (DEFERRED)

- **User decision:** implement during productionization, not as a requirement
  for the current public-conversation demo. Non-blocking for this demo/release.
- **Outcome:** as the recording plays or is scrubbed, highlight the actual
  spoken word rather than the whole transcript segment.
- **Pipeline work:** preserve word timestamps from transcription when supplied;
  otherwise align the transcript against the source audio. Text-only imports
  without corresponding audio cannot promise word-accurate timing.
- **Artifact contract:** carry word text, media-relative start/end seconds and
  parent utterance identity through export/import without losing speaker labels
  or source provenance. Keep alignment uncertainty visible; never replace
  missing timing with evenly spaced, invented word timings.
- **Viewer work:** consume those timings for word highlighting and bidirectional
  seeking; retain segment-level fallback for older or unaligned artifacts.
- **Acceptance:** inspect alignment against actual audio (including pauses and
  overlapping speech); test export/reopen, forward/backward scrubbing, playback
  speed changes, and mobile display. Treat missing/uncertain alignment honestly.
- **Relevant boundaries:** transcription/alignment, .threads serialization,
  `lct_app/src/services/youtubeMedia.js`, and `YouTubeSourcePanel.jsx`.

## 2026-09-06 — Public viewer independent review findings (REPAIRED LOCALLY)

Claude Sonnet 5 reviewed implementation 7ca2608 and returned two P3 findings;
the repository gate holds PR #191 pending re-review of the repaired head.

1. `lct_app/src/services/youtubeMedia.js:65`: renaming one speaker rewrites
   full_transcript from utterances, discarding original timestamps/formatting.
   Confirmed with a synthetic timestamped transcript. Preserve the original
   transcript and apply names to structured display fields; test reviewed-file
   persistence/export without losing original source fidelity.
2. `lct_app/src/services/youtubeMedia.js:31`: the three-hour seconds ceiling
   suppresses genuinely bound late passages in imported .threads artifacts.
   Confirmed: one bound utterance at 12,000s produces zero passages. Validate
   finite nonnegative media time independently from import duration policy;
   retain rejection of NaN/infinite/negative times and invalid intervals.

Both repairs now pass regressions: source transcript bytes survive speaker
rename and browser reviewed-file download/reopen; bound passages at 12,000s
remain playable. Seconds retain the existing seek/label guard against epoch
values, not an import-duration cap. No production deployment is claimed yet.

## 2026-09-06 — Public viewer release checks

- **Legacy camera/clustering feedback: resolved locally.** A 104-node source
  graph alternated with 21 clusters on automatic fitView; each node replacement
  armed another fit. Legacy detail now changes only on settled real-user zoom,
  matching the authored-tier boundary. A synthetic browser regression failed
  on detached nodes before the repair and passes after it.
- **Desktop initial framing: open, non-blocking.** Wide layouts may initially
  leave early cards outside the viewport or under the source panel. Center
  restores a clickable start, and timeline navigation selects distant nodes.
  Investigate static-view auto-follow and readable framing separately; do not
  force-click off-screen cards or claim the initial camera is fixed.
- **Node 26/jsdom private Drive unit harness: open, non-blocking.** The existing
  googleDriveThreads happy-path test receives a jsdom Blob without .text() from
  native Response.blob(). Native Chromium transport was checked separately.
  Align the test runtime's Blob/Response pair; do not change product transport
  to accommodate the mismatched harness.
- **Frontend bundle: open, non-blocking.** Viewer release build succeeds but
  emits the existing >500kB chunk warning. Investigate route-level splitting
  after profiling; this release adds no dependency.

## 2026-09-02 — Pull exporter stalls and collector log amplification (LOG AMPLIFICATION RESOLVED; BACKPRESSURE OPEN)

**Evidence:** The Collector produced 12.5 MB of stderr in roughly three hours;
568 of the last 2,000 lines were repeated info-level metric-description
conflicts. Prometheus simultaneously recorded a 10.003-second `otel-metrics`
scrape, and the Collector logged many 9464 write timeouts while LCT reported
three-second OTLP receiver timeouts. Receiver refusal/drop counters remained
zero, so current evidence shows delay and amplification rather than proven loss.

**Mitigation:** Set Collector internal logging to warning level. Warning/error
evidence remains; metric selection, privacy, cadence, scrape and health-probe
timeouts are unchanged.

**Deployment evidence:** Claude Opus 4.6 returned an `APPROVE` review verdict
for the exact bounded two-repository diff. Collector-only activation replaced
PID 4892 with PID 43140 while
Prometheus, Tempo, Grafana, web, LCT, and crawler retained their PIDs. After
multiple scrape cycles the new stderr contained zero info conflicts, three
actionable alias-deprecation warnings, and zero errors; Collector health and the
Prometheus target were green.

**Blocker status:** Log amplification is resolved. Scrape/receiver backpressure
remains open. Measure it after the noise change before reducing metric coverage
or changing cadence.

## 2026-09-01 — Local remote write lost telemetry under shared-host contention (RESOLVED AND DEPLOYED)

**RCA:** At 20:18:50 IST, OpenTelemetry Collector dropped exactly 916 metric
points after its localhost Prometheus remote-write request exceeded its
deadline. The queue was not full, neither process restarted, Prometheus
reported no 5xx response, and host CPU remained approximately 100 percent for
two minutes. The selected-process allowlist explained only 6.7 percent of CPU,
so the exact competing executable was irrecoverable. Collector logs contain 28
remote-write loss events totaling 17,008 points for the day; two delayed batches
were subsequently rejected by Prometheus as out of order. Overlapping Tempo
deadlines and elevated disk queues confirm a recurring shared-host contention
class rather than one unhealthy endpoint.

**Resolution:** The current branch replaces same-host remote write with the
Collector's loopback Prometheus exporter and a Prometheus scrape job, separates
10-second host metrics from privacy-bounded 15-second all-process forensics,
persists Tempo's queue beneath the selected runtime root, and adds two-minute
CPU, attribution-gap, cardinality, and host-thread evidence rules. Commands,
arguments, paths, owners, prompts, transcripts, and credentials remain excluded.
The process-metrics job has a ten-second scrape deadline beneath its 15-second
interval; the three-second HTTP health probes are unchanged.

**Deployment evidence:** Gemini 3.1 Pro independently reviewed the exact diff in
two non-overlapping packets with no P0-P3 finding. After controlled component
restarts, all six Prometheus targets were up, 15 rules were loaded, no alert was
firing, process scrapes completed in 0.42-0.54 seconds under 74-91 percent host
CPU, and prohibited process labels were absent. The corrected recording window
reported 75.2 percent host CPU, 49.6 percent observed-process CPU, and a 25.5
percent explicit attribution gap. The three-second HTTP probes remain unchanged.

**Blocker status:** Resolved. The stack is collecting current evidence. The
remaining coverage and cold-start limitations are tracked separately below.

## 2026-09-01 — IndrasNet replacement exposed an optional-service startup race (OPEN, SIBLING REPO)

**Summary:** During post-deployment verification, Windows Task Scheduler event
330 proved that the incumbent `IndraSupervisor` was explicitly stopped at
22:23:44 by the interactive user account; it did not crash. The one-minute
self-heal trigger launched replacement supervisor PID 17484 two seconds later.
Windows recorded the requesting account but not the client process, and neither
PowerShell operational history nor Security process-creation history contained
a matching caller. The LCT observability installer cannot target this task: its
stop paths derive names only from the static `LCT-Observability-` prefix.

The replacement web child then blocked before binding port 7777 while FastAPI's
lifespan awaited ComfyUI autostart. ComfyUI PID 15872 never opened port 8188.
IndrasNet gives ComfyUI a 600-second readiness timeout and gives the enclosing
web-server startup the same 600-second timeout, so the outer supervisor killed
web PID 29196 and its child near the point where the optional inner dependency
should have timed out. Earlier replacement generations also logged synchronous
SQLite settings reads on the event-loop thread during this critical startup
path.

**Impact:** An optional GPU service can keep the primary HTTP health endpoint
unbound for ten minutes and race the supervisor's own deadline, producing
repeated cold starts even while the event loop remains live. Separately, an
operator-initiated scheduled-task stop cannot currently be attributed to the
calling process after the fact.

**Blocker status:** Blocks IndrasNet availability, not the native telemetry
plane. Prometheus, Tempo, Collector, and Grafana remained healthy and recorded
the IndrasNet target outage. Fix in `TemporalCoordination`: bind the web health
surface before optional service autostart, move optional service startup out of
the lifespan critical path, and give inner dependency deadlines strict margin
inside the outer supervisor deadline. Add an append-only supervisor control
journal carrying action, initiator PID/process, reason, generation ID, and
result; do not widen HTTP health probes.

## 2026-09-01 — Repository-path workload matching mislabeled Tempo as LCT (RESOLVED IN CURRENT BRANCH)

**RCA:** Live validation of the IndrasNet telemetry dashboard labeled Tempo PID
6244 as `LCT backend`. The Collector classified any command line containing
`live_conversational_threads` as LCT; Tempo's command line legitimately contains
that repository path because its config file lives under `ops/observability`.

**Resolution:** The pre-redaction classifier now requires the actual ASGI target
`lct_python_backend.backend:lct_app`. A regression contract rejects repository
path and executable-path matching for this workload. Privacy deletion still
runs after classification, so no command line or path is exported.

**Blocker status:** Resolved and deployed. A later, distinct Collector process
became ready after the component-only restart; Windows reused numeric PID 3876,
which had belonged to an earlier failed launch generation. Direct Prometheus
vectors identify the real LCT
launcher/worker PIDs 42032 and 35148 as `lct-backend`, while Tempo PID 6244 has
no workload label. The UI still showed its old row because its operational
snapshot cache was expired and stuck refreshing, tracked separately below.

## 2026-09-01 — Telemetry dashboard conflates Tempo search latency with readiness (OPEN, SIBLING REPO)

**Summary:** The operational dashboard returned HTTP 200 with current host and
process data, but reported Tempo unavailable with `error=timeout`. Direct
verification returned Tempo `/ready` in about 200 ms while
`/api/search?tags=service.name%3Dlct-backend&limit=20` exceeded three seconds.
The sibling `OperationalObservabilityReader` uses one 0.8-second client timeout
for both calls and only sets `tempo.available=true` after the trace search.

**Impact:** A healthy Tempo backend is shown as offline whenever trace search is
slow, obscuring the distinction between service readiness and query freshness.

**Blocker status:** Non-blocking for metric collection but misleading in the
single telemetry view. Fix in `TemporalCoordination`: publish readiness and
trace-query status separately, keep the readiness check strict, and give the
bounded search its own deadline/stale-result semantics rather than widening one
shared timeout.

## 2026-09-01 — Operational telemetry cache can remain expired while refresh is in progress (OPEN, SIBLING REPO)

**Summary:** After the corrected Collector had completed two process-scrape
cycles, `/api/telemetry/dashboard` continued returning the snapshot collected at
22:56:50. Its freshness metadata reported `expired=true`, age 448.016 seconds,
`refresh_in_progress=true`, and no `last_error`. A second read after 12 more
seconds returned the same snapshot in 244 ms, including the now-stale Tempo
workload label. The direct Prometheus vectors were already correct.

**Impact:** The single telemetry view can look responsive while presenting an
expired process topology and backend status indefinitely, hiding successful
source corrections and current incidents.

**Blocker status:** Non-blocking for collection, blocking trustworthy UI
freshness. The terminal wait inside the refresh thread is not yet identified.
Fix in `TemporalCoordination`: instrument refresh generation/start/phase/end,
enforce an outer refresh deadline, clear abandoned in-progress state, and show
the collected-at age prominently when serving stale data.

## 2026-09-01 — Native child launch phases can stall without attributable evidence (OPEN, NON-BLOCKING)

**Summary:** During the controlled rollout, unrelated native binaries repeatedly
stalled before normal readiness. Collector PID 3876 and Prometheus PID 9184 each
remained at one thread, near-zero CPU, no listener, and empty stderr until the
300-second PID-bound gate failed. A later Collector launch stalled in the
PowerShell launcher before any native PID was published. Ownership-aware retries
recovered all components without widening a timeout, proving that the reviewed
configs were valid but not identifying which Windows loader, security, disk, or
scheduler phase consumed the time.

Windows later reused numeric PID 3876 for a separate healthy Collector
generation during the final classifier rollout. PID equality across those
non-overlapping generations does not imply process continuity; launch identity
must include creation time or a generated launch ID.

**Impact:** A component can be absent for several minutes while status shows a
live wrapper but no actionable native phase. When no new native log exists, the
installer currently reports the previous launch's stderr tail, which can be
misread as the current failure. One retry also encountered a transient lock
while removing `prometheus.pid`; the lock cleared without manual deletion.

**Blocker status:** Non-blocking after recovery; all four native components are
ready and ownership-verified. Next step: emit one launch ID across wrapper,
validation, spawn request, native PID publication, first listener, and first
ready probe; report only logs carrying that launch ID; and retry a verified
stale PID-file removal for a short bounded interval.

## 2026-09-01 — Process attribution is best-effort and generic runtimes remain coarse (OPEN, NON-BLOCKING)

**Summary:** The deployed process scraper attempts every process, but the live
CPU series represented 368 PIDs while Windows reported 571 processes. Windows
access limits, process churn, and muted per-process errors account for some of
the difference. Executable name, PID, and parent PID identify Chrome, Syncthing,
Codex, ChatGPT, and bounded app workloads, but generic `python.exe` and
`node.exe` children remain historically ambiguous after privacy redaction.

**Impact:** The new telemetry can rank the largest contributors and quantify the
unattributed gap, but it cannot always name the job behind a generic runtime.
The Collector also logs a process CPU metric-description conflict every 15
seconds because application and host instrumentation use the same standard
metric name with different descriptions; samples remain queryable by scope.

**Blocker status:** Non-blocking. Do not retain command lines to close this gap.
Next step: add a small reviewed set of coarse pre-redaction workload categories
for test runners and known background jobs, expose bounded process-scrape error
counts, and deduplicate overlapping application/host process CPU instruments.

## 2026-08-31 — Native observability experiment needed a fresh supervision decision (RESOLVED IN CURRENT BRANCH; DELIVERY IN PROGRESS)

**Correction:** The first held-worktree pass stopped reading at the failed
union-copy experiment. The same worklog later records the principled repair:
a fresh restricted ProgramData stage, complete inventory/byte comparison,
Prometheus head-chunk continuity, exact executable hashes, a journaled
two-rename promotion/rollback, and wrapper-owned child restart. The installed
stack then replaced a killed Collector in 9.16 seconds. The unsafe mutable-tree
merge is not part of the final source.

**Resolution:** Ported the final LCT-owned source/config/tests onto current main
without copying runtime data, ignored launcher state, cross-repository files,
or stale viewer code. The colliding draft number was changed from ADR-064 to
ADR-067. Focused contracts pass 19/19; all PowerShell sources parse; live
read-only verification reports all four exact scheduled tasks running with
owned PIDs/listeners, all five Prometheus targets up, ten rules loaded, no
alerts firing, and current LCT OTLP metrics in Prometheus.

**2026-09-01 follow-up:** The four tasks had disappeared while their native
children remained healthy. The bounded repair adds a public non-migrating
`Reconcile` action, independently scoped lifecycle/status actions, fixed-cadence
health watchdogs, 300-second Scheduled Task startup propagation, and descriptive
probe-failure evidence. Live validation re-registered all four tasks without
restarting adopted children, restarted only Collector while peer PIDs remained
stable, recovered a deliberately suspended Collector in 71.818 seconds, and
completed a full cold start with every component ready and ownership-verified.

**Remaining delivery gate:** The updated exact diff requires focused/full
validation, independent-family review, commit/push, CI, merge, and post-merge
verification. The installed task actions intentionally reference the stable
root `live_conversational_threads\ops\observability` path, so that checkout
remains operationally retained.

## 2026-09-01 — Mutable attendee registry was coupled to repository lifecycle (RESOLVED IN CURRENT BRANCH; DELIVERY IN PROGRESS)

**Summary:** The production attendee registry defaulted to
`data/attendee_sessions.json` below whichever checkout ran the backend. An
archive retained 293 canonical records while the active checkout held 16 newer
canonical records plus six identified test fixtures. Worktree cleanup could
therefore lose history or promote fixture data.

**Resolution:** Production now resolves the registry below the platform's
per-user LCT data directory, while the explicit environment override retains
highest precedence. The fail-closed migration validates every record, backs up
every input byte-for-byte, rejects conflicting identities, permits exclusions
only through a source-specific validated manifest, atomically replaces the
destination, verifies it, and never deletes sources. The completed Windows
migration preserved 309 canonical records at the stable path with SHA-256
`093ad41e26374e7746fad151eb83be8bc1989a47db75d86c6344fb87da2fefcc`.

**Blocker status:** No runtime blocker. Delivery follows the same remaining
review/CI/merge gates as the supervision repair. Original inputs and the
run-specific migration backup remain intentionally preserved.

## 2026-08-31 — Unreadable pytest temp ACLs make Git status and trusted push fail closed (OPEN, NON-BLOCKING)

**Summary:** Six old root-level `tmp*` pytest directories in the active hygiene
worktree exist with ACLs that the current user cannot read. `git status` emits
permission warnings, and the bounded trusted-push wrapper correctly treats that
native stderr as a failure before running its test/push gate.

**Impact:** The directories are outside the reviewed commit and no proposed
prune target depends on them, but the active worktree cannot make a complete
untracked-state claim and cannot use the trusted wrapper until the ACLs are
repaired or the generated directories are removed through an explicitly
approved bounded cleanup.

**Blocker status:** Non-blocking for the manifest or its ten clean worktree
targets. Blocking only for the trusted wrapper in this held active worktree.
No directory, ACL, branch, or tracked file was changed during diagnosis.

**Recommended next step:** Establish why pytest created owner-inaccessible
directories, move future `--basetemp` output outside linked worktrees, then use
a separately approved exact-path ownership/cleanup operation for the six known
directories. Do not weaken the wrapper's status gate or hide untracked files.

## 2026-08-31 — Attendee-bridge unit tests write synthetic registry state to the repo (RESOLVED 2026-09-01)

**Summary:** Six pre-existing attendee-bridge unit tests exercise session
persistence without overriding `ATTENDEE_SESSION_REGISTRY_PATH`. A complete
unit run therefore creates `data/attendee_sessions.json` in the active
worktree with synthetic `c-*` fixture records.

**Impact:** Test isolation and worktree hygiene only; the generated file is not
user data and is excluded from the consolidation commit. Left unaddressed, it
can be mistaken for a real artifact or accidentally staged by a broad add.

**Resolution:** The attendee-bridge test module now has an autouse fixture that
sets `ATTENDEE_SESSION_REGISTRY_PATH` to a per-test temporary file. Production
code no longer defaults to a repository path, and `/data/` is ignored as a
second guard. The six known fixture records were preserved in the migration
backup and explicitly quarantined from the canonical per-user registry.

## 2026-08-30 — Desktop Center legibility test samples an animated viewport twice (OPEN, NON-BLOCKING)

**Summary:** The unchanged desktop macro-centering browser test reads the
ReactFlow transform, then independently looks for a rounded percentage label
while the camera animation is still settling. In two isolated/focused runs the
sample and label differed by one point; another run reached the later typography
assertion at a transient 0.91 scale and reported 12.7 effective pixels.

**Impact:** Test reliability only in the evidence collected here. The mobile
deck conditional does not execute at the test's 1440×900 fine-pointer viewport,
and the corresponding desktop source/test body is unchanged in this branch.

**Blocker status:** Non-blocking for the compact mobile deck. The new phone and
touch-tablet journeys, plus the unchanged desktop timeline and relationship-
focus journeys, pass.

**Recommended next step:** Give the graph camera one observable settled-state
contract and assert the badge and effective type against that single snapshot;
do not add sleeps or loosen the legibility floor to satisfy animation timing.

## 2026-08-30 — Desktop sample graph can open with overlapping cards (OPEN, NON-BLOCKING)

**Summary:** Bounded desktop visual QA of the unchanged `sample.threads` graph
shows its three cards overlapping near the upper-left even though the timeline
and controls remain usable.

**Impact:** A small desktop map is harder to scan on first open. This is not
caused by the compact card deck: the new presentation branch is inactive at
the captured 1280×720 fine-pointer viewport.

**Blocker status:** Non-blocking for the mobile viewer productionization.

**Recommended next step:** Reproduce from `sample.threads`, inspect the existing
node-size/layout contract, and add a minimum non-overlap assertion without
changing compact card navigation.

## 2026-08-29 — Backendless Browse reports expected history absence as console.error (OPEN, NON-BLOCKING)

**Summary:** The local-first `/browse` route remains usable when the private
history backend is absent, but its expected server-history probe rejection is
reported with `console.error` as `[Browse] Server history unavailable`.

**Impact:** Low product impact, medium audit noise. Local artifacts still open
and remain private, but a strict browser-console gate cannot distinguish this
expected capability absence from a genuine page failure without an allow-list.

**Blocker status:** Non-blocking for the mobile Drive viewer gate. The mobile
journey asserts zero unexpected console problems and zero network 5xx while
allowing this one known backendless diagnostic.

**Recommended next step:** Model backendless history as an explicit capability
state and log it at info/debug level; reserve `console.error` for a server that
was configured and then failed unexpectedly.

## 2026-08-28 — Live smoke searched speaker legend instead of conversation cards (REPAIRED)

**Summary:** The deployment-triggered production smoke for merge commit
`5b673f0` failed because `getByText('Speaker One')` searched the entire DOM.
The speaker-colour legend intentionally retains participant names, including
while its Display disclosure is closed. The rendered conversation card itself
contained only coloured turn markers and utterance text, which is the actual
product contract the test intended to protect.

**Impact:** The production viewer was healthy and seven of eight live smoke
journeys passed, but the false-positive assertion made the release signal red.
It could also encourage removing useful legend information to satisfy a test
whose scope contradicted its stated intent.

**Blocker status:** Repaired in the smoke harness. This was blocking truthful
post-deploy verification, not a production rendering defect.

**Resolution:** Scope the no-visible-speaker-name assertion to
`.lct-conversation-node`, explicitly assert that the fixture's three cards and
scoped utterance rendered, and keep the separate `data-speaker-id` assertion.
The speaker-colour semantics therefore remain machine-verifiable without
rendering the participant name inside a turn summary.

**Recommended next step:** Run the focused assertion and complete production
suite against the live domain, independently review the exact test/docs diff,
then ship and require the deployment-triggered smoke to return green.

## 2026-08-27 — Vercel preview protection blocks anonymous browser smoke (OPEN, NON-BLOCKING)

**Summary:** PR preview deployments redirect an unauthenticated Playwright
browser to Vercel's own login screen. The deployment check succeeds, but a
direct post-deploy browser run cannot reach LCT without a Vercel protection
bypass or authenticated browser state.

**Impact:** Low. Local production-mode browser coverage proves the cached Drive
reopen behavior, and the public production smoke remains the authoritative
post-merge check. Preview URLs cannot currently provide anonymous end-to-end
evidence before merge.

**Blocker status:** Non-blocking for PR #178; Vercel deployment passed and all
local unit, build, lint, and browser gates are green.

**Recommended next step:** Configure a CI-only Vercel protection bypass secret
for preview Playwright, or deliberately keep preview protection and document
that live browser verification occurs after merge on the public domain.

## 2026-08-26 — Drive-backed viewer needs a Google Web OAuth client

**Summary:** The recipient-side `driveFile` opener is implemented and tested,
but the existing `bold-rain-455402-b9` credential is an installed/desktop OAuth
client. Google Identity Services in a browser requires a Web application client
from the same project with `https://threads.adityaarpitha.com` registered as an
authorized JavaScript origin. No compatible client id is configured in Vercel.

**Impact:** Local file opening and Browser Library remain fully functional. A
deployed `/view?driveFile=...` link will explain that Drive-backed opening is not
configured instead of launching OAuth until `VITE_GOOGLE_DRIVE_CLIENT_ID` is set.

**Blocker status:** Blocks live end-to-end recipient validation and production
activation of the new one-click link; does not block merging the fail-closed
code path.

**Recommended next step:** Sign into Google Cloud project
`bold-rain-455402-b9`, create/locate a Web OAuth client with the production and
local authorized JavaScript origins documented in
`docs/DRIVE_BACKED_THREADS.md`, add its public client id to Vercel as
`VITE_GOOGLE_DRIVE_CLIENT_ID`, redeploy, and test with a Drive-reader account.

## 2026-08-25 — Repository-wide ESLint baseline is red (OPEN, NON-BLOCKING)

**Summary:** `npm run lint -- --quiet` reports 109 errors across pre-existing,
untouched frontend, API-proxy, test, and configuration files. The files changed
for PR #175 pass a scoped ESLint invocation with zero findings.

**Impact:** Medium engineering friction. A repository-wide lint gate cannot
currently distinguish a new lint regression from the historical baseline.

**Blocker status:** Non-blocking for PR #175 because every touched JavaScript
file passes scoped lint and the full frontend unit suite and production build
are green.

**Recommended next step:** Establish and ratchet a zero-new-errors lint baseline,
then pay down existing groups by runtime domain rather than mixing them into an
unrelated viewer repair.

## 2026-08-25 — Worktree Fontsource assets rejected by Vite dev allow-list (OPEN, NON-BLOCKING)

**Summary:** Local Playwright runs from the nested git worktree log Vite
allow-list warnings for Fontsource files resolved through the main checkout's
shared `node_modules`. The production build resolves and embeds the same fonts.

**Impact:** Low and local-development-only. Browser behavior tests pass, but
screenshots from this worktree may render fallback fonts.

**Blocker status:** Non-blocking for PR #175; it does not occur in the built
artifact and is unrelated to the changed viewer semantics.

**Recommended next step:** Give each worktree its own dependency install or add
the resolved shared dependency directory to Vite's development-only allow-list.

## 2026-08-25 — Overview-collapse browser assertion contradicted compact-header behavior (REPAIRED LOCALLY)

**Summary:** The existing `.threads` opener browser journey expects the
conversation title heading to disappear after activating “Hide conversation
overview.” The product correctly switches the control to “Show conversation
overview” but retains the title in the compact persistent header, so the stale
heading-count assertion fails reproducibly.

**Impact:** Low and test-only. The overview control changes state and the viewer
remains usable; this does not affect the NodeDetail focus or Library accessible-
name repairs. The focused regression for the latter passes.

**Blocker status:** Repaired locally; exact-head independent review and remote CI
remain before merge.

**Resolution:** The browser contract now asserts that overview-only content
collapses while the persistent title and navigation remain visible. The same
journey also checks that the animated timeline collapses to zero height and is
inert without requiring its mounted descendants to disappear from the DOM.

**Recommended next step:** Keep the compact-header behavior covered in the
cross-viewport viewer suite.

## 2026-08-24 — Partial optional hierarchy tier aborted valid lower graph (REPAIRED LOCALLY)

**Summary:** A non-empty arc result that omitted one or more themes reached the
strict hierarchy synchronizer outside the consolidation exception boundary.
The resulting L4→L5 orphan error prevented persistence of an otherwise complete
and auditable lower hierarchy.

**Impact:** High before repair. One imperfect optional model response could
discard the useful L1-L4 result after all transcript and model work completed.

**Blocker status:** Repaired locally; the new exact head still requires a fresh
independent review and remote CI before merge.

**Resolution:** Arc consolidation now adopts omitted themes consistently with
the lower consolidators. A shared best-effort synchronization boundary also
drops any incomplete optional tier and higher tiers while preserving the
highest complete prefix. L1-L2 orphaning still fails hard. The actual persisted
repair path, all affected consumers, and real Postgres have behavioral coverage.

**Recommended next step:** Push the follow-up commit, re-review its exact SHA,
and let the fail-closed merge wrapper proceed only with zero findings.

## 2026-08-24 — Grok local hooks and timeout enforcement need repair (OPEN, NON-BLOCKING)

**Summary:** The second Grok review was slowed by global hooks pointing to the
invalid Windows path `/c/Users/adity/anaconda3/python.exe`. The repository
wrapper also accepts `TimeoutMinutes` for Grok but does not currently enforce a
process timeout.

**Impact:** Medium operationally, no review-integrity impact. Hook failures are
explicit and fail open inside Grok; the repository gate still fails closed on
missing/invalid results. A stalled service could nevertheless hold the wrapper
longer than its advertised timeout.

**Blocker status:** Not blocking PR #172 because the review completed with a
parsed result. Out of scope for the hierarchy repair.

**Recommended next step:** Correct the global Grok hook interpreter path and
enforce `TimeoutMinutes` around the Grok child process with stdout/stderr
capture preserved.

## 2026-08-24 — PR #172 independent-review hierarchy findings (REPAIRED LOCALLY)

**Summary:** Independent Grok review found that membership synchronization could
silently select the wrong relationship persistence lane, persisted hierarchy
repair did not reapply the conversation's ADR-063 provider permissions, and the
repair path required unjustified upper tiers for short conversations.

**Impact:** High before repair. The first bug could omit authored temporal and
argument edges, the second could send transcript-derived graph text to an
external provider despite private-only consent, and the third discarded valid
L1-L2 repair work.

**Blocker status:** Repaired locally with behavior tests; fresh independent
review and remote CI are required before merge.

**Resolution:** Hierarchy synchronization now preserves an all-legacy or
all-faithful edge contract and refuses mixed inputs. Persisted repair uses the
same fail-closed privacy/provider selector as initial extraction. Topic, theme,
and arc generation use standard thresholds and remain optional above a durable
L1-L2 repair. Focused, broader, and real-Postgres suites pass.

**Recommended next step:** Push the repair, run Grok against the exact new head,
and merge only if the parsed review has zero findings and every required GitHub
check is green.

## 2026-08-24 — Grok review wrapper mixed diagnostics with JSON (REPAIRED LOCALLY)

**Summary:** The independent-review script redirected stderr into stdout and
then parsed the combined stream as JSON. Grok also returns the requested schema
inside an outer `structuredOutput` envelope. A valid review therefore failed
closed as an unparseable result.

**Impact:** Medium operationally. The gate remained safe, but it could not
distinguish a real review finding from transport telemetry and blocked an
otherwise actionable review.

**Blocker status:** Repaired locally; the next live Grok review is the behavioral
acceptance test.

**Resolution:** Stdout is stored and parsed independently, stderr is retained as
a separate diagnostic artifact, and `structuredOutput` is unwrapped before the
verdict/findings schema is evaluated. Unknown shapes and command failures still
fail closed.

**Recommended next step:** Require the repaired wrapper to produce a parsed,
head-SHA-bound zero-finding artifact before invoking the merge wrapper.

## 2026-08-23 — Postgres integration gate lacks privacy-aware fixtures and shares async loops (REPAIRED LOCALLY)

**Summary:** PR #172's real-Postgres job failed identically on its initial run
and one rerun: 51 tests pass, while the two Phase-2 extraction tests configure
`load_llm_providers()` as an empty list after ADR-063 made provider trust
fail-closed, and the final import-turns HTTP test creates a fresh `TestClient`
whose event loop reuses a global async database engine bound by earlier tests.
The failures are outside the frontend-only Browse diff. PR #171 passed before
merge, but its resulting `main` combines these newer privacy/test-harness paths.

**Impact:** High CI reliability, low immediate product impact. Correct frontend
PRs cannot reach a green required-check state. The privacy failure is a stale
fake, not evidence that production policy should be weakened; the different-loop
500 masked the endpoint's actual ADR-063 raw-retention behavior.

**Blocker status:** Resolved. The fixture repair passed the complete 55-test
real-Postgres gate locally and PR #172's remote Linux job. It does not invalidate the
Browse provider, drag/drop, or offline-entry behavior, whose unit, browser,
build, preview, and Vercel checks pass.

**Resolution:** The Phase-2 fake now returns one explicitly trusted
`owner_private` loopback provider, supplies explicit local-only consent, and
stubs the unrelated hierarchy/edge model stages with valid deterministic
results. The endpoint module now uses one context-managed `TestClient` and
disposes its async pool before that portal loop closes. Once the masked request
completed normally, it also proved the old expected 400 contradicted ADR-063:
the integration boundary now asserts 200 for `personal_private` and 400 for
`hosted_shared`, even when the retired `LCT_MIRROR_RAW` flag is set. Production
privacy behavior was not changed.

**Recommended next step:** Keep the real-Postgres job required on future PRs so
privacy-aware fixtures and async loop ownership remain continuously exercised.

## 2026-08-15 — Provider trust classification has no dedicated settings control

**Summary:** ADR-063 now enforces an explicit `owner_private` / `external`
trust scope for every graph-generation provider. The authenticated settings API
persists the field, and missing or invalid values fail closed as `external`, but
the provider editor does not yet expose a dedicated trust-scope control.

**Impact:** Safe but operationally awkward. New/custom local providers cannot
process private-only meetings until an operator classifies them through the API
or configuration. Existing records are not silently trusted based on their URL.

**Blocker status:** Not blocking the approved owner-operated MVP; the two known
local routes can be explicitly classified before replay. It is a blocker for a
non-technical operator adding another private provider through the UI.

**Recommended next step:** Add a clearly explained deployment-boundary selector
to `LlmProvidersPanel.jsx`, display the effective trust scope in provider cards,
and behavior-test that a missing choice defaults to external.

## 2026-07-03 - Backend catalog selected/effective LLM unit test is red on dirty checkout

**Summary:** While validating route diagnostics for the IndrasNet/LCT supervisor
investigation, the broader focused backend test batch surfaced
`lct_python_backend/tests/unit/test_backend_catalog.py::test_llm_selected_vs_effective_differ_when_providers_override`.
The test expected `cat["active"]["llm"] == "local-ollama"` while the current
checkout returns `tailscale-rtx-llm`.

**Impact:** Medium diagnosability/product-risk. This may mean the settings UI can
blur the distinction between the configured selected LLM and the currently
effective provider override. It also prevents using the backend-catalog unit
suite as a clean validation gate for unrelated instrumentation.

**Blocker status:** Not blocking the current route-diagnostic instrumentation.
The failure is in the pure `build_catalog(...)` unit path, not in the route
wrappers or request-timing helpers.

**Recommended next step:** Inspect recent changes around
`lct_python_backend/services/backend_catalog.py` and
`lct_python_backend/tests/unit/test_backend_catalog.py`; decide whether selected
LLM should remain config-driven while effective LLM reflects provider priority,
then update code or test intent accordingly.

## 2026-07-01 — SSRF: resolve-then-connect DNS-rebind TOCTOU in URL/gdoc fetchers (KNOWN RESIDUAL, deferred)

**Summary:** Surfaced by an adversarial SSRF review of the gdoc-egress fetcher (PR #140,
ADR-059 PR-2 core). Both URL-import fetchers validate the target host by resolving DNS and
rejecting internal IPs, then let `httpx` open the connection — which **re-resolves DNS at
connect time**. A poisoned/rebinding resolver (or short-TTL flip) can return a public IP at
check time and an internal IP (loopback / RFC1918 / `169.254.169.254` IMDS) at connect time
— the classic resolve-then-connect SSRF bypass.

- `services/import_pipeline/import_fetchers.py::download_url_text` (pre-existing).
- `services/import_pipeline/import_fetchers.py::download_gdoc_text` (added in #140).

Both call `assert_url_resolves_to_public_host(url)` (`import_validation.py`), a resolve-once check.

**Why deferred (not a blocker):** Not a regression — `download_url_text` shipped with this
pattern and is gated behind `ENABLE_URL_IMPORT` (default off). `download_gdoc_text`
additionally restricts to a `docs.google.com` / `*.googleusercontent.com` allowlist +
https-only + per-hop re-validation, so an attacker would need to control DNS for Google's
own domains.

**Fix (shared, both fetchers):** Pin the validated IP into the connection so check-time and
connect-time addresses can't diverge — a custom `httpx` transport/resolver that resolves
once, validates every returned address is public, and connects to the pinned IP with the
correct `Host` header + TLS SNI. Apply on every redirect hop. Acceptance: a rebinding test
(public IP at check, `127.0.0.1` / `169.254.169.254` at connect) → fetch refused; no behavior
change for legitimate public hosts or the gdoc export redirect chain.

cf ADR-059 (gdoc double-block), ADR-034 (egress chokepoint), `import_validation.assert_url_resolves_to_public_host`.

## 2026-06-20 — Auth-reject CORS masking + cold-start gate false-negative + retry storm (FIXED 2026-06-23)

**Summary:** Surfaced during the 2026-06-17→19 public-deploy token-mismatch incident
(see `docs/HANDOVER_2026-06-19_public-deploy-token-incident.md`). Three pre-existing
defects that together made a simple auth failure look like a total outage and made it
hard to diagnose. All three FIXED 2026-06-23 (commits below) — the two frontend fixes
reach the live site on the next Vercel rebuild, the backend fix on the next backend restart.

- **Auth-reject responses lack CORS headers → browser shows a misleading "CORS /
  backend unreachable" instead of "401 Unauthorized" (HIGH for diagnosability).**
  The bearer-auth middleware returned 401 *inside* `CORSMiddleware`, so the reject
  response carried no `Access-Control-Allow-Origin`; the browser reported "blocked by
  CORS policy", hiding the real 401 — this is exactly why the token mismatch presented
  as "backend unreachable" with ~185 console CORS errors. **FIXED (`87dec79`):** made
  `CORSMiddleware` the outermost middleware (added last in `backend.py`, after
  `configure_p0_security`) so 401/429/413 rejects flow back out through CORS and carry
  the header. `tests/unit/test_cors_on_error.py` locks in the behaviour + that a
  disallowed origin still gets no header.
- **Cold-start gate false-negative.** First load showed "Private Beta — backend
  unreachable" because the health probe timed out on the cold tailnet (DERP)
  handshake; it succeeds on retry once the path is warm (~50ms). **FIXED (`c440963`):**
  `App.jsx probeBackend` now retries up to 3× — a generous 12s first timeout for the
  cold handshake, then two short backoff retries — before showing the BetaGate.
- **Retry storm (no backoff).** Once auth failed, the frontend fired ~185 failed
  fetches with no backoff. **FIXED (`281d688` + `87dec79`):** a fetch-layer circuit
  breaker in `apiClient.js` — after 4 consecutive failures it fails fast for a 10s
  cooldown; it counts both "failed to fetch" (network-down / CORS-masked 401) and, now
  that 401s are readable, consecutive 401s.

## 2026-06-20 — Feature request: meeting bot session metadata capture

**Summary:** For every meeting the Attendee bot joins, persist structured session
metadata alongside transcript events: attendee roster, available participant
identity/email, join/leave timestamps, bot lifecycle events, recording permission
events, and low-rate screenshot/video samples or derived video-state metadata when
the consent/privacy policy allows it.

**Impact:** Medium/high product value for the live conversation tree. This gives
future summaries, branches, and evidence views provenance beyond text alone, but
it also touches sensitive identity and visual data, so retention, redaction,
local-only storage defaults, and explicit UI affordances need an ADR before
implementation.

**Blocker status:** Not blocking the current live subtitle overlay debug path.

**Recommended next step:** Add an ADR for meeting capture metadata scope and
retention, then implement a narrow first slice that records bot lifecycle,
attendee roster snapshots, identity fields provided by Attendee/Google Meet, and
timestamps before adding any video-frame sampling.

## 2026-06-14 — Diagnostic logging leaked conversation content to console/logs (FIXED 2026-06-14)

**Summary:** A multi-agent + `codex exec` audit of the diagnostic-logging surface
found that several ungated logs echoed private conversation content — counter to
the privacy-first posture and AGENTS.md #9 (diagnostic logging must be gated,
default OFF, opt-in; genuine failures stay loud). Confirmed leaks, all fixed on
`fix/logging-privacy`:

- **Contact PII (frontend, HIGH).** `useTranscriptSockets.logToServer` did an
  unconditional `console.log("[Client Log]", text)`. `audioMessages.js` routes
  contact `display_name`, `matched_phrase`, and `speaker_ids` through it →
  contact identity + matched conversation phrases hit the browser console on
  every consumption match. Fix: gate behind `makeDebug("stt")` (the WS send to
  the backend is unchanged).
- **Raw WS frame (frontend).** `audioMessages.js` catch logged `event?.data` —
  the raw backend frame carries transcript text / node content. Fix: log the
  parse error only.
- **Raw response body (frontend).** `SaveConversation.jsx` logged the raw
  non-JSON response `text` (can echo saved conversation content). Fix: log a
  static message; the parse failure is the signal.
- **Full data dumps (frontend).** `Bookmarks.jsx` (`Loaded bookmarks:` + full
  response), `ImportCanvas.jsx` (`Canvas imported successfully:` + result),
  `useFileUploadStream.js` (STT `stt_http_url` topology + full `telemetry`
  blob), `DualViewCanvas.jsx` (zoom traces). Fix: removed or gated behind
  namespaced `makeDebug`.
- **Transcript preview (backend).** `stt_http_transcriber.py:792,912` logged
  `transcript_preview=%s` at INFO, ungated — while its 5 sibling STT-trace sites
  in the same file gate on `TRACE_API_CALLS`. Fix: gate both.
- **`TRACE_API_CALLS` defaulted ON.** The flag (duplicated across 5 services
  modules: `stt_http_transcriber`, `transcript_llm_callers`,
  `stt_provider_transports`, `local_llm_client`, `llm_gateway`) defaulted to
  `True`, so transcript/LLM-content traces were on by default. Fix: default
  `False` everywhere; set `TRACE_API_CALLS=1` to opt in.
- **`LOG_LEVEL` no-op (backend).** `backend.py` pinned the `lct_python_backend.*`
  package logger to `DEBUG` unconditionally, so `LOG_LEVEL` only affected the
  thin `lct_backend` app logger and every `services/*` DEBUG line was forced into
  the file log regardless. Fix: resolve `LOG_LEVEL` once and honor it for both
  loggers (default INFO → DEBUG diagnostics opt-in).

**New infra:** `lct_app/src/utils/debug.js` — one gated, namespaced frontend
logger (`makeDebug(namespace)`), OFF by default, opt-in via `VITE_LCT_DEBUG`,
`localStorage["lct:debug"]`, or `window.__lctDebug.enable("ns")`. Replaces the
four ad-hoc gates. `vite.config.js` adds defense-in-depth: prod builds mark
`console.log/info/debug` as `pure` (dropped by minification) while keeping
`console.warn`/`console.error` so genuine failures survive. Dead `Input.jsx`
deleted.

**Impact:** Medium. Leaks were to the local browser console and the local
rotating file log (not shipped off-device), so no external exfiltration — but
contact names + conversation phrases in the console violate the local-first
privacy contract and would surface in any screen-share / shared dev session.

**Blocker status:** Not blocking. Shipped on `fix/logging-privacy`.

### Follow-up (2026-06-14) — Error-from-body sweep + logger migration (DONE)

The two follow-ups below were completed in a second pass on the same branch. A
multi-agent discovery + adversarial-review workflow drove both.

**Error-from-body sanitization sweep.** Codex's "~8 sites" estimate was exact for
the *known* set, but the discovery finders surfaced **7 more** raw-body→error/log
sites (≈15 total): frontend `sttSettingsApi.js` (handleResponse, 5 callers),
`speakerNamingApi.js` (also a latent `json()`-then-`text()` double-read bug),
`useFileUploadStream.js:234` (raw body → upload error UI); and backend
`perplexity_factcheck.py:173` + `local_llm_client.py:199/524/739` (raw upstream
provider bodies logged ungated — same class as the STT traces above).
- **Frontend:** new shared `readErrorMessage(response, fallback, {cap})` in
  `apiClient.js`. Prefers the structured FastAPI `{detail}`/`{message}` but caps
  **every** server-controlled return path (the adversarial review caught that an
  early draft left the JSON-detail branch uncapped). Handles the 422 array shape
  `[{loc,msg,type,input}]` by keeping `msg` and **dropping `input`** — `input`
  echoes the submitted payload, which for `byokApi` is the user's **API key**.
  Salvages an HTML `<title>` (proxy 502/504) before capping boilerplate. 10 unit
  tests in `readErrorMessage.test.js` cover the cap, the key-drop, and the
  non-destructive `.clone()` read. All 11 raw-body call sites refactored onto it
  (diagnostics surfaces — ServiceStatus, backend-catalog — pass `cap: 1000`).
- **Backend:** the 4 ungated upstream-body logs now keep the failure **loud**
  (status + provider) but gate the raw body behind `TRACE_API_CALLS` (added the
  flag to `perplexity_factcheck.py`); the LLM-fallback `error_msg` keeps the HTTP
  status always and includes the 100-char body only under the flag.
- **Left as-is (documented):** `SaveConversation.jsx` already reads the body
  defensively without exposing it (earlier fix); the LLM-fallback bodies are
  bounded to 100 chars and gated.

**Logger migration.** `contextualGraphUtils.js` (`VITE_GRAPH_DEBUG`) and
`AudioInput.jsx` (`__LCT_DEBUG_AUDIO`) folded into `makeDebug("graph")` /
`makeDebug("audio")` — zero behaviour change (both were already default-OFF).
`MinimalGraph`'s `__MG_DEBUG__` (named in the original note) does not exist on
this branch — only two genuine `console.warn` persist-failure logs, correctly
left loud.

**`apiClient` API-trace folded in too (per follow-up decision).** `apiClient.js`'s
`TRACE_API` (`VITE_API_TRACE`) previously defaulted to `import.meta.env.DEV`, so
API request lines **and** 500-char response-body previews printed to the console
by default in local dev. It now routes through `makeDebug("api")` — OFF by
default, opt in with `VITE_LCT_DEBUG=api` / `window.__lctDebug.enable("api")` —
and the body preview only computes when the gate is enabled, closing the last
default-on content-to-console path. `LOCAL_SETUP.md` updated accordingly.

## 2026-06-08 — CI: e2e smoke + codex-review red on every PR (test mis-seeding + missing action)

**Summary:** Two PR-gate checks fail on every PR regardless of the change
(surfaced while merging #54; the failing test files + `.github/workflows/e2e.yml`
are byte-identical to `main` — not a regression). (1) `e2e.yml` runs the
"DB-independent" smoke specs against a fresh Postgres (migrations only, no
seeding), but `lct_app/tests/e2e/d4-color-mode-smoke.spec.ts:10` hard-codes
`EXISTING_CONV = '0d6d5d7b-…'` and navigates to `/conversation/<id>` — never
seeded → backend 404 → `.react-flow__node` never renders → 30s timeout.
`lct_app/tests/e2e/initialization.spec.ts:72 › should load without JavaScript
errors` fails on the same backend 404s. (2) `.github/workflows/codex-review.yml`
dies at setup in ~3s: `Unable to resolve action openai/codex-review-action,
repository not found`.

**Impact:** Low but corrosive. Both are **non-required** checks (don't block
merges), but a permanently-red PR gate trains everyone to ignore CI and hides
real regressions. PR #54's e2e run: 2 failed / 5 passed. (GitHub Issues are
disabled on this repo, so logged here per the ISSUES.md convention.)

**Blocker status:** Not blocking (non-required checks; #54 was merged over them
after confirming the failures are pre-existing and unrelated to the branch).

**Recommended next step:** (a) make `d4-color-mode-smoke` self-provision its
conversation via the import/create API in `beforeAll` (the pattern the workflow
header comment says data-dependent specs must follow), or drop it from the
DB-independent smoke list in `e2e.yml`; (b) make `initialization › no JS errors`
tolerant of expected backend 404s on a fresh DB; (c) fix or disable
`codex-review.yml` (pin a real, accessible action).

## 2026-06-01 — Diarization selection saves but doesn't steer the runtime

**Summary:** The "Active engines" Diarization lane (`InferenceLanes.jsx` →
`updateDiarizationSettings`) persists the chosen diarizer (`primary` +
`fallback_priority`) to the DB and reflects it in the catalog/UI, but
`load_diarization_settings` has **no consumer in the live transcription
pipeline** — the saved choice does not change which diarizer actually runs
(the legacy per-provider `diarize_model` path still governs).

**Impact:** Low/cosmetic-but-misleading. The control looks effective; it isn't
yet wired downstream. Honest (no crash, documented here), just inert. Confirmed
by the 2026-06-01 feature-state audit of `feat/e2e-audio-graph-zoom`.

**Blocker status:** Not blocking — surfaced via the lane's "isn't running yet"
override notice. Deferred per maintainer.

**Recommended next step:** wire `load_diarization_settings` into the
transcription pipeline's diarizer selection (or remove the control until it's
consumed). Pairs with the FluidAudio-sidecar-not-bundled gap.

## 2026-06-01 — Active-engines LLM picker: partial-wiring gaps (FIXED 2026-06-01)

Codex re-review of PR #52 (findings D/E/F/G) flagged two LLM-selection gaps in
`InferenceLanes.setLlmPrimary`. Both fixed this session:
- **Gemini switch 400 (D):** switching the LLM lane to Gemini saved `mode=online`
  while keeping the local `chat_model`, which `llm_api.update_llm_settings`
  rejects (validates `chat_model` against the Gemini model list). Fix: resolve a
  real Gemini model (`getLlmModelOptions({mode:'online'})`, fallback
  `gemini-2.5-flash`) and send it on the switch.
- **Local-LLM selection silently overridden (E/F/G):** selecting a local engine
  only sets `llm_config.base_url`, but graph generation runs the first enabled
  `llm_providers` entry — so the choice could be inert. Fix: when the catalog's
  `llm_effective` differs from the selected entry, the save now warns that the
  provider chain governs and must be reordered/disabled (the
  [[lct-llm-config-seam]] divergence, surfaced honestly rather than a false toast).

## 2026-05-31 — Crux detection has no online (Gemini) LLM path

**Summary:** `CruxDetector._detect` routes through `local_chat_json` → the LLM
gateway, which is **openai-compatible only** by design (online/Gemini generation
lives in `transcript_llm_callers`, unreachable from the gateway). So when the LLM
lane is set to online/Gemini mode, crux can't run.

**Impact:** Low. As of 2026-05-31 crux now **fails honestly** — `_detect` raises
`CruxConfigurationError`, which `analyze_conversation` surfaces in the response's
`error` field (HTTP 200) and the crux page renders, telling the user to switch the
LLM lane to a local engine — instead of silently posting to a likely-down local
endpoint. (Found by codex re-review of PR #52, finding B.)

**Blocker status:** Not blocking. Crux works on any local/openai-compatible
provider; only pure online-Gemini mode is unsupported.

**Recommended next step (deferred — out of proportion for this path):** if crux
must run under online-Gemini, add a general Gemini chat-JSON caller (messages in,
JSON out) reusing `_resolve_gemini_api_key` / `_resolve_online_gemini_model` from
`transcript_llm_callers`, and dispatch on `mode=='online'` in `_detect`.

## Rationality features & stubs audit (2026-05-30)

8-agent audit (full report + status table: `docs/AUDIT_RATIONALITY_2026-05-30.md`). Branch `feat/e2e-audio-graph-zoom`. Nothing deleted. Key gaps:

- **[ABSENT] Crux detection.** `is_crux` (`models/graph.py:43`) is a DB boolean **never set True by any code** — yet there is live read-plumbing (`conversation_reader.py:282`, `conversations_api.py:505`) and a dead amber node-styling branch (`MinimalGraph.jsx:218,235`). No `crux_detector.py`, no crux prompt. The "crux" zoom concept is a dead flag.
- **[ABSENT] Double-crux, Ideological Turing Test, steelmanning, devil's-advocate, charitable-interpretation.** No code anywhere — only roadmap docs + a hardcoded "Steelmanning Score: 7/10" mockup (`FEATURE_SIMULACRA_LEVELS.md:762`). "ITT" never appears in the repo.
- **[ABSENT] Cross-speaker agree/disagree map.** Node↔node `agrees`/`disagrees` edges exist + render, but with **no speaker attribution**. "Where does speaker A disagree with speaker B" does not exist; `speaker_analytics.py` does time/turns/roles only. New build.
- **[ORPHANED] Real fact-check verification unreachable.** `POST /fact_check_claims/` (`perplexity_factcheck.py:111` — verdict + citations) is only called by `archive/TranscriptApp.jsx`. The live banner (`openai_factcheck`, `NodeDetail.jsx:285`) is classification only, not verification, and is **not persisted** (`Claim.verification_status` hardcoded `None`; save fn commented out in `db_helpers.py:31`).
- **[ORPHANED] Three detectors built but unlinked in UI.** Bias (`/biases`), Frame (`/frames`), Simulacra (`/simulacra`) have complete backends + pages + routes (`AppRoutes.jsx:33-35`) but **no nav link** — reachable only by typing the URL. Quick win: add links.
- **[ORPHANED] ClaimDetector / ArgumentMapper / IsOughtDetector.** `claim_api.py`/`argument_api.py` define handlers but **no APIRouter** and are never mounted in `backend.py`; broken root-relative imports. Wire or delete.
- **[ORPHANED] intent_signal ("prayer") extraction (ADR-013 Contract C).** Persistence complete + tested (`intent_signal_persistence.py`) but **no detection prompt and zero callers** — the consumption side has no live producer.
- **[ORPHANED] `conversation_pipeline/` orchestrator + 8 stages (ADR-030 §D3).** Fully built + tested, imported only by tests; the 3308-LOC `stt_ws_session.py` + 1523-LOC `import_bulk_pipeline.py` still own the live flow. Finish cutover or delete (tracked in TECH_DEBT).

## Settings status honesty + 3-lane redesign (2026-05-30)

- **[FIXED] Home "ACTIVE" chip could show green for a not-running backend.** Original FluidAudio case (planned, no sidecar) fixed; adversarial review then found it survived for cloud backends (status "configurable", no key, no probe) and for local servers in the pre-probe window. Fixed: green now = probe-verified running only (`lct_app/src/components/settings/backendState.js` shared `runState`/`isServing`, consumed by `BackendCard.jsx` + `CapabilityLane.jsx`). Selected-but-not-running → amber; cloud/unprobed → neutral "SELECTED".
- **[KNOWN] Diarization lane models only the dedicated post-flush diarizer.** Speaker labels can also come from the STT provider (whisper/openai routes with `supports_diarization`); the UI now says "via STT" when the active STT entry has `provides_diarization`, but the two diarization sources are not unified.

## Full-offline local bring-up: bugs + config gaps (2026-05-29)

Found wiring a fully-local (no-cloud) run + E2E on branch `feat/e2e-audio-graph-zoom`.

- **[FIXED] `share_api` wrong-module import (blocking, on `main`).** `lct_python_backend/share_api.py:63` imported `get_async_session` from `lct_python_backend.db` (only exposes `Database`), not `lct_python_backend.db_session` (canonical; ~18 other API modules use it). Backend crashed at import (`ImportError: cannot import name 'get_async_session'`). Any fresh boot of `backend.py` hits this. Fixed.
- **[FIXED] Missing `greenlet` dependency (blocking).** SQLAlchemy async (`db_session.py` `create_async_engine`/`AsyncSession`) requires `greenlet`; pinned `sqlalchemy==2.0.25` markers didn't pull it on this platform → every async-DB request 500'd ("the greenlet library is required... No module named 'greenlet'"). Added `greenlet>=3.0.0` to `lct_python_backend/requirements.txt`.
- **[CONFIG] `STT_HTTP_TIMEOUT_SECONDS` default too low for file STT.** `.env.example` ships `10` (code default 30). Multi-minute audio via remote whisper exceeds it → `WriteTimeout` after retries (~77s) and the upload SSE errors. Worked around with 600 locally. Recommend a larger default for the upload/file path or a dedicated upload-timeout knob separate from the live-STT chunk timeout.
- **[CONFIG] Default local chat model `glm-4.6v-flash` unusable for graph-gen.** It is a vision model; the transcript→graph JSON call takes >120s on the RTX LM Studio → hits `LOCAL_LLM_TIMEOUT_SECONDS=120`, then falls back to Modal Qwen (unreachable) → graph never generates. Switched to `openai/gpt-oss-20b` (~6s warm). Recommend a fast text default.
- **[CONFIG] LM Studio rejects `response_format: json_object`.** Errors `'response_format.type' must be 'json_schema' or 'text'`. With `LOCAL_LLM_JSON_MODE=true` the gateway 400s then retries text-mode. Set `LOCAL_LLM_JSON_MODE=false` to avoid the churn; consider gateway `json_schema` support.
- **[CONFIG] Dead online fallbacks remain in offline mode.** With `DEFAULT_LLM_MODE=local` the provider chain still includes Modal Qwen + OpenRouter; Modal is unreachable (ReadTimeout) and is tried on any local failure, adding latency. True-offline should make the provider list local-only.
- **[LATENT BUG] `ZoomControls.jsx:11` imports `useEffect` from `'prop-types'`** (should be `'react'`). If that component mounts, its keyboard-shortcut `useEffect` throws. The live level-of-detail UI is the `MinimalGraph` tier-tab strip (`moments/ideas/topics/themes/arcs`), not `ZoomControls`, so this is currently latent. Fix the import or remove the unused component.
- **[PERF] IndrasNet whisper (:7777) ~4× realtime.** 20s→86s; full 8-min file ≈ 25–35 min. Not blocking but slow for large imports; worth profiling the orchestrator (model size / diarization cost) from the IndrasNet side.

## Consumption-prayer feature follow-ups (2026-05-18)

The manual-trigger consumption-prayer feature (chip + drawer + selection toolbar in `NewConversation.jsx`, talking to IndrasNet via the proxy in `lct_python_backend/consumption_prayer_api.py`) shipped this session. Backend tested (93 unit tests pass). What's pending:

- **Frontend not browser-verified yet.** Components are syntactically clean and follow existing LCT React conventions (JSX + Tailwind + PropTypes), but the live render in `npm run dev` hasn't been smoke-tested. Risks: selection-rect positioning under specific viewport widths, drawer animation timing with the existing `animate-slideIn`, chip z-index against other floating overlays, contact picker dropdown overflow on narrow screens. Recommended next step: bring up dev server, open `/new`, drag-select a sentence, walk through chip → drawer round-trip.
- **Auto-detect path deferred (task #17).** `agenda_query_detector.py` (51 tests, name-grounded watch list + 56 phrase substrings) is built but NOT wired into `stt_live_runtime`. Today only the manual selection-toolbar trigger fires lookups. Auto path requires: session-registry to push WS events from an HTTP-initiated lookup, OR routing the detector's HTTP call through the same response-return path the manual endpoint uses. Picking the shape is the open question.
- **WS event emission (task #5) + WS handler in NewConversation (task #8) deferred.** Manual MVP uses HTTP response → state update; no WS push needed. These re-open only when auto-detect lands.
- **Session-start contact picker (task #18) deferred.** The selection toolbar has its own per-selection picker with smart defaults (selection-mentioned names bump to top), so a session-level picker is optional UX rather than required wiring.
- **ADR not yet written (task #9).** The consumption-prayer design — production/consumption distinction, prayer-type slot architecture for the toolbar, manual-first MVP rationale, HTTP-vs-WS choice — lives in commit message bodies and session memory entries. Promote to a proper ADR when the design has weathered some real use.
- **`lct_python_backend/services/consumption_trigger.py` + tests stay uncommitted on disk** — the implicit-detection LLM gate (41 tests, all pass) was mothballed when the user picked explicit-verbal-trigger as MVP. Lives alongside committed code so it's available to revive without re-deriving. Should stay uncommitted unless/until the implicit path becomes interesting again.

Operational note: deployed IndrasNet flapped under sustained load this session (the populate-contact-paths script triggered ~150+ rapid `POST /api/contacts/{id}` calls; the server started returning timeouts after ~50). Retry logic in `scripts/populate_contact_note_paths.py` handles it but suggests IndrasNet has a request-handling bottleneck that's worth investigating from their side — not blocking us.

## Deployment Security Follow-ups (2026-05-07)
- Docker build context can include local secrets because the repo currently has no `.dockerignore`, while `Dockerfile` copies `lct_app/` and `lct_python_backend/` into build stages. Impact: local `.env` files or other ignored-but-present credentials can be baked into an image or exposed to the Docker daemon during build; blocker status: deployment-blocking for public/server use. Recommended next step: add a restrictive `.dockerignore` that excludes `.env*`, local caches, virtualenvs, `node_modules`, `.tmp`, test artifacts, logs, and other non-source files before building deploy images.
- Frontend dependency audit was cleaned on 2026-05-07 (`npm audit --package-lock-only --json --prefix lct_app` reports 0 vulnerabilities), but the Docker frontend build stage still uses `npm install` rather than a reproducible lockfile install. Impact: future image builds can drift from the audited lockfile within semver ranges. Recommended next step: switch the Docker frontend build stage to `npm ci` after confirming the lockfile is committed and CI/build cache behavior is acceptable.

## Verification Follow-ups (2026-04-13)
- `lct_python_backend/tests/unit/test_transcript_processing_runtime.py::test_graph_timer_forces_update_when_accumulator_keeps_accumulating` currently fails under local verification because `TranscriptProcessor._run_batch_timer()` defers flush when pending text remains below `graph_min_flush_chars` (default 80 chars), so the test's short `"First finalized transcript chunk."` input never forces a graph update after the timer. Impact: unrelated runtime verification noise during graph-work sessions; blocker status: non-blocking for authored-hierarchy rewrite, but it weakens confidence in timer-path coverage. Recommended next step: decide whether the test fixture should lower `graph_min_flush_chars` explicitly or whether the timer behavior has drifted from the intended product rule and should be changed in code.

## Runtime Blockers (2026-02-10)
- Live/import LLM routing mismatch (confirmed 2026-04-03): import graph generation loads `llm_providers` and can honor the saved provider list, but `/ws/transcripts` only loads `llm_config` and constructs `TranscriptProcessor` without `providers`, so live graph generation silently falls back to `get_default_providers()` from `llm_config.py` instead of the saved provider order/credentials. Impact: live and import can use different LLM backends under the same visible settings, and any serious LLM BYOK implementation must fix the live seam first. Recommended next step: thread runtime provider lists into `WsSessionContext` and standardize runtime LLM overlay behavior across live + import.
- Online STT credential blocker (confirmed 2026-03-20): the currently configured OpenAI audio credential returns `401 Unauthorized` against `https://api.openai.com/v1/audio/transcriptions`, so the online diarized fallback route is configured in settings but will not execute successfully until that key is replaced/rotated.
- `live_conversational_threads` STT defaults point all providers to `ws://localhost:43001/stream`, but no local listener is running on port `43001`.
- Active local Parakeet service (`http://localhost:5092`) is HTTP-only (`/v1/audio/transcriptions`) and does not provide the websocket `/stream` endpoint expected by `AudioInput` provider socket flow.
- Live graph updates from `/ws/transcripts` depend on local LLM generation (`lct_python_backend/services/transcript_processing.py`), but configured LLM base URL `http://100.81.65.74:1234` is intermittently unreachable/timing out; result is no `existing_json` updates even when transcript events are persisted.
- During shutdown, long-running local LLM calls can keep backend workers alive long enough for `start.command` to force-kill the backend process after grace timeout; investigate graceful cancellation/timeout handling in transcript processing path.
- E2E input blocker for cloud-backed media: Google Drive file-provider paths can be present in Finder with size metadata but not materialized locally; direct reads/ffmpeg decode can block indefinitely until file is downloaded (`/Users/aditya/Library/CloudStorage/.../ZOOM0123.MP3` repro).
- Under sustained high-throughput websocket streaming (scripted `audio_chunk` bursts), `final_flush` ack can still take ~28s (`flush_ack_ms=27940` observed on 2026-02-14) even with Gemini mode enabled; likely backlog-dependent in STT/flush sequencing and needs follow-up if low-latency stop behavior is required.
- After the latest flush refactor, `flush_ack` is intentionally near-immediate (~1 ms) but graph updates now arrive asynchronously after ack; clients that disconnect immediately after receiving `flush_ack` can miss late `existing_json`/`chunk_dict` updates unless they keep the socket open briefly.
- During `POST /api/import/process-file` retries on 2026-02-25, STT chunk requests to `http://100.81.65.74:8001/v1/audio/transcriptions` still fail repeatedly with transient transport errors (`ReadError`, `RemoteProtocolError`), so retry/backoff improves resilience but does not fully recover while WhisperX connectivity remains unstable.
- Remote IndrasNet `/api/transcribe` defaults missing `diarize` form fields to `"true"` (confirmed via remote code inspection on 2026-03-08). Callers that omit the field can trigger unexpected diarization latency/GPU load even when their local feature flag is off; fix callers to send `diarize=false` explicitly or change the proxy default.
- Remote IndrasNet GPU overflow path is currently unreliable under contention: a live probe on 2026-03-08 fell through to Modal WhisperX and returned `workspace billing cycle spend limit reached`, so queued/live transcription can fail instead of spilling over cleanly when local WhisperX is busy.
- Path-A local diarization prerequisite gap (2026-02-25): `live_conversational_threads/.venv` currently lacks `torch` and `pyannote.audio`, so enabling `STT_PARAKEET_PYANNOTE_ENABLED=true` will fail fast until optional diarization dependencies are installed in the runtime venv.
- Path-A compatibility gap (2026-02-25): `pyannote.audio==3.1.1` is incompatible with `huggingface_hub>=1.0` (runtime error: unexpected `use_auth_token` argument); local setup requires pinning `huggingface_hub<1.0`.
- Path-A media decoding instability (2026-02-25): direct MP3 diarization path intermittently fails in torchaudio/libmpg123 with tensor-size mismatch (`Expected size 160000 but got 159165`) on some files; converting inputs to PCM WAV before diarization avoids this failure in current testing.
- Local Parakeet content variance (2026-02-25): some short mp4/webm uploads return empty transcripts (no text segments) while equivalent speech WAV clips transcribe correctly; likely codec/content sensitivity that needs a deterministic preprocessing fallback in upload flow.
- ~~Obsidian canvas export gap for upload-generated conversations (2026-02-25)~~ **RESOLVED (2026-03-05)**: `persist_import_graph()` added to `import_persistence.py` and called after `processor.flush()` in `import_bulk_pipeline.py`. `Node`/`Relationship` rows are now materialized for import-flow conversations; `POST /export/obsidian-canvas/{conversation_id}` returns 200.
- ~~Live/headless conversation semantic-persistence gap (confirmed 2026-03-20)~~ **RESOLVED (2026-03-20)**: ADR-019 Phase 1 moved canonical live graph persistence to the backend (`live_graph_persistence.py` + `stt_ws_session.py`). Finalized live/headless graph updates now materialize durable `Node`/`Relationship` rows without depending on the browser autosave hook.
- ~~Imported-audio speaker-materialization gap (confirmed 2026-03-20)~~ **RESOLVED (2026-03-20)**: import audio now persists canonical `Utterance` rows and speaker evidence, and the Anand 10-minute validation conversation (`1349fc27-c9dc-4b97-92e0-571df28c9754`) materialized `79` utterances plus `79` speaker-segment assignments. Paired `.canvas` + `.txt` export now reads from that durable transcript/read-model state instead of an utterance-less fallback.
- Import diarization job observability gap (confirmed 2026-03-20): `import_diarization_queue.py` still keeps job state in memory, so background job ids can disappear after process restarts or when debugging later from a fresh client. Impact: non-blocking for the new immediate import speaker-materialization path, but still weak for operator visibility, retry/debug UX, and long-running background refinement. Recommended next step: move import diarization job state into a durable store and expose terminal job outcomes independently of process lifetime.
- ~~Artifact auto-routing confirmation gap (confirmed 2026-03-21)~~ **RESOLVED (2026-03-21)**: artifact exports are now tracked in `PipelineArtifact`, and renaming speakers from the legend triggers a backend reroute/re-export pass via `POST /api/conversations/{conversation_id}/artifacts/reroute`. The first import still lands safely at the root `Conversations/` folder, but once names are confirmed the paired `.canvas` + `.txt` files can be regenerated into the participant folder without rerunning STT or spending additional API credits.
- ~~Import graph densification semantics gap (confirmed 2026-03-21 on Anand rerun `7c5e5141-1441-4120-bd29-3113a29cca0b`)~~ **RESOLVED (2026-03-21)**: `import_graph_refinement.py` now includes first-pass `contextual_relation` / `edge_relations` / `linked_nodes` in the refinement prompt and rejects any refined graph that collapses previously present contextual structure. Follow-up validation on conversation `8aa49f33-2e0e-4444-806c-318a71c58673` preserved and improved relational richness (`edge_count 40 -> 44`, `contextual_node_count 20 -> 20`, `linked_node_count 20 -> 20`, `tangent_count 0 -> 1`, `return_count 0 -> 3`), and the exported canvas shifted from a single-row strip to a multi-band graph (`21` text nodes, `174` edges, `14` x-columns, `13` y-bands).

## Validation & Testability (2026-04-03)
- Optional dependency import-coupling in backend module graph (confirmed 2026-04-03): importing `import_api` or `transcript_processing` in focused tests currently requires `google-genai`, `pydub`, and `pdfplumber` to be installed because optional LLM/media/parser integrations are imported eagerly at module load time. Impact: unit/integration tests on lean dev environments fail during collection before exercising actual behavior, which hides logic regressions behind workstation setup. Recommended next step: lazy-import optional integrations in production modules or centralize shared stubs in `conftest.py` / test helpers instead of duplicating them per test file.

## Sibling Repo UI Validation Debt (2026-04-09)
- `TemporalCoordination/grimoire/IndrasNet/indras-ui` does not currently offer a clean whole-app TypeScript build signal. `npm run build` hits two kinds of preexisting failure:
  - sandbox-unfriendly writes to `node_modules/.tmp/*.tsbuildinfo`
  - broad unrelated TS errors in untouched files under `_drafts`, `database-viewer`, `media-router`, `DesignPlayground`, and other UI modules
- Impact: non-blocking for the new GPU priority policy feature itself, but blocking for high-confidence frontend validation on future IndrasNet UI work until the baseline is cleaned up or a narrower CI target is introduced.
- Recommended next step: add a targeted UI validation command for production surfaces only, or reduce the existing `indras-ui` TS error floor so feature work can use full `npm run build` as a meaningful signal again.

## Frontend Persistence / Autosave (2026-04-03)

### Duplicate server autosave paths in the browser
- The frontend currently uses two separate server persistence paths for live/new sessions:
  - `lct_app/src/hooks/useAutoSave.js`
  - `lct_app/src/components/audio/useAudioInputEffects.js`
- Both can write conversation state back to the backend, which risks redundant writes and makes it
  harder to reason about future auth-gated save behavior.
- Blocker status: non-blocking for the new IndexedDB latest-draft slice; potentially confusing for
  the upcoming account-auth/save-ownership work.
- Recommended next step: consolidate browser-originated server persistence into one explicit path
  before adding auth-gated saved conversations.

## ADR-018 Edit History Contract Mismatch (2026-03-20)
- `EditHistory.jsx:178` expects `edit.user_comment`, `statistics.by_target_type`, and optional `edit.feedback` — these field names must match whatever the backend API returns. ADR-018 proposes collapsing `EditFeedback` into `annotations` and adding `actor_type`, but the frontend has not been updated to match either the current or proposed contract.
- Semantic overcount risk: if `user_comment` continues to mean "initial edit rationale" (set at creation time), then counting non-null `user_comment` as "feedback count" will overcount — every edit with a rationale will appear as having feedback. ADR-018 should clarify whether `user_comment` is rationale (immutable at creation) or annotation (post-hoc), and the frontend counter logic should match.
- `actor_type` is not yet on the `EditsLog` model (`models/interaction.py`), so the export endpoint cannot filter by actor. This is the real gap for training data export — without it, LLM-suggested edits cannot be excluded.
- Migration assumption bug (confirmed 2026-03-20): `lct_python_backend/alembic/versions/adr_018_edit_history_contracts.py` originally assumed the legacy `edit_feedback` table always existed and called `op.drop_table('edit_feedback')` unconditionally. On local DBs that never had that table, `alembic upgrade head` stopped at `add_intent_signals`, which in turn blocked later schema work such as Phase 2A utterance speaker columns and broke canvas export with `column utterances.speaker_source does not exist`.
- Alembic version-width bug (confirmed 2026-03-20): the original Phase 2A migration revision id `add_speaker_segments_materialization` was longer than the local `alembic_version.version_num` width, so Alembic could run the DDL and still fail when writing the new version marker (`value too long for type character varying(32)`). This blocks `upgrade head` on local PostgreSQL until the revision id is shortened.
- Blocker status: non-blocking for current usage; blocking for training data export feature.
- Recommended next step: implement ADR-018 decisions on the model layer first (`actor_type` column + migration), then update the API response shape, then update `EditHistory.jsx` to match.

## Divergent Shadow Copies in Frontend (2026-03-20)
- Three `(1)` suffixed files in `lct_app/src/components/` are divergent shadow copies (not byte-identical duplicates): `AudioInput (1).jsx`, `ExportCanvas (1).jsx`, `ThematicView (1).jsx`. They are not imported anywhere but risk accidental use. Should be deleted after confirming no unique code worth preserving.

## Tech Debt Scan Findings (2026-03-19)

### Stale TODOs — Deferred Decisions
- **`analysis_events` table** (`intent_signal_persistence.py:12,101,235`): ADR-013 approved intent signals schema but the `analysis_events` table referenced in 3 TODOs was never created. **Decision: defer.** Intent signal persistence works without it. Remove TODOs and add `analysis_events` as a future schema extension when cross-session signal analytics are built (ADR-016 scope).
- **Alert handlers** (`instrumentation/alerts.py:339,349,359`): Email, Slack, and webhook handlers are stubbed with log-only implementations. **Decision: keep stubs, add deprecation note.** Alerting is not on the near-term roadmap. If a monitoring need arises, integrate with an external service (e.g., PagerDuty, Grafana alerting) rather than building custom delivery.
- **Edit `user_id` from auth** (`edit_history_api.py:58`): Resolved by ADR-018 — replace with role-based `actor_type` field.

### Layer 2 API Mounting
- **`claim_api.py` and `argument_api.py` are not mounted** in `backend.py`. The backend services are fully implemented but the HTTP endpoints are unreachable. **Decision: defer mounting until frontend consumers exist.** The services work as internal modules (called by analysis_api). Mounting them without a frontend would create unused attack surface. When argument tree visualization is built, mount them and add integration tests.

### Pre-existing Security/Settings Bugs (found during PR #44 review)
- **STT cloud API keys silently discarded on save** (`useSttSettingsForm.js:38-49`): `normalizeSttSettings(form)` calls `normalizeCloudFallbackProviders()` which forcibly rewrites every cloud provider's `api_key` to `""` before the save request is sent. Freshly entered OpenAI/OpenRouter keys never reach the backend. The UI looks writable but silently drops credentials. **Pre-existing, not introduced by PR #44.**
- **`AUDIO_DOWNLOAD_TOKEN` leaked to browser** (`stt_config.py:205-217`, `SttDiagnosticsPanel.jsx:160`): `sanitize_stt_config_for_client()` masks cloud provider API keys but leaves `download_token` untouched. The diagnostics panel renders it verbatim. **Pre-existing, not introduced by PR #44.**

### Data-Integrity Bug
- **`_iter_contextual_relations` fallthrough bug** (`import_persistence.py:78-88`): When `_add()` rejects a duplicate or empty relation in list-of-objects input, the code falls through to `item.items()` which yields raw dict keys (`related_node_name`, `relation_text`) as graph node names. This corrupts graph data for any LLM output with duplicate node references. Fix: add `continue` after the `_add` call in the list branch. Documented in `test_import_persistence_helpers.py`.

## Deployment Blockers (2026-04-03)

### VPS public ingress blocked outside host
- Backend bootstrap on `15.223.245.244` succeeded locally: Postgres, `lct-backend`, and Caddy all start; `http://127.0.0.1:8000/api/import/health` returns `200`.
- Public access to `http://15-223-245-244.sslip.io` and `https://15-223-245-244.sslip.io` times out from outside the VPS.
- Caddy/ACME logs show Let’s Encrypt `http-01` and `tls-alpn-01` challenge failures caused by connection timeouts to `15.223.245.244` on ports `80/443`, which strongly suggests an external firewall/security-group rule rather than an application failure.
- Blocker status: blocking public backend deployment and therefore blocking Vercel frontend cutover.
- Recommended next step: open inbound `80/tcp` and `443/tcp` (and keep `22/tcp`) in the VPS provider firewall / AWS security group, then re-run the public smoke test and allow Caddy to obtain the certificate.

## STT Orchestrator Findings (2026-04-08)

### Full IndrasNet startup can hang before port bind on Windows after agent autostart
- After surgically syncing the remote `agents/routes/transcription.py` websocket route and the Python-compat fallback fix to `100.81.65.74`, a controlled restart of the Windows `7777` web server no longer produced the old stale-HTML behavior, but the server still failed to accept traffic.
- Evidence from redirected remote startup logs:
  - `python -m grimoire.IndrasNet.agents.web_server.app` on port `7777` logs `Started server process [...]` and `Waiting for application startup.`, then never reaches `Application startup complete.` and never opens a `LISTEN` socket on `7777`.
  - The same app started with `PYTEST_CURRENT_TEST=1` and `PORT=7778` reaches `Application startup complete.` and `Uvicorn running on http://0.0.0.0:7778`, proving the base FastAPI app and the new websocket route can boot when the test-skipped startup block is disabled.
- The isolating difference is the lifespan block guarded by `if not os.getenv("PYTEST_CURRENT_TEST")` in `TemporalCoordination/grimoire/IndrasNet/agents/web_server/lifecycle.py`, which auto-starts agents/services and schedules background workers.
- Most likely root cause: Windows multiprocessing spawn during agent autostart. `TemporalCoordination/grimoire/IndrasNet/agents/web_server/agents.py` starts `beeper` / `obsidian` / `meet` via `multiprocessing.get_context("spawn")` during web-server startup; on the affected host, that path repeatedly imports `grimoire.IndrasNet.agents.web_server.app` (matching the repeated `runpy` warnings in stderr) and appears to prevent the parent Uvicorn process from completing startup/binding `7777`.
- Secondary observation: the temporary healthy diagnostic listener on `7778` was reachable on `127.0.0.1` from the Windows host, but timed out from the LCT machine over Tailscale. That suggests a separate external-access/firewall policy on nonstandard ports, but it is not the primary blocker for the real `7777` route.
- Impact: even with the websocket route deployed, the production `7777` web server can fail before bind, leaving LCT unable to reach either `/api/transcribe` or `/api/transcribe/stream`.
- Blocker status: blocking remote end-to-end validation of the orchestrated live websocket path.
- Recommended next step: make agent autostart deferrable or disable it during web-server boot on Windows, then confirm `7777` reaches `Application startup complete.` before re-testing `/api/transcribe/stream`. The lowest-risk diagnostic patch is an explicit env flag to skip only agent autostart (not the whole lifespan), which should confirm whether `start_agent_process(...)` is the true blocker.

### WhisperX websocket proxy on Windows must use `127.0.0.1`, not `localhost`
- During live validation on 2026-04-09, the Tailscale path itself was proven healthy: raw TCP, HTTP, and websocket handshakes to `100.81.65.74:7777` all worked while the remote IndrasNet server was alive.
- The remaining realtime-stream failure came from the orchestrator proxy's upstream hop. On the Windows host:
  - `http://127.0.0.1:8001/health` returned healthy status
  - `ws://127.0.0.1:8001/v1/audio/stream` connected successfully
  - `ws://localhost:8001/v1/audio/stream` timed out during opening handshake
- Root cause: the websocket proxy in `TemporalCoordination/grimoire/IndrasNet/agents/routes/transcription.py` built its upstream URL from the WhisperX HTTP base URL and preserved `localhost` in the netloc. On this Windows host, the realtime websocket server is reachable via IPv4 loopback but not via `localhost`.
- Impact: clients could connect to `/api/transcribe/stream` over Tailscale, but the proxy immediately failed when it tried to reach WhisperX upstream, so no transcripts were produced.
- Status: fixed in sibling repo commit `3a999b1 fix(transcription): use IPv4 loopback for whisperx stream proxy`.
- Validation: after the fix, end-to-end websocket transcription through `ws://100.81.65.74:7777/api/transcribe/stream` succeeded from the LCT machine, reducing the sample turnaround from about `29.9s` on the old HTTP path to about `7.6s` on the first streamed run.

### Remote IndrasNet `/api/transcribe` route returns 500 after coordinator timeout
- Reproduced against the active Windows/Tailscale orchestrator at `http://100.81.65.74:7777/api/transcribe` with a short local sample posted from the LCT machine.
- Observed behavior: request spends about `10s` in the orchestrator path and returns `500 {"error":"'_asyncio.Task' object has no attribute 'cancelling'"}` instead of falling back cleanly.
- Root cause in remote orchestrator code: `core/gpu_backends.py:818-823` calls `asyncio.current_task().cancelling()` directly inside the `except asyncio.CancelledError` fallback path. That method exists on Python 3.11+, but the active Windows environment appears to be older (`_asyncio.Task` without `cancelling()`), so the fallback path itself crashes.
- Impact: live and upload callers using the `7777` route can hard-fail instead of degrading to Modal WhisperX when the local GPU slot is busy.
- Recommended next step: patch the remote orchestrator to use the same Python-3.9-safe pattern already present in `core/llm.py` (`getattr(task, "cancelling", lambda: False)()`), then re-test the `7777` path under load.

### Coordinator priority does not forcibly interrupt in-flight WhisperX work
- `agents/routes/transcription.py:75-84` already submits LCT requests at `priority=0` (`CRITICAL`), so there is no higher-priority knob available today for live transcription callers.
- The GPU coordinator can signal preemption (`core/gpu_coordinator.py:233-247`), but the active single-file WhisperX route in `core/gpu_backends.py:797-807` awaits one long HTTP call to `localhost:8001` and only inspects `task.preempt_signal.is_set()` after that call returns.
- Result: a CRITICAL live request can jump the queue for the next slot, but it does not forcibly stop an already-running background WhisperX transcription unless that background workflow is chunked/cooperative. Some reprocessing flows are cooperative (`core/reprocessing/audio.py:221-383`), but the direct `/api/transcribe` path is not.
- Impact: priority helps only at chunk boundaries or between jobs; it does not solve long in-flight background transcriptions monopolizing WhisperX.
- Recommended next step: either route live STT directly to the WhisperX server/streaming path, or make background WhisperX consumers chunked/cooperative so they can yield quickly to CRITICAL live requests.

## Developer Warnings (2026-02-14)
- `lct_app/src/components/ContextualGraph.jsx` and `lct_app/src/components/StructuralGraph.jsx` still emit preexisting `react-hooks/exhaustive-deps` warnings in local lint runs. These do not block runtime but create noisy CI/dev output and should be addressed in a dedicated cleanup PR to avoid mixing legacy graph refactors with the minimal-live-ui scope.
- Frontend production build still emits chunk-size warning (`dist/assets/index-*.js` > 500 kB). This is preexisting technical debt and not introduced by the bulk-upload patch; track for a separate code-splitting pass.

## 2026-08-31 — ViewConversation hook dependencies remain noisy (pre-existing, non-blocking)

- A bounded lint run for the consolidation's progressive-loading salvage found
  five pre-existing `react-hooks/exhaustive-deps` warnings in
  `lct_app/src/pages/ViewConversation.jsx`. Each closes over
  `dataProvider.conversations` while omitting that object from its dependency
  array. The focused behavior tests and production build pass, so this is not a
  blocker for the recovered latency work.
- Recommended next step: stabilize the conversations provider boundary (or
  destructure stable methods) and repair all five callbacks/effects together;
  do not add the mutable provider object mechanically and risk request loops.
- Runtime settings still lack a unified cross-service readiness model. STT cloud fallback providers now support backend-backed `Save & Test`, but Gemini online credentials, embeddings credentials, and broader runtime confidence/benchmark states are still env-driven or probe-limited.
- Repo-wide `npm run lint` is currently red from a large preexisting ESLint backlog across unrelated UI files (`playwright.config.js`, thematic/formalism/export helpers, older graph components, analysis pages, etc.). New runtime-settings work can be linted file-by-file, but full frontend lint is not yet a reliable validation gate until that backlog is cleaned up.
- Remote STT topology documentation remains partially stale: `docs/HANDOVER.md` was corrected on 2026-04-08 after verifying the active `TemporalCoordination/grimoire/IndrasNet` orchestrator on `100.81.65.74`, but backend comments in `lct_python_backend/import_api.py` still describe the WhisperX route as `127.0.0.1:7777` / "local WhisperX". Keep repo docs and comments aligned with the verified Tailscale endpoint `http://100.81.65.74:7777/api/transcribe`.
- Validation on 2026-04-08 after the local Option B implementation found a deployment gap on the remote Windows host: `POST http://100.81.65.74:7777/api/transcribe` now succeeds again, but a 2.75s speech sample still took `29.9s` end-to-end and returned `_backend=local_whisperx`, which is too slow for live use.
- The new websocket route is not live on the remote host yet: `ws://100.81.65.74:7777/api/transcribe/stream` rejects the websocket handshake with plain `HTTP 200` HTML, and a read-only remote file check showed `C:\Users\adity\Documents\Ongoing Local\TemporalCoordination\grimoire\IndrasNet\agents\routes\transcription.py` does not yet contain `/api/transcribe/stream`. The listening Python process on port `7777` started at `2026-04-06T15:30:25.753Z`, so the remote service is still serving stale code relative to the local repo changes.
- Read-only SSH investigation on 2026-04-08 showed the remote `7777` listener is launched from the expected `TemporalCoordination\grimoire\IndrasNet` tree (`...\.venv\Scripts\python.exe agents/web_server.py` spawning `C:\Users\adity\anaconda3\python.exe agents/web_server.py`), so this is not a wrong-checkout problem. However, the remote `IndrasNet` repo itself is on branch `main` at commit `92bcbeb` and has many unrelated uncommitted changes. That makes `git pull` / branch switching on the Windows host risky; deploy should be a surgical sync of the touched transcription files plus a controlled restart.
- Recommended next step: sync/deploy the IndrasNet `agents/routes/transcription.py` websocket proxy changes to the remote host and restart the `7777` service before judging the live websocket path. After deployment, re-run the websocket smoke test and measure time-to-ready / time-to-final against the same sample.

## Resolved (2026-02-13)
- Alembic DAG/startup blocker resolved:
  - Fixed broken revision links in `lct_python_backend/alembic/versions/*`.
  - Made transcript settings migration idempotent for pre-existing local tables.
  - Shortened transcript migration revision ID to fit `alembic_version.version_num` width.
  - `alembic upgrade head` now succeeds in local startup flow.

## Recording & Data Retention
- Live capture does not store raw audio; cannot re-run improved ASR/diarization later.
- Browser mic session blocks parallel recorders; no way to capture a backup/high-fidelity stream alongside LCT.
- No per-speaker channel capture; group recordings are single-mix, making diarization/prayer detection harder.
- Request: speaker diarization support (e.g., HF `nvidia/diar_streaming_sortformer_4spk-v2`).
- Request: hardware/software path to record separate channels for each participant; open question on viable multi-channel mic hardware.
- Request: prayer mic drops (Aayush, Kuil) with channel-level handling; defer to integrate with Indra's Net.

## Models & Selection
- ASR quality ceiling; no UI to choose models or switch to local models (e.g., TheWhisper).
- Need model selection UI + backend routing; desire to run locally and choose microphone device in Settings.
- No way to pick a microphone input device today.

## Live vs Import Parity
- Live view lacks edge inspection; cannot click edges to see why nodes connect.
- Live view lacks thematic generation/inspection; only available after import/persisted transcript.
- Live sessions only persist on manual save; tab loss drops data and prevents mid-session analysis.

## Graph & UI Polish
- **Resolved 2026-08-26 — macro tiers discarded usable relationship topology:** Option C now builds a deterministic directed quotient graph for topics/themes/arcs from the canonical v2 edge list and many-to-many hierarchy. Shared-ancestor relations remain internal; disjoint memberships receive conserved fractional weight; visible pairs aggregate relation/evidence counts and drive a left-to-right semantic layout. Moments/ideas retain temporal lanes, hiding lines no longer changes geometry, and the HUD discloses projected versus internal relations. The viewer now rejects v1 rather than retaining the nested-edge ambiguity that caused this class of failure.
- **2026-08-26 — Google OAuth brand says `importTranscripts` (confirmed, shared-project decision needed):** the exact production Web client opens the correct Google authorization request, but Google renders the OAuth consent-screen app name configured for Cloud project `bold-rain-455402-b9`. Incognito reproduces it; it is not an LCT routing failure. Impact: recipients reasonably think the wrong app is requesting access. Recommended next step: either rename the shared project brand to an umbrella name such as `Indra's Net — Live Conversational Threads` (fast, affects all clients in that project) or create a dedicated LCT Cloud project/client (clean isolation, more setup/verification).
- Imported audio/export graphs now preserve richer contextual edges and community-aware layout, but node granularity is still biased toward high-level topic chapters rather than finer tangents/returns. A later pass should either add subthread extraction or a second-pass graph refinement step so visually branchy canvases also surface richer thread structure.
- Layout should aim to minimize edge crossings; start with the simplest viable layout option (e.g., current default before exploring layered/Sugiyama) and iterate.
- Need a user setting to hide arrows/edges entirely (Matt’s preference) and to reduce motion.
- Edge animations/colors are distracting; need toggles to reduce motion/adjust theme.
- Auto-focus/follow request: keep view aligned as the conversation progresses.
- Want a toggle so clicking a node pulls linked nodes into the current view (to avoid offscreen neighbors).
- Need a way to surface all related nodes when edges leave the viewport (e.g., related-node tray or auto-cluster).

## Timeline View Friction
- Too many degrees of freedom; frequent zoom adjustments required—needs fixed/preset zoom levels and constrained zoom.
- Edges/flow should be left-to-right for readability.
- Clicking a node in timeline should sync focus/scope in the top view.
- Horizontal scrolling should be easy/smooth.

## Infrastructure / Runtime Drift
- **2026-08-13 — backend restart diagnosis corrected (resolved for this repair):** the apparent competing Anaconda process was the repo venv's Windows redirector child, as already documented in withdrawn ADR-040. Repeated manual stops consumed the IndrasNet supervisor's retry budget; after the standard hidden launcher started the canonical venv listener, a late supervisor launch lost the port bind and exited while the serving PID remained stable through the successful repair. There is no evidence of two live managers fighting over the listener. Recommended next step: avoid forced reloads during long transactions and expose a deliberate maintenance restart/reset path for a supervisor that has reached its retry limit.
- **2026-08-13 — private audio route lacks a download token (pre-existing, security):** startup reports `AUTH_TOKEN` is enabled while `AUDIO_DOWNLOAD_TOKEN` is unset, leaving `GET /api/conversations/{id}/audio` unauthenticated because browser audio tags cannot send the bearer header. Impact: unrelated to `.threads` (audio is excluded), but private stored audio may be fetchable by anyone who can reach the backend and knows a conversation ID. Blocker status: security-critical for any non-loopback/private-audio deployment. Recommended next step: set `AUDIO_DOWNLOAD_TOKEN` immediately or migrate audio delivery to short-lived signed URLs before exposing the backend.
- IndrasNet Windows Scheduled Task `\IndrasNet-WebServer` was previously bypassed by a manual debug launcher `C:\Users\adity\run_web_server_skip_agents.ps1` that forced `INDRAS_SKIP_AGENT_AUTOSTART=1`; this disabled Beeper/Meet/Obsidian autostarts even though DB autostart settings were enabled. Status: mitigated in ops by repointing the task to the repo-owned `scripts/start_web_server_task.cmd` wrapper, but the historical drift explains earlier missing-ingestion incidents.
- The healthy scheduled-task launch still results in a two-step Python chain (`.venv\Scripts\python.exe` parent spawning `C:\Users\adity\anaconda3\python.exe -m grimoire.IndrasNet.agents.web_server.app`) and repeated `runpy` warnings. Impact: currently non-blocking because `7777` binds and agents autostart, but startup behavior remains harder to reason about. Recommended next step: trace why the app re-enters through `anaconda3\python.exe` and whether a single-interpreter launch path is possible.
- Remote Whisper finalization issue was traced to deployment drift at the real WSL `8001` service. The actual listener is a WSL `uvicorn whisperx_server:app` process importing `/home/adity/whisperx_server.py` from working directory `/mnt/c/Users/adity/Documents/Ongoing Local/TemporalCoordination/grimoire/IndrasNet/services/transcription`. Impact: the finalization patch was already on disk but a stale long-running process kept serving pre-fix behavior until the WSL uvicorn process was restarted. Current status: mitigated; raw direct websocket validation now returns an `is_final=true` transcript before `done`. Recommended next step: make the WSL WhisperX service launch/restart path explicit and durable so future code syncs do not leave `8001` serving stale logic.
- The WSL WhisperX launch path had a second durability trap even after ownership was standardized: the remote mounted `run_whisperx_server.sh` could carry CRLF line endings, causing `bash` to fail on `set -euo pipefail` while the local repo copy remained healthy. Current status: mitigated manually on the host and guarded in-repo by `TemporalCoordination/.gitattributes` (`*.sh text eol=lf`). Recommended next step: ensure the remote sync/deploy path uses Git checkout semantics or another LF-preserving mechanism, not ad hoc file writes that can reintroduce CRLF.
- After introducing the two-phase `flush_ack`/`flush_complete` contract for `/ws/transcripts`, a real end-to-end Whisper benchmark on a 60s slice still produced `0` transcript events and only `graph_patch` updates. The new protocol exposed the actual blocker: post-flush processing now fails with `badly formed hexadecimal UUID string` before final transcript events can be sent to the client. Impact: the early-close protocol bug is fixed, but Whisper-backed live sessions still do not deliver transcript events end-to-end because a later persistence/graph path crashes during flush. Recommended next step: investigate the UUID parse failure inside `lct_python_backend/services/stt_ws_session.py` post-flush processing, likely around utterance/speaker reconciliation or graph persistence on benchmark-created conversation/session IDs.
- Real browser-driven Whisper validation on April 9, 2026 showed the UUID-error diagnosis above was too narrow. With valid browser-generated UUIDs, Whisper now delivers live transcript events end-to-end (`11` partials, `1` final), but `/ws/transcripts` still never sends `flush_complete` before the frontend’s `6000ms` stop timeout. Root cause from code inspection: `lct_python_backend/services/stt_ws_session.py` sends `flush_complete` only after `TranscriptProcessor.flush()` and `_ensure_graph_persisted(reason="final_flush")`, while `lct_python_backend/services/transcript_processing.py` can synchronously invoke `generate_lct_json(...)` during that flush. Impact: the client closes even after receiving a valid Whisper final because `flush_complete` is coupled to slow graph/LLM persistence work rather than transcript completion alone. Recommended next step: decouple transcript-complete signaling from graph completion, or substantially relax the frontend stop timeout if preserving the current contract.
- The `flush_complete` coupling issue above is now fixed. `lct_python_backend/services/stt_ws_session.py` emits `flush_complete` after transcript flush + `audio_ready`, before slow graph generation/persistence. Current residual issue after the real browser rerun: Whisper transport shutdown is healthy, but the specific validation run still produced only partial transcript events and no final transcript before `flush_complete`. Impact: users should no longer hit a client-side stop timeout just because graph work is slow, but Whisper finalization quality/availability remains inconsistent. Recommended next step: investigate upstream Whisper end-of-session final behavior and whether LCT should synthesize/promote a final when backend-websocket Whisper ends with only partials.

## Priorities & Scope
- Focus first on core transcript viewing/search/retrieval and navigation; defer pipeline steps (e.g., contextual progress markers/formalism triggers) until basics are solid.

## Test Environment Compatibility (2026-08-17, pre-existing)

- Full backend unit runs fail `test_openai_sdk_blocks_cloud_via_httpx` before
  exercising the egress guard because the installed OpenAI SDK passes the
  removed `httpx.Client(proxies=...)` argument. Impact: one security regression
  test cannot run in this environment. Non-blocking for PR #170; align the
  OpenAI/httpx versions in a dedicated dependency change.
- On Windows, the extreme traversal case `../../../../tmp/evil` can make
  `Path.resolve()` raise `PermissionError` before `AudioStorageManager` converts
  traversal into the public `ValueError`. The path is still not accepted, but
  the error contract differs. Non-blocking for PR #170; reject lexical parent
  traversal before filesystem resolution in a focused security repair.

## Independent-review artifact hygiene (2026-08-20)

- `scripts/review_pr_with_claude.ps1` says `.agent-reviews/` is ignored and
  writes raw cloud-review packets there, but the root `.gitignore` does not
  contain that directory. Impact: a future broad `git add` could stage source
  context or private review material. This did not occur during the Option C
  review; its raw packet was not written in the repository. Recommended next
  step: add `/.agent-reviews/` to `.gitignore` in a dedicated tooling-safety
  change and add a script assertion that refuses to run unless the output path
  is ignored.

## User Stories (When/Why)
- Primary: After a live or imported meeting, I need to quickly surface decisions, action items, and supporting quotes, then export/share them for slides, docs, or follow-up messages with minimal navigation overhead.
- Creative: During a brainstorming session, I want the graph to auto-cluster related ideas and let me hide edges so I can drag a “storyline” into a deck outline without visual clutter.
- Creative: While reviewing a contentious discussion, I want to click a node and have all related nodes pulled into view, then generate a concise narrative I can fact-check before sharing with stakeholders.
- Creative: In a workshop, I want a smooth left-to-right timeline with fixed zoom presets so I can jump between moments, bookmark highlights, and later re-run higher-quality ASR/diarization on the stored audio for a polished recap.

## 2026-08-25 — Viewer audit follow-ups

- **Participant schema pollution remains at the producer boundary.** Real server
  history returned participant-like values such as `chunk_index`, `doc_id`,
  `title`, `SPEAKER_00`, and markdown fragments. The Library now filters these
  defensively, so this is non-blocking for readers. Recommended next step:
  validate/normalize participant rows during ingestion or API serialization and
  migrate existing polluted rows.
- **Automated accessibility scan is not installed.** The responsive repair has
  semantic and behavioral coverage but no axe-core run. Add axe to the E2E
  harness in a dedicated dependency/testing change.
- **Repository-wide ESLint baseline is red.** `npm run lint` currently reports
  109 errors and 20 warnings across unrelated legacy/API/test files. Scoped
  ESLint for the 2026-08-25 viewer repair is clean. Establish a lint baseline
  or pay down the listed files separately so new changes can use global lint as
  a meaningful gate.
- **Center zoom percentage can lag the ReactFlow viewport in the responsive
  browser suite.** The older macro-overview test observed the canvas at 98%
  while the HUD had not yet rendered `98%` within five seconds. The same test
  passes alone and the focused-node flow is unaffected, so this is non-blocking.
  Recommended next step: make the HUD subscribe to the committed viewport or
  expose one shared camera-state update after `setViewport` completes instead
  of testing two asynchronously updated representations.
- **Resolved — `MeetingView` pre-push timing flake.** Both public-behavior tests
  passed in isolation (~2.2s total) but the first test twice exceeded Vitest's
  default 5s timeout under the full Git Bash pre-push suite; its timed-out React
  work then contaminated the second test with overlapping `act()`/root state.
  The bounded repair gives only these two integration tests 15s while retaining
  every WebSocket, speaker-label, transcript, and replacement assertion.

## 2026-08-17 — Dependency audit and bundle-size warnings (pre-existing, non-blocking)

- `npm ci` reports 10 dependency vulnerabilities (1 low, 8 high, 1 critical).
  This work did not run an unreviewed `npm audit fix`; triage direct versus
  transitive exposure and upgrade through a separate dependency PR.
- 2026-09-29 follow-up: a fresh `npm ci` reports 12 (1 low, 2 moderate,
  8 high, 1 critical). Impact and recommendation remain the same; this
  smoke-test repair does not change the dependency graph.
- The production build reports a ~1.15 MB JavaScript chunk (>500 KB warning).
  No regression was introduced by the small label-only viewer change, but route
  or feature-level dynamic imports should be evaluated separately.
- Impact: security-maintenance and startup-performance risk; not a blocker for
  the argument-topology correctness repair.

## 2026-08-28 — Viewer provenance/navigation repair

- **Resolved — unlocked semantic-tier feedback loop.** Programmatic `fitView`
  motion no longer selects another semantic tier. Unlock seeds a discrete tier;
  only a settled real user zoom gesture can change it.
- **Resolved — aggregate summaries hid their evidence size.** The artifact read
  model now rolls up de-duplicated descendant utterances across many-to-many
  memberships, cards disclose words / elapsed span / turns, and Source opens
  the exact speaker utterances.
- **Resolved — graph arrows had no reader navigation contract.** Up/Down now
  follows authored abstraction membership and Left/Right follows chronology at
  the visible tier, without wrapping or stealing keys from controls/editors.
- **Non-blocking tooling issue — Codex browser helper path overflow.** The
  installed interactive browser controller fails to launch on this Windows host
  with OS error 206. Repo-owned Playwright remains healthy; repair the Codex
  helper/install path separately rather than weakening product validation.
- **Non-blocking detector overclaim — bookmark corner.** Impeccable's side-tab
  heuristic flags the pre-existing transparent CSS triangle in
  `BookmarkCorner`; it is a 12px corner marker, not a thick card-side accent.
- **Non-blocking navigation hardening follow-ups.** A null previous zoom is
  currently coerced to zero inside the pure tier helper, boundary arrows can
  fall through to browser/ReactFlow defaults, Shift+Arrow is not excluded, and
  pending cross-tier focus infers the rendered tier from the first visible node.
  None is reachable as a failure in the validated authored-tier flow; add
  explicit contracts before supporting mixed-level or alternate key maps.
- **Non-blocking chronology fallback.** A tier mixing timestamped and
  untimestamped nodes compares seconds with source-order indices. Normalize
  missing chronology into a separate sort bucket before accepting hand-edited
  or partially timed artifacts.
- **Non-blocking provenance hardening follow-ups.** Cyclic hierarchy input can
  memoize an under-counted descendant union, and a span-only/unlinked metric
  strip uses an overconfident tooltip. Validate hierarchy acyclicity and soften
  the tooltip in a separate evidence-UX repair.

## 2026-08-28 — Real-artifact integrity acceptance repair

- **Resolved — Center then pan could change semantic tiers.** Several camera
  paths used independent booleans/timeouts, so a late ReactFlow completion made
  the requested zoom—not the real final zoom—the next gesture's baseline. One
  generation-ordered viewport tracker now owns every programmatic motion.
- **Resolved — a graph batch was copied onto every leaf's provenance.** Leaf
  source excerpts are now deterministically localized to matching transcript
  fragments. Shared unmatched chunks fail closed instead of claiming the full
  batch.
- **Resolved — live edge enrichment reversed its compatibility direction.**
  Import and live STT now share the same canonical adapter, which attaches the
  source statement as an incoming relation on the target.
- **Resolved — edge aliases and duplicate triples polluted topology.** Relation
  spellings canonicalize before persistence/export, duplicate directed triples
  merge at export, and exact supporting turns survive the full path.
- **Open, non-blocking — old artifacts need re-extraction for precise evidence.**
  Serialization can deduplicate/canonicalize stored edges, but it cannot infer
  which subset of an old batch supported each old leaf. Re-run extraction from
  retained utterances to replace broad historical links; do not mutate them
  heuristically.
  On the acceptance conversation, exact matching could safely rehabilitate
  only 31/135 old leaf excerpts; the other 104 were paraphrased rather than
  verbatim. Their old median provenance set was 35 turns. The generator now
  requires exact contiguous leaf excerpts, but this historical conversation
  still needs a deliberate re-extraction before its leaf evidence is precise.

## 2026-08-30 — Inactive-branch consolidation findings

- **Resolved in consolidation — live STT quota admission no longer falls
  through.** A rejected `QuotaService.check_quota()` result is now evaluated
  before conversation/session creation or provider startup, emits a structured
  fatal `quota_exceeded` frame with the quota snapshot, closes with policy code
  1008, and returns before `session_started` or `session_ack`. The public
  websocket regression covers both denied and allowed admission.
- **Resolved in consolidation — websocket contract fixtures now follow the
  live lifecycle.** A shared helper validates the public `session_started` then
  `session_ack` sequence, asynchronous assertions consume frames by type, and
  the backend-live audio fake implements the current `AudioStorage.get_status`
  contract. The combined contract/integration boundary now passes 30/30; no
  product message ordering or timeout was weakened to make the suite green.
- **Resolved in consolidation — local MLX compute no longer wedges the HTTP
  server.** Blocking model import/transcription, VAD, diarizer loading/inference,
  embedding work, temporary-file writes, and accelerator cleanup now run off
  the ASGI event loop behind bounded admission. `/health` reports inflight,
  capacity, busy state, and rejection count; overflow receives retryable 503
  plus `Retry-After` instead of entering an unbounded queue.
- **Resolved in consolidation — local VAD evidence is no longer discarded.**
  Local STT responses now retain Silero speech regions, total detected speech,
  recording duration, and speech/head/tail dBFS as JSON-safe underscore-prefixed
  telemetry. Non-finite digital-silence levels become `null`; VAD failure still
  fails open and never suppresses real audio.
- **Confirmed, non-blocking for current requests — API-call telemetry remains
  unwired.** The cost dashboard reads `api_calls_log`, but production LLM paths
  do not apply the existing tracker. Impact: latency/token/cost breakdowns are
  incomplete and counterfactual-savings claims cannot be audited. Recommended
  next step: record provider/model actually served, token counts, latency,
  route, finish state, and errors before adding dated/configurable cost
  assumptions.
- **Resolved in consolidation — delayed diarization jobs no longer retain
  foreground credentials or cloud authority.** The in-memory queue recursively
  removes credential-shaped fields, omits unused source metadata, clears the
  foreground provider override, removes cloud/external fallback configuration,
  and passes an explicit local-only settings snapshot to the worker. This
  security invariant is independent of the remaining M5-versus-Asus ordering
  decision.
- **Decision required — dormant strict STT branch hard-codes M5 as sole
  automatic authority.** It prevents silent cloud/local substitution and keeps
  scoped BYOK as the only cloud exception, but also disables an owner-approved
  Asus/Parakeet fallback and treats the configured URL as identity proof.
  Recommended direction: an explicit owner-approved local authority set (M5
  primary, Asus fallback, no silent cloud), with the exact endpoint identity
  limitation named until attestation exists.
- **Decision required — live tangent navigation predates the current mobile
  deck.** Its temporal/depth state model matches the product vision, but its
  separate MeetingView surface may duplicate the new interaction grammar.
  Decide whether to adapt the state model into the current deck, retain a
  feature-flagged live mode, or preserve only the design intent.
- **Operational review gate — no independent family returned a verdict yet.**
  Claude is authenticated but rate-limited until its 23:00 reset; the installed
  Gemini launcher hangs before startup; Grok authenticated and received a
  hashed exact-diff bundle but its paged and direct-file modes did not return a
  verdict within bounded runs. OpenCode's direct Gemini route has no funded
  workspace, and its OpenRouter intermediary was correctly rejected because
  that destination is outside the standing direct-review authorization; no
  diff was sent through OpenRouter. This does not invalidate local tests, but
  it blocks representing the consolidation as independently approved. Retry an
  eligible direct family after the human arbitration changes are integrated.
- **Non-blocking local environment skew — backend venv violates the checked-in
  OpenAI requirement.** The shared historical venv has `openai==1.54.0` with
  `httpx==0.28.1`, while `lct_python_backend/requirements.txt` explicitly pins
  `openai==2.16.0` because older clients pass the removed `proxies=` argument.
  Impact: the otherwise clean full unit run stops one egress-chokepoint test in
  third-party client construction before project code executes (1 failed,
  1,951 passed). The test and egress code are unchanged from the deployed base.
  Rebuild the backend venv from checked-in requirements in a separate
  environment-maintenance task; do not weaken the security test.
- Full proof and branch-by-branch disposition are recorded in
  `docs/plans/2026-08-30-inactive-branch-consolidation.md`. These findings do
  not authorize deleting any branch or dirty worktree.

## 2026-09-24 — Observability alerts: target outages, writer telemetry, CPU, and Tempo retention (OPEN FOLLOW-UPS)

**Summary:** A historical Indras Net scrape outage also fired `IndrasNetErrorWriterMissing`, even though the writer thread was alive in all three captured freeze dumps. The missing-writer alert is now gated on `up{job="indrasnet"} == 1` in the isolated working branch, with a promtool regression for healthy scrape + missing writer, down target, and present writer. This prevents a secondary alert from masking the actionable target-down alert.

**Confirmed record loss:** Prometheus recorded three `exception/write_failed` outcomes from 2026-09-22 13:28:45–13:33:30 IST. Indras Net logs at `grimoire/IndrasNet/logs/web_server.launcher.log.1:14921-14922,14935-14938` report SQLite `database is locked`, followed by three `ERROR_PERSISTENCE_WRITE_FAILED` outcomes. `core/db/error_log.py:117-120` returns `None` after the DB exception; `core/db/error_writer.py:397-408` marks the record failed and does not retry that record. This is a separate real loss issue. A nearby index `std::bad_alloc` has no demonstrated causal link to these writes.

**Other alerts:** Grafana target-down windows on 2026-09-22 were 13:05:51–13:11:21 and 13:57–14:01 IST. Grafana logs show repeated SQLite busy/locked errors, including near the latter window and again on 2026-09-24 through 10:56 IST; timing overlap does not prove the locks caused every target outage. `SharedHostCpuSaturation` was a separate later event around 22:30–22:46 IST; a historical sample attributed substantial CPU to `ffmpeg.exe` PID 44136, but its owning job is no longer known. `TempoStorageFailure` matched two retention block deletion failures caused by Windows file locks (2026-09-23 01:38:49 and 2026-09-24 03:33:50 IST); later block deletion succeeded and the failed-flush counter was zero during the alert window, so the observed condition was retention cleanup, not a flush failure.

**Impact / blocker status:** Historical target availability and three structured exception records were affected. The rule/test correction is local to this branch and not deployed. No service was restarted or killed. Follow-up investigation is open for persistent Grafana SQLite contention, Indras Net writer retry/DB contention, FFmpeg task ownership, and Tempo Windows file-handle ownership.

**Recommended next steps:** Keep the narrow writer-alert gate. For persistence, inspect SQLite transaction ownership and writer retry/idempotency semantics before choosing a bounded retry or queue policy; retain a regression that verifies durable outcomes under lock contention. For Grafana, identify lock holders and separate process health from DB readiness. Capture FFmpeg parent command/job at the next saturation window. For Tempo, inspect who holds the affected block handle and verify retention recovery after the handle releases. Do not change timeouts or retention policy from these correlations alone.

**Independent-review gate:** Local implementation and tests are complete, but the required independent review is pending. The host approval reviewer blocked sending the exact config/test patch to Anthropic because this is a private LCT repository and the standing external-review authorization covers only TemporalCoordination. No diff was sent and no remote action occurred. Proceed after explicit one-time approval to disclose the bounded patch to Claude, or use a permitted non-OpenAI reviewer already authorized for this repository.

## 2026-09-25 — Consolidation inventory follow-ups (OPEN)

- **Summary:** An explicitly parked pipeline branch still has substantial absent
  implementation and unresolved review findings; active Meet Angel changes
  have not yet been handed off. Historical PR #192 vertical-swipe behavior is
  superseded by current vertical-reading semantics.
- **Impact:** A literal all-work/single-branch completion cannot be claimed until
  those boundaries are resolved. These do not block the completed alert fix.
- **Next step:** follow docs/plans/2026-09-25-consolidation.md, retain recovery
  references, and validate a narrow native-touch salvage against current intent.
- **Preexisting tooling:** Windows sandbox setup fails before command launch
  (error 206); approved explicit execution is required on this host. Pytest may
  also report an inaccessible historical temp directory at shutdown after tests
  pass. Do not weaken tests or delete unknown scratch data to hide these issues.
- **Review authority correction:** the historical September 24 authorization
  blocker above is superseded by this repository's explicit AGENTS.md grant and
  REVIEW-EGRESS-A1. Bounded, scanned, tool-free review remains mandatory.
### Consolidation observations — 2026-09-25

- Existing mobile journey expects vertical swipe drilling removed by PR #194;
  its map-framing pixel assertion also fails after a temporary controls migration.
  The experiment was restored. Impact: that optional journey is not a reliable
  current release oracle. Nonblocking for the four new native-touch regressions.
  Next step: agree the current framing contract and update that journey separately.
- PR #192 historically reported Meet import metadata failing to reach the
  extraction privacy gate (metadata versus source_metadata.privacy). Preserved
  as an unresolved historical finding, not newly reproduced production evidence.
  Next step: a synthetic HTTP import/extract test preserving owner/consent checks.
- Impeccable context detected existing product/design schema and sidecar drift;
  no design migration was made. Follow up as a separate design-context maintenance
  task. Local Vite junctions also deny some font paths, while build succeeds.

## 2026-09-25 — Malformed retained word alignment (RESOLVED IN INTEGRATION)

- Summary: the handed-off transcript reader dereferenced stored word timing
  entries before validation; a null entry caused a render failure.
- Instrument: the backend preserves JSON timing entries, and a synthetic public
  component test failed with TypeError on [null]. The fix validates before mapping;
  the regression now proves readable text and segment seek without word buttons.
- Impact / blocker: affected malformed legacy data; resolved before publication.
  No production data change. Next step: retain this regression in the integrated suite.

## 2026-09-25 — Transcript review recovery observations

- Resolved before publication: Retry audio reset the listening position; the
  independently reported issue was reproduced and fixed, with two public tests
  for current position and a pending seek surviving retry.
- Nonblocking copy follow-up: aborting a read can mention checking whether a change
  saved, and read errors mention a correction draft even if no edit was started.
  Impact: confusing recovery wording only. Next step: distinguish load/save status
  copy in a bounded UX follow-up; persistence and cancellation behavior remain covered.

## 2026-09-25 — Conversation utterance owner scope

- **Summary:** `GET /api/conversations/{conversation_id}/utterances` in `lct_python_backend/conversations_api.py:451-472` queries utterances by conversation UUID without the owner check applied by the neighboring saved-conversation read at lines 106-114. The app's bearer middleware still protects the route, and current owner resolution is single-user; this is a missing per-conversation authorization invariant, not evidence of an observed disclosure.
- **Impact / blocker:** A future per-request identity model, or existing rows belonging to another owner in the same database, could expose utterance text to an authenticated caller who knows a UUID. The proposed Discussion view must not add another caller until this scope is enforced. Security-sensitive prerequisite; no live data was probed.
- **Recommended next step:** Check `Conversation.owner_id == get_current_owner_id()` before returning utterances, use the same 404 behavior as `GET /conversations/{id}`, and add a public-route regression for a mismatched owner. Recheck all exact-utterance callers after the guard.

## 2026-09-25 — Conversation utterance owner scope resolved locally

- The saved utterance route now checks the conversation owner before returning
  rows and responds 404 for another owner or missing conversation. Public-route
  regressions passed (21/21 scoped). Pending independent review and deployment.

## 2026-10-01 — Serverless live recording still requires the local backend

- Summary: AudioInput starts useTranscriptSockets even in serverless mode; the browser OpenAI realtime client is unused. The serverless gate advertises live recording despite this dependency. Some saved-conversation reads also bypass ServerlessDataProvider.
- Impact / blocker: visitors cannot rely on the advertised live journey when the owner's computers are off. This blocks the public always-available milestone, but does not block preparing a Worker-compatible proxy artifact.
- Recommended next step: integrate and test the browser live path with every private-network request blocked, and route newly saved serverless graphs through browser-local persistence/viewing. Keep current owner history out of the initial migration.

## 2026-10-01 — Existing frontend test harness warnings

- Summary: the required full-suite pre-push run emits React act-environment warnings in existing UI tests including ThreadsViewerToolbar, NodeDetail and graph controls.
- Impact / blocker: noisy test output;456/456tests in73files pass. Not a blocker for the proxy adapter and not evidence of a production regression.
- Recommended next step: align the shared React test-environment setup in a separate scoped task. No UI or test-harness code changed in this migration slice.

## 2026-10-01 — Parallel Site packaging and inherited readiness gaps

- Summary: the ordinary Vite build copies the entire public directory, including unrelated experiment/ciphertext artifacts. The Sites migration must not carry these into its new source repository or asset bundle. A dedicated no-public-copy Sites build and bounded exporter now exclude them; this mitigation is scoped to the new parallel Site. No artifact contents were read or moved.
- Summary: App.jsx still probes the Python health endpoint and shows an unlabeled spinner while checking before offering the legacy BYOK gate. The parallel Worker correctly returns404 for that unsupported route. This is an inherited readiness/observable-wait gap, not evidence that native cloud recording is implemented.
- Impact / blocker: the packaging risk is mitigated for the parallel preview. The old health gate and local recording/storage path still block the full public cloud journey, but do not block verifying the private hosting/identity checkpoint.
- Recommended next step: add cloud capability/session readiness and shared elapsed/status presentation with the Soniox/cloud-provider integration; test initial, slow, failed and cancelled setup without private-network calls. Preserve the existing local/Vercel flow.

## 2026-10-01 — Both-output packaging guard and public entry clarification

- Canonical Worker configuration also inherited Vite public copying. The already-published standalone archive was bounded to favicon-only source public files and contains no unrelated owner data. Worker copying is now disabled and both build output directories are checked before packaging; independent AGY Gemini review passed. Nonblocking after guarded rebuild/publication.
- The user explicitly wants public default app access and optional ChatGPT sign-in for private storage. Native access is public now; the inherited frontend health/key entry gate still obscures public access. A bounded dedicated-Sites update is in progress. Shared guest storage does not exist yet; explicit visibility, consent, abuse limits and owner-scoped private authorization remain release blockers, not reasons to gate the public shell.

## 2026-10-02 — Deployed public navigation checkpoint

- Browser interaction found the inherited IndraSNet owner recording section mounted in Sites Browse and requested an unsupported relative API; no owner recording contents were returned or published. Sites Browse now omits owner audio/server history and their request/mutation surfaces, retaining device-local files/drafts. The same sections remain in local/Vercel builds.
- Actual anonymous GET /browse and /browse/ returned307 to same-origin root, while /api/missing returned the expected Worker404JSON. A bounded Worker fix handles canonical-root/index shell redirects internally for HTML GET/HEAD only; auth/external/query redirects, file requests and API identity/errors remain intact. Source regression checks pass; native URL preservation is the remaining proof gate at this note.
- A parent-cwd npm --prefix test invocation used the wrong JSX transform and produced two React-is-undefined failures. No source/tests were changed to satisfy it; the correct frontend-cwd run passes17/17. Added a cwd-owning ignored validation runner and recorded the diagnostic generator in the global ledger.

## 2026-10-02 — Private storage activation gates

- Recovery blocker resolved by the subsequent private-storage amendment: owners can reconcile complete staged bytes or discard incomplete staging using create-only writes and retained empty erasure fences. Failed cleanup keeps the reservation for explicit owner retry. Current source and controlled interleavings in sitesStorage.test.js verify recovery/finalization, deletion/late upload and no resurrection; prior native synthetic deletion verified provider conditional-write behavior. Revalidated2026-10-02 against unchanged storage source and the latest665-test gate, including19storage cases. Private retention is now approved and disclosed at version14: keep until the user deletes. Actual second-account isolation, real-data activation and production capacity remain pending; do not build another staging reconciler.
- Private file UI, live native save/read/delete proof, a second signed-in account ownership check, public guest publication controls and provider spending limits remain required migration work. Public entry alone does not establish any of those capabilities. Storage byte ceilings are not a monetary spending cap; no paid provider or upload activation is configured.

## 2026-10-02 — Viewer validation and release prerequisites

- Baseline dependency installation reports 12 vulnerabilities (1 low, 2 moderate,
  8 high, 1 critical), both before and after adding the local search runtime.
  This extends the existing dependency-triage entry; it is not attributed to this
  feature. Impact: dependency maintenance risk. Nonblocking for local validation;
  recommended next step is a separately reviewed direct/transitive dependency
  triage rather than a blanket automatic upgrade.
- Existing React test act-environment warnings, a CardDisplaySettings fast-refresh
  warning, and the Vite large-chunk warning remain. All targeted lint has zero
  errors. Impact: test/developer noise and bundle-size maintenance. Nonblocking;
  address through the existing component and bundle decomposition work.
- Initial reviewer probes encountered an Anthropic weekly limit, exhausted xAI
  balance, and standalone Gemini's ProjectIdRequiredError. The installed
  Antigravity route had been omitted. **Resolved:** Google Gemini 3.1 Pro (High)
  through `agy` approved the exact `59dea4c..d3fc09a` bounded diff with no findings
  on 2026-10-02. The verified deny-all tool guard preserved REVIEW-EGRESS-A1.
  See docs/reviews/2026-10-02-viewer-exploration-agy.md. Source review is satisfied;
  the draft changes remain unmerged and production remains on its previous release.

## 2026-10-02 — Source follow-up validation

- The legacy Source browser tests still expected the removed height slider,
  hidden recovery links, and a retired Show all path. Corrected within the viewer
  change to test the selected current behavior, retaining seek, rename/export,
  resizing, and invalid-metadata checks. Those checks also found that the new
  text fallback omitted the unverified-recording explanation; restored it without
  creating an untrusted link. Resolved locally and independently approved in the
  final Antigravity review. Published in PR205/PR206 and verified on the public site.
- A phone screenshot shows the existing floating graph Legend over the lower
  Source region, and resizing an already-open Source can leave its current
  passage outside the transcript viewport. Impact: minor reading obstruction;
  neither blocks video actions. Nonblocking and outside this correction's scope.
  Recommended next step: make the legend respect pane reservations and recheck
  automatic passage following on viewport changes in a bounded responsive pass.

## 2026-10-02 — Phone Source blocked by graph overlays (RESOLVED LIVE)

- Instrument: after live thread/search/view cycling at 390x844 with timeline and
  selection retained, the Source naming summary click was intercepted by graph
  reading controls and a selected-node sheet covered Source. Blocks phone naming.
- Corrected locally: Source temporarily suspends the phone sheet without losing
  selection, the graph contains its floating controls, and compact video Source
  reserves graph space using available pane height. A regression failed before
  the change and passed after it, including name application/detail restoration.
  Google Gemini through Antigravity approved the exact correction with no findings;
  published in PR206 as 11dda97 and verified live at 08:44 IST. Ordinary naming,
  detail restoration and three-view cycling passed at 390x844 with zero page
  errors, HTTP5xx, horizontal overflow or Source/navigation overlap. Desktop behavior stays
  covered by the existing browser suite; no recording or transcript data changed.

## 2026-10-02 — Push-range-aware documentation gate (PROPOSED FOLLOW-UP)

- Instrument: the installed pre-push hook always invokes scripts/ci_local.sh,
  which runs the full frontend Vitest suite, including for documentation-only
  pushes. Impact: avoidable verification cost; not a viewer delivery blocker.
- Bounded scope: classify the actual incoming push ranges for every ref, permitting
  a documentation-only path solely for explicitly allowlisted documentation changes.
  Source/dependency/config/build/test changes, renames, deletions, multiple mixed
  refs, new or unknown/unresolvable remote refs must retain the full gate until
  conservative handling is proven. Do not classify from a clean working tree alone.
- Before implementation/merge, write behavioral test intent and exercise temporary
  Git repositories covering pure documentation, source modification, source renamed
  into docs, source deletion, mixed multi-ref pushes and unknown/new refs; verify
  gate execution and exit status. Obtain mandatory non-OpenAI independent review.
  This is a separately scoped proposal; the existing hook was not bypassed or changed.

## 2026-10-02 — Viewer exploration continuity (DELIVERED; SERVED ACCEPTANCE PASSED)

- Outcome: explore a thread, read its source and details, and return to a previous
  place without losing context. Integration owner: Codex. Authoritative checkout:
  the viewer-source-and-controls worktree, branch codex/viewer-closure-record,
  source based on the served 11dda97 release. The active user goal authorizes the
  bounded repair. Product edits are in this worktree; the public runtime is unchanged.
- Instrument: public Chromium at 1440x900 reproduces the toolbar painting over
  the desktop detail panel (toolbar z=50; fixed detail panel top=0, z=40).
  Two distinct node selections leave browser history length unchanged at 2.
- Instrument: the timeline has 468px of row content in a 202px viewport. Its
  horizontal plot scroller is stretched to 202px and hides vertical overflow;
  scrolling the outer container by 266px moves that clipped plot above the lower
  labels, leaving their plotted rows blank. This is a clipping defect in addition
  to the default six-row viewport, not missing source data.
- The public example has 14 authored threads plus an ungrouped lane; the current
  header counts these as 15 threads. Each moment is plotted in one home lane,
  although thread_ids retains additional memberships. The gray cross-lane line
  represents chronological movement; it does not establish semantic relationships.
- Code confirms a naming gap: MinimalGraph.jsx:440-443 prints raw speaker IDs
  in contribution labels; TextSourcePanel.jsx:38 displays original transcript
  labels. Passage and Discussion rendering already resolve updated names.
  Preserve original transcript bytes and offsets while applying aliases in UI.
- Proposed repairs: allocate desktop details beneath the measured header/toolbar;
  add Back/Forward for meaningful exploration steps with position restoration;
  make the title toggle Overview; place a quiet cycling view button by Center and
  Display; use a Source icon and the timeline's own toggle; use native ready-player
  controls while retaining loading/error/retry/fallback behavior; fix the full-height
  timeline plot and display counts honestly; resolve all visible speaker labels
  from a shared identity map. These are presentation/navigation changes.
- Finite acceptance: (1) desktop and phone panels never obscure their headings or
  actions; (2) first and last timeline rows have visible, clickable plots aligned
  with labels after vertical/horizontal scrolling and resize; (3) Back/Forward
  restores node, thread, level, view and position without reverting name edits;
  (4) Apply name updates Source, cards, percentages, details and Discussion before
  persistence finishes, with original source bytes and text offsets preserved;
  (5) native recording play/pause and transcript seeks work, with blocked-player
  retry/cancel/fallback retained; (6) selected-thread navigation includes its full
  authored membership, and chronological links are distinguished from argument links.
- Implementation assumptions announced after optional questions had no answer:
  meaningful navigation creates history entries; manual pan/zoom replaces camera
  position; preserve the existing default tier; use shared scrolling plus expansion.
  Short, plain topic labels and time replay are separately proposed;
  no regeneration, hierarchy replacement or physics layout is selected here.
- Local evidence: 15/15 regular Chromium journeys pass on populated synthetic
  artifacts, including final-lane geometry, scroll restoration, hierarchy/manual
  pan restoration, immediate aliases, source seeks and seven-moment reading.
  Separate actual native YouTube play/pause/seek checks pass at 1440px and 390px.
  Affected unit tests pass 106/106; scoped lint is clean and the build passes.
- Source head 7354564 is pushed in PR207. Full frontend gate passes 512/512;
  Google Gemini 3.1 Pro via AGY approves the exact source/test/spec packet with
  no findings (135 seconds for this one review). Receipt is in docs/reviews.
- Next evidence checkpoint: remote browser gate, merge/deployment and public
  desktop/phone verification. Remaining estimate is 15–25 minutes if the required
  remote checks pass, revised at the review checkpoint. Provider wait is complete;
  deployment duration is not yet measured. Public runtime is still unchanged;
  independent approval does not establish a served or accepted journey.

### 2026-10-02 — Post-release verification checkpoint

- PR207 is merged as a8a793f; Production deployment 6807268191 succeeds for that
  exact SHA. The public desktop thread/history/scroll, final lane and native video
  evidence paths pass. Phone checks and the full served acceptance are still open.
- The production smoke used the retired separate Overview button. Test intent and
  assertions now follow the accepted title disclosure, retaining summary, timeline,
  persistence and reopen behavior. All 9 production smoke/opener tests pass locally
  against the public deployment. Independent review and merge of this test-only
  correction remain; runtime source is unchanged.
- Preexisting nonblocking follow-up: Legend's bottom-right button is covered by an
  open detail drawer. Close details to access it. Impact: color-key access requires
  one extra step while reading. Recommended future step: expose the key beside the
  reading controls or reserve space for it after a product/layout decision. This
  does not block Source, timeline, title, history or the selected-thread controls.

### 2026-10-02 17:17 IST — Phone history acceptance repair in progress

- Main presentation/source/timeline fixes are served from PR207. PR208's stale
  smoke selector correction is reviewed and merged as355fdf2. Final phone
  acceptance remains open; exact reading-position restoration is the dependency.
- Owner Codex, viewer-source-and-controls worktree, codex/viewer-phone-history.
  Public instrument confirms a content-scroll event overwrites the outgoing
  position before pushState. Hook regression fails160 expected /183 received;
  bounded semantic-state guard is implemented locally, with validation/review open.
- Finite remaining checks: Back restores160 and Forward restores the incoming
  position; node/view/thread/camera replay and name preservation still pass;
  native public phone evidence seek/play/pause, Source naming and Discussion/Back
  pass without app errors or panel overlap. Do not count the local edit as served.
- Forecast20–40 minutes from the diagnosis checkpoint. Next checkpoint is local
  regression and actual-example evidence, then eligible independent review and
  production release. Prior15–25-minute forecast missed because public phone
  verification found this race after the synthetic scroll test had passed.

### 2026-10-02 17:29 IST — Phone repair review approved

- PR209 exact source b4fe577 passes hook4/4, six explicit owned-server desktop/
  phone continuity journeys, production build and full push gate513/513. Google
  Gemini through AGY approves the bounded source/test/intent packet with no
  findings, zero tool attempts; tracked receipt records identity and scope.
- The complete local actual-example phone journey now passes exact reading
  position160 on Back, all seven moments, native evidence cue/play/pause and
  immediate cross-view naming retained through Back with source bytes preserved.
- Owner and checkout unchanged. Remaining dependency: CI/release plus exact
  public phone verification. Estimate15–25 minutes from local acceptance;
  next evidence checkpoint is served identity and successful public journey.

### 2026-10-02 17:39 IST — Served acceptance complete

- Integration owner Codex; authoritative checkout remains viewer-source-and-controls,
  branch codex/viewer-phone-history. PR207/208/209 merged. Production source
 970f49d637024e3a179ced3f2f47ec7af110bc08, deployment6807963520 success at
 17:34:56 IST; latest production identity confirmed after public verification.
- Public Chromium1440x900 and390x900 journeys pass at the requested URL: title
  overview, final lane aligned/clickable, all seven selected-thread moments,
  exact160px Back restoration and Forward, headings/actions below toolbar,
  native evidence cue4399s/play/clock advance/pause, immediate naming in Source/
  cards/details/Discussion and retained through Back, original transcript bytes
  preserved. Zero page errors, HTTP5xx, app backend requests or horizontal overflow.
- Finite acceptance above is met with combined served evidence and unchanged
  local adjacent coverage: camera/hierarchy restoration, multiple memberships,
  text prefix/name mapping, readiness/error/retry/cancellation. Eligible Google
  Gemini via AGY approved both substantive viewer diffs, no findings or disputes.
  Final required hook513/513; production smoke workflow37004595816 passes9/9.
- Remaining delivery dependency: none. Next evidence checkpoint: any reported
  regression. Optional Legend placement, shorter topic labels and time replay
  remain separate captured follow-ups, without a selected implementation or ETA.
- Forecast closure: core presentation/source/timeline shipped16:52, title smoke
  correction17:15, phone history repair17:35, public acceptance17:37. The earlier
 15–25-minute release estimate was revised after the phone race; the refreshed
 20–40 and then15–25-minute ranges covered the repair/review/release. Latest
 5–10-minute publication checkpoint is satisfied. Detailed receipt in docs/reviews.

## 2026-10-02 — Compact readable Back/Forward controls (DELIVERED)

- Human-approved outcome: the toolbar's space before Find reads as navigation,
  with visible disabled arrows and compact desktop spacing.
- Owner Codex; authoritative viewer-source-and-controls worktree, branch
  codex/viewer-history-controls based on served970f49d. No backend/data changes.
- Public instrument: text-button padding squeezes desktop arrows16→4px inside
 28px targets; disabled opacity0.3 makes both states look like blank space.
- Finite checks: disabled arrows>=16px and opacity1; desktop group<=52px;
  phone targets>=44px; enabling navigation does not move Find; Back/Forward and
  keyboard history still work. Independent eligible AI review before release.
- Remaining dependency: implementation, focused browser/unit checks, review,
  release gates and actual public toolbar confirmation. Next evidence checkpoint:
  regression and paired desktop/phone screenshots. No time forecast requested.
- 18:13 IST checkpoint: dedicated18px icons restore visibility; desktop group50px,
  phone44×44px targets. Browser2/2, toolbar4/4, scoped lint/build pass. Paired
  screenshots accepted locally. Remaining: independent review, mandatory release
  gates and served public check. Source edited, not yet committed/pushed/served.
- 18:16 IST: source82d14ec committed/pushed; PR210 attached. Full gate513/513.
  Eligible Google Gemini/AGY independent review APPROVED, no findings. Remaining:
  remote checks, deployment, actual public desktop/phone acceptance.
- 18:25 IST delivery: PR210 merged18:21:41; main3671f86 production deployment
 6808810464 succeeded18:22:13. Public1440/390 actual interactions confirm18px
  arrows, opacity1, desktop50px group, phone44×44px targets; Back/Forward and
  Alt+Left/Right restore Overview; enabling history preserves Find's horizontal
  position. Paired live screenshots inspected, zero page errors. CI browser14/14
  and live production9/9 pass. Reviewed source packet unchanged at final PR head.
- All finite acceptance checks met. Remaining delivery dependency:none. Next
  evidence checkpoint:any reported regression. Final closure record is pushed
  on the task branch; served product source is main3671f86.

## 2026-10-02 — Legend gap and UX-review scope (DIAGNOSED; REPAIR OPEN)

- User asks why there is blank space below Legend and whether UX analysis was
  complete. A0 explanation/diagnostics only; no new product layout selected.
  Owner Codex; authoritative viewer-source-and-controls worktree, task branch
  codex/viewer-history-controls. Public source3671f86.
- Instrument: MinimalLegend.jsx:141 fixes bottom at56px. Public Chromium1440/390
  reproduces exactly56px to the graph boundary with Legend closed/open and
  timeline collapsed/expanded. Timeline occupies its own separate row below
  graph (ThreadsViewer.jsx:773 onward); the extra56px clearance is redundant.
- Actual interaction evidence: Legend open/close, timeline open/close; settled
  popup animation checked before bounds. Zero page errors/console warnings/HTTP
 5xx in this focused inspection. Evidence:tmp/legend-gap-report.json and paired
  screenshots. This is not a full-app UX audit or complete pane matrix.
- Prior release evidence covered finite source/navigation/timeline journeys,
  not exhaustive layout/accessibility/performance review. Legend placement and
  detail-drawer occlusion were already captured above and left unresolved.
- Recommended repair:12–16px inset above actual available graph boundary;
  respect Source/detail pane reservations in the same bounded layout slice.
  Assumptions: current graph/timeline structure remains; no intentional56px
  reserved control region. Confidence0.99 for cause,0.9 for bounded repair.
  Predicted checks: gap12–16px, readable popup/trigger without pane collisions
  at phone/tablet/desktop, normal open/close/keyboard operation. Fallback:
  if pane constraints still hide the key, prepare an adjacent-control placement
  decision with measured evidence; don't claim the bottom inset alone fixes it.
- Finite diagnostic checks complete. Remaining dependency: selected repair or
  separately authorized full viewer UX audit. Next evidence checkpoint:
  complete pane-combination walkthrough after a layout change.

## 2026-10-02 — Navigation arrow explanations (SERVED; human acceptance pending)

- Human outcome: distinguish history arrows from moment navigation on hover and keyboard focus, including disabled controls. Owner Codex; authoritative viewer-source-and-controls worktree, branch codex/viewer-navigation-tooltips, origin/main3671f86; dirty AGENTS.md preserved.
- Finite checks: truthful history/moment/thread copy; hover/focus/Escape/leave behavior; disabled help without activation; tooltip viewport bounds in combined pane states; unchanged arrows/callbacks/control sizing. Test intent stored before product edits.
- One bounded peer owns existing graph reading controls extraction/tests; root owns shared tooltip, toolbar, browser verification/integration/release. MinimalGraph reading logic remains in parent. Existing frontend release and review authority persist; no backend/data change.
- Remaining dependencies: implementation, focused local evidence, eligible independent family review, required release gates and served public verification. Next checkpoint: populated browser hover/focus and pane bounds. Legend repair and complete UX audit remain separate open work.
- Local checkpoint19:20IST: implemented, unit9/9 plus adjacent17/17, browser5/5 desktop/tablet/phone, lint/build clean. Corrected existing thread label after closing details using the same predicate as its actual reading path (red7-versus21 fixture regression then green). Independent review and publication remain pending; next evidence checkpoint exact source diff verdict.
- Delivered checkpoint19:47IST: final focused unit10/10, browser5/5, required full frontend519/519; Google Gemini via AGY approved exact255da62 (fixed Escape interception/scroll update findings, focus overclaim falsified). PR211 merged011259fcd21620c4ad6982a8519816dbed722539 at14:08:35UTC; Production6810317638 successful14:09:12UTC. Public arrow journeys2/2 desktop/phone and automatic production smoke9/9 passed. Owner Codex, same authoritative worktree; source/hash/reviewer receipt in docs/reviews/viewer-navigation-tooltips-2026-10-02.json. No remaining dependency for these tooltips; next evidence checkpoint human use. Legend repair/full UX audit and the drawer Escape issue below remain separate.

## 2026-10-02 — Details Escape response on the bundled example (OPEN)

- Instrumented extra public check: Source button focused, Escape reached a window listener once but details remained visible. Controlled fresh desktop journeys with history tooltip hidden and hovered produced identical results:1 remaining dialog, unchanged title,0 tooltips,1 Escape bubble event. This rules out active tooltip interception; exact drawer cause unconfirmed. Explicit Close still works.
- Synthetic fixture's app Escape close/selection-clear check passes at three widths. Bundled example behavior differs; do not generalize that fixture to the real drawer. NodeDetail source was unchanged in PR211. Impact: keyboard users may need explicit Close in this state. Nonblocking for requested history/reading explanations; no source repair opened in this slice.
- Evidence: tmp/navigation-escape-control.json; failed extra public probe output retained by this chat, normal arrow proof tmp/navigation-tooltips-live-report.json. Recommended next step: dedicated drawer keyboard investigation using the real artifact's relevant shape and synthetic reproduction, including focus/history combinations, without disclosing transcript content. Owner unassigned; next checkpoint reproduce why Escape listener does not close the real drawer.

## 2026-10-02 — Camera restoration test instability during closure push (OPEN)

- Closure-only pre-push gate failed1/519 at MinimalGraph.navigation.test.jsx:91: mocked setViewport not observed after the existing70ms wait. Same reviewed runtime/source bytes previously passed full519/519 and public Back/Forward; isolated unchanged test immediately passed1/1. Timing is a hypothesis, not a confirmed cause; no test timeout/assertion/source changed.
- Impact: documentation push initially blocked; one combined retry passed519/519
  and closure ee7f131 was pushed. This is an observed intermittent test concern,
  not a current release blocker. If it recurs, investigate observable readiness
  under suite load without weakening the required camera restoration assertion.

## 2026-10-02 04:20 IST — Recording activation and remaining scope

- Inactive Soniox admission and browser capture/streaming are implemented and pass synthetic checks; real microphone capture and provider transcription have not been exercised on the hosted Site. Unknown key-issuance outcomes retain an admission slot; two such outcomes deliberately close admission for owner investigation. Impact: conservative availability loss instead of possibly unbounded issuance. This blocks real transcription activation, not local recording or publishing the inactive source. Next: approve audience/session/spending policy, verify a separate provider project budget and conduct one authorized bounded live smoke.
- Soniox's connection-duration limit and single-use keys bound admission and time, not exact dollars or processed-audio tokens. Primary budget-error documentation does not prove atomic spend cutoff for streams already active. Do not label the UI/session counter as a hard dollar ceiling. No key is configured or read and no provider request is made by the disabled feature.
- The hosted recording page currently captures local audio and prepares optional STT/private saving; graph extraction and real personal uploads remain separate gates. Home still links legacy Meet/import/settings flows. Public default access does not establish those flows as computer-independent. Keep the original domain unchanged until the full core journey is verified.

## 2026-10-02 — Dependency advisory inventory during storage packaging

- The clean standalone npm install/audit reports16 affected package entries (1 low,6 moderate,8 high,1 critical). Twelve affected entries already exist at unchanged versions/integrities; four new moderate entries belong to Drizzle's development tooling chain. The new esbuild advisory concerns its serve feature, which migration generation/build do not invoke. The critical Vitest advisory concerns an exposed UI/browser-mode server; this task runs CLI tests and publishes static assets plus a Worker, not that server. These findings do not justify claiming all production paths safe.
- Impact/blocker: inherited React Router and other runtime/build advisories require scoped reachability/upgrade verification before real-data activation/release. They are logged without derailing the inactive backend foundation or changing unrelated packages automatically. Next: classify all relevant paths, apply proportionate reviewed upgrades, rerun appropriate tests/build/native smoke, and keep sensitive uploads inactive until the release gate passes.
- Primary sources: [Vitest maintained advisory](https://github.com/vitest-dev/vitest/security/advisories/GHSA-5xrq-8626-4rwp), [esbuild maintained advisory](https://github.com/evanw/esbuild/security/advisories/GHSA-67mh-4wv8-2f99), [React Router maintained advisory](https://github.com/remix-run/react-router/security/advisories/GHSA-wrjc-x8rr-h8h6). Audit receipts stay in ignored local review evidence.

## 2026-10-02 — Recovery and private UI checkpoint

- The original staging-row cleanup gap now has a tested conditional-upload/empty-fence protocol and explicit owner reconciliation. Real SQLite interleavings prove late upload cannot restore erased bytes, concurrent cleanup remains accounted, and recovered ready files survive original finalization. Actual R2 conditional behavior is still to be verified with the fixed synthetic fixture. Keep real data inactive until native proof and the remaining activation gates pass.
- Private storage now has a separate UI; guest Home/New/Browse remain public. Synthetic mode accepts only the fixed nonpersonal fixture, with no personal file picker. The lifetime preview creation budget counts retained empty keys; after 200 creations it requires owner capacity review even after files are deleted. Production rate/capacity/retention policy remains required. No owner files were migrated or published.
- A normal frontend build left unrelated public-copy output at the canonical dist root alongside the Sites client/server outputs. The complete artifact guard refused it; preserved that generated output in an ignored local backup, then rebuilt cleanly and verified only client/server/declared metadata. Publishing uses the isolated Site checkout and an actual archive-boundary check. No artifact contents were read or exported; broader cleanup behavior across mixed build modes remains a separate build-maintenance gap.

## 2026-10-02 — Dependency release follow-up

- Router7.15.0 is updated to7.18.2 in the scoped source; actual installed tree and new audit show no Router finding. The other610 lock entries keep their versions/integrities. Local25/25 scoped tests/build/compiled artifact smoke pass. Independent review/native publication are next, so this entry does not claim the live version patched yet.
- Remaining14 audit entries were traced to build/test tools and mode/input-specific advisories. No dev/UI/browser server is started or published by this task; Worker imports exclude those packages. Concrete workstation risks remain for exposed Vite6.4.2 Windows development servers (fixed6.4.3) and Vitest3.x UI/mocker (separate major compatibility upgrade needed). Actual external development-server exposure was not inspected or changed. This is an out-of-scope tool-mode issue, not a reason to gate the public static app. See docs/reviews/2026-10-02-sites-dependency-release.md for primary sources/conditions.

## 2026-10-02 — Public library and remaining activation gaps

- The earlier guest-public pending gap is now resolved for bounded .threads maps at the parallel Site: explicit whole-file consent, anonymous read/write, immutable retry, wrong-key denial, creator removal and no-resurrection have native proof. Both synthetic public copies are removed. Router7.18.2 is reviewed and live. Public viewing leaves device-local history untouched; private upload activation remains synthetic-only. Second actual-account isolation, real recording/personal upload, retention, provider budgets and custom-domain cutover remain open; the full always-available conversation creation goal is not complete.
- The preview browser does not produce the local removal-key Blob download even with an attached anchor and delayed URL revocation; an existing transcript Blob download also fails. HTTP .threads download succeeds, and no console error explains the difference. Impact: creators should use the verified masked ID/key recovery fields when download is unavailable. Nonblocking for this preview with the visible fallback; verify generated-download support in target browsers before broad release, without claiming a backend/auth cause.
- Shared public storage has explicit20MiB/200lifetime-creation limits,20publications/day and10second interval. These bound stored abuse but do not provide per-user fairness, moderation or a monetary cap. Recommended next step: agree production audience/capacity/moderation/retention alongside funded provider limits before broad promotion or real-data activation.

## 2026-10-02 — Hosted intelligence eligibility and transcript bridge

- ChatGPT sign-in identity is verified, but that alone does not grant hosted ChatGPT-plan inference. Official [plan-usage documentation](https://developers.openai.com/siwc/token-sharing-open-source) and [preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) require a separate supported approval path and exclude audio/transcription. Existing extraction uses Chat Completions BYOK/trial credentials and is not that plan path. Impact: cloud graph intelligence remains an activation/integration gate, not a blocker to local finalized-transcript preparation. Next: verify actual app approval/supported credentials or agree a bounded permitted API route; do not reuse Codex OAuth or start owner-paid inference without budget authorization.
- The new recording-transcript JSON is source evidence for later extraction, not a .threads graph. It cannot yet be published through the public graph library or replace intelligent conversation creation. Native Soniox is disabled and personal uploads are synthetic-only, so component/API tests do not prove real transcript saving or account isolation. Keep these limits visible in the roadmap and complete the funded/private integration checks before domain cutover.

## 2026-10-02 06:27 IST — Private viewer access-notice overlap

- Native390px Discussion inspection measured the inherited floating Site access notice covering the final synthetic transcript passage. The reviewed private-route follow-up moves the notice into document flow after the page/viewer, preserving the same session instance and floating placement on other routes. Native confirmation follows publication. This was a blocker for completing this narrow-screen slice, not evidence of an authentication or storage failure.
- Other fullscreen routes may have the same inherited floating-card interaction; they were not repaired or claimed verified here. Nonblocking follow-up: inspect relevant public/local viewers with their actual long content and choose proportional placement. Existing private list/loading pb-40 whitespace is cosmetic and deferred. No broader layout rewrite or privacy activation is included.

## 2026-10-02 — Legacy extractor and recording artifact integration

- Read-only source inspection found the browser extractor returns nodes/metadata with local IndexedDB persistence, drops the finalized speaker/timing evidence and lacks the cloud explicit-edge .threads export boundary. Its legacy Chat Completions credential route does not establish hosted ChatGPT-plan permission. Impact: wiring it directly to cloud storage would not deliver a source-auditable, computer-independent generated-map journey. This blocks full intelligence activation, not guest entry or synthetic private reopening. The separate pure recordingThreads adapter now validates generated output against canonical source and produces a portable v2 artifact; it remains unused until an approved inference producer and deliberate save UI are integrated. No actual model quality is established by authored fixtures.
- Initial new-adapter reproduction accepted malformed memberships then crashed the actual Discussion consumer. The scoped source fix projects/validates supported semantic fields and preserves valid reciprocal secondary relationships; regression tests exercise the real reader/consumer. Unsupported generated provenance/time/media overrides are omitted and contradictory evidence aliases rejected. This was a bounded pre-review defect, not a failure in the deployed guest flow. Review/preservation evidence will be recorded in the checkpoint receipt.

## 2026-10-02 07:44 IST — Private retention decision settled

- The human selected keeping private recordings/files until deletion. Version14 discloses this beside deliberate private saves; no extra checkbox or automatic upload/publication is introduced. Earlier retention-pending notes are superseded for signed-in private copies only. Shared-public retention/production capacity remains a separate policy.
- Remaining blocker: a second actual signed-in account and bounded real-file journey must verify isolation before personal uploads activate. Preview stays synthetic-only; Soniox funding and hosted-plan eligibility remain separate unanswered questions. Existing staging recovery and native conditional-write proof already exist; no additional reconciler is needed. See docs/reviews/2026-10-02-private-retention.md.

## 2026-10-02 — Sites publishing helpers on Windows

- Summary: approved Google source compiles and native source dc3444a31e57c1650001581c66a6b5be9f74c92c is pushed, but publication cannot package an archive with current Windows helper invocation. Build wrapper reported missing cwd npm-cli.js; package wrapper's default system bash stripped Windows path separators; explicit Git Bash accepted the script but tar treated the C:/ output path as a remote host.
- Impact/blocker: blocks publication only; existing version14 remains live, Google and paid providers inactive. No archive/version/deployment was saved. Three concrete failed attempts exhaust the repository loop budget; human guidance is required before another packaging attempt.
- Recommended next step: after human guidance, use verified Git Bash filesystem paths for the existing official packager and validate exact archive/source identity; preserve all manifests, prior migrations, reviewed source and current audience. Do not rebuild unchanged code, edit vendor helpers or bypass packaging checks merely to claim delivery. Track helper compatibility separately from real Google registration/two-account acceptance.

- **2026-10-02 16:27 IST update — publication blocker mitigated:** Human “you may” approved one corrected-path attempt. Explicit Git Bash `/c/Users/...` paths let the unchanged official packager succeed3.16s; exact archive/runtime/6-migration bytes and manifest were verified. Reviewed native dc3444a source is now version15, successful deployment appgdep_6abf8d9be0b481919688cec26605117c, public with unchanged synthetic-only environment2. No vendor helper or source change. Default wrapper incompatibilities remain an upstream tooling issue; reuse this verified path-form workaround for Windows rather than repeating the failed npm-cli/system-bash/C:/ methods. Real Google configuration/account proof is a separate remaining dependency.

## 2026-10-02 17:50 IST — Existing progressive-loading check timed out in full suite

- Summary/evidence: the docs-only627b392 preservation run failed1/695tests in94files at17:45:34IST;694passed and the full run took103.27s. The sole failure was ViewConversation.loading.test.jsx's graph-before-supplemental-metadata case at its unchanged5000ms limit. That test dynamically imports the real page inside the timed case. The unchanged focused run passed1/1 in3.89s, with898ms test time, at17:49:58IST. Source/test/configuration diffs since the prior passing checkpoint are empty. Log: .agent-reviews/google-resume-checkpoint-preservation.log.
- Impact/blocker status: this failed run correctly refused the documentation push; it does not prove a Google identity, storage or deployed runtime defect. Machine contention/import timing is a hypothesis, not a measured root cause. The unchanged full gate remains required before preservation succeeds; no timeout, assertion, coverage or hook is weakened.
- Recommended next step: retry the unchanged combined gate after the passing focused check. If the failure recurs, measure the import/render stages in an isolated diagnostic and address only supported findings in a separate reviewed repair; do not expand the current Google setup journey into a speculative test/configuration refactor.

## 2026-10-02 19:12 IST — Existing Google project audience limits cloud identity setup

- Authenticated Console inspection confirms the existing LCT Web client's only JavaScript origin is the original custom hostname and its parent project's user type is Internal. This is an existing setup constraint, not evidence of a verifier defect. Impact/blocker: it does not supply the preview-origin and external/personal-account acceptance needed for optional public Google identity. Changing the current project's audience would also affect its other OAuth apps.
- A separate LCT Cloud Sign-in project form is prepared under the existing work organization, without submitting Create. The human has a bounded ownership/creation decision; no audience, origin, credential, billing or privacy setting has changed. Recommended next step: resolve that ownership choice, configure a dedicated basic-identity Web client/external audience, verify the exact preview origin through the real Console/GIS flow, and keep synthetic storage until actual account isolation passes. Do not expand other apps' access or treat administrator sign-in as visitor authentication proof.

- **2026-10-02 19:24 IST update — separate project created:** Human approved the exact project/ownership choice. One Create submission completed successfully; the selected new project's Google Auth Platform confirms the intended identity resource. Existing apps' audience was not changed. Basic external-testing registration is prepared but unsubmitted because Google's final form explicitly requires agreement to its API Services User Data Policy. A distinct one-time action-time legal approval is pending. No OAuth credential or Site identity activation exists yet. Next: approved policy acknowledgement/registration, dedicated Web client/exact-origin acceptance, relevant independent configuration review and actual two-account synthetic isolation; public guest preview remains available throughout.

- **2026-10-02 19:34 IST update — registration/client complete; disclosure precondition found:** Human approved the actual policy acknowledgement and then restricted Web-client creation. Both submissions succeeded and the client is visible in the new project's saved list; preview origin is accepted, no redirect or extra API access. These supersede the earlier ownership/registration/credential blockers. Site Google remains inactive. Tracked Sites sources have no public privacy route; Google's acknowledged policy requires a public privacy URL before public sign-in. A minimal source-grounded disclosure is being prepared inside the same journey, with validation/independent review and human publication/activation still pending. This is a public identity activation precondition, not a blocker to guest access or a change to the existing apps.

- **2026-10-02 20:00 IST update — disclosure prepared and independently approved:** Canonical17ee208 adds the factual guest-readable policy and link, with a router correction preventing the existing floating access panel from obscuring it. Gemini PASS/no findings covers the exact10-path source and conditional activation plan; focused40tests, build/lint, desktop/mobile/navigation proof and full699/699tests/95files pass. Source is pushed but unserved. Prepared Google homepage/privacy fields initially required an authorized domain; the exact Console-named tenant domain clears form validation but remains unsaved, with no ownership/branding verification claim. A bounded publication/identity activation question is pending. Next: that approval, reviewed source publication/runtime configuration, then actual two-account synthetic isolation. Existing project/client creation does not prove visitor Google cookies or private storage.
- Anonymous deployed readiness remains google.enabled=false/google.configured=false; native version15/environment2 is unchanged. No provider, personal upload or original-domain activation. Parent-domain/branding verification and real sign-in remain checks, not proven blockers or passes from source research alone.

## 2026-10-03 — Legend spacing and pane isolation (SERVED; finite geometry accepted)

- Outcome: reach the Legend and read its key without blank clearance or Source/
  details collisions. Owner Codex; authoritative checkout viewer-source-and-controls,
  branch codex/viewer-legend-spacing. User explicitly approved this repair.
- Instrumented prior public diagnosis: fixed bottom-14 gives a redundant 56px
  gap; the timeline is already a separate flex row. Raising z-index cannot reserve
  room and would cover another pane. Confidence 0.99 in the spacing cause.
- Spatial thesis: exact evidence/details are primary; Legend and reading controls
  are supporting utilities. Allocate a compact shared bottom row below the pane
  area, with 12px padding. The open key uses bounded, scrollable allocated space.
  Existing floating behavior stays available to other graph consumers.
- Predicted acceptance: collapsed gap 12px; reachable controls and no pane overlap
  at 320/390/1024/1440px, short screens and resized combinations; unchanged
  moment/history/alias behavior. Confidence 0.9; fallback is a measured layout
  revision if the finite pane matrix disproves the allocation, never a z-index patch.
- Relevant files: MinimalLegend, ThreadsViewer, MinimalGraph, GraphReadingControls,
  TextSourcePanel, focused browser tests and tests/intent/viewer-legend-space.md. Existing graph/viewer
  monolith decomposition candidates remain separate in TECH_DEBT.
- Remaining dependency: local evidence, independent Google-family review, release
  gates and served verification under existing frontend publication authority.
  Next checkpoint: failing spacing boundary, then combined pane walkthrough.
- Product decision brief is separately informational; no deferred label generation,
  replay, hierarchy, physics layout or intent lens is selected by this approval.
- Local checkpoint: populated browser4/4 at320/390/1024/1440, adjacent history/
  navigation5/5, focused unit23/23, scoped ESLint and production build pass.
  Open-key Escape restores trigger focus without changing the selected moment;
  long names wrap and the entire key can be scrolled. Gap is12px. Short-screen
  text Source had384px height inside117px; its compact cap now follows the
  existing video rule (60% of the available pane, capped at60dvh), with outer
  scrolling for controls. Legend's open space is bounded by the workspace.
  This is finite repair evidence, not a complete viewer UX audit.
  Next checkpoint: exact committed diff, independent review and release gates.
- Review checkpoint: Google Gemini3.1 Pro High through authenticated AGY approved
  d37f507 with findings[],0tool attempts; tracked receipt records exact32373byte
  packet/hash. Full pre-push520/520 passed; PR212 preview successful. Mechanical
  main reconciliation2001ba7 retains exactly identical reviewed source/tests.
  Remaining: required checks and served verification; no new human decision needed.
- Served checkpoint: PR212 exact head6b8a074dce0dfd2f9cbcf4b7fa27e34eb7504fea
  merged as b98435538216e0ec3171f3faf2473747a58bc099 at2026-10-02T20:33:28Z.
  Production deployment6817714804 succeeded20:34:01Z; public asset
  index-9PRobkul.js. All eight reviewed source/test files remain byte-identical
  to d37f507. Required second full push gate520/520, remote CI/preview and
  production smoke7/7 passed. Focus entry/exit2/2 passed locally at1440/390px.
- Public bundled-example geometry/reachability3/3 at1440x900,390x844,320x640:
  gap12px, Source/details/key do not overlap, final edge reachable, scoped Escape
  preserves selected moment. Short combined panes need scrolling. This proves
  the finite presentation repair. The stricter walkthrough failed its console
  assertion with five YouTube warnings; a settled public Back camera probe also
  failed (separate entries below). No complete integrated UX pass is claimed.
- Integration owner Codex; authoritative checkout remains
  C:/Users/adity/.codex/worktrees/viewer-source-and-controls/live_conversational_threads.
  Closure records branch codex/viewer-legend-closure starts at served main to avoid
  prior squash ancestry drift. Remaining engineering evidence: separate camera/
  SDK lifecycle investigations. No product choice blocks the served Legend repair;
  next presentation checkpoint is human use, with deferred choices below.

## 2026-10-03 — Viewer product decision space (DEFERRED; no proposal selected)

**Attention status:** H1; a product ruling is required before the next product
slice, not for the approved Legend repair. Reason: these options change what a
card means, where exploration begins, or how time/intent changes the map.
Grey area: No. Smallest next ruling: choose card wording/attribution and whether
the next slice keeps existing node boundaries. Other axes can remain deferred.
Owner for this brief: Codex; integration owner/check-out unchanged. No new
architecture, inference provider, hierarchy or artifact format is approved here.

| Decision | Options and real tradeoffs | Recommendation and acceptance evidence |
| --- | --- | --- |
| Card wording and voice | Keep authored titles (stable but can be abstract); add short presentation labels plus explicit speaker chips (clearer, requires reviewed labels); regenerate attributed speaker-verb claims (more natural but can misattribute mixed speech and adds model/content review). | Trial short labels with explicit identities, full wording and exact evidence on demand. A dominant color never proves sole authorship. Readers must identify topic and voices correctly; mixed/unknown voices remain honest; original source bytes/IDs stay unchanged. |
| Smaller reading units | Compact preview of each existing node (small presentation scope); split evidence into navigable passages inside the same node (more steps, preserves semantic identity); repartition authored nodes (potentially clearer boundaries, but changes memberships, search, provenance and history migration). | Passage stepping inside existing nodes before resegmentation. Verify every passage is reachable in order, maps to exact evidence and returns to the same node/thread/history position. |
| Entry and density | Keep highest-tier entry (orientation but abstract); topic-first entry (recognizable subjects, hides the macro story initially); moments-first entry (concrete, more visual load); resume last place (fast return, needs a persistence/privacy decision). | Compare an opt-in topic entry with current entry before changing the default. Use populated long conversations: first-time readers find a known passage and explain the surrounding topic; phone and keyboard navigation retain access to every tier. |
| Time exploration | Focus an existing final-map moment at T (small, final interpretation remains visible); cumulatively reveal source/moments up to T (clearer progression, must handle nodes spanning T); regenerate historical summaries from each prefix (true historical knowledge boundary, much larger processing/storage and model/data decision). | Start with focus/scrub using verified timestamps, explicitly a final map. Do not present a final summary as something known at T. Verify deterministic forward/back seeks, untimed evidence and partial-node labels; historical rebuilding stays separate. |
| Spatial layout | Keep deterministic chronological packing (stable but broad); free physics (organic, may jitter/collide and obscure time); constrained physics with a fixed time axis (compromise, more tuning/performance/persistence). | Keep deterministic layout unless a bounded comparison improves retrieval. Test stable reload positions, no collisions, chronology and provenance, reduced motion and phone behavior. No physics dependency selected. |
| Intent-aware exploration | Existing local search/filtering (predictable); session-local intent lens that ranks/emphasizes existing nodes (more useful focus, adds state and explanation); regenerate hierarchy/summaries for each intent (tailored but unstable meanings, larger compute/privacy and identity consequences). | A reversible session lens is the first experiment if chosen. IDs, memberships and source bytes must remain unchanged; turning it off restores the map; explain why a result is emphasized. Any new inference/egress needs its own decision. |

Relative scope: presentation labels and entry experiments are small; passage
stepping and a reversible intent lens are medium; historical regeneration,
semantic resegmentation and physics are large/unknown until their data contracts
are chosen. These are scope comparisons, not measured hour/calendar forecasts.
Keep all defaults is a valid no-action choice. A preview comparison is reversible;
rewriting artifacts would need a separate migration and recovery plan.

Suggested sequence after the Legend release: (1) card wording/voice and passage
reading; (2) compare entry/density; (3) choose time behavior; (4) evaluate layout
and intent only against a concrete retrieval task. Confidence0.85 in this order,
assuming the primary job is reading/retrieving a conversation. Fallback: retain
current defaults if a preview reduces comprehension or adds navigation friction.
Remaining dependency: the smallest selected product slice; no deadline claimed.
Next checkpoint: a concrete preview plus reader/task evidence for that selection.

## 2026-10-03 — YouTube warnings in rapid Source panel walkthrough (OPEN)

- The actual bundled-example Legend probe completed its geometry/navigation
  checks at1440/390/320px, then failed its strict console assertion: two web-share
  notices and two postMessage target/recipient origin mismatch warnings involving
  youtube-nocookie and localhost. Page errors/5xx were not the failing boundary.
  YouTubeSourcePanel source is unchanged by the Legend slice. Exact cause and
  whether the same sequence reproduces on the public origin remain unknown.
- Impact: no overall clean-console pass for that local probe; do not describe this
  as verified playback breakage or fix it through the Legend layout. Nonblocking
  for finite geometry acceptance; public follow-up retains all warnings and fails
  its strict console assertion rather than filtering them. Evidence: local screenshots
  tmp/legend-local-source-*.png and captured probe failure in this task.
  Next checkpoint: public-origin walkthrough; dedicated SDK lifecycle work only
  if reproduced and selected. Owner unassigned.
- Public follow-up reproduced five warnings across three widths: three web-share
  notices and two youtube-nocookie/public-origin postMessage mismatches. Geometry
  and reading-position checks completed3/3; errors/5xx were zero, but the preserved
  strict-console assertion failed. Source was closed while loading; playback was
  not tested by this probe. Evidence tmp/legend-live-report.json and paired local
  screenshots; these runtime artifacts are excluded from review egress.
  Cause remains unknown. Next checkpoint: bound the SDK loading/teardown lifecycle
  with observable readiness, retaining warnings rather than filtering them.

## 2026-10-03 — Public Back restores reading position but loses card visibility (OPEN)

- Instrumented bundled-example desktop sequence: select first thread moment,
  open/close key, open Source/key and close Source, Next, Back; sample after600ms.
  Initial camera translate(387.5,-3233.35),scale1.15 shows selected card. After Back,
  count returns1of4 but camera translate(550,220),scale1 places selected card at
  y3245.5; zero nodes are visible. Evidence tmp/legend-camera-report.json and
  tmp/legend-camera-settled.png. This is a settled failure, not an animation sample.
- Counter-evidence: local Vite with identical served source restores visible card
  with both key toggles and no key toggles. Key reflow alone is falsified as cause.
  Read-only local peer traced stored graphNavigation and the measured-node restore
  gate; stale/missing saved camera, an incomplete gate, or a later writer remain
  alternatives. No root cause, introduction date or release attribution established.
- A separate baseline-server launch was rejected by automatic approval review,
  returning only 'blocked by policy'. That method stopped; no alternate launch
  bypassed it. This is an enforcement mismatch, not missing human product approval.
- Impact: public Back may leave the reader offscreen; finite Legend geometry passes
  do not establish camera acceptance. No unconditional recenter patch is justified
  because it could discard manual pan. Next decisive evidence: capture the saved
  viewport before Next, restore target and node measurement gate on Back, viewport
  application and any subsequent camera writer. Owner Codex for evidence handoff;
  separate repair remains unimplemented, with no full UX audit claimed.

## 2026-10-03 — Incremental path toward emergent conversation structure (DIRECTION SELECTED; ranked plan)

**Attention status:** A1 for recording the selected direction and this ranked
plan; no further human ruling requested for the plan. The user selected short,
plain, conversational labels and rejected explicit speaker names/chips on cards.
Speaker contribution remains visually encoded by the existing speaking-time
color view; names and exact shares remain inspectable through Source/Legend or
an accessible equivalent. Do not infer sole authorship from dominant color.
Grey area: No. Detailed regrouping/projection and new inference/data contracts
remain H1 before their later implementation; current feedback is not approval to
regenerate existing artifacts or replace the hierarchy in production.

Selected outcome: readers can orient around what was said, follow recurring
threads, and request deeper context without seeing every layer or membership at
once. A joke, aside, distraction or logistics can stay small. A passage may
genuinely participate in several themes; never force a count of five. Recurrence,
coherence and duration provide evidence, not universal minute thresholds.
Transcript chronology remains the evidence spine; tree-shaped navigation is a
local disclosure view of overlapping meaning rather than the semantic truth.

Repository evidence, not a claim about currently active runtime prompt overrides:
- Default prompts.json:103/111/119 requests topic/theme/arc ranges, noun-phrase
  names and complete child coverage. Upper tiers can be absent globally, while
  all children must be covered if a tier is active (ADR-062). The named ranges
  exert grouping pressure; current defaults do not implement per-branch depth.
- hierarchy_consolidator.py:208-252 assigns an unclaimed child to the nearest
  claimed sibling's parent; each upper consolidator invokes it. Removing this
  without changing coverage/rendering could make evidence disappear.
- Canonical overlapping memberships are already supported by ADR-062; the default
  zoom projection chooses a primary parent. Thread memberships likewise survive
  in thread_ids/thread_labels. This is an existing foundation to expose on demand.
- MinimalGraph.jsx:466/477 passes full node_name and builds the named percentage
  row; ConversationNode.jsx:266 displays that row. Presentation is separate from
  label authoring. Prompt edits alone cannot relabel the already hosted artifact.

Owner/integration: Codex; authoritative checkout remains
C:/Users/adity/.codex/worktrees/viewer-source-and-controls/live_conversational_threads,
planning branch codex/viewer-legend-closure. Runtime remains served b984355;
this amendment changes no source, artifact, model call or deployment.

| Rank by active effort | Bounded milestone | Change size / initial planning range | Dependency and finite acceptance |
| --- | --- | --- | --- |
| 1 | Color carries speaker identity on public cards; remove visible named percentage/badge rows | Small;2-4 active hours | Preserve speaking-time fractions and dominant-color rounding, other color modes, unknown-time honesty and Source/Legend identity access. Desktop/phone rendering and rename/history remain correct. No model/data change. |
| 2 | Short conversational label pilot | Small;4-8 active hours for a bounded pilot | Review a small label set before broad authoring changes; concrete language, preserve uncertainty/questions, no invented emotion or claims. Full original wording and source stay reachable. Existing shared artifacts need reviewed display labels or a separate re-export. |
| 3 | Progressive disclosure of card context | Small-medium;4-8 active hours | Main card offers label/brief context; details, evidence and memberships requested explicitly. Every control keyboard/touch reachable; no nested pane collision or lost history. Prototype existing cards before changing entry default. |
| 4 | Reveal existing overlap on demand | Medium;6-12 active hours | A related-threads/groups disclosure uses actual memberships, without extra chips in the default view. One source passage in multiple groups remains traceable and deduplicated; entering a related group and returning restores place. Camera reliability first. |
| 5 | Smaller readable passage steps inside a node | Medium;1-2 active workdays | Keep node IDs/memberships; next/previous covers every ordered passage, exact timestamp and history restored, no skipped evidence or overlapping giant cards. Depends on reliable Back/camera and an agreed passage contract. |
| 6 | Let weak/brief branches stop at a lower level; broader patterns only when supported | Large relative to above;2-5 active workdays for a prototype, production ETA unknown | Change coverage/orphan/projection rules together, preserve ungrouped reachability and memberships, distinguish empty/partial tiers from failures, round-trip old/new artifacts, verify no evidence disappears. Do not start with a prompt-only orphan removal or full regeneration. |

Ranges are engineering judgment from touched boundaries, not measured comparable
implementation timings or promised ship dates. They include focused validation
and review preparation; CI, independent-review availability, deployment and
human content review waits are separate and unmeasured. Re-estimate at each
milestone's first working preview, keeping the initial range in this record.
Sequence may overlap small copy/disclosure pilots, but finish one journey at a
time. Recommended first delivery is rank1, followed by the label pilot; confidence
0.85 in this order under the reading/retrieval objective. Fallback: preserve
current meaning/defaults if the pilot loses specificity or navigation clarity.

Existing engineering lane: the public Back camera and YouTube loading/teardown
findings above still need decisive diagnosis. No repair ETA is credible until
saved/restored viewport and SDK lifecycle evidence are obtained; do not block
the product plan on another human approval or represent those findings fixed.
Physics layout, historical regeneration and intent-generated maps are deferred.
Next evidence checkpoint: small public-card presentation preview, then a bounded
  label comparison; later architecture decisions stay separate.

## 2026-10-03 — Public card color-only identity (APPROVED; IMPLEMENTING)

- User approved the recommended first delivery, followed by a small label pilot.
  Outcome: public cards focus on speech; speaker names/exact shares are available
  through Source/Legend and assistive text rather than painted metadata rows.
  Integration owner Codex; authoritative viewer worktree unchanged; branch
  codex/viewer-color-only-cards. Source base b984355; earlier closure/plan records
  retained. Personal dirty AGENTS.md is excluded from staging.
- Hypothesis: ConversationNode's compact contribution row and fallback legacy
  badge cause the redundant visual identity. Color resolution is independently
  computed upstream. Predicted regression: unit/browser visibility red before
  presentation edits; 80/20, >=90% and unknown fills unchanged afterward. Confidence
  0.95; fallback narrow the presentation change if legacy consumers regress.
- Finite checks in tests/intent/viewer-color-only-cards.md. Relevant source:
  ConversationNode only; existing color calculations/alias services unchanged.
  Validate Source rename + Legend + assistive text + Back on desktop/phone,
  fallback, unknown timing, alternate color mode and legacy noncompact badge.
- Remaining dependency: implementation evidence, eligible independent review,
  required gates and served public verification. Next checkpoint expected-red
  visual identity assertion, then complete the small presentation journey before
  the bounded label pilot. Forecast2-4 active hours; review/CI waits separate.
- Local checkpoint: expected-red3 unit assertions, final focused30/30; browser
  desktop/phone2/2 plus adjacent manual camera/hierarchy1/1. Accessible-name tree,
  computed clipping, proportions, unknown timing, Source/Legend rename and Back
  verified; screenshots inspected. Scoped ESLint/build pass, layout detector[].
  Sole runtime change4 lines added/12 removed in ConversationNode; canonical
  source, names, fractions, memberships and camera code unchanged. Remaining
  dependency independent review, full gate and exact served appearance.
- Review/publication checkpoint: source82d8a61 pushed, PR213 open and attached;
  required gate523/523 passed with existing React act warnings. AGY Google
  Gemini3.1ProHigh approved exact source diff, no findings, zero tool attempts;
  bounded receipt docs/reviews/viewer-color-only-2026-10-03.json. Remaining
  dependency remote CI and served appearance; no further product ruling needed.

### 2026-10-03 — Full-suite navigation timing variability (OPEN)

Mandatory hook first passed523/523, then unchanged source/test failed2/523 on
saved-camera and forward-branch assertions. Focused same two files passed5/5.
Impact: gate/release uncertainty; blocker until required hook passes. Suspected
short fixed waits are a hypothesis, not a confirmed cause. Next: one full-hook
retry after reviewer process completes; diagnose scheduling/observable completion
in a separate test-reliability slice if repeated. No weakening or bypass.

### 2026-10-03 — Source-linked artifact speaker key (IN-SCOPE REPAIR)

Actual served1440/390 DOM proves clipped card text and speaker fills, but Legend
has only edge meanings. Graph uses contribution-aware color builder; viewer key
uses node-speaker-only builder. Existing synthetic fixture repeated speaker IDs
on nodes and missed this case. Owner Codex, authoritative viewer worktree,
branch codex/viewer-source-speaker-legend from served7cbc115. Outcome: actual key
identifies the colors already painted, including immediate Source alias updates.
Reuse existing builder; preserve timing/source/palette. Acceptance: source-only
fixture red then desktop/phone rename/color-key match/history green, required
gate, independent review and actual served key. Next checkpoint expected-red.
Remaining dependency engineering validation/review/deploy; no user decision.
Additional effort estimate30-60 active minutes; review/CI/deploy waits separate.
- Checkpoint: expected-red reproduced missing key; final synthetic2/2, focused
 20/20, actual artifact local2/2 and required gate523/523 pass. AGY Google
 Gemini3.1ProHigh approved exact sourceb1c7ac3, no findings; receipt recorded.
 Remaining dependency exact-head CI and served speaker-key proof; original
 presentation/source is already served7cbc115. Pilot6examples ready locally;
content feedback precedes a broad label rollout. Other hierarchy work deferred.
- Required docs hook repeated Forward failure; release stopped rather than
  retried again. Controlled-frame Harness confirms an actual replay race: C
  selected during Back's frames is skipped by recorder, and stale A scroll can
  overwrite C. Minimal in-scope continuity repair adds replay-settled recording
  and rejects stale scroll; preserves all existing assertions and adds deterministic
  A/C Back/Forward with scroll proof. Reclassifies earlier "timing variability"
  for this Forward failure; separate camera timing uncertainty remains open.

- Final combined checkpoint19:30IST: source51daa38a3dbfed7836d6e36251f2db933f67e311 pushed; required gate524/524 and final AGY Google Gemini3.1ProHigh APPROVED/no findings/zero tools. Receipt docs/reviews/viewer-key-replay-2026-10-03.json. The deterministic Forward/scroll race is repaired and locally verified; unrelated public offscreen-camera remains open. Remaining dependency exact-head CI, deploy and served key/card identity at1440/390. Owner/checkout unchanged; next checkpoint exact served runtime. Initial30-60-minute additional-effort range extended by the reproduced history race and second review; remaining integration10-20 active minutes, CI/deploy waits separate. No human ruling is blocking this slice.

## 2026-10-03 01:29 IST — Privacy review link replaced by public disclosure

- The temporary127.0.0.1 review URL was reported unreachable in Codex browser. Host listener/HTTP200 establish only host reachability; browser transport cause remains unconfirmed. Human approved privacy publication alone. The durable /privacy disclosure is now Site version16/native source ff75f6a1869c940eb6f115e857c5bfcb50db1860 via successful appgdep_6ac00c438f3881919c2b4aad094fc6f4, public/active/environment2. This resolves the privacy-publication precondition; Google activation, branding save and actual account acceptance remain separate. Prior bundled publication/activation-pending notes are superseded for privacy publication only.
- Fresh build retains the existing large client-chunk warning; nonblocking for this bounded disclosure. Recommended next step for that warning is separate measured bundle optimization, without expanding this journey.

## 2026-10-03 21:55 IST — Legacy inference completion certainty (nonblocking)

- Source inspection: the existing llmClient SSE reader can flush a final data frame and return text without a DONE marker, and its test intentionally accepts that behavior. This does not prove an actual persisted partial graph or justify changing existing accepted semantics without scope/spec confirmation. Impact: completion certainty must be explicit in the future cloud producer; no current source/auth deployment blocker. Recommended next step: use a separate strict completed nonstreaming contract for planned OpenRouter generation, then investigate legacy EOF behavior independently with a decisive public-API counterexample if requested.

## 2026-10-03 — Hosted disconnect delivery remains unverified

- Cloudflare incoming client-disconnect Request.signal requires enable_request_signal, with no default date; the current native Sites manifest contract supplies no compatibility-flag evidence. Local tests verify delivered abort handling only. Impact:unknown hosted cancellation behavior is a later acceptance dependency, not a proven defect or blocker for disabled handler/client preparation. Upstream deadline and retained uncertain admission bound app waiting/attempt accounting but do not establish stopped provider billing. Next:prove actual native disconnect delivery before promising remote cancellation; if absent, prepare supported platform configuration or an explicit cancellation protocol within the selected runtime. No flag, provider, live key or personal-data setting was changed.

## 2026-10-04 — Direct Windows bash CI invocation mismatch

The documented `bash scripts/ci_local.sh` command, invoked from this PowerShell session, exits before tests at `set -euo pipefail` with a carriage-return option-name error. The file is unchanged and the mandatory Git pre-push invocation already passed all765tests on the preceding source commit. Impact: this direct invocation cannot verify tests in the current shell; blocker status: no, because the exact underlying `npm run test -- --run` command is run directly and the unchanged pre-push gate still runs at preservation. Recommended next step: inspect/select the compatible Git bash invocation or address line-ending normalization in a separately scoped tooling change. No CI/test oracle is weakened in the recording-map slice.

## 2026-10-04 01:09 IST — Custom-host release checks and Vercel read-tool mismatch

- Original domain currently aliases READY production deployment dpl_3BVxH36JNMbjvFoNkDG41Gg4NC2x/mainbda16e5, which includes newer peer viewer source-key/Back behavior. The separate Sites slice lacks the full production exploration-history module; this is a compatibility review item, not a reproduced cloud defect. Impact: compare the selected public journey before cutover and preserve production/peer work; blocker:no for inactive preview preparation/publication, pending for final release acceptance. Next:finite original-frontend versus Sites journey check after hosted gates, without silently broadening to every owner-only feature.
- Vercel get_project advertises projectId but twice reports missing idOrName; successful distinct list_projects/get_deployment reads confirm connector authentication. No DNS-record read/edit tool is exposed and no Vercel CLI is available on the current PATH. Dashboard reaches account choice without a selection or new account. Actual configured DNS rollback backup remains unproved; resolver results and a READY deployment do not substitute for it. Impact:blocker for DNS cutover only; next:use the correct existing DNS-owner account to capture affected records at the final release packet. No credential file, DNS value, source or runtime setting changed.
- Preview cookie-free ordinary/forged-header session requests both refuse authentication,2/2at2026-10-03T19:37:34.447Z. Future custom-host identity boundary remains unknown because no custom hostname is registered; JWT audience/host-only cookies require fresh Google sign-in and the client's current preview-only origin does not cover the custom host. Impact:actual-host header refusal/two-account isolation/certificate checks remain release gates; no broad trust claim is made from preview evidence. Next:repeat on the actual configured hostname before personal uploads. Receipt docs/reviews/2026-10-04-custom-host-readiness.md.

## 2026-10-04 02:27 IST — Authored path and desktop lane projection

- An actual adapter-generated file contains one valid `conversation_threads` path with two canonical moment/evidence links, but both served desktop timelines display its moments as ungrouped because `withThreadLanes` derives membership only from node `thread_id`/`thread_ids`. Exact productionbda16/nativeff75 pure projections reproduce both missing memberships without mutating the artifact. Production reports zero authored threads/two unassigned; older cloud reports one thread by counting its unassigned lane. A count alone is not path-rendering evidence. Impact: data remains portable and exact Graph/Discussion/source export pass. **Correction 2026-10-04 03:04 IST:** production ADR-072 and current `MobileConversationDeck` establish ordered reading paths separately from desktop node membership. Actual hosted320px/391px named-path navigation follows both moments and exact S1/S2 source. Missing desktop lane projection is an optional unresolved semantic question, not a mandatory cutover blocker or reason to alias steps into memberships. Preserve peer production behavior; consider lane behavior only after a separate product decision. Receipt `docs/reviews/2026-10-04-hosted-file-portability.md`.

## 2026-10-09 20:04 IST — Original recording layout locally restored

20:10IST amendment: committed/pushed sourceef71229 and nativea617a07 are served as30/env27; mandatory853/853 checks and AGY/Anthropic PASS. Served client and inactive boundaries verified; all19settings/all6table rows preserved. Original-style canvas/bottom toolbar is delivered in cloud preview, while rendered desktop/mobile visual acceptance remains blocked by browser control. Domain/backend/full goal remains pending. No additional UI product authorization is missing.

Approved `/new` UI repair now uses a full-height canvas and pure bottom Mic/Stop toolbar, keeping the cloud RecordingSession and permission dialog. Variable status and recovery stay in the scrolling canvas; failed or inactive transcription retry is directly visible. Recording-route account control moves top-right.96focused/adjacent checks and scoped lint pass; final AGY/Anthropic exact diff PASS after supported status/retry findings and falsification of a baseline-behavior overclaim. Required full push hook and native publication/served check remain pending. Browser-controller failures still prevent rendered desktop/mobile acceptance; this is explicitly not complete visual parity proof or full cloud/backend/domain delivery.

# 2026-10-13 — Soniox admission/key/live-text blocker resolved; browser acceptance remains

Approved exact two later unknown leases recovered without deleting history or increasing limits; native32/env29 now serves enabled public Soniox with diagnostics off. A single real temporary-key mint and6.684-second synthetic clip through the existing adapter produced25incremental callbacks/26final tokens/all3keywords. Source501983b, AGY/Anthropic PASS,872full checks and exact database/settings/served-byte preservation establish this bounded provider journey. All5lifetime records remain,15attempts left; no new retry authority or spend expansion. Browser focus/attach still fails after two bounded attempts, so actual microphone/UI recording acceptance remains a verification blocker. Next: observe cloud `/new` Transcribe/Stop/cancel/download with a working browser controller. Domain, Google/private and generated-map journeys remain separate; no duplicate provider/recovery approval is needed.

## 2026-10-14 — OpenRouter pilot key validity needs a fresh check

The restricted-key receipt records October14,2026 expiry and a $1 total non-resetting allowance. Current validity, exact expiry time and remaining allowance have not been reverified. Impact: the next synthetic inference test may be refused even after the two held slots are recovered. Blocker status: possible live-test dependency; offline recovery/verifier preparation and independent review can continue. Recommended next step: check the existing key/cap/expiry through authorized read-only account access before a paid request; if expired, prepare a bounded credential decision. No replacement, expiry extension, purchase or request is authorized by this note.

11:53IST amendment: exact later recovery separately approved and deployed as34/nativea337b529/env29. Both held slots are released; all4lifetime records/8192caps/uncompleted state remain. No paid request. Browser control now connects to the IAB; vendor form recovered after one reload and owner selection is settled, with Google passkey verification pending. Conditional single-test approval exists, so do not request duplicate recovery/spend approval; key expiry/cap/allowance remains the live dependency. Technical receipt `docs/reviews/2026-10-14-openrouter-recovery-runtime.md` records the interrupted raw before-image comparison: current postconditions and counts/configuration are verified, full unrelated-field equality is unavailable. Reestablish current complete baseline before subsequent operations; do not infer stronger preservation evidence from counts.

12:43IST amendment: authenticated owner UI confirms both LCT keys expired; the used key expired08:11IST, immutable expiry, $1total/N/Areset/about$0.0032usage. Human explicitly approves one replacement $0.99total/no-reset/7days and same-Site secret transfer, plus previously approved conditional one-test/OFF restoration. No key has been created. Destination owner editor is not ready: browser-tool refresh lost retained tabs/handles after human sign-in, and fresh Site navigation is signed out. Impact/blocker: secure credential transfer and inference test cannot proceed through that session; no additional product approval is missing. Next: restore stable owner Settings/Replace-secret UI, then one approved creation/transfer; do not output keys, repeat recovery, purchase or automatically retry.

## 2026-10-14 — Guest browser acceptance and clipboard verification limit

Real guest browser now verifies dismissible notice/reload, public-library loading, private-file refusal, bottom recording controls/consent cancellation, and local synthetic Graph/source/Discussion/reopening. Empty public library is consistent with two removed test rows, not proof of public-map browsing. Microphone/transcription/Stop/download and Google two-account private storage remain unaccepted. Copy Moment reports success but the tool clipboard is empty, so copied deep-link reopening is unverified; this observation alone does not identify a product defect. Impact: retain this acceptance limit rather than treating a toast as proof. Blocker status: no for the delivered local viewer journey; yes for a claim of copied-link end-to-end acceptance. Recommended next step: observe a supported clipboard/deep-link round trip when the browser session is stable. Detailed fixed-fixture evidence: `docs/reviews/2026-10-14-guest-browser-check.md`.

- 2026-10-15: Locked npm install reports16 dependency audit findings (6 moderate,8 high,2 critical). Existing dependency versions preserved; no install scripts executed. Not a provider-selector regression; separate dependency triage is recommended. No claim of exploitability from the aggregate advisory count.

# Semantic authoring consolidation — 2026-10-14 (SOURCE MERGED; real-data acceptance blocked)

Outcome: imports and `.threads` experiments share the existing transcript-grounded
relationship extractor; compiler preserves validated relationships; automatic
citation fallback removed. Owner Codex; authoritative checkout is
`C:/Users/adity/.codex/worktrees/semantic-authoring-consolidation/live_conversational_threads`,
branch `codex/semantic-authoring-consolidation-20261012`, base bda16e5.

Acceptance: exact endpoint passages in provider request; omitted/unshown evidence
rejected; supported directed edges survive extraction, compilation, export/reload
and viewing; extraction failure retains previous graph; focused/adjacent checks
and different-family read-only review pass. Existing transcript/node identities
and memberships remain stable. Optional retrieval and hierarchy redesign deferred.
Checkpoint: implementation in the isolated checkout; 49 focused backend tests,
30 adjacent live STT tests, seven compiler tests and 35 viewer contract tests
pass. Exact shared extraction/compile/export/reload uses synthetic speech and a
provider transport stub. Real graph planning covers 100 nodes in 23 windows;
this is not a semantic-recall or whole-transcript inference claim.
Independent Google Gemini review of staged tree a934fe9
approved with no findings and zero tools. Receipt:
`docs/reviews/semantic-authoring-consolidation-2026-10-12.json`.
Reviewed source committed locally as 8ef8161; nothing pushed, merged
or deployed. Browser acceptance subsequently passed below; public artifact
regeneration remains explicitly deferred.
Additional checkpoint: five actual CLI/localhost HTTP cases pass with no helper
replacement; receipt docs/reviews/semantic-cli-transport-verification-2026-10-12.json.
Resume checkpoint: user explicitly approved the manual walkthrough. No browser
connector surfaces were available; interactive Playwright observation on the
isolated frontend established the actual card→Source/details→evidence Source
path. Both directed relationships, exact u1/u3 citations and original speech
are inspectable at 1440/390px, including saved conversation-route reload.
Corrected browser acceptance passed 2/2 with no mocks, no captured page/console
errors or warnings, no network5xx and no document overflow. This proves this
synthetic extraction/export/view journey, not model semantic recall or full UX.
Final review: authenticated AGY/Google Gemini3.1ProHigh approved the substantive
browser-test diff (staged tree e2fbc3f; blob645167e) with no findings and zero tools.
Receipt docs/reviews/semantic-viewer-review-2026-10-12.json. Reused unchanged
source validation/review plus passing new browser cases; finite local acceptance
is complete. Owner/checkout unchanged. Next evidence checkpoint, if publication
is separately approved: exact pushed/merged/served source identity.
Publication/CI, merge/restart and public artifact regeneration are not
performed or inferred from prior frontend authority; public regeneration is
explicitly deferred from this slice.

Historical third goal-turn audit, before manual approval: worktree cbfd87c is clean; reviewed runtime
source is unchanged from 8ef8161, and the independent reviewer and CLI probe are
terminal successes. All authorized independent verification is finished. The
remaining required desktop/phone Source/details interaction is unproven; the
three-attempt stop requires human guidance before switching to the proposed
manual browser walkthrough. No such answer has arrived. Mark the goal blocked,
preserve the full objective, and resume this exact checkout after that guidance.

Release envelope,2026-10-14: user said to do the four remaining steps. This
specifically authorizes task-branch publication/PR/CI/merge, backend deployment,
regeneration of the already-public overlapping.threads using the existing local
provider, relationship quality checks and public desktop/phone verification.
No new spend, external transcript recipient or unrelated redesign is authorized.
Owner/integration checkout remains Codex in the isolated task worktree above.
Finite acceptance: exact-head independent review and CI; existing transcript,
node IDs and memberships preserved; real model yields grounded relationships or
an honest refusal; generated file validated and inspected before publication;
merged source matches running backend and served public artifact; actual Source
details/citations/reload work at1440/390. Preserve old artifact for rollback.
Next evidence checkpoint: local provider/backend readiness and one real window.
Remaining dependencies: reachable existing provider, review/CI and deploy waits.
No further human decision is presently required; report a concrete blocker if
credentials, provider access, privacy or new cost exceed this envelope.

Release checkpoint,2026-10-14 10:07 IST: PR215 head bcb19f0 is pushed; local
pre-push524/524 and remote backend/browser/preview gates passed. Exact-head
AGY/Anthropic review requested changes; supported context-budget/compiler/mode
repairs are implemented and await final validation/re-review. First real M5
scan refused missing citations and preserved the public file; diagnostic output
confirmed the canonical example lacked its required citation field. Example
corrected; next evidence is a real corrected window, then complete candidate
quality checks. Owner/checkout unchanged; public artifact still original.
Backend deployment additionally needs the existing Windows database service
started by an Administrator; user received the exact one-command action.
Unrelated dirty deploy files remain preserved. No new product decision needed.

Release checkpoint,2026-10-14: PR215 final head
`d229f788a059444f62599fafa6edae6835adff47` passed final CI and independent
AGY/Anthropic Claude Opus5.5Medium review (APPROVED, no findings, zero tools).
Squash merge/main is `2acf515be7d667d08eddb27ea6bb30c2ed4a91cc`.
Vercel production deployment `dpl_BMMNQ1SwRbHLGsb65aDqosaRhy3P` is READY at
that SHA and lists threads.adityaarpitha.com as its alias. This is deployment
metadata, not a completed public browser walkthrough. Primary backend checkout
was fast-forwarded to the same SHA after byte-verified preservation of its four
unrelated dirty files; none were staged or published. Backend is not running:
postgresql-x64-15 remains stopped and Windows denied service-start permission.
User received the Administrator PowerShell command, with a plain explanation.

Real-data quality blocks regeneration/publication. The corrected first window
produced six structurally valid cited edges, but manual inspection found topic
transitions mislabeled as logical support. Full regeneration was cancelled
after16/23 windows; no candidate was written. The original2,681,468-byte public
artifact is unchanged (SHA2567088642ac9d6fd7a5bae6bfa5e7c1c5ac4c994e579610d613b7001b69e763fed).
Do not present valid citation IDs or nonempty edge counts as semantic accuracy.

Bounded quality-repair attempts: (1) actual Qwen window failed manual meaning
inspection; (2) stronger prompt still made Qwen invent a references_back link
between two synthetic topic-change passages (6.87s); (3) existing private Muse
returned invalid_edge_payload for that negative case (9.69s), not a valid empty
result. Positive-case inference was not reached. Stop further model/prompt
trials under AGENTS.md's three-attempt rule; preserve private evidence locally.
The failed prompt-only experiment was saved privately and restored to reviewed
main, so no unreviewed runtime change is pending. No new provider, model download,
paid usage, or external transcript disclosure was used.

Public walkthrough also stopped after two inconclusive browser timeouts; no
public UI verdict or screenshots. Cua inventory exposes no browsers/apps.
These observations do not prove a site defect. Existing synthetic1440/390px
acceptance remains valid only for its tested local journey.

Owner remains Codex. Integration/evidence checkout is the same isolated path;
follow-up branch `codex/semantic-grounding-check-20261014` starts at merged main.
Finite remaining checks: database Running and exact backend runtime SHA; inspect
actual selected passages/model claims before any new full generation; preserve
IDs/transcript/memberships and inspect candidate meaning; then public desktop/
phone Source/details/citations/reload from a reachable browser. Next evidence
checkpoint: user service-start result plus guidance for a bounded read-only
passage-selection trace, rather than another generation retry. Effort for the
semantic repair and public verification is unknown; prior scan timing is not a
credible delivery ETA. Review/CI/merge waits for the source slice are finished.
Receipt: docs/reviews/semantic-release-checkpoint-2026-10-14.json.

Resumed read-only checkpoint,2026-10-14: user explicitly approved the recommended
investigation, then said go on. Replayed source attachment/window formatting
without model calls, DB access or product edits. [instrument] All100 nodes are
included in23 windows, but only656/1,263 unique transcript turns are visible;
607 turns are omitted,93/100 nodes clipped. Every selected set is the first12
referenced turns. First broad topic has12/159 turns, second12/132. Citation IDs
on all six saved edges really exist and were visible: the missing guarantee is
semantic sufficiency, not fabricated IDs. Prior two-turn synthetic model failure
falsifies the claim that clipping is the sole cause or that more speech alone
will ensure good relationships. Removing the cap in a disposable process makes
the existing planner refuse its first ancestor closure; largest ancestor input
102,015chars exceeds21,000. Largest complete L1 input7,019chars. No unbounded
prompt, inference retry or new public artifact was produced.

Read-only HTTP: public root and /view route return200; DNS/TCP/TLS pass. One
bounded artifact GET completed in2.366s,200,2,621,266bytes, SHA256
386ef09b3b517e061de1c6499080ec81216cc2f5c5e320ebc6225d40558b7d19,
exactly equal to the committed Git blob. Local file differs only by60,202CRLF
pairs. Deployment-specific host redirects to Vercel SSO; do not bypass it or
infer that the custom public domain is protected. Cua getBrowser reports no
browser; createBrowserTab(iab) reports unavailable. Public UI remains unverified;
needs a connected browser surface, independently of database readiness.

Next proposed bounded repair, awaiting architecture choice: replace prefix-only
source attachment with complete passages apportioned across existing bounded
requests, preserving one extractor, strict exact citations and failure retention.
Primary files: services/edge_evidence.py and services/edge_enrichment_windows.py
under lct_python_backend; add focused public-entry-point source-coverage tests.
Acceptance must include a decisive passage beyond turn12, every referenced turn
visible somewhere, unchanged exact source strings, per-request budget, overlapping
memberships, valid-empty versus failed-window retention, and actual positive/
negative meaning checks before publication. Full source coverage will not itself
be advertised as semantic accuracy. No new pipeline layer/provider or UI redesign.
User was asked for this source-selection choice and a connected browser tab;
the existing Administrator database action remains pending.

Approved implementation checkpoint,2026-10-14: user chose complete passage
coverage. Codex owns this finite slice in the same isolated checkout/branch:
edge_evidence.py + edge_enrichment_windows.py, focused behavioral tests and
intent. Acceptance: all referenced node/turn associations visible, whole exact
turns, bounded requests, adjacent moments and overlapping memberships, late
citations, failure retention; offline actual-data coverage; independent review.
Meaning quality remains a separate release gate; public artifact is held.
Next evidence checkpoint: coverage/budget report and validated review packet.
Connected browser observed a blank public root twice, then the tab closed;
diagnostic cause unknown, public manual acceptance not achieved. This is now
a concrete release blocker, tracked in the same slice without a UI redesign.

Security containment hold,2026-10-14 [instrument]: the publicly served production
JS contains a nonempty VITE_AUTH_TOKEN that matches the primary backend's
configured AUTH_TOKEN (compared in memory, never printed; no authenticated probe).
The backend is currently stopped. Impact: cached bundles disclose a backend
credential; removing the frontend value alone does not invalidate old copies.
Blocker: hold backend restart, live generation and release pending credential
containment authority. Recommended next step: rotate backend token, remove the
public build variable and redeploy; private API clients then need reauthentication.
Requested the one-time credential/publication decision required by policy S1/H1.
No credential changed. Redacted evidence remains under ignored
tmp/public-viewer-acceptance-20261014. A downloaded JS copy may remain there;
its exact-path deletion was denied, and no alternative deletion was attempted.

Local implementation/review checkpoint,2026-10-14: source d871841 exposes
1263/1263 turns and7099/7099 endpoint associations in61bounded requests (max
20996source-input chars/30nodes); source text/artifact unchanged.58focused and
adjacent checks pass,2existing POSIX cases skip on Windows. Pure planning is
offloaded so preparation does not freeze cancellation/status. Anthropic AGY
attempt was quota-refused before inference; permitted Google Gemini3.8FlashHigh
via authenticated AGY approved the exact40,254-byte bounded code/test/intent
packet with no findings or tool use. No independent-review overclaim remains.
Receipt: docs/reviews/complete-passage-coverage-2026-10-14.json. Source is locally
committed, not pushed/merged/served. Security hold deliberately prevents pushes
that could trigger another credential-bearing preview. No publication, backend
restart or model generation followed the exposure finding. Next checkpoint is
the pending one-time credential-containment ruling, then guarded integration/CI,
private meaning acceptance and public interactive verification. No new delivery
date can be supported while those dependencies remain unresolved.

Active release goal,2026-10-14: user explicitly authorized token rotation,
frontend credential removal and redeploy, and delegated implementation/review/
integration/verification. Integration owner Codex; authoritative checkout is
semantic-authoring-consolidation on codex/semantic-grounding-check-20261014.
Backend token rotated without displaying its value; other configuration bytes
unchanged. Frontend token cleared and clean rebuild dpl_73zdC7VYKbj3iPY1277ALad5r2uN
is READY at existing released SHA2acf515; served asset containment check next.
Finite acceptance: semantic meaning plus complete source/citation preservation;
review/CI/merge/served identity; desktop/narrow Source, timestamp, rename, all
threads, navigation visibility and details dismissal. Existing architecture and
private provider/resource boundaries persist. Database Administrator start is
still pending; viewer and model-quality work can continue independently.
Next checkpoint: served containment receipt and public initial-render evidence.

### 2026-10-12 — Local library server dependency (adjacent; non-blocking)

During the approved walkthrough, Back to library reached /browse and its local
saved-file entry opened /view/synthetic-consolidation-overlap-v1 successfully.
The same screen separately requested /conversations/ and
/api/indrasnet/audio-sources from a Vite-only server with no private backend,
returning500 and rendering explicit unavailable/retry states. Impact: server
recordings/history are unavailable in this isolated setup; browser-local files
still work. No change to library/backend configuration is part of consolidation.
Recommended next step for a full library audit: use the existing authorized
backend configuration and verify history/recording success plus refusal/retry.

### 2026-10-14 — Current release acceptance checkpoint

Owner/integration: Codex; authoritative isolated semantic-authoring-consolidation
checkout, branch codex/semantic-grounding-check-20261014. Source41c648a includes
complete coverage, browser credential refusal and viewer history/Escape repairs.
529frontend tests,13focused units,4production-preview browser checks pass; prior
Python58pass/2POSIX skips reused. Not merged or served. Production remains
contained2acf515 (new clean asset index-4gUOrqrw.js), artifact unchanged.

Remaining dependencies: existing PostgreSQL Administrator start; independent
review sign-in (AGY refused before inference; Claude/Grok also signed out); actual
YouTube playback; semantic meaning repair (real-window prompt-only and no-heading
diagnostics failed, method stopped). Private positive/negative controls4pass do
not satisfy actual-data acceptance. Full regeneration/public artifact replacement
remain held. Larger hierarchy/labels and broad UX audit remain deferred.

Finite next checkpoint: preserve/push source and draft PR, inspect CI/preview;
obtain independent final-diff approval before merge, then check served identity
and desktop/narrow navigation. Source coverage is approved structurally, meaning
is not accepted. See docs/reviews/viewer-release-progress-2026-10-14.json.
Forecast: implementation slice locally complete; review wait depends on existing
account authentication, backend wait on Windows privilege; semantic effort and
actual playback effort unknown. Prior ETA is preserved, no calendar promise.

Structural-context slice,2026-10-14: Root Codex owns implementation in the same
authoritative isolated checkout. The extractor now receives visible structural
parent IDs and explicitly distinguishes inherited grouping from spoken argument.
Provider-boundary red/green passes;64focused/adjacent Python checks pass with2
existing POSIX skips. Real offline coverage is1263/1263turns and7099/7099node-turn
associations across62bounded requests (max20982chars/30nodes). Three private
synthetic meaning controls pass, including a grouping-only negative and a spoken
cross-level positive. Actual-source meaning preflight is still pending; no public
artifact replacement or release-acceptance claim. Next checkpoint: adjudicate
that actual-source output, then review the coherent exact diff before integration.
Actual-source follow-up,2026-10-14: the private model completed page24in266.09s,
valid JSON with one plausible causal edge and none of the three earlier ancestor
echoes. Cited passages do not support every detail of its explanation, so this is
partial meaning progress, not a precision pass. Full regeneration stays held.
Next checkpoint: resolve citation sufficiency under the existing evidence
contract and obtain authenticated independent source review. No new human
product decision is requested for the routine input-context repair.

Evidence-first diagnostic,2026-10-14:2/2synthetic controls pass; actual page24
still includes uncited explanation details after195.72s. This method is stopped,
canonical prompt unchanged, public replacement held. PR216head cbb4ed6 is pushed
with required529/529local frontend checks and green unit/Postgres/browser CI.
Remaining semantic effort unknown; separate authentication and Windows privilege
waits unchanged. Next semantic checkpoint requires a materially different safe
method or a concrete model/contract decision, not another prompt wording retry.

### 2026-10-14 — On-device search preparation hides the loading boundary

Public model preparation remained pending for192s; cancellation and literal
search recovery worked. Source shows no model progress callback and the same
label even before Worker construction, so download vs initialization is unknown.
A cancelled worker's unguarded late error can also abort the next attempt.
Root Codex owns the bounded status/retry repair in the current isolated checkout.
Finite next checkpoint: behavioural stale-error/message-error/progress checks,
build, then actual model loading in browser. Synthetic worker success alone does
not establish on-device model readiness. Exact-diff independent review remains.
Local follow-up: three red UI regressions become green;18focused checks, lint,
design detector and production build pass. Actual browser advances1.6MB/56s to
7.6MB/295s with readable desktop/phone status. Continue that same download;
readiness/search-result acceptance remains pending. Source not yet served.

Follow-up checkpoint2026-10-14: source61912d2is pushed; required534/534frontend
checks and exact-head unit/Postgres/browser CI plus preview pass. Actual model
download advances then reports network error. Text recovery returns3matches;
one offered retry advances3.1MB/197s and remains pending. Actual on-device search
is not accepted. Owner/integration and authoritative checkout unchanged. Review
authentication, actual model/result/source journey and merge/served identity
remain separate dependencies. No calendar ETA supported for network/auth waits.

Semantic smaller-window follow-up2026-10-14:202bounded diagnostic requests retain
1263/1263turns and7099/7099associations. One actual page returns an enables edge
whose two citations do not establish the relation or the full explanation;
equipment detail is also attributed to the wrong endpoint. Diagnostic stopped,
product budgets/prompt/artifact unchanged. Do not try further wording/window-size
variants. Meaning acceptance needs a causally different model/contract decision;
current full regeneration/public replacement remains held. Private evidence is
tmp/smaller-windows-20261014/real/, no external review disclosure of that data.

### Deferred — reasoning configuration is absent from completion-cache identity

Found2026-10-14 by direct source inspection. The synchronous client passes only
messages/sampling/prompt/model names to llm_cache.cache_key; provider
reasoning_effort is applied later to transport. A reasoning-only configuration
change can therefore replay a previous completion when caching is enabled.
Impact: misleading comparisons or stale output after changing that setting.
Non-blocking for this slice: all private probes explicitly disable the cache.
Recommended next step: a separate cache-contract test and bounded repair covering
answer-affecting provider settings. No cache deletion or broader repair here.

### Navigation history test assumes browser frames finish within a fixed sleep

Found2026-10-14 in required pre-push gate:1/529frontend tests failed; the same
5history tests pass in isolation. Impact: branch publication blocked by an
unsettled Forward assertion. Investigating with delayed RAF callbacks and public
UI outcomes; no runtime conclusion or gate waiver. Owner Root Codex, same task
worktree. Next step: decisive timing reproduction and bounded outcome-based wait.
Follow-up:100ms RAF delay decisively reproduces the original assertion. Final
test reuses the controlled-frame fixture and settles frames under act before
checking the same navigation outcomes; runtime unchanged. Eight focused checks
and ESLint pass without new warnings. Required full pre-push suite remains next.

### 2026-10-15 — Current bounded integration checkpoint

Owner/integration Root Codex; authoritative isolated checkout and task branch
unchanged. PR216head613de10 has green unit, real-Postgres, browser-smoke and
preview CI. Authenticated Google Gemini independently approved its21technical
files with no findings and zero tool attempts; exact receipt is
docs/reviews/viewer-release-independent-2026-10-14.json. Not merged or served.
Required merge helper lacks the policy-approved Gemini receipt route; a narrow
adapter plus exact-head merge pin and refusal tests are being implemented.
Finite next checkpoint: helper validation, updated exact-diff review, CI and
served identity. The previous approval does not cover this new helper source.

Actual search acceptance: second browser model download ended in network error;
no further retry. Text fallback returned3matches and opened Source at986s.
Separate model transfer received2359296/22972370bytes before95.797s budget ended;
host HEAD success and partial transfer do not prove browser readiness or identify
its error cause. Actual on-device meaning search and embedded playback remain
unverified. Source/citation meaning still fails on the current private model;
full regeneration/public artifact replacement remain held. PostgreSQL requires
the pending Administrator service start. No supported ETA for those external or
unresolved dependencies; the next evidence checkpoint is the reviewed integration.
Local follow-up: the existing Source iframe subsequently loaded. Native Play,
active playback, transcript seek to986.847141s, and native Pause all succeeded
on built61912d2without player changes. Actual embedded playback is proven locally;
verify the new production deployment after integration. Helper7/7isolated CLI
checks pass; updated exact-diff independent review remains next.

Release checkpoint2026-10-15: Root Codex integrated reviewed208a8f8 through the
required exact-head/CI merge helper. Google Gemini approved the final25technical
files with no findings/tool attempts;7CLI checks,534frontend checks and all actual
required CI gates pass. PR216merged as0e1fb3b; production
dpl_EoukQkxiXzrcs4FTz8VUjZDQ5jCE is READY at the existing public domain.
Served index-07NxGK4m.js has zero nonempty credentials; held data file unchanged.
Actual public text search/Source986s/Back-to-Graph pass. Public embedded video
initial load and one retry still timeout, so playback is not accepted despite
the local success. Two prior on-device model downloads failed; no third attempt.
Backend runtime remains2acf515/stopped pending the Administrator database start;
unrelated primary edits preserved. Semantic meaning/model comparison ruling is
still pending and regeneration remains held. Overall goal is not complete.
Finite next evidence checkpoint: resolve the pending service/model dependencies,
run the approved private diagnostic and verify backend identity; model/network
effort remains unknown. No fresh calendar ETA or claim of full UX acceptance.

Bounded diagnostic checkpoint2026-10-15: Root Codex, same authoritative isolated
checkout. Public/local headers do not supply a blocking security policy; both
contextual YouTube entry HTML requests returned200. An isolated fixture reached
SDK readiness at0.412s but no player readiness by120.014s, then stopped and was
closed. Raising the20s app timeout is not supported; no player source change or
further production retry. Media cause and actual public playback remain open.

The existing on-device model's four required files, public license and published
weight hash are known. Serving those same assets with explicit local runtime
paths is a candidate bounded delivery repair, not an established root cause.
The already-built asyncify WASM is26.86MB; the pinned model adds22.97MB plus small
config/tokenizer files. Preserve the library's older-Safari runtime fallback.
One short-range public-asset probe timed out after25.469s; no verified full model
or product assets resulted. Acquisition method stopped, no automatic retries.
Finite next search check requires complete verified assets before real browser
inference/result/Source acceptance; existing synthetic checks are not that proof.
Administrator database start and the separate installed-model diagnostic ruling
remain pending. No new human authorization or ETA is invented by this checkpoint.

### 2026-10-15 — Selected thread card moves offscreen after navigation

Outcome: the chosen thread moment stays readable after camera animations settle.
Owner/integration: Root Codex. Authoritative checkout:
`C:/Users/adity/.codex/worktrees/semantic-authoring-consolidation/live_conversational_threads`,
branch `codex/viewer-selected-card-framing`, based on served main0e1fb3b.
Actual public pointer-only walkthrough twice shows reading1of7 and the correct
detail title while demo-m10 ends at x-2123.73/y-920.99 outside the map. Evidence:
`tmp/thread-camera-20261015/public-before.{json,jpg}`. Hypothesis: delayed compact
overview framing overwrites the earlier selected-card centering. Confidence0.9;
the exact stale aggregate-coordinate cause remains unconfirmed and is not part
of this repair. Predict a public-component regression fails after timers settle,
then passes when visible selection owns the camera; unselected initial framing
and restored history must continue to work. Fallback: hold the slice and trace
other framing effects if the minimal ownership guard does not fix the browser.
Finite checks: selected-card final visibility, initial unselected framing,
existing history regression, actual pointer/keyboard stepping with details and
Source at desktop/narrow sizes. Next checkpoint: red/green behavior test, then
bounded independent review, required CI, integration and served walkthrough.
Review/CI waits are separate; model/media/search/backend holds remain unchanged.

## 2026-10-17 17:00 IST — Asus build diagnostic fixture and browser control blockers

The local-wheel build still chooses a remote OpenCV artifact. Its two follow-up diagnostics failed before compatibility (network-disabled apt and absent python command in a Chrome-only cached fixture). Both public wheel files mount with correct sizes, but this does not prove pip compatibility or local selection. Impact: image/private API/S3 acceptance and Meet pilot blocked. Status: current recovery blocker, stopped at the two-inconclusive-cycle rule; preserve all prior receipts. Next: explicit continuation for one preflight-validated, offline diagnostic; do not dispatch another full build on an assumed fixture.

Separate control dependency: Chrome tool explicitly requires extension update. Existing Meet host is ready, but the one-hour LCT owner session expired and has not renewed. Human update/reconnect and chosen-owner sign-in are pending; no control bypass. Optional UI/provider/hosting work remains deferred.

## 2026-10-18 12:51 IST — Preview/cloud sign-in evidence confusion

Human reported a sign-in panel after successful login. Actual cloud session is authenticated and its modal closed; localhost43185 independently has failed API/sign-in checks and no Google option. Those origins/browser sessions are separate. SitesMeetings.jsx also renders Open account for non-auth connection errors, which can misdirect a signed-in visitor. Impact: misleading preview/demo recovery UX; not a cloud owner-session or recovered-runtime blocker. Next: use selected live origin for this pilot; review conditional auth recovery links/preview availability separately before product edits. Operator origin/owner guard now prevents the wrong-target evidence class; actual negative/positive checks and independent review pass. No product UI change in this checkpoint.

- 2026-10-18: Fixed misleading account fallback class in the approved current slice: transport/schema/server errors remain unknown rather than guest, and meeting non-auth failures no longer link account recovery. Local preview does not implement hosted session APIs; it now reports unavailability honestly. Remaining separate dependency: real Meet connection/audio pilot, not an authentication failure.

- 2026-10-19: Authoritative verification-child names made threads an empty non-terminal, suppressing the root wildcard; prior TXT-only/rollback traffic-neutral assumption was incorrect under RFC4592. Explicit CNAME now restores a destination, with all prior records preserved. Generator correction: domain runbook requires actual A/CNAME/HTTPS pre/post checks and factual rollback state; no inferred wildcard recovery. HTTPS issuance currently pending, so not yet full cutover acceptance.

- 2026-10-19 10:31 IST amendment: custom-domain provisioning completed with domain/provider/SSL active, valid HTTPS and real Google login/reload/private access/refusal. Earlier certificate-pending note is historical. Existing OAuth origin already allowed the custom hostname; no Console change. DNS wildcard-assumption generator correction remains recorded in the domain procedure. No current cutover blocker; separate Meet pilot remains pending.

## 2026-10-19 — Guest meeting release review dependency

Guest/source tests and build pass, but Gemini/Grok review transports returned no verdict and the authenticated Anthropic route reports quota exhausted. Impact: blocks publication/guest Meet runtime acceptance, not a known product-code defect. Three review methods are stopped under AGENTS; source and exact packets are preserved. Next: human review of the concrete slice or restoration of an existing authorized independent reviewer. No model upgrade, new key, relaxed gate or PASS claim. Actual Meet capture remains unverified.

## 2026-10-19 — Guest meeting mobile acceptance gaps

Read-only rendered QA of source172c2f1/build index-CJFwh0gt at320x600,390x843 and843x360 CSS pixels found: (1) populated graph thread header z-50 covers Meeting tools z-40 close hit area; top AI-map toggle still works, (2) More/Profile bottom12.89px are clipped in360px-high landscape, without a scrollable menu. Impact: mobile/overlay usability; blocker:yes for mobile signoff, alongside the existing release-review hold. Source/data/runtime unchanged. Next: consistent graph/tools overlay stacking and viewport-bounded scrollable More menu, then repeat close hit-test/menu reachability and real-device checks. Detailed synthetic layout receipt: docs/reviews/2026-10-19-guest-meeting-flow.md. No real Meet/audio/provider acceptance inferred.


- 2026-10-19 mobile repair amendment: the two reported overlay/menu defects are fixed in source, with actual populated-map close hits/clicks at320/390px and short-landscape scroll-to-complete-Profile/activation verified against rebuilt index-B8UF_jts. Focused59/59, full1096/1096 and client/Worker build pass. Status: resolved locally, not yet deployed; physical-device and real Meet acceptance remain pending. Required exact-source independent/human review remains the publication blocker. See the guest review receipt for numeric pre/post geometry.

## 2026-10-19 21:42 IST — Intermittent Asus SSH blocks the bounded live Meet pilot

Impact/blocker:yes for recorder activation and actual Meet acceptance. Approved file-based read-only preflight passes (exact image/non-root/dedicated Bot0/AudioChunk0/schema), then public staging stalls45seconds and two subsequent connection/read-only operations time out before authentication. Tailscale ping and an earlier TCPgreeting succeed, which do not establish usable SSH. Generator is not yet diagnosed; no claim that Windows argument length explains TCPconnect failures. No activation, bot, real audio or provider request. Preserve partial staged public files, old Compose/env/data/services and prepared image. Next: human verifies Asus awake/existing SSH responsive and approves bounded continuation required by AGENTS; reconcile hashes before any runtime step. No reset/reinstall/wider permission recommended. Guest/mobile release review PASS and Site48/env38 deployed independently; actual physical-device/Meet/audio remain unverified.

- 21:42 amendment to prior guest-review/mobile entries: exact source3cc1711 now has Gemini3.8FlashLow PASS and is served as existingSite48. Their review/publication blockers are resolved. Remaining live blocker is authenticated Asus SSH plus empty-room/audio handoff; physical-device acceptance remains a separate gap.


- 2026-10-19 22:45 IST amendment to the SSH blocker: direct saved RustDesk + exact new-shell get-service sshd proves the Asus awake and service Running. Do not ask the operator to reconfirm wakefulness. Mac SSH client still times out; complex native remote typing/paste corrupts text and is stopped without executing malformed commands. Current blocker is reliable command/file/secret transfer plus approved Meet host control, not a confirmed stopped service or known key rejection. Existing data/runtime/keys retained; no bot. Recovery README now states access-method/alternative/exact-input checks. Software enforcement of attention preflight remains unimplemented process debt; avoid replacing it with repeated notes or broad protocol edits during this Meet slice.

## 2026-10-19 — Real Meet captions/live-chunk acceptance gap (blocking)
Actual admitted synthetic bot records/finalizes playable MP3 and guest/local isolation passes, but caption utterance and PCM chunk counts are both0. Effective organization chunk feature gate is false; captions reach the bot final-page DOM but not persistence. See docs/plans/2026-10-19-meet-capture-followup.md. No speculative fix or second bot applied. Need guarded effective-feature dry-run and bounded caption/frame/participant diagnostics. Independent code review/tests do not substitute for this actual acceptance.

## 2026-10-19 — Browse opens guest account panel (non-blocking)
Navigating from the meeting to On this device shows the optional account panel open without a sign-in action. Local recording opening remains usable after closing it. Defer the guest archive/account presentation cleanup until the active Meet capture journey is complete.

## 2026-10-20 — Follow-up Meet blocked before capture (blocking)
The first additional bot is admitted but retries join after two ElementNotInteractableException warnings at a Close control; it never reaches joined_recording. Leave ends it as fatal_error before capture; all records/logs retained. Existing UI close selectors accept presence and can choose a hidden first duplicate; six public-method synthetic scenarios reproduce failures on the pinned source and pass on the derived readiness repair. This establishes the selector defect class, not exact live DOM identity. Celery CLI WARNING overrides diagnostic INFO env; proposed overlay corrects the actual command. No caption-mapping fix inferred. Original cloud create is separately unconfirmed despite functioning GET/invalid-payload POST transport; one guarded recorder-side continuation using the same request ID created the diagnostic bot. Gated category-only join diagnostics prepared for the remaining approved pilot. No quota or receipt reset, new route/provider/key/permission.

## 2026-10-20 00:49 IST — Final follow-up stops at Video settings (blocking)

Actual final admitted bot reaches captions-on and opens Settings, then video_button lookup times out before recording enable; retries replace the failed page and no final artifact survives this run. No captions/PCM/threads/newMP3 acceptance. Both additional bots consumed; all3records ended/retained, all3workers stopped/retained, hostleft/sharingoff, joinsclosed/Site49env48/diagnosticsfalse. Cloud POST separately times out20s despite successful GET and Asus-origin original-dedup POST0.43s. No confirmed network root cause or speculative selector/participant mapper patch. Next: real-dependency diagnostic tests (blocked by two stopped transport methods), private first-failure screen in a newly authorized bounded bot, supported repair/review, and complete acceptance. Prepared code is not activated or fully runtime-tested; independent review correctly leaves validation blocked.

- 2026-10-20 00:58 IST: the one newly approved preflight also returns no accepted output after100.01s; exit124. Both conditional bots remain unused. Separate RustDesk visual confirms awake desktop/engine, but two input attempts do not reach Event Viewer. Both methods stopped; no root-cause/service-down claim, bot, secret/permission/network change or reset. Next evidence is SSH operational/client-phase diagnostics before another runtime test.

- 2026-10-20 01:13 IST: SSH authentication/statelessCMD/no-inputPS/SFTP success is instrumented, and guarded actual9tests pass after fixing a wrapper ERROR:/AssertionError: false positive. One encoded forensic command still times out, so permanent SSH repair is not established. Current blocker advances to final independent review/worker readiness/actual firstfailedDOM; both conditional bots unused, cloud-create/livecapture still unaccepted.

- 2026-10-20 01:32 IST: duration-cap combined check rehit documentedNode26/jsdom setup trap (167/1106setup failures,15suites); established no-experimental-webstorage runner passes1106/1106 unchanged assertions. Private task runner now sets the known flag; repository-wide supported-runtime/tooling cleanup remains deferred. Deployment-latency/admission-vs-duration defect fixed locally with7public-API regressions; not yet served.


### 2026-10-20 — Short Meet diagnostic loses runtime during preflight

Blocking current diagnostic acceptance. External guard actually stops the exactworker; however its timer starts before SSH identity checks/UI dispatch, so the fourth bot gets54.778seconds before deadline and no failure artifact. Chromeprofile error occurs after stop, not evidence of profile conflict. Prepare two-phase Begin/85second clock with isolated handshake/refusal tests and independent review; retain prior guard/data. Parent also falsely reports failure from nullable cached ExitCode despite actual stop receipt/state; use receipt+actualstate. Cloud guest-create succeeded for the fourth bot; prior timeout rootcause remains unknown. Additional short-bot authority is required before another diagnostic; final five-minute slot remains conditional.


### 2026-10-20 — Public Funnel DNS missing despite valid private relay

Blocking current cloud Meet dispatch. Worker givesupstream530 (originDNS failure), while MacMagicDNS/privateGET reaches401. BothCloudflare andGooglepublicresolvers returnNXDOMAIN for existingFunnelhostname. ActualAsusonline/AllowFunneltrue/exactroute/config equalretainedbaseline; no newbot. Sameroutereannouncement completes once withentireconfigurationunchanged. Next: allowdocumentedDNSpropagationthenverifypublicDNS andactualcloudGET beforeanybot. Do not treatprivatecurl success/configcanJoin aspubliccloudreadiness. ExistingunconfirmedD1recordmustremainretained; noSQLreset orblindPOST.

## 2026-10-20 — Meet live ingestion drops synthetic presentation captions/audio (blocking)

Finalcloudguestbot joins/records/normalleave/finalMP3/localreload/privateguestisolation pass, butlivecaptionsandPCMparts0. Finalwindowmaskedcounts130CaptionUpdateevents/1missingID/0of130IDsknownagainst2rosterparticipants,8missingparticipantwarnings/10tracebacks. Effectivecapturegateistrue. Investigatepresentationidentitymappingandtracebackframes usingprivateartifacts; do notattribute tocredit/provider/Googlecaptionquality. No additionalbot orpaidmap sent; all6botsstopped/dataretained. Nextaction safeexactsource/datarelationshiprepro then reviewedrepair; realacceptance needs a new boundedpilot ruling after preparation.

2026-10-20 update — presentationmappingcauseconfirmedbyprivateDOM/hash+maskedcaption/PCMrelationships, twohash-pinnedsourcefixesvalidated(12routing+8actualconsumerchecks), independentlyunreviewed/runtimeunapplied. AddedRMSfloatconversionpreventsint16overflowwithoutchangingthresholds. Sixrecordsretain; noextraBot. EarliercloudPOST/DNSblockerrecoveredforordinaryfinalUIcreateandGET.

## 2026-10-20 — Celery shutdown logging recursion (nonblocking this slice)

FinalexactworkerstopSIGTERMsrun_bot_task.shutting_down_handler→kill_child_processes→Celerysignal/loggingrecursion. All10tracebacksoccurafterthebot'snormalPostProcessingComplete; finalMP3/dataarevalidandretained. Itdoesnotexplainlivecaption/audioidentitydrop. Keepstopped; investigatehandlerreentrancy/loggingseparately, noextraactivationforthisissue.

## 2026-10-20 — Repaired Meet pilot: partial real ingestion, live acceptance interrupted (blocking)

Seventhguestbot nowpersists2captionrows+2validliveWAVparts/6.23seconds, mapfromrealcapturedwords and42.42secondfinalMP3/localreload/privacyverified. Host/player tabsdisappear duringclip; causeunknown. No sourcefailure inferred. Singlemapgeneratedafterroomended; sustainedlivecaption/map/reconnectstillpending. Onebot/onemapallowanceconsumed; workerstopped/joinsclosed/sevenrecordsretained. Next: stablehost+player and one explicitlybounded finaltest; no unapprovedbotretry. Priorpresentation/RMSsourcefaults havepositiveactualingestionproof, but entirejourneyisnot delivered.

## 2026-10-20 — Cloud Import audio entry opens recording without file import (deferred)

ActualHome Import audio opens /new with nofilepicker. Legacy FileUpload/useFileUploadStream supports audio, but SitesNewConversation doesnotconnectit; /import handles transcripts only. Impact: userscannotimportMP3/WAV/M4A fortranscription/threads onthecloudSite. Separatejourney, not blockerforcurrentMeettest; useraskedstatusonly. Next: scopedfileimport/transcription/defaultlocalstorage/cancel/limits/privacyimplementation andrealacceptance aftercurrentjourney or explicitpivot. No realfile/providercallmade.

## 2026-10-20 — Final Meet setup still times out (blocking Meet acceptance)

Eighth approved synthetic bot instruments `language:close_button` TimeoutException; no positive setup, caption rows or live audio parts. Worker is stopped and cloud joins closed, all eight recordings/artifacts retained. Prior seventh run proves repaired presentation ingestion partially, but full sustained Meet journey is not accepted. Next safe step: precise caption-language dialog state/idempotency repro and independent review; any additional live bot needs a fresh bounded allowance. Audio import proceeds independently.

## 2026-10-20 — Soniox metadata health refusal misstates transcription access (nonblocking import)

GET/models health says provider access refused, while actual hosted temporary-key issuance returns201 and five-second synthetic audio yields30final tokens. Health result does not establish STT unusability. Next: separate status semantics repair using actual supported nonbillable readiness evidence; do not fabricate balance or consume speech sessions automatically per hover. Existing file import tests use real session evidence and preserve quota caps.

2026-10-20 audio-import update: previously deferred missing entry is now explicitly approved and implemented locally with three real browser format decodes, refusal/local reload,1121 passing frontend tests and Sites build. Review, deployment and hosted file-to-map proof remain pending; do not call it delivered yet.

## 2026-10-20 — Audio import: transcription/local files accepted, AI maps fail tier validation (blocking full journey)

Existing Site53 serves reviewed c9d48ce/native0c1a219/env64. Actual guest M4A5seconds returns30finaltokens/oneutterance and MP3 31.087846seconds returns159finaltokens/two speaker utterances. Original downloads match input bytes, full playback ends normally, local reload and cross-browser refusal pass. Allthreeformats decode in actualChrome;1135checks/128files and Sites build pass. No cloud saving/publication occurs automatically. Physical mobile remains unverified;390px responsive form tested.

The two permitted map requests in this turn return no accepted map. The final one instruments invalid_completion / hierarchy / child_level from the existing OpenRouter model: generated child and parent tiers contradict the graph contract. Existing graph validators correctly refuse it; do not weaken validation, fabricate a map or treat code-review PASS as generation proof. Exact invalid full response was not retained; provider activity is signed out, so there is no further source-level cause established. No further provider call is authorized under the consumed capped retry. Current13attempts retained, two unresolved (older holder plus finalfailedtest); only the explicitly approved earlier failedimportholder release changed. Remaining dependency: inspect/repair the generation contract within accepted semantics and review it, then obtain a new bounded verification allowance if needed. No blind third generation/recovery/model switch.

Eighth final Meet check separately fails caption-language close lookup before positive setup; exactworker stopped, joins closed, eight records retained. Additional Meet authority is also consumed. These are separate blockers; neither journey is fully accepted.

## 2026-10-22 — Vertex retirement blocks maps after successful transcription

Blocking fullaudioimport/Meetacceptance. Existinggoogle/gemini-2.5-flash-lite pinnedgoogle-vertex receivesactual404; officialretirement20October andfreshpubliccataloguezeroVertexendpoint. Key/accountfreecheckpasses butdoesnotestablishmodelrouting. Sourcegenerator: readinesscheckskey/credit/localcapacity separatelyfrommodelroute/lifecycle, so audioSTTcanfinishbeforemaproutefails. Preserve1successfulMP3/localexports; noautomaticretry/holderrelease. Recommendednextstep exactreviewed3.5FlashLite/Vertexreplacement+oneguardedholderrecovery+boundedcontinuation, reservedhumanrulingrequired. Follow-up lifecycle/routepreflightbeforeSTT is captured, not silently implemented or addedtoacceptance. See docs/plans/2026-10-22-model-retirement-continuation.md andmatchingreview.

## 2026-10-22 18:16 IST — Meet synthetic sharing is the current acceptance dependency

Asus IPv4 SSH/SFTP/Tailscale data probes timed out; the same existing peer/account/host key works over its TailscaleIPv6 address. Read-only service check confirms sshd/Tailscale running and22listening; exact recorder/source/eightterminalrecord gates pass. No service reset, route, permission or data changes. New guard files staged/hash-checked only; worker stopped, joins closed, bot/map unused.

Meet host alone/AVoff is verified. Browser ShareScreen repeatedly yields generic failure before the picker; native Chrome/RustDesk input reports noWindowsAvailable while viewing works. Cause of sharing failure is unconfirmed; do not infer missing OS permission or change security settings. Blocker: real synthetic audio cannot enter the room until sharing is established. Specific manual synthetic-tab/audio sharing handoff requested; no additional test approval needed. Fresh390px map proof obtained through IAB after Chrome viewport override falsely remained1512px; do not reuse the misnamed old screenshot as phone proof.


### 2026-10-22 20:21 IST — Sharing-control follow-up

The alternate keyboard activation also shows Meet's generic sharing error beforepicker; no captureerrorclass is exposed by logs. Native menus respond, but Meet native pagecontrols unavailable and a native-key actuation is stopped when activeChrome window changes. Do not claim all native input is dead from an immediate unchanged sample: dialog later disappeared and causality remainsunknown. No broad permission/restart/settings change is supported. ExactAsus preflight stillpasses/eightterminalrecords/worker stopped; bot/map unused. Currenthandoff remains synthetic-tabsharing only.

## 2026-10-23 20:16 IST — Terminal recorder task can be redelivered after hard stop

Read-only isolatedbrokercheckfindsoneexpiredunacknowledgedrun_bot deliveryforthealreadyfatalprevioussyntheticrecord;0newqueuedjobs. Taskentryconstructscontrollerwithoutterminalguard. Controllerstatehandlingavoidsjoinbutstillrunsagainstfinishedrecord. Blocker: avoidreplayingoldcontrollerbeforethenewboundedMeettest. Preparedterminalentryguard+source/metadata-pinnedstopped-containerinstaller;15isolatedchecksPASS, actualWindowsdryrun/real-stateintegration/review/applicationpending. Preservequeue/data; nomannualpurge/ack/budgetrecovery. Existingfrontend1215/build/MeetUIevidenceunchanged. SharingitselfisresolvedthroughnativeaccessibilityintheWorkspaceprofile; ordinaryinjectedSharefails, macOSnormalChromepermissionON. No paidtestslotconsumed.

## 2026-10-27 — Replay acceptance observations (non-blocking)

- Actual Soniox transcription succeeds in one150second stream, while generic service health says Needs attention because the key cannot list models. The message distinguishes model-list permission from transcription permission, but red status still overstates that readiness observation. Preexisting, non-blocking; follow up health-state semantics separately, do not change keys to gain unnecessary model-list permission.
- Connected Chrome cannot verify blob-export receipts: download event timeout followed by explicit downloadMedia unsupported. This is a tool limitation, not established product download failure; retain original/local archive and prior export proof, avoid claiming fresh exact-byte export acceptance. No further method retry in this slice.


### 2026-10-27 16:36 IST — Private replay owner-session handoff (blocking live validation)

The20minute trial is reviewed/deployeddefault-off with empty metadata tables. Google challenge120seconds expires in two browser-controlled attempts; grouped final selector mistakenly consumes diff-only AX rather than full state. Automatic review blocks more authentication clicks as exceeding final-attempt bound. No bypass. User normal Google-owner session handoff pending; actual balance and20minute provider stability remain untested, allowance unused. Recommended next step: finish normal owner sign-in, checkread-only credit, run exact approved single replay. No auth-policy weakening or session-credential extraction.


27October replay sign-in dependency follow-up: read-only Worker timeline establishes153984ms between challenge200and exchange401, exceeding120second challenge cookie. User-authorized renewed attempt fails; automatic review refuses another auth attempt. Exact five-minute challenge proposal and three-attempt bound prepared in docs/plans/2026-10-27-replay-signin-window.md; new human ruling pending. No actual auth-source/runtime change and no private replay dispatch.

## 2026-11-03 — Resolved: Vertex retirement blocking maps (entry of 2026-10-22)

The 2026-10-22 entry "Vertex retirement blocks maps after successful transcription" was fixed the same day. The owner approved the replacement; `31fedc5` released the stuck attempt; the Site model setting was switched to `google/gemini-3.5-flash-lite`; the first real map was accepted at 17:42 IST and all three file formats passed at 18:00 (`a7db796`). The entry was never marked resolved here.

The deferred root cause was that readiness checked key and credit but not the model route. It is now addressed on `fix/openrouter-approved-model-fallback`: an owner-approved `LCT_OPENROUTER_FALLBACK_MODELS` list that keeps the provider pin, plus a model-route check in the OpenRouter health result. See `lct_app/sites/README.md` "Approved model fallback" and `tests/intent/openrouter-model-fallback.md`. Not yet deployed. Choosing and setting the fallback models is an owner decision.

## 2026-11-03 — Map generation is unreliable beyond the 5-minute session envelope (non-blocking)

Found during the live verification of the approved model fallback (`fix/openrouter-approved-model-fallback`), using the podcast episode in `lct_app/public/experiments/overlapping.threads`:
- 20-minute transcript, `google/gemini-3.5-flash-lite`: complete reply (`finish_reason: stop`, 7,067 tokens), rejected by the validator at `hierarchy/parent_missing`. All 20 chunks referenced `idea-intro`-style parent ids while the model named the idea nodes `node-idea-intro`. The prompt is correct (it says to copy ids exactly; its example has no prefix). Strict JSON-schema output cannot enforce referential integrity. Two runs, both `invalid_completion`; only the second was diagnosed.
- 20-minute transcript, `google/gemini-3.6-flash`: 200 from the provider, but generation did not finish inside the Worker's 60-second window (408 `timeout`).
- 5-minute transcript (the live-session cap, `LCT_SONIOX_MAX_SESSION_SECONDS=300`), `google/gemini-3.5-flash-lite`: valid 11-node, 5-tier map in 7 s ($0.008).

Impact: live sessions are capped at 5 minutes, so the normal path stays inside the working envelope. Longer inputs (audio import, the 20-minute replay) depend on the model keeping ids consistent and finishing in time. Recommended next step: an owner decision between a deterministic id-repair pass before validation (e.g. resolving a reference that matches a node id up to a consistent prefix) and chunked generation for long transcripts. The validator itself is correct and should not be loosened silently.

## 2026-11-03 — Update: long-input map generation, A + D implemented (non-blocking)

Follow-up to "Map generation is unreliable beyond the 5-minute session envelope". On branch `fix/long-input-reference-repair`: (A) a recorded, deterministic reference repair before validation, and (D) a 90 s map provider window (was 60 s). These address the observed `parent_missing` and 408 cases only. Still open: (1) output-token headroom, since a 20-minute reply used 7,067 of 8,192 tokens and a slightly longer or richer input will end in `choice_finish`; only chunked generation (option B) fixes this, so do it before any duration cap goes past ~20 minutes; (2) a repaired map does not yet carry the repair in its saved `.threads` file or show it in the UI; (3) no paid confirmation run of A + D yet.

## 2026-11-03 — Update: paid run confirms the output-token ceiling at 20 minutes (non-blocking)

Owner-approved paid run of PR #220 on the same 20-minute input: `gemini-3.5-flash-lite` stopped at `finish_reason: length` (8,175 completion tokens, cap 8,192, $0.023). Earlier the same input finished in 7,067 tokens, so output length varies run to run on identical input. About 27% of the reply's characters were pretty-print whitespace. No `node-` drift occurred this time, so the repair was not exercised live. Recommended next step: an owner choice between compact-JSON output, raising `max_tokens` (and the replay budget formula), or chunked generation (B).

## 2026-11-03 — Update: 20-minute maps pass with compact JSON output (non-blocking)

Measured envelope (`docs/reviews/2026-11-03-long-input-envelope.md`): with pretty-printed output, 20-minute maps succeeded 1 of 4 (all failures at the 8,192-token cap). With a compact-JSON instruction (branch `fix/long-input-reference-repair`), 10 of 10 succeeded. Remaining: the largest compact 20-minute map used 93% of the cap. Raising `LCT_OPENROUTER_MAX_OUTPUT_TOKENS`, together with the replay budget, is an owner cost decision. Chunked generation is still needed well beyond 20 minutes.

## 2026-11-04 — Update: long-input envelope final numbers (non-blocking)

Supersedes the 10/10 figure above. With compact-JSON wording A, 20-minute maps were valid 19/20 on the benchmark transcript (one wrong-tier reference error) and 15-minute maps 3/3. None of 30 compact runs hit the 8,192 cap. One of 20 replies ignored the compact instruction and used 93% of the cap. New observed failure classes, all correctly rejected: paraphrased or wrong-tier parent ids and a dangling thread moment (not affix drift), plus one 90 s provider timeout. Open owner decisions: raise `LCT_OPENROUTER_MAX_OUTPUT_TOKENS` with the replay budget, and chunked generation for long or dense inputs.

## 2026-11-04 — Reference repair refuses a real single-tier declaration drift (non-blocking)

- **What happened:** in a paid A/B run (`split-prompt-0to20-4`, `google/gemini-3.5-flash-lite`), the model declared only its idea nodes with `node-` (`node-idea-programming`) and referenced them without it. Its chunk, topic, theme and arc ids had no prefix and resolved. The repair returned null and the map was rejected at `hierarchy/parent_missing`.
- **Cause:** the resolved-reference guard requires every resolved reference, at every tier, to carry the added affix. Here the drift is confined to one tier's declarations. This is the second real drift seen (the first, on 3 November, prefixed every tier).
- **Impact:** about 1 in 10 runs of that version failed this way; overall frequency is unknown (2 sightings in about 77 runs).
- **Next step:** consider scoping the resolved guard to touched levels, re-checking it against the round 3 and 4 attack inputs in `generationReferenceRepair.test.js` before changing it.

## 2026-11-04 — Hollow tiers in generated maps (non-blocking)

- **What happens:** chunks attach straight to topics, and each idea sits beside them as a childless copy of its topic with the same span. Seen in 5 of 28 valid A/B maps, across all versions including base. The prompt neither causes nor fixes it.
- **Detection:** `mapStructure().childlessHigherNodes`.
- **Next step:** two-stage generation (chunks first, then hierarchy with enum-constrained parent ids) is the structural fix; a validator rule would only reject.

## 2026-11-04 — Resolution: single-tier declaration drift is now repaired (follows the entry above)

- **Fix:** branch `fix/reference-repair-single-tier`. Beside resolved references, an added affix is now accepted either when every resolved reference carries it (unchanged) or when it is a prefix confined to one tier. In that case every dangling id and every resolved id elsewhere leads with its own tier (`idea-programming`, `topic-intro`), and the affix is not a tier word. The first version accepted any tier-named dangling id; Gemini review round 1 found that this let a suffix land on the name (`idea-water` → `idea-water-shortage`) and let multi-tier drift through beside a bare resolved id. Both are now refused. Round 2 added: every declared id at the tier must be the affix plus a tier-named id, a name needs a letter or digit, and the affix may not begin with a tier word. Round 3 added: the drift must repeat across two distinct targets, every declaration at other tiers (not just referenced ones) must be tier-named, the name must start right after the delimiter, and the affix may contain no tier word. Simply scoping the guard to touched levels would have reopened two earlier attacks (`non-water`, and a resolved unprefixed parent), so the change doesn't do that.
- **Evidence:** the real reply (`split-prompt-0to20-4`, kept in a sibling session's scratchpad, not committed) now repairs 2 references and passes the hierarchy validator. The other 29 A/B replies get the same repair outcome as before.
- **Residual risk:** a shared word placed before tier-named ids (`non-idea-x`) at one tier is indistinguishable from `node-`. Recorded in `lct_app/sites/README.md`.

## 2026-11-04 — The all-tiers reference repair reads a shared name suffix as a convention (non-blocking, pre-existing)

- **What:** found by Gemini review round 3 on `fix/reference-repair-single-tier`. In a tier-named reply where every resolved id ends with the same word (`chunk-1-water`, `topic-water`, `arc-water`), dangling `idea` references are re-pointed to `idea-water` as `add_suffix -water`, through the original 3 November rule ("every resolved reference carries the affix").
- **Pre-existing:** the code before this branch gives the identical repair (measured on the reviewer's input). The branch does not change that path.
- **Impact:** needs a reply whose every resolved id shares a trailing word. That is unlikely, but it is the suffix form of the residual already documented in `lct_app/sites/README.md`.
- **Next step:** if it matters, require tier-named replies on the all-tiers path to drift by prefix only, and decide whether that would also refuse a real drift.

## 2026-11-05 — Shared /view?src= links fail on the Site (fixed on `fix/sites-src-share-links`)

- **What happened:** found in the 2026-11-05 UX review. On the live Site, `threads.adityaarpitha.com/view?src=<url>` showed "Could not load artifact: s.conversations.fetchThreadsFile is not a function".
- **Cause:** `ThreadsViewer` calls `dataProvider.conversations.fetchThreadsFile` (line 309). Only `BackendDataProvider` defines it, and the Site uses `ServerlessDataProvider`.
- **Fix:** `ServerlessDataProvider.conversations.fetchThreadsFile(src)` fetches with `credentials: 'omit'`, like the public-threads load, so Site cookies never go to the shared URL.
- **Not covered:** the error copy is still the raw message. A friendlier message is in the UX review's fix plan.

## 2026-11-05 — The backend provider's ?src= fetch sends same-origin cookies (non-blocking, pre-existing)

- **What:** found by the Gemini review of PR #232. `BackendDataProvider.conversations.fetchThreadsFile` is `fetch(src)`, so a same-origin `?src=` carries the default `same-origin` credentials. The Site's serverless provider now uses `credentials: 'omit'`.
- **Impact:** self-hosted only, and only where the backend authenticates by cookie. Whether it does needs checking: if auth is header-only (`AUTH_TOKEN`), this is inert.
- **Next step:** check the backend's auth mechanism, then add `credentials: 'omit'` there as well if it's cookie-based.

## 2026-11-05 — The account panel has no Escape-to-close (non-blocking, pre-existing)

- **What:** found by the Gemini review of `fix/sites-quick-ux`. The Site's account panel closes only from its × button; Escape does nothing. The service-status popovers do close on Escape.
- **Impact:** keyboard users need to tab to ×. Lower now that the panel no longer opens by itself.
- **Next step:** handle Escape on the panel and return focus the same way as the × button.


### 2026-11-05 — Transformers 4 metadata discovery uses main alongside pinned model loading

Found while verifying CPU search: library get_pipeline_files/get_files do not forward revision into metadata discovery, so metadata requests use /resolve/main while actual model loading uses the pinned revision. Impact: reproducibility risk if upstream main changes; not a current CPU compatibility blocker because authoritative public main SHA is exactly the pinned751bff revision. No private input leaves the local test. Recommended separate follow-up: pin/verify discovery metadata as well as loaded model files. Do not silently substitute different main metadata in fixtures.

## 2026-11-05 23:32 IST — remote CPU binary verification limited by transport

Existing Site68 publishes the reviewed CPU search repair. Full WASM GET received200/application-wasm and69,666correct prefix bytes, then curl56connection reset. Native deployed archive and exact local real-model proof pass; this is transport evidence, not a confirmed application cause. Impact: full served-binary hash and physical-browser runtime acceptance remain unverified. Blocker: no for completed native publication; yes for claiming complete browser/search-download acceptance. Full-download method is stopped, no deployment retry or paid generation. Recommended next step: verify the runtime in a functioning browser/connection within applicable authority. See docs/reviews/2026-11-05-sites-cpu-search-deployment.json; retain the explicit limit at handoff.

## 2026-11-24 — Node 26 Web Storage shadows jsdom storage in Sites tests

The existing public recording test fails in setup on Node 26.0.0 because `localStorage` is undefined without a Node storage file. The same test on `main` passes with `NODE_OPTIONS=--no-experimental-webstorage`, which lets jsdom supply its browser storage. The Sites CI workflow uses Node 24. This affects local test execution and does not block the Anthropic change. Use Node 24 for CI parity or the Node 26 flag for local runs.

## 2026-11-24 — Anthropic rejected the first long-transcript map window

The local preview received an upstream HTTP 400 on the first window and stopped before producing a map. The previous error response retained the HTTP status and discarded provider diagnostics, so the exact rejection remains unknown. Claude diagnostics now captures a bounded reason and validated Anthropic request ID. A live synthetic check with the same model and the user's personal key remains the next step. It blocks confirming the Claude path and does not block local transcript reading.

## 2026-11-25 — Window halving can desynchronise local/global utterance IDs (pre-existing class, low priority)
- Where: `lct_app/src/services/cloud/longTranscriptPipeline.js` `splitSourceIntoWindows` / `splitWindowInHalf`.
- What: windows map local→global utterances by position, assuming one token per utterance. Consecutive same-speaker
  utterances (long turns split by `recordingTranscript.js`) can re-merge inside a window source, shifting every later ID.
- Impact: evidence attached to the wrong turns, silently. The import page now uses `glanceDetailPipeline.js`, which gives each
  turn its own speaker label and asserts the count at merge; the old windowed path remains for other callers.
- Next: apply the same unique-label + count assertion to `splitSourceIntoWindows`, or retire it. Found by Gemini review (ADR-073).

## 2026-11-25 23:31 IST — Lower-tier findings from the two-day commit review (fix/review-top-tier)
Found by five read-only reviewers over 9f047a1e..173f8f2c plus main/CI commits; spot-verified where marked [v]. Not fixed yet.
- Costs undercount: rejected (max_tokens) and fallback calls are billed but recorded as 0 tokens (`openRouterClient.js` records only the accepted call's usage); the "Reported by provider" headline sums only OpenRouter `cost_usd` while Anthropic/Gemini report none. [v]
- `PublishLinkPanel.test.jsx:36` double-click test cannot fail: both clicks in one `act()`, so "Publishing…" is not rendered yet. [v]
- Pipeline: `halve()` copies `retryOf`/`admissionRetries` into both halves (wrong re-ask note, lost re-ask) [v]; a topic nested in another topic is dropped from segments, keeps overlapping evidence and is re-detailed; admission retries total 30 s vs a 300 s stale-slot hold; one bad `mergeDetail` drops later successes from partial maps.
- `mapAudit.js:29` says "uncovered turns first" but slices the first 4 segments in timeline order, so an end-of-call gap is never audited. [v]
- ADR-073 says higher-tier ranges are "ignored and counted"; the overview path refuses them, and an overview refusal ends the run.
- Streaming: stream-read errors reported as provider_unreachable; abort turns a partial reply into a spurious rejected attempt; 2 MiB cap counts SSE wire bytes; no cancel() on the server stream.
- Publish panel shows after a failed run (partial bundle publishable).
- Tests: credential store (AES-GCM/IndexedDB) fully mocked; `runLongTranscriptPipeline` no longer used by the app but still tested; Privacy page says keys are "encrypted" while the wrapping key sits beside them.
- Minor: e49764db broke ~4 links inside moved docs; `nightly-stt-e2e.yml` still `ubuntu-latest`; the post-deploy smoke may target the ChatGPT Site rather than the Vercel deploy; usage parsing duplicated in `sites/openRouter.js`; edge validation rules dropped from client messages; key-check endpoint has no rate limit; comments claim the model name stays private on server routes.
- Environment: under Node 26, 243 frontend test lines fail identically before and after these fixes (Node's global localStorage shadows jsdom's); CI uses Node 24. The main checkout's node_modules lacks pdfjs-dist, so `build:sites` from a worktree symlinked to it fails until `npm ci`.

### 2026-11-25 — Unit suite attempts real network connections

- **What:** running `pytest lct_python_backend/tests/unit tests` on a Mac inside a network sandbox, the sandbox reported blocked outbound connections to `api.openai.com:443` (twice), `stt.example:443`, and the Asus tailnet address on port 7777. Which tests open them was not traced. Seen on untouched `main` (04b85f67) as well as on `chore/remove-unreferenced-code`.
- **Impact:** outside a sandbox the unit suite can reach a live service or spend on a provider if credentials are in the environment. Also: `test_speaker_correction_api.py` fails at collection when `/tmp/lct_recordings` is not writable, and 13 tests fail locally for environment reasons (network, missing `pwsh`).
- **Blocker:** no.
- **Next step:** trace the callers with a socket-blocking fixture in `tests/conftest.py`, then stub them.


### 2026-11-25 — Live prod smoke has not run since the runner image moved to Ubuntu 26.04

- **What:** `post-deploy-smoke.yml` ran on `ubuntu-latest`. On 26.04 the locked `@playwright/test` 1.56.1 fails at "Install Playwright browser" ("Playwright does not support chromium on ubuntu26.04-x64"), so the smoke itself never starts. Read from the logs of runs 45648475149 (2026-11-25, after the PR #257 merge) and 45475469466 (2026-11-24 scheduled, previous main). Last successful run in the most recent 100: 2026-11-04. `e2e.yml` was pinned to `ubuntu-24.04` for this on 2026-11-15; this workflow was missed.
- **Impact:** production deploys and the daily canary have had no passing browser check for about three weeks; a red status on main looks like the merge broke production when the test never ran.
- **Fix in this change:** pin `post-deploy-smoke.yml` to `ubuntu-24.04`. Not yet proven: the workflow only fires from the default branch, so the first real run is after merge (or a manual dispatch).
- **Next step:** `nightly-stt-e2e.yml` uses the same install step on `ubuntu-latest` and has no listed runs; pin it or upgrade Playwright once and unpin all three.


### 2026-11-25 — Live prod smoke asserts main's UI against a build that does not come from main

- **What:** `post-deploy-smoke.yml` fires on Vercel's Production `deployment_status` for a push to `main` and runs main's spec against `threads.adityaarpitha.com`. That domain answers through Cloudflare and serves the Site, which is published from Sites branches. On 2026-11-25 around 23:15 IST it was serving UI that exists on `origin/integ/sites-combined` (7662bb07) and not on main: Home has icon-only buttons (no visible "New" text), and the viewer shows the conversation title as a breadcrumb button rather than a heading. Evidence: local run of main's `playwright.prod.config.ts` against the domain (6 of 9 failed), the failure page snapshots, and `git grep` of "Landscape breadcrumb" / "New recording" on both refs. The same spec had passed 8 of 9 against the domain at 21:49 IST (run 45652539884).
- **Impact:** the smoke goes red or green with whatever branch the Site was last published from, not with the merge that triggered it. A red status on main says nothing about that merge, and a green Vercel deploy says nothing about what the domain serves. The workflow's header comment ("git-connected ... a push to main triggers a Vercel PRODUCTION build" of this domain) is out of date. The next scheduled canary (09:00 UTC) is expected to fail on 6 tests unless the Site changes again.
- **Also fixed here:** the Browse drop test waited for "Recorded conversations", a heading that only non-Sites builds render; it now uses "Opened conversations", present in both.
- **Blocker:** no for merges; yes for trusting the smoke as a production signal.
- **Next step (owner's call):** decide what the smoke should test. Options: run it from the Site's own publish step with that branch's spec; point this workflow at the Vercel production URL so it tests main's build; or cut the spec down to build-health assertions that hold across both UIs.


### 2026-11-25 — Follow-up: production smoke trimmed; the Site still ships without its own browser check

- **What changed:** the live prod smoke now runs only tests tagged `@prod-smoke` (boot, Drive-link handoff, backendless /browse, bad-file rejection), which pass on both main's build and the Sites-branch build seen on 2026-11-25.
- **What is still open:** the five opener journeys that walk into the viewer are no longer checked on the live domain, and nothing runs a Sites branch's own spec against the build that branch publishes. A viewer regression in a published Site would not be caught by CI.
- **Blocker:** no.
- **Next step (owner's call):** add a browser check to the Site publish path, using the publishing branch's spec.

## 2026-11-27 — Resolved: the account panel has no Escape-to-close (entry of 2026-11-05)
- **Fix:** branch `fix/panel-escape-share-credentials`. Escape pressed inside the panel closes it and returns focus as the × does; neither the map nor the node-detail drawer sees that Escape. See WORKLOG 2026-11-27.

### 2026-11-27 — A crafted `.threads` file can crash the viewer through values whose string conversion throws

- **What:** found by the Codex review of PR #280 (round 2), reproduced by the reviewer and confirmed by reading the code. A citation id such as `{"toString": null}` in `source_ref.utterance_ids` passes the v2 validator and then throws in `lct_app/src/components/graphProvenance.js` (`directUtteranceIds` → `nonEmptyId`, around line 51) during provenance enrichment, before the landscape renders. A node `id` of that shape throws in `buildSpatialLandscape` (`String(node.id)`), and an object `node_name` throws when the card renders it as a React child. PR #280 made `utteranceIdsOf` in `spatialLandscapeModel.js` and the key-line ranker safe; these three paths predate it.
- **Impact:** a malicious or corrupt shared file shows a crashed viewer instead of an error. No data is exposed. Ordinary generated maps never produce these values.
- **Blocker:** no.
- **Next step:** reject non-string ids and names in the `.threads` validator (one place), rather than guarding each consumer.

### 2026-11-27 — The landscape's speaker hairline and lens quotes never show display names (fixed 2026-12-01)

- **What:** found while fixing the same bug in PR #280's key lines (Codex review round 3). `ThreadsViewer` builds `speakerDisplayNames` with `buildSpeakerDisplayNames`, which returns a `Map`, but `speakerHairline` in `SpatialLandscapeCanvas.jsx` (`speakerDisplayNames?.[s.id]`, around line 32) and `canonicalQuoteFor` in `spatialLandscapeModel.js` (around line 117) index it like a plain object, so they always fall back to the raw speaker id.
- **Impact:** a speaker named in the file shows as `SPEAKER_01` (or similar) in the card's speaker hairline and in lens quotes. Part of the "Naming" item in the 5 November UX plan.
- **Blocker:** no.
- **Next step:** read names through `speakerDisplayName(names, id)` from `services/speakerDisplay.js` in both places, with a test that passes the real Map.

## 2026-11-27 — Lower-tier review findings: status after fix/review-lower-tier

Follow-up to the 2026-11-25 lower-tier list. Fixed on `fix/review-lower-tier`, each with a test that failed first: cost undercount and the "Reported by provider" headline; the double-click publish test; `halve()` retry state, nested topics, admission retries vs the stale-slot hold, a bad `mergeDetail` dropping later successes; the map audit skipping end-of-call gaps; ADR-073 higher-tier overview ranges (now ignored and counted, as the ADR says); all four streaming items; publishing a partial map after a stopped run; the key store tested with real Web Crypto; the unused windowed pipeline removed; the Privacy wording on stored keys; moved-doc links; the nightly STT runner pin; duplicated usage parsing; edge refusals labelled `edge_field` instead of the catch-all; the model-privacy comment; Node 25+ localStorage in tests.

Still open:
- **Key-check endpoint has no rate limit** (`lct_app/sites/personalProviderCheck.js`). Needs state the Worker does not have yet (a table plus migration, or a Cloudflare rate-limit binding). Impact: a public Site can be used as a key-validation proxy; no provider spend. Owner's call on the mechanism.
- **Post-deploy smoke target** is an owner decision already recorded above (2026-11-25 entries).
- **A provider-reported cost covers only the accepted reply**; calls with other billed attempts are flagged partial, and per-model rows on the cost page do not yet say so.
- **Nested non-core topics under `detail: 'core'`** are still not offered to the segment holding their turns (noted in the ADR-073 addendum).
- Archived docs keep links to files deleted long before the move (`docs/archive/ZOOM_SYSTEM.md`, `GRAPH_GENERATION.md`, `NODE_DETAIL_PANEL.md`).

## 2026-11-27 — Viewer playhead sync has no recorded-audio player to follow (decision needed)

- **What:** the UX list asked for the Landscape island, the Timeline visit and the source drawer to follow recorded audio as it plays. `/view` plays YouTube sources only (`YouTubeSourcePanel.jsx`); a recording or an audio import opens with `TextSourcePanel.jsx` and no player. The audio stays on `/new` or `/import-audio`, or in the local conversation store when the owner chose to save in the browser.
- **Impact:** the item cannot be built as written. Not blocking the other items.
- **Next step (owner's choice):** (a) read audio from the local store for conversations saved in this browser and add a player to the source drawer; (b) also hand the in-memory audio to the viewer for unsaved recordings, for that visit only; or (c) do YouTube sources first, where a clock already exists. Whichever is chosen, add a Follow playback toggle so scrolling back to an earlier quote is not undone, with one Back to playhead action (Astra's note).

## 2026-11-27 — Feature requests captured from the owner's UX review (Neon's list, Astra's additions)

- **Provider trail per conversation.** Show which provider actually handled a recording or import, in order, with what each received and whether an attempt counted ("M5 timed out → Soniox transcribed → Claude mapped"), plus health-check latency, time to first text and total time. This also covers the latency part of the `/import-audio` live-status request. Decide what, if anything, is stored for an unsaved conversation (2026-11-25 ruling: unsaved maps leave nothing on the device).
- **Resume a partial map.** After a provider fails partway, offer "Explore what's ready" and "Finish the remaining N" instead of Regenerate map, which starts again.
- **Pin a tangent while talking.** One tap or key bookmarks the current turn, naming optional, no model call; after the call, show which pins were returned to.
- **Share the moment being looked at.** Copy link to this passage opens the same visit with the quote visible; for a local-only map, offer to create a shareable copy first.
- **Save state at the point of editing.** Say "Saved on this device", "Only in this tab" or "Couldn't save · Download copy" beside a rename, split or reaction. The reaction handler currently swallows save failures.
- **Speaker names in map text.** The generation prompt carries no speaker labels, so a typed name can label the map but cannot appear in a model-written summary. Adding speakers to the prompt changes map output and needs its own evaluation.
- **Names in transcript copy and download.** Copy transcript and the transcript file still use speaker ids.

## 2026-11-27 — M5 live session keeps the microphone open while paused (pre-existing in uncommitted work)

- **What:** `lct_app/src/services/cloud/m5TailnetLiveSession.js` `pause()` stops the recorder but not the stream's tracks; the Soniox path closes the microphone and says "Paused. Microphone off." Found while wiring the level meter.
- **Impact:** the browser's microphone indicator stays on during a pause, and the page's wording for the two providers disagrees. No audio is recorded or sent while paused.
- **Next step:** stop the tracks on pause and reopen the microphone on resume, as the Soniox session does, with a test. Not changed here.

## 2026-11-27 — Live maps start without the permission checkbox when a personal key is set (owner should confirm)

> 2026-12-01: changed on `fix/ask-before-map-words` (draft). No owner ruling was found that made this deliberate. The recording dialog now asks once per set of recipients; see the amendment in `docs/adr/2026-10-03-recording-map-client.md`.

- **What:** in the uncommitted Antigravity batch, `RecordingConversationMap.jsx` treats a configured personal key as consent (`consent = … || (hasPersonalRoute && status.enabled)`) and turns on "Update map while I speak" by itself. The checkbox still reads "I have permission to send these finalized words to …", and it now appears ticked without anyone ticking it. The site-key path is unchanged.
- **Impact:** confirmed words go to the map provider every 25 s without that explicit step. The recording dialog still asks before capture starts. This was the owner's request ("why are the tangents not forming in real time"), so it is recorded for confirmation and for the next independent review, not reverted.
- **Next step:** either keep it and reword the checkbox for personal keys, or move the permission into the recording dialog.

## 2026-11-27 — Left open by the Gemini review of `eee89870..a054f2f2` (non-blocking)

- **Text selection inside a draggable row.** The whole provider card is `draggable`, which in some browsers turns a mouse drag inside a text field into a drag of the card. Not checked in a browser. Options: make only the grip handle start a drag, or cancel a drag that begins on a control. `lct_app/src/components/settings/SitesProviderSettings.jsx`.
- **No "use the next provider" during the M5 health check.** The button appears once transcription starts; the check itself can take eight seconds. `lct_app/src/services/cloud/m5TailnetFileSession.js`.
- **Unreadable audio length keeps a three-minute M5 wait.** A long file whose length the browser cannot read would be cut off and fall back. Rare for MP3, WAV and M4A.
- **`?edge_url=` is still honoured by the older edge speech path** (`lct_app/src/components/audio/edgeConfig.js`), which accepts any `https://*.ts.net` host and remembers it. The Sites import no longer uses it. Whether the older path should is a separate decision.
- **The M5 live session** was in no completed review, and has changed since the packet was built.
- **Stored costs are re-read on every confirmed word** in `SitesNewConversation.jsx` (`liveMapMetrics`). No wrong result; move it behind the map-run state.
- **Privacy link placement.** The reviewer noted it is no longer one click from every page. The owner asked for it to live in Settings; recorded here in case that changes.

## 2026-11-27 — Left open by the round-2 review of the Gemini-written parts (non-blocking unless noted)

- **M5 live slices lose audio at each 6 s boundary and can split words**; slice times are wall-clock and drift slowly. The fix is overlapping slices, or one continuous recorder for the saved audio with overlapping slices only for transcription. `m5TailnetLiveSession.js`.
- **M5 live speaker labels are only meaningful within a slice** (now shown as "part N"). Real attribution needs the whole recording diarized at Stop with the file session, replacing the live labels. Owner's call whether to build that or drop live diarization.
- **Files & export shows one player per 6 s M5 slice.** Merge slices for display, or use the continuous recorder above.
- **The viewer plays only single-part recordings.** Paused recordings and meetings need each part's start offset saved and a playlist. `useLocalConversationAudio.js`.
- **Every playback tick re-renders the whole viewer**; following does not notice when the reader scrolls back. `ThreadsViewer.jsx`, `TextSourcePanel.jsx`.
- **Settings:** an edit that makes two model rows equal silently removes one; "+ Add model" can do nothing when every combination is used; an invalid upstream slug is dropped while the field still shows it; the whole provider card is draggable; row keys include the index; an invalid custom model id is discarded on Enter; two Settings tabs overwrite each other.
- **Map panel:** a setup check started while a request is being cancelled can read "Another cloud operation is in progress" as unavailable (`useCloudTask`); download object URLs accumulate until the panel unmounts.
- **Status numbers:** session cost is partial when providers that report no cost are mixed in; after a Soniox pause the speaker count treats resumed labels as new speakers.
- **Owner decision, still open:** the localStorage cost ledger records model, tokens, node count and coverage for every map request, including for recordings the user chose not to save.
- **Another session's uncommitted prompt-cache change** (`lct_app/sites/anthropic.js`, `openRouter.js`) fails 5 tests in `sitesTieredGeneration.test.js`, which expect string message content.

## 2026-11-27 — Pushed commit `79573178` (prompt and transcript caching) needs fixes (MUST-FIX, owner: the session that wrote it)

Found by a Claude review of the commit (receipt: `docs/reviews/2026-11-27-anthropic-sites-a054f2f2-gemini.md`, Round 3).
- **Privacy:** `lct_app/src/services/cloud/audioTranscriptCache.js` keeps full transcripts in IndexedDB with no conversation id. Deleting the saved conversation does not remove them, nothing in the app clears them, and they are written even when saving the conversation failed. Write after the archive reports saved, delete with the conversation, and offer a clear control.
- **Cost:** `lct_app/sites/anthropic.js` and `withOpenRouterPromptCache` in `lct_app/sites/openRouter.js` put a cache breakpoint on the per-request transcript, which is billed as a cache write and is not re-read; the system prompts are likely below the minimum cacheable length. Remove the user-block breakpoint and confirm `cache_read_input_tokens > 0` on two real consecutive calls before keeping any breakpoint.
- **Reporting:** with caching, Anthropic `input_tokens` excludes cached tokens, so the cost ledger records near-zero input; the streaming parser drops the cache fields; one branch reads the same field on both sides.
- **Tests:** 5 tests in `lct_app/src/services/serverless/sitesTieredGeneration.test.js` fail since this commit (they assume string message content; the new shape is valid). Update them without loosening what they check.
- Also: the cache key ignores M5 endpoint or engine, model and language; the whole file is hashed before the 20 MiB check; a hung IndexedDB open blocks the import with no status; leaving during the hash step does not cancel the upload that follows.

## 2026-11-27 — Left open by the round-3 review of the round-2 fixes (non-blocking)
- M5 live slice uploads are serial; a stalled slice holds later ones for up to its 60 s deadline. Consider a short concurrency limit.
- The source drawer does not pause its audio before unmounting (late events are now ignored).
- With an empty full transcript, a controlled `sectionMode="gemini"` cannot be shown.
- Settings: dragging text inside a field of a draggable row; preferences with a non-empty but invalid chain; a URL over 300 characters passes the address check but not the saved-preference check; the route-model test does not cover the status check; an empty route list while keys load.

## 2026-11-30 — Found while fixing live fact checks (pre-existing, non-blocking)

- **Stopping live checks can pay for a check twice.** A run stopped (a longer transcript, or a check turned off) after the Worker called the provider discards the reply, gives the claim back and asks again later; the analysis has the same shape. Next: decide whether a reply that has already arrived should be kept when its run is stopped.
- **The Worker sends one code (`attempt_limit`) for a used-up limit, pacing and full slots**, so on a Site with a limit the page cannot say which, and waits about five minutes even when the limit is used up (nothing is sent or spent). Next: separate codes.
- **"Shared generation capacity is unavailable … unresolved attempts may need owner review"** remains in `RecordingConversationMap.jsx` and `SitesTranscriptImport.jsx`; unfinished attempts release their slot by themselves after five minutes.

## 2026-11-29 — Found while fixing empty live M5 slices (non-blocking unless noted)

- **The speech server handles every request at background priority (pre-existing; affects the installed service).** Swifter's `HttpServerIO.start` defaults to `priority: .background`, and `main.swift` calls `server.start(port, forceIPv4: true)`, so the accept loop, every handler and the CoreML work started from them run at background QoS. [instrument] A stack sample of a stalled scratch copy shows handlers on `com.apple.root.background-qos` and the recognizer on `background-qos.cooperative`; the installed service's thread sits on the same queue. With the Mac's load average between 80 and 240 (other sessions' VM and test runs), a scratch copy stopped answering, `/health` included; in a back-to-back run at load ~80, normal priority gave 62/62 replies within 1.6 s (twice), the default gave one reply at 21.2 s. Impact: under load, live slices and imports stall and the watchdog can see a healthy server as down. Next step: pass `priority: .userInitiated`; own small PR.
- **Live speaker tracking labelled every slice "1" on the synthetic recordings.** With or without `session_id`, 6 s slices of the two-speaker and four-speaker recordings all came back as speaker `1`; whole files gave two speakers (also for the four-speaker one). Synthetic voices may be harder to separate than real ones, so this is unconfirmed for real recordings. Not changed here. Next step: measure on a real two-person recording before relying on live speaker labels.
- **A passage with no overlapping diarization interval gets no speaker**, and the adapter then labels it "Speaker 1", a different label from the tracked "1". 14 of 147 live segments (9 of 115 with Parakeet text) in the six-recording run. Pre-existing in `assignSpeaker`. Next step: fall back to the nearest interval.
- **Shared USD budget fails open on a mistyped setting.** `sharedBudgetPolicy` returns `enabled: false, valid: false` for a value such as `$10` or a window of `30d`, no caller reads `valid`, and `reserveSharedBudget` then admits everything. `10` and `720` are valid. Blocking only for whoever sets the variables: check that the status reports `limit_usd` after setting them. Next step: refuse generation, or report loudly, when `valid` is false.
- **Live text shares the whisper server's single slot.** A live recording occupies `:5095` for a fraction of each 6 s; a long job from another project on that server makes live slices fall back to Parakeet for its duration (reported per slice in `_text_fallback`, not shown in the app), and live slices can make that project see more 503s. Next step: decide whether the app should show when live text is degraded.
- **The live path has no browser-level test of slices after the first** until `eval_live_streaming.mjs` is run against a server carrying this change; the Swift server has no unit tests (see TECH_DEBT).
- **Full frontend suite on this branch, run locally 2026-11-29:** under Node 26.0.0 (the Mac's default; CI pins 24 and 20) 271 of 1,850 tests fail because Node's built-in `localStorage` shadows jsdom's (`Cannot read properties of undefined (reading 'clear')`). With `NODE_OPTIONS=--no-experimental-webstorage`, 1,844 pass and 6 fail, in two files the live-slice change does not touch or import: `publicDrive.test.js` (1, `listen EPERM`, the agent sandbox blocks local ports) and `sitesTieredGeneration.test.js` (5 assertion failures on the Anthropic route, e.g. "returns source-linked portable threads through anthropic"). Not checked on CI's Node or at `bcba7a5d` in isolation, so whether those 5 are real on this branch is open. Next step: run that file on Node 24.
- **Audio that diarizes as speech but never transcribes (music, a television) queues every slice for the retry at Stop**, so Stop re-uploads them all before finishing; the failed-upload retry has the same shape. No cap. Next step: decide a limit, or retry only the most recent few.
- **Merge gate not met for the later fixes on `fix/live-slice-whisper-text`:** Gemini (Antigravity) hit its quota until about 2026-12-03 and Grok returned 402 on 2026-11-29, so only the first version of that change had an independent-family review (see WORKLOG). Blocking for merging that branch; next step: re-run the review when either is available.
- **Deployment drift:** the LaunchAgent runs `.build/release/fluidaudio-stt` inside the `deploy/origin-main` checkout, whose source is `main` and does not contain the installed build's code; a `swift build` there would silently replace it. The installed build also lacks `integ/sites-combined`'s `Cache-Control: no-store` on `/health` (`05332a91`).

## 2026-11-29 — Found while installing the live-text build on the M5

- **A slow Whisper costs a live recording a minute of words.** On an overloaded M5 (load 135 to 226) Whisper ran past the 15 s limit three times in 79 slices and the 60 s pause after each sent 49 more to Parakeet: 77% of words, 5 empty slices. Impact: live text is only as good as the machine is free. Not blocking. Next: a shorter pause, or a single probe slice, measured under load.
- **Under that load the diarizer holds replies back**: one live slice's reply took 52 s while a whole-file import was being diarized. Not blocking. Next: measure the diarizer queue before choosing between a separate instance and skipping diarization for late slices.
- **Deployed page does not mark live slices**, so production recordings do not use live text until #291's frontend is published. Owner's call.

## 2026-11-25 — YouTube import: Cloudflare egress not yet verified (OPEN)

- **What:** the import reads YouTube from the Worker. From a residential address it works for all five videos of the owner's playlist; YouTube commonly refuses datacenter addresses. Not testable until the Site is published.
- **Impact:** if refused, every import shows `youtube_blocked` and the feature is unusable on the hosted Site.
- **Next step:** after publishing, import one public captioned video on the Site. If blocked, use the fallback in `docs/adr/2026-11-25-youtube-transcript-import.md` (a small service on the M5/Asus).
- **Also open:** map generation is measured to about 20 minutes; a 107-minute transcript (120 KB request) fits the size caps but its map quality and output cap are untested.

## 2026-11-30 — One badly formed map ends live mapping (OPEN, owner's call)

- **What:** `google/gemini-3.5-flash-lite` returned a map the Worker had to refuse in 7 of about 45 live map requests (`hierarchy/parent_missing` mostly, `node_evidence` once; small synthetic sample, one model). One refusal switches automatic updates off for the rest of the recording, by design, so in one run the map stayed at 511 of 1,817 characters, also after Stop.
- **Impact:** the likeliest cause of the owner's "Last map did not finish". Not measured for Claude.
- **Next:** owner's choice: ask again once or twice after `invalid_completion` before switching off (each retry is a paid call), and/or repair a missing parent in the Worker.

## 2026-11-30 — The M5's live speaker tracking hears two voices as one (OPEN)

- **What:** the first 60 s of the same synthetic recording (a man and a woman taking turns): two speakers when sent whole, one when sent as 6 s slices with a session id, also within a slice that holds both. Found with macOS voices; real voices not tested.
- **Impact:** live maps name one speaker, and turns merge (20 turns became 9).
- **Next:** measure with consented real voices before changing the tracker's thresholds. Not blocking.

## 2026-11-30 — A failed map attempt holds a concurrency slot for five minutes (OPEN)

- **What:** an attempt gets `completed_at` only when a reply is accepted, so a refused or invalid one counts as unfinished until it is 5 minutes old. Two failures close the Site key's two slots; six close a visitor's own.
- **Impact:** after a bad patch, map making is really refused (not only shown as unavailable) for up to 5 minutes. Deliberate for timeouts, where the provider may still be working; not needed when the provider has answered.
- **Blocker:** no. **Next:** owner's call whether an attempt the provider answered should free its slot at once.

## 2026-11-30 — Left open by the M5 as default on the tailnet (branch `claude/m5-live-default-short-consent-394cab`)

- **Saved orders that put Soniox first (DECIDED 2026-11-30, owner: "Yes, switch them").** An order saved before this change with Soniox first gets the M5 in front of it on the tailnet. One saved since is kept. An order with another engine first, such as `["openai","soniox"]`, is kept: its live recordings stay on Soniox.
- **Live recordings on the M5 still get Parakeet text (OPEN, not blocking).** The running `:5096` takes a live slice's text from Whisper only when the browser marks it (`live_slice=true`); PR #291 adds the mark and this branch does not have it. Impact: words missing from live transcripts, now on every tailnet device by default. Next step: land #291's browser change with or before this one.
- **The local network prompt and other browsers are untested (OPEN).** Nobody has clicked Allow on the real Site; Safari, Firefox, iOS and Android were not run. Expected: a browser that cannot ask from a Worker stays on Soniox. Next step: open the recording page on a phone on the tailnet after the next publish.

## 2026-11-29 — Found while making the M5 the live provider (branch `claude/m5-live-default-short-consent-394cab`)

- **The live Site is behind `main` and cannot say which commit it is (OPEN, owner).** Checked 2026-11-29 15:33 IST: `/api/cloud/version` is not served and the page has no `lct-build` stamp; the bundle has no M5 live code. Impact: moving the M5 first in Settings does nothing for live recording there, and at Soniox's shared limit recording fails or is audio only. Next step: publish `main` (AGENTS.md "Deployment"), then confirm `/api/cloud/version`.
- **Live M5 transcription loses words on Parakeet (OPEN, not blocking this change).** Measured 2026-11-29 by another session with synthetic voices: `:5096` (the server behind the `:5443` address) recovers about 75% of words from isolated 6 s slices and returns nothing for some slices, silently; Whisper on `:5095` loses none but has no tailnet HTTPS front. Impact: a transcript from the M5 can have holes that nothing marks. Next step: mark empty slices as gaps in `m5TailnetLiveSession.js`, or serve Whisper for live slices. Another session has uncommitted work on this file (`fix/live-slice-whisper-text`).
- **The page stayed on the M5 after Soniox's shared limit lifted (FIXED here).** `ConversationServiceStatus` reported the voice state only while it showed Soniox, so once the page moved to the M5 nothing checked Soniox again, and a page with the M5 first never learned that its Soniox fallback was closed. A small watcher now keeps the Soniox check running while another provider is shown (`SonioxLimitWatch`).
- **Start pressed before the Soniox status has loaded uses the M5 (OPEN, minor, pre-existing).** With Soniox first and the M5 second, `capabilities` is empty during setup or after a failed setup, so Soniox counts as unavailable and Start plans the M5. `requestRecording` does not wait for setup. Impact: the first recording after opening the page can go to the second choice. Next step: decide whether Start should wait for the check when Soniox is first.
- **"You are asked once in this browser" is not true when browser storage is blocked (OPEN, minor).** The answer cannot be remembered, so the dialog appears each time. Next step: drop that line when storage is not writable.
- **A Soniox start that fails does not move on to an enabled M5 (OPEN, product choice).** Only the M5 hands over (to Soniox, when the dialog named it). Settings now says so. Next step if wanted: name the M5 as a fallback in the dialog and try it when Soniox authorization is refused.
- **Candidate cause for the intermittent leave-warning test failures (OPEN, read from code, not measured).** Another session logged them the same day on `fix/release-test-timeout`; this branch saw the same two Explore tests and "confirms replacement after transcript-only failure" fail once in a loaded full run and pass when run alone. All three assert that `window.confirm` is called, and the page asks only while `archive.status.state !== 'saved'` (`warnBeforeLeaving` and `requestRecording` in `SitesNewConversation.jsx`). The tests record with the default "save in this browser" setting and a mocked store that resolves at once, so on a slow machine the archive may already be `saved` when the click lands, and no warning is due. If that is the cause the guard is not being skipped; the tests should record in ephemeral mode or wait on the status they assume. Next step: log `archive.status.state` at the click under artificial delay.
- **An open page did not see a provider order changed in another tab (FIXED here).** Saved keys were already shared between tabs by `BroadcastChannel`; the preference order was read once when the page loaded, so a recording page left open kept using the old order until reload. `SitesRuntimeProvider.jsx` now follows the browser's `storage` event.

## 2026-11-30 — Found while adding "Download audio" to the map view (branch `claude/map-view-download-audio`)

- **An M5 recording can lose its last slice and still say complete (OPEN, pre-existing).** `m5TailnetLiveSession.js` drops the recorder's data when it does not arrive within 5 s of Stop, and then emits the audio as complete with stage "stopped"; the map view repeats that. Next step: a timeslice on the recorder, planned with pause and resume.
- **A private-cloud copy still plays this device's audio (OPEN, pre-existing, product choice).** `useLocalConversationAudio` is off for public copies only; a private copy with the same conversation id plays the local recording. Downloads are off in both. Next step: decide whether private copies should.
- **Private storage takes 2 MiB per file (OPEN, owner).** A joined recording passes that after about two minutes. It is said before anything is sent, and the separate parts still fit. Next step: raise the limit, or say "up to two minutes" on the page.
- **Safari's MP4 parts come as a zip (OPEN).** They cannot be joined without an MP4 remuxer or decoding. Next step: only if someone records in Safari.
- **In Files & export, the only part's player stops when a second part arrives (OPEN, minor).** The view changes from one player to one download. Next step: none planned.
- **`SettingsLayout.test.jsx` "returns to the page the visitor came from" failed once in a loaded full run (OPEN, pre-existing).** It waits a fixed 20 ms for `popstate`; it passes alone and in the later full runs. Next step: wait for the path instead.

## 2026-11-29 — Key lines: ranking limits left as they are (PR #280; the rule is the owner's)

From a fresh reviewer's read of `4167a501`, relayed by the coordinating session. None is changed in #280.

- **Scripts without spaces.** Words are split on spaces, so a Chinese, Japanese or Thai sentence counts as one word and is dropped as filler; a map in such a language shows no key lines. Reproduced with a Japanese sentence. Next step: `Intl.Segmenter` for counting and overlap, or a character threshold; the owner chooses.
- **Spread beats salience.** The first pass skips any line within two turns of a chosen one, so two asides further away can take the places of two core lines next to the strongest. Reproduced. It follows from the approved rule (spread on the first pass, fill only when short). Next step: the owner decides whether spread should apply only among lines of equal salience.
- **Weak line on the sample.** The second arc of `overlapping.threads` leads with "So, should I move to the next question or?". It has nine words, so it is not filler. Reproduced on the sample. Next step: owner, with the two above.

## 2026-11-29 — Landscape model problems already on main (found in the review of PR #280)

Measured on this branch with main's `buildSpatialLandscape` bundled on its own (Node 26, machine at load about 78). Blocker: no. Not changed in #280.

- **Hostile utterance rows crash the viewer.** `utterances.map((u) => String(u.id))` throws on a `null` row and on an id whose string conversion throws (both reproduced). Same class as the 2026-11-27 entry on crafted `.threads` files, and the same next step: reject them in the validator.
- **A long chain of uncited nodes is quadratic.** `descendantCitations` walks the whole chain again for every node: 2,500 nodes took 1.7 s, 5,000 took 7.3 s and 10,000 took 32.7 s, with only the last node citing anything. The reviewer measured 26.6 s at 20,000; mine was not run to the end. A chain whose every node cites takes 0.15 s at 20,000. Impact: a crafted or degenerate file freezes the tab. Next step: collect citations bottom-up once.
- **`formatVisitClock(1e12)` gives `277777777:46:40`.** Reproduced. An absurd time in a file shows as an absurd clock. Next step: treat times beyond some limit (say 24 h) as no time, here or in the validator.

## 2026-11-29 — Drilling into a landscape card drops keyboard focus (already on main)

- **What:** pressing Enter on a card's title or "N inside" replaces the cards, so focus falls to the page body; Escape back up leaves it there too. Seen in the browser on #280's branch; `drillInto` and `stepUp` are unchanged there.
- **Impact:** a keyboard or screen-reader user starts again from the top of the page after every step. Blocker: no.
- **Next step:** after a drill, focus the first new card's title; after a step up, the card drilled from.

## 2026-11-29 — Key lines: limits left after the collapse (PR #280)

Reported by a fresh reviewer of `82ad73e2` through the coordinating session, unless marked seen here. None blocks; none is fixed in #280.

- **Hover to no hover.** If a device flips to `hover: none` while focus is on a key line, the lines go behind the closed button and focus is lost. Next step: open that card's button when its card holds focus.
- **Arrow-key paging drops focus.** Paging past the last card replaces the focused card (already on main, the same class as drilling in, above). Next step: the one named there.
- **Phones: an opened card stays open** after paging away and back; only the button closes it. Next step: owner, whether paging should close it.
- **Held top on a short window.** At 1280x700 holding the top can push an opened card's last rows below the fold where centring would have fitted them. Next step: let the top rise by only as much as the card needs, and only for keyboard opens.
- **Opening the source panel moves the stage**, because its width changes and the held top lets go. Seen here. Next step: none unless it bothers someone; the cards reflow at the same time.
- **`useHeldTop` reads the computed style on every render** while nothing is held. Cost not measured. Next step: read it in the handlers that open a card.
- **Safari's computed `margin-top` for an `auto` margin** may be a length or `auto`; if `auto`, the pin does nothing and the title moves on hover. Not checked. Next step: measure `offsetTop` against the container instead.
- **The pager label wraps to one word a line on a phone** ("1–3 / of / 4" in four rows at 375 px). Seen here; the footer is main's.

## 2026-11-29 — Key lines: two limits found in the review of `6358fa21` (PR #280)

Both reported by a fresh reviewer through the coordinating session and reproduced here in Chromium (Playwright, a temporary map). Neither blocks; neither is fixed in #280.

- **A jump off the card right after a control removes itself leaves it open and pinned** until the pointer next crosses the cards. Click "+2 visits", then move straight off the card: the reviewer saw 6 of 6 stuck at 0 ms, 2 of 6 at 10 ms, 0 of 18 at 30 ms or more and 0 of 12 for a glide; here 6 of 6 at 0 ms, 1 of 6 at 10 ms, 0 of 6 each at 30 and 100 ms. Cause (reviewer's, consistent with the code): the `mouseout` goes to the detached button, so React fires no `mouseleave`; `pointed` in `useActiveCards.js` stays stale and `focusIsOn` restores it. Main misses the same event, where it only changes opacity. Next step: check the pointer's real position, or `:hover`, when a removal is noticed.
- **Opening a card above the pointer moves what it is on.** Stacked at 500 px with the pointer on the second card, ArrowLeft, or focus on the first card's title, opens the first card and moves the second's title down 237 px (408 to 645 here). Kept space covers closing only, and the held top only the stage. Next step: scroll the stage by the same amount, or leave it: the reader pressed a key to go there.

## 2026-11-30 — The import page's consent sentence overstates when content moves to another provider (from PR #281; found while combining ten PRs)

- **What:** "If a provider refuses a request, the same content goes to the next one listed." The Worker does that only for HTTP 401, 403, 404 and 429 (`providerFallback`, `sites/openRouter.js`), passes over routes that share a refused key, and on the Site's key may try another model of the same provider, which the sentence does not name. Reported by Codex (commit hook), read in the code here, not run.
- **Impact:** a person agrees to something close to, but not exactly, what happens. `main` said nothing about it before. Not a blocker.
- **Next step:** owner's wording. The sentence could say "may go to another listed provider or model".

## 2026-11-30 — A sliver left by a microphone that ends by itself is still reported as a gap (review of PR #304; OPEN, minor)

- **What:** when the track ends (unplugged, permission withdrawn) the browser stops the recorder itself, so `recordedMs` is never set. If that slice is under 300 ms and the server refuses it, it is retried and counted as a gap, as before #304. Found by Grok, read in the code, not run.
- **Impact:** a false "could not be transcribed" beside the message that the microphone stopped. No audio or words are lost.
- **Next step:** if it bothers anyone, take the time in the `ended` handler.

## 2026-11-30 — Left open by pause and resume (branch `claude/pause-on-leave-resume`)

- **Pins and the live checks that are on are not stored (OPEN, minor).** They are gone when the page is left. Next step: store them with the recording.
- **A slice whose reply was cut off is sent again on Resume (OPEN, by design).** The words appear once. The server works twice for one slice.
- **Soniox's last unconfirmed words may be cut mid-word when the page dies (OPEN, minor).** They are kept as they were.
- **The page moves between two saved conversations only by a reload (OPEN, pre-existing).** `/new?local=A` to `/new?local=B` keeps showing A, because the page reads the store only while it has no recording.
- **Reopening a finished recording may save its map again (OPEN, pre-existing).** A map that is not marked complete is completed and stored on opening. Paused recordings are not touched.

## 2026-12-01 — A map whose node names a missing parent is refused and paid for (OPEN; found by the 2026-11-30 live test)

- **What:** most of the 7 badly formed maps of about 45 were `hierarchy/parent_missing`. `generationReferenceRepair.js` repairs a consistent prefix or suffix drift only, so the whole map is refused over one link.
- **Impact:** each is a paid call with nothing to show. Live updates now ask again by themselves (branch `fix/retry-badly-formed-map`), on the visitor's own keys; imports and the Site's key do not. Not a blocker.
- **Next step:** owner's call, since it changes what the map may contain: drop or re-file a node whose parent does not exist, and say so in the audit signals. Measure on Claude first; its rate is not known.
- **Also:** every try, failed ones included, uses one of the 30 AI requests a run of the 4175 preview allows.

## 2026-11-30 — Flagging a card does nothing in a map whose nodes are stored in nested lists (OPEN, minor, pre-existing)

- **What:** `recordUserFlag` (`services/cloud/mapAudit.js`) looks for the node in the top level of `graph_data`. `.threads` files may hold lists inside it (`flattenThreadsGraph` reads both), and then it throws "That node is not in this map.", which `handleFlagNode` in `ThreadsViewer.jsx` swallows. Seen in Chromium while writing a test for something else.
- **Impact:** "Flag misfiled" and "Flag irrelevant" look as if they worked; nothing is recorded or said. Maps this Site generates are flat.
- **Next step:** look in the flattened graph, and show a message when the flag cannot be recorded.

## 2026-12-01 — A recording that ends with a gap gets no last map by itself (OPEN; found by the streamed-audio test of the retry)

- **What:** `complete` needs no transcript gap (`SitesNewConversation.jsx`), and automatic updates run only while recording or once complete. After Stop with a lost slice the pill stays at "N new words · Map now".
- **Impact:** the last words are unmapped until someone presses Map now. They are saved. Seen with the Mac overloaded (load 200, the M5 server 6 to 17 s per 6 s slice). Not a blocker; a retry already promised does run.
- **Next step:** let one last automatic map run after Stop whether or not there was a gap; the map already says "partial transcript".

## 2026-12-01 — Live checks send the transcript to the own-key providers without naming or asking them (OPEN, owner decision)

- **What:** in `SitesNewConversation.jsx`, switching on contradictions or assumptions posts the whole transcript, and switching on facts posts the claims (and the transcript too when the map has no claims yet, `liveChecksRunner.js`), to every map provider in the order that uses the visitor's own key. The switch names no provider, and an answer of no to maps does not reach it. Found by the review of `fix/ask-before-map-words`, reproduced in a unit test; the code is older.
- **Impact:** words of other people go to a company nobody agreed to. It takes a deliberate press, but of a button that says nothing about sending. The Privacy page and the Site README now say it.
- **Next step:** ask there as for maps, or let the switch follow the answer for maps. Drafts #309 and #313 work on the same code.

## 2026-12-01 — A unit test of the recording page fails when the computer is slow (OPEN, test only, pre-existing)

- **What:** `SitesNewConversation.test.jsx` "confirms replacement after transcript-only failure…" presses Start before the conversation has been saved in this browser, and expects the question about unsaved audio. Under load the save wins and nothing is asked. It failed once in three full runs; on `main` `5adb8b65` it fails every time with a pause of 1.5 s before the press.
- **Impact:** a red unit job that says nothing about the change under test.
- **Next step:** hold the save open in that test (`fixture.write`), as its neighbours do.

## 2026-12-16 · Linked worktree push and test environment

A release fixture running from pre-push inherited the linked worktree's Git directory. Its synthetic commit moved the feature branch. The original tip was restored and verified. The regression test checks the child repository and remote tip without committing through a leaked directory.

The Mac and Windows checkouts also had OpenAI 1.54.0 with HTTPX 0.28.1. Client construction fails before the egress test reaches its assertion. For an isolated check, use the version in lct_python_backend/requirements.txt (2.16.0). Keep shared runtime upgrades separate. The original dependency mismatch remains a blocker for checks in those unrefreshed environments.

## 2026-12-18 · #344 release checks and #339 overlap

The previously open destination, mixed order and paused language checks
failed in seven synthetic tests on ff002c99. The local repair adds origin
binding, refusal-only fallback, language persistence and a size guard.
Device pairing, playback and reconnect still require acceptance.
The #339 desktop capture branch contains remote-slice diarization, voice
samples, pause and resume, and local mixed WAV retrieval absent from the
#344 capture stub. Preserve #339 separately. Integrate that work only with
the new authenticated transport and explicit recording consent intact.

## 2026-12-18 · Device check blocked by unavailable TalkMap listener

The M5 Serve route for port 5449 was configured for local port 8789.
Loopback refused connections and health and preflights returned HTTP 502.
Recheck the running TalkMap build and Local Pull Bridge before attempting
pairing. Do not infer CORS or credential behavior from a gateway failure.
