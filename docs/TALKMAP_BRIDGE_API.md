# TalkMap bridge API for the Threads web app

Scope · Browser operations in [#344](https://github.com/anantham/live_conversational_threads/pull/344)
at `5c898856`, compared with TalkMap source `078f2f5` on 17 December 2026.
This is a source contract. Verify the installed build separately.

[Pair an iPad](IPAD_SETUP.md) · [Trust boundary](adr/ADR-074-talkmap-bridge.md) ·
[Export and recovery](adr/ADR-075-shared-library-export.md) · [Inference](adr/ADR-076-multilingual-inference.md)

## Request boundary

Use the validated HTTPS origin on the trusted tailnet (normally port 5449).
The Mac’s local listener normally uses HTTP port 8789. Browser requests include
an Origin. TalkMap checks it before authentication. Allowed origins include
the production Site, configured web origin, HTTP localhost and qualifying
HTTPS origins on its trusted tailnet. An accepted OPTIONS preflight returns
204. An unrecognized browser origin returns 403 (`origin_not_allowed`).
The allowed methods are GET, POST, PUT, PATCH, DELETE and OPTIONS. The allowed
request headers include Content-Type, Authorization and Range.

Send `Authorization: Bearer <bridge-token>` on remote data requests. Never put
it in a query string. A Mac with no token configured allows direct local access
but refuses proxied or remote data requests. Once configured, the token is
required even for local data requests. Named routes below use JSON unless noted.
The examples are invented. Response examples show relevant fields only.

### Probe before relying on capabilities

`GET /health` may answer without credentials. Example remote response before pairing:

```json
{"ok":true,"service":"TalkMap","version":"0.4.0","authRequired":true,"authenticated":false,"capabilities":["shared_library_rw","ollama_proxy","stt_proxy"]}
```

Check service and authentication, then query the relevant capability. An
authenticated response can include the default model and recording state.
401 on protected routes means missing or rejected authorization. Neither a
successful preflight nor a successful probe proves a working engine.

## Shared sessions

Paths below start with `/api/v1`. Use the returned ID in paths. Use a UUID
for new writes. A missing or invalid UUID can cause the server to assign one.

| Method and path | Request | Success |
| --- | --- | --- |
| GET /sessions | No body | 200, `{"sessions":[...]}` ordered by latest update. Rows include id, title, startedAt, updatedAt, durationSeconds, hasAudio, hasThreadsFile and counts. |
| GET /sessions/{id}.threads | No body | 200, artifact JSON. Validate it before opening. |
| GET /sessions/{id}/audio | Optional single byte range, e.g. `Range: bytes=0-99` | 200 full media or 206 partial with Content-Range. The current Browse view fetches a file for playback. |
| POST /sessions | A map bundle with top-level id, or minimal session JSON below | 201, session receipt. Reusing the ID can replace the session. |
| PUT /sessions/{id}/audio | Raw bytes with audio Content-Type | 200, audio receipt. Use the ID returned by POST. |
| PATCH /sessions/{id} | `{"title":"Practice run"}` or a notes string in the notes field | 200, ok and id, plus title for a rename. |
| DELETE /sessions/{id} | No body | 200, ok, id and `trashed: true`. Moves the shared files to Mac Trash. |

### A two-request export

First POST the complete session description. The minimal form has no map.

```json
{"id":"11111111-2222-4333-8444-555555555555","title":"Practice run","utterances":[],"threads":[],"metadata":{"started_at":"2026-12-17T08:00:00Z","source":"lct_web"}}
```

Check the session receipt’s ok flag and UUID, allowing case differences.

```json
{"ok":true,"id":"11111111-2222-4333-8444-555555555555","hasAudio":false}
```

Then PUT the complete audio, for example 8192 bytes of audio/webm.
Check ok, the exact returned ID and the number of bytes sent.

```json
{"ok":true,"id":"11111111-2222-4333-8444-555555555555","bytes":8192,"format":"webm"}
```

The Mac maps MP4/M4A to m4a, WebM to webm, Ogg to ogg and other types to wav.
The request reader uses a 64 MiB body completion threshold. Browser export
checks both request sizes before writing. Other clients must also guard
against premature completion of larger uploads. Keep the local recording
and check receipts and playback. A missing session receipt precludes a blind
POST retry. A confirmed session permits an explicit audio-only retry.

## Speech and maps

| Method and path under /api/v1 | Exchange |
| --- | --- |
| GET /stt/status | Check individual flags in `{"ok":true,"engines":{"sravaani":{"ready":true},"fluidaudio":{"ready":true}}}`. |
| POST /stt/transcriptions?language=ml | Multipart file, response_format=verbose_json, live_slice=true and language=ml. The proxy forwards the engine response, e.g. `{"text":"sample"}`. |
| GET /llm/models | `{"ok":true,"defaultModel":"example","models":["example"]}`. An empty list does not verify inference. |
| POST /llm/chat | Non-streaming OpenAI-compatible messages. The Mac supplies its default model if omitted. The browser validates the returned map separately. |

Example chat request and illustrative transport response, without a valid map:

```json
{"model":"example","stream":false,"response_format":{"type":"json_object"},"messages":[{"role":"user","content":"Return an empty JSON object."}]}
```

```json
{"choices":[{"message":{"role":"assistant","content":"{}"}}]}
```

The bridge offers no Calendar event lookup for the web recorder. A Google
login to the Site does not authorize Calendar access. Separate Mac recording
instructions are in the [setup guide](IPAD_SETUP.md).

## Live capture (`capture_id_v1`)

Status · Required by the Site since 22 December 2026 (#344). **Not yet in TalkMap**: until a
TalkMap build lists `capture_id_v1` in `/health` `capabilities`, the Site refuses live capture
through the Mac with "Update TalkMap" and sends no capture command. Library, export, maps and
speech routes above are unaffected. This section is the contract for the TalkMap change.

Why: several browsers can drive one Mac. Without an ID on each command, a Stop from an old page
could end a newer capture, a lost Start reply could leave the Mac recording with no warning, and an
old page could read a newer capture's audio.

### Routes

The routes are new on purpose (`/api/v2/capture/...`). A TalkMap that predates the protocol, or that
was replaced by an older build after `/health` answered, returns 404 instead of running an unscoped
start or stop. The legacy `/api/v1/session/*` HTTP routes must not stop, read or replace a capture
started through `/api/v2/capture` (answer 409 `capture_owned`). The Mac's own Stop control (menu bar
or window, not HTTP) always stops any capture: it is the emergency stop the Site points people to.

Authority: every client holding the bridge token may read and stop any capture. IDs target a
capture; they do not authorize. TalkMap authenticates every request (except an allowed-origin OPTIONS preflight, which is answered 204 as described at the top, and whose error replies also carry the CORS headers), including on loopback once a
token is configured.

Open item (needs both sides; not closed by this PR): a Start pressed on the Site before the
Mac's own Stop, whose `/health` read lands after it, gets the new epoch and starts. Closing it
needs the Site to hold an epoch read before the person's click and TalkMap to refuse it after its
own Stop (the `stopped_on_mac` path already does this for any epoch the Site holds).

Open item (needs TalkMap; not closed by this PR): a page closed or reloaded after TalkMap
accepted its Start, before the page learned of it, leaves a recording no page tracks. The
operation's 60 s expiry stops a later Start, not the recording. The Mac's own Stop always ends
it; a renewable recording lease (TalkMap stops a capture whose page has not polled for N
minutes) would bound it without a person.

Terms · `captureEpoch`: `/health` lists it beside `capture_id_v1`; it changes (durably) whenever
the Mac's own Stop control is pressed, which also cancels every ID issued before. A Site that read
the epoch before that press can get no new start ID. · `operationId`: issued by the Mac for one Start (`POST /api/v2/capture/operations`), valid
for 60 seconds by the Mac's clock, and used up by the first Start that names it, accepted or refused. `sessionId`: one
capture's ID; unique across restarts (a UUID is fine), never reused, matching
`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`, compared exactly. `operationId` and `captureEpoch` are JSON strings
with the same grammar. Tokens in `finalTokens`/`partialTokens` are objects `{"text": string (with its
own leading space, as spoken), "speaker": "Me" | "Remote" | another label, "startMs": number | null,
"endMs": number | null}`; times are JSON numbers of milliseconds from this capture's start, `null`
when unknown. Only `"Remote"` (exact case) words are eligible for replacement by diarization. In a meeting
capture, every word heard on system audio carries `"Remote"` and every microphone word `"Me"`;
the archive holds both. An `in_person` capture records the microphone only: no system audio is
captured, transcribed, sliced or kept in the archive (`remoteSliceCount` stays 0). Acceptance:
with a synthetic tone on system audio and silence on the microphone, an `in_person` archive is
silent and has no Remote slices. Times in snapshots are milliseconds from
the capture's start.

| Request | TalkMap must |
|---|---|
| `GET /health` | List `"capture_id_v1"` only when everything here holds. A refused token gets 401 here and on every other route (the Site then asks the person to pair again rather than reporting the Mac offline, and warns during a capture). |
| `POST /api/v2/capture/operations` `{"mode":…,"captureEpoch":"<from /health>"}` | 200 `{"ok":true,"operationId":"<id>","expiresInMs":60000}`. 409 `stopped_on_mac` if `captureEpoch` is not the current one. Operation IDs are never reused, across restarts included. The ID is refused by any Start after it expires, was cancelled, or was used. |
| `POST /api/v2/capture/start` `{"mode":"meeting"\|"in_person","operationId":"<id>"}` | 200 with the snapshot, `operationId` echoed, `sessionId`, `isRecording: true`. 409 `{"ok":false,"error":"capture_active","sessionId":…}` if any capture records (never replace one). 409 `operation_cancelled` if the ID is expired, cancelled, used or was never issued. Any Start uses up its ID, so a refused Start replayed later is refused again (the Site reconciles an `operation_cancelled` refusal with operation Stop, because a replay of a Start that recorded and has stopped gets it too). A repeated Start whose capture is recording gets that capture's snapshot again, never a second capture; this check comes first. Then a used, expired or cancelled ID gets `operation_cancelled`, before any `capture_active`. 400 `invalid_request` for a malformed body. A refusal never carries `isRecording: true` or this operation's ID with a `sessionId`. |
| `GET /api/v2/capture/operations/{operationId}` (state `issued` before any Start) | `{"operationId","state","sessionId"?,"isRecording"}`; `state` is `pending` (accepted, capture not yet published), `recording` (with `sessionId`), `stopped` (with `sessionId`), `cancelled` (never recorded). 404 `operation_unknown` if never issued, or issued but its record is gone (the Site treats 404 as "unknown", never as "did not record"). Used after a lost Start reply. |
| `POST /api/v2/capture/stop` `{"sessionId":"<id>"}` | Stop that capture if it records. For any capture the Mac still has: 200 with its final snapshot (`sessionId`, `isRecording: false`, `finalTokens`), also when another capture is recording now and when repeated. A capture the Mac no longer has: 410 `{"ok":false,"error":"capture_unknown","isRecording":false}`. Never stops another capture. |
| `POST /api/v2/capture/stop` `{"operationId":"<id>"}` | Afterwards that operation can never record: recording → stop it; pending or issued → cancel it; never issued → record it as cancelled (`started:false`); issued but its record is gone → `started:null`, and every later Stop for it also answers `null`; off → nothing. The Mac must be able to tell "never issued" from "forgotten" (for example IDs carrying a durable issue counter). Always 200 `{"operationId","isRecording":false,"started":true\|false\|null,"sessionId"?}`, where `started` says whether it ever recorded (`null` only when the Mac no longer knows; the Site then treats it as possibly recorded). |
| `GET /api/v2/capture/sessions/{sessionId}/snapshot` | That capture's snapshot (`sessionId`, `operationId`, `isRecording`, `revision`, `finalTokens`, `partialTokens`, `elapsedMs`, `remoteSliceCount`, `sliceDurationMs`), also after it stopped (the final one). A terminal snapshot (`isRecording: false`, including Stop replies) has every word in `finalTokens` and an empty `partialTokens`. `revision` is a JSON integer from 0 to 2^53−1 on every snapshot (Start, poll and Stop replies alike) and increases with every change, also across restarts. 410 `{"ok":false,"error":"capture_unknown","isRecording":false}` once deleted. |
| `GET /api/v2/capture/sessions/{sessionId}/audio` | That capture's whole WAV in this exact layout (slices too): `RIFF` size = file size − 8; one `fmt ` chunk with integer PCM (format tag 1, 1-8 channels, 8/16/24/32-bit, 8-192 kHz, block align = channels × bytes per sample, byte rate = rate × block align); then `data` as the last chunk, its header within the first 64 KiB, a non-empty whole number of frames (padded to even length); optional chunks only between them, status 200 (never 206 without `Range`), header `X-TalkMap-Session-Id: <id>`. 410 once deleted. The whole file stays under 4 GiB: TalkMap records the archive at most 48 kHz stereo 16-bit (about 6.2 hours fit) and, before the next part would no longer fit, ends the capture itself, so every archive is representable. That ending is a normal one: snapshots and Stop receipts stay `ok: true` (never `ok: false`), with `isRecording: false` and `"endedReason": "archive_full"`, and the archive is saved as usual. The same holds for every capture that ended for any reason and is still kept (a device lost, the Mac's own Stop): its snapshots and Stop receipts are `ok: true` with `endedReason` naming the cause (`"stopped_by_client"`, `"stopped_on_mac"`, `"archive_full"`, `"device_lost"`; any other value is shown as reported); `ok: false` is only for a request that was refused or failed. Every JSON reply carries `Content-Type: application/json`; the Site ignores a snapshot or Stop receipt without it (a proxy's page is not a receipt). |
| `GET /api/v2/capture/sessions/{sessionId}/remote-slices/{i}` | Slice `i` of that capture, same rules. `sliceDurationMs` is a number from 1000 to 60000 (without it no slice is used). Slice `i` starts at `i × sliceDurationMs` in the capture's own time and holds only the Remote (system audio) channel. It is published (counted in `remoteSliceCount`) only once complete and never changes; all slices are `sliceDurationMs` long except the last. |

Durability: capture ownership and operation records live in one store per Mac that survives
restarts; a server that cannot read it must not list the capability. Keep an operation's link to
its capture for as long as that capture records. Keep cancelled and used
operation IDs at least until they would have expired anyway (60 s after issue); after that the
expiry alone refuses them, so a delayed Start can never outlive its cancellation. Run start, stop and the Mac's own capture transitions one at a
time, including between accepting a Start and publishing its snapshot. Keep a capture's snapshot,
audio and slices at least 60 minutes after it stops, and until the next Start. Expose
`X-TalkMap-Session-Id` in `Access-Control-Expose-Headers`, or browsers cannot read it and the Site
discards the media. Errors keep the `{"ok":false,"error":…}` shape.

### What the Site does (`lct_app/src/services/cloud/talkMapLocalLiveSession.js`)

- Before each Start it reads `/health` and requires the capability and that this token is accepted
  now (a remote Mac never counts as authenticated without a token; loopback without a token only if
  TalkMap says `authRequired: false`).
- It asks the Mac for a start ID, so whether a delayed Start can still run depends only on the
  Mac's clock.
- One Start runs at a time. Anything this page could not confirm as off (an operation or a capture)
  is stopped first; if that is not confirmed, the new Start is refused. Cancel during this wins.
- A Start counts only on 200 with `ok` not false, the echoed `operationId`, a valid `sessionId` and
  `isRecording: true`. Once Start is sent no reply is taken as "nothing started": a conforming Mac
  answers a replay of a Start that recorded with its snapshot or `operation_cancelled`, but a token
  rotated since (401/403) or a proxy (404, 5xx) can answer too, and the Site also reconciles
  `capture_active` defensively. Every such reply is reconciled: adopted only if the
  operation is `recording`; otherwise stopped by operation. "Did not start" is said only on
  `started: false`; otherwise "it may have recorded briefly".
- Pause, Stop and the archive count only on a session stop receipt above (200 for this ID with
  `isRecording: false`, or 410 `capture_unknown`). Otherwise it stays "recording" with "TalkMap may
  still be recording"; Stop may be pressed again. A receipt without tokens keeps the last transcript.
- Cancel sends one stop scoped to the capture (or operation) and warns until confirmed; Stop retries
  it; a late reply never changes a newer recording's status. A cancelled or stopped conversation's
  words and audio never carry into the next one.
- Polls never overlap, skip a snapshot whose `revision` is older than one shown, and ignore
  replies from before Stop. A stopped or unknown capture stops polling, updates the words only
  (no audio is fetched or sent, and slice work already queued is aborted) and asks the person to
  press Stop; Stop queues that work again.
- After Stop it fetches the recording first, then gives unfinished diarization two minutes.
- A snapshot `revision` is required once the accepted Start carried one. Slice counts must be
  whole numbers from 0 to 2400 and slice lengths 1-60 s, or nothing is scheduled.
- Media must be status 200, name this capture, and be a whole integer PCM WAV (`fmt ` before `data`, `data` the last chunk and within the first 64 KiB, consistent sizes and fmt,
  and a non-empty, frame-aligned data chunk). Anything else marks the part missing and the recording incomplete.
  Resume places the next part after the recorded audio's length. A resumed part that may have
  recorded but was not saved is listed as missing.
- Diarization replaces whole slices, never single words: a slice's TalkMap Remote words give way to
  the M5's segments for that slice only when every one of them (placed by its middle; a word with only a start at
  it; a word with only an end just before it (0.001 ms), so in the slice that end closes; a word with none at the end of the word before it) is timed, has its middle inside one span the M5 heard,
  and lies within that span (give or take 100 ms for a token that is one plain word in a
  space-separated script, apostrophes allowed; any other token must lie fully inside it). Any
  non-`"Me"` word not replaced (final or partial) keeps every slice it touches TalkMap's, whether
  or not that slice was diarized; `"Me"` words never affect which slices are replaced. A slice also stays TalkMap's while it holds an
  untimed word, a word under a label other than `"Me"`/`"Remote"`, or a word TalkMap has not
  finalized (`partialTokens`). Otherwise TalkMap keeps the whole slice. TalkMap's kept words are never reordered;
  the M5's segments are merged in by time (a tie goes to the TalkMap word). Slice jobs from a
  cancelled or earlier capture send nothing.

