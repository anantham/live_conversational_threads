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
start or stop. Keep the legacy `/api/v1/session/*` routes for the Mac's own UI, but they must not
stop, read or replace a capture started through `/api/v2/capture` (answer 409 `capture_owned`).

Terms · `operationId`: a UUID the browser makes for each Start; single use. `sessionId`: one
capture's ID; unique across restarts (a UUID is fine), never reused, matching
`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`, compared exactly.

| Request | TalkMap must |
|---|---|
| `GET /health` | List `"capture_id_v1"` only when everything here holds. |
| `POST /api/v2/capture/start` `{"mode":"meeting"\|"in_person","operationId":"<uuid>"}` | 200 with the snapshot, `operationId` echoed, `sessionId`, `isRecording: true`. 409 `{"ok":false,"error":"capture_active","sessionId":…}` if any capture records (never replace one). 409 `operation_cancelled` if that operation was stopped first. A repeated `operationId` never starts a second capture: if it is recording, answer its snapshot again; otherwise 409 `operation_cancelled`. 400 `invalid_request` for a missing or malformed `operationId`. |
| `GET /api/v2/capture/operations/{operationId}` | `{"operationId","state","sessionId"?,"isRecording"}` with `state` `pending` (accepted, capture not yet published), `recording`, `stopped`, `cancelled`. 404 `operation_unknown` if never seen. Used after a lost Start reply. |
| `POST /api/v2/capture/stop` `{"sessionId":"<id>"}` | Stop only that capture: 200 with its final snapshot (`sessionId`, `isRecording: false`, `finalTokens`). Repeating it for a capture already off: the same. If another capture records, change nothing: 409 `{"ok":false,"error":"capture_mismatch","activeSessionId":"<other>"}`, which guarantees the requested capture is off. |
| `POST /api/v2/capture/stop` `{"operationId":"<uuid>"}` | Afterwards that operation can never record. Recording → stop it; pending → cancel it; unknown → record it as cancelled; already off → nothing. Always 200 `{"operationId","isRecording":false,…}`. No mismatch reply: another capture running says nothing about this operation. |
| `GET /api/v2/capture/sessions/{sessionId}/snapshot` | That capture's snapshot (with `operationId`, `isRecording`, `remoteSliceCount`, `sliceDurationMs`), or 409 `capture_mismatch` when it is not the current capture. |
| `GET /api/v2/capture/sessions/{sessionId}/audio` | That capture's whole WAV, status 200 (never 206 for a request without `Range`), header `X-TalkMap-Session-Id: <id>`. 410 `media_unavailable` once deleted. |
| `GET /api/v2/capture/sessions/{sessionId}/remote-slices/{i}` | Slice `i` of that capture, same rules. Indexes are stable; slices are `sliceDurationMs` long except the last. |

Also: run start, stop and the Mac's own capture transitions one at a time, including the moment
between accepting a Start and publishing its snapshot. Keep cancelled operation IDs for at least an
hour, and across restarts (or refuse operation IDs from before a restart with 409 `operation_cancelled`).
Keep a capture's audio and slices at least until the next Start and 10 minutes after it stops.
Expose `X-TalkMap-Session-Id` in `Access-Control-Expose-Headers`, or browsers cannot read it and the
Site discards the media. Errors keep the `{"ok":false,"error":…}` shape.

### What the Site does (`lct_app/src/services/cloud/talkMapLocalLiveSession.js`)

- Before each Start it reads `/health` and requires the capability and that this token is accepted
  now (loopback without a token only if TalkMap says `authRequired: false`).
- A Start counts only on 200 with `ok` not false, the echoed `operationId`, a valid `sessionId` and
  `isRecording: true`. 400/401/403/404 and the two 409 refusals mean nothing started. Anything else
  (no reply, 5xx, a contradictory body) is reconciled: the operation is adopted only if the Mac says
  it is `recording`; otherwise the Site stops the operation, and says "not started" only when that
  is confirmed. Until then it warns, and a new Start first stops the earlier operation or refuses.
- Pause, Stop and the archive count only on a session stop receipt above. Otherwise it stays
  "recording" with "TalkMap may still be recording"; Stop may be pressed again. A bare receipt
  keeps the last transcript.
- Cancel sends one stop scoped to the capture (or, before Start answered, to the operation), keeps
  a warning until confirmed, and the next Start resolves it first. A late confirmation never
  overwrites a newer recording's status.
- Polling that finds the capture stopped or replaced stops polling and asks the person to press
  Stop; it sends nothing itself.
- Media must be status 200, name this capture, and be one whole WAV (RIFF size matches). Anything
  else marks the part missing and the recording incomplete. Slice jobs are bound to the capture
  they were queued for. Diarization replaces Remote words only where the M5 returned speech.

Acceptance for the TalkMap change: two synthetic browser clients; a delayed old Stop after a new
Start; a lost Start reply (before and after the capture is published); Cancel before Start runs; a
restart between Start and its reply; audio and slice reads after a newer capture began and after
media expired. The Site's double for this contract is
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