Acceptance for the TalkMap change: two synthetic browser clients; a delayed old Stop after a new
Start; a lost Start reply (before and after the capture is published); Cancel before Start runs; a
restart between Start and its reply; a Start delivered after its ID expired; a refused Start replayed;
audio, slice and snapshot reads after a newer capture began and after media expired; the Mac's own
Stop control during a v2 capture. The Site's double for this contract is
`lct_app/src/services/cloud/talkMapCaptureProtocol.test.js`.

## Failure handling and source

400 can mean invalid JSON, an invalid session ID or empty audio. 404 can mean
a missing artifact or audio. 416 indicates an unsatisfied range. 500 can
indicate storage failure. 502 can indicate an unavailable local engine.
Proxies may also return upstream errors. A timeout is not proof of no write.
Avoid logging authorization headers, titles, transcripts and audio.

Compare the [browser client](../lct_app/src/services/cloud/talkMapLocalLiveSession.js),
[export hook](../lct_app/src/hooks/useM5SessionSync.js) and
[Ollama client](../lct_app/src/services/cloud/m5OllamaClient.js) with the Mac sources in
`talk-map/Sources/TalkMapCore/` at local commit `078f2f5`. The router is
`SiteSyncService.swift`. The access, storage and proxy code is in
`BridgeSecurityAndLibrary.swift`. Both files match the earlier `ef16422` revision.
