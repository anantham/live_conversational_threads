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

Status · Required by the Site since 21 December 2026 (#344). **Not yet in TalkMap**: until a
TalkMap build lists `capture_id_v1`, the Site refuses live capture through the Mac with
"Update TalkMap" and sends no capture command. The library, export, maps and speech routes
above are unaffected. This section is the contract for the TalkMap change.

Why: one Mac capture can be driven by several browsers. Without an ID on each command, a Stop
from an old page could end a newer capture, a lost Start reply could leave the Mac recording
with no warning, and an old page could read a newer capture's audio.

Terms · `sessionId` names one capture (TalkMap's existing snapshot ID). `operationId` is a UUID
the browser makes for each Start.

| Request | Body / query | TalkMap must |
|---|---|---|
| `GET /health` | | Add `"capture_id_v1"` to `capabilities` only when everything below holds. |
| `POST /api/v1/session/start` | `{"mode":"meeting"\|"in_person","operationId":"<uuid>"}` | 200 with the snapshot, including `sessionId` (non-empty), `operationId` (echoed) and `isRecording: true`. 409 `{"ok":false,"error":"capture_active","sessionId":…}` if any capture is recording: never replace a running capture. 409 `{"ok":false,"error":"operation_cancelled"}` if that `operationId` was stopped before Start ran. |
| `POST /api/v1/session/stop` | `{"sessionId":"<id>"}` | Stop only that capture. If another capture is recording, change nothing and answer 409 `{"ok":false,"error":"capture_mismatch","activeSessionId":…}`. Repeating a stop for a capture already off answers 200 with `sessionId` and `isRecording: false`. |
| `POST /api/v1/session/stop` | `{"operationId":"<uuid>"}` | If that operation's capture is recording, stop it and answer its snapshot with `operationId` and `isRecording: false`. If Start has not run yet, remember the operation as cancelled (so a late Start gets 409) and answer `{"ok":true,"operationId":…,"isRecording":false}`. |
| `GET /api/v1/session/snapshot` | `?sessionId=<id>` | That capture's snapshot (with `sessionId`, `operationId`, `isRecording`), or 409 `capture_mismatch`. Without the query: the current capture's snapshot, including its `operationId` (used after a lost Start reply). |
| `GET /api/v1/session/audio` | `?sessionId=<id>` | That capture's WAV only, with response header `X-TalkMap-Session-Id: <id>`; 409 if it is not that capture's media. Keep a stopped capture's audio addressable until the next Start. |
| `GET /api/v1/session/remote-slices/{i}` | `?sessionId=<id>` | Slice `i` of that capture only, with the same header; 409 otherwise. |

CORS: add `X-TalkMap-Session-Id` to `Access-Control-Expose-Headers`, or browsers cannot read it
and the Site will discard the media. Errors keep the existing `{"ok":false,"error":…}` shape.

What the Site does with it (`lct_app/src/services/cloud/talkMapLocalLiveSession.js`):
- Pause, Stop and the archive count only after a stop reply for this `sessionId` with
  `isRecording: false` (or 409 `capture_mismatch`, meaning this capture is no longer the one
  recording). Otherwise it stays "recording" with "TalkMap may still be recording" and exports
  nothing; Stop may be pressed again because the Mac applies it only to this capture.
- A Start with no reply, or one without this `operationId` and a `sessionId`, is reconciled by
  reading the current snapshot: the capture is adopted only if it reports this `operationId`;
  otherwise the Site stops the operation by `operationId`. If it cannot tell, it warns that the
  Mac may be recording and Stop retries the operation stop.
- Cancel sends one stop scoped to the capture (or, before Start answered, to the operation) and
  keeps a warning until the Mac confirms.
- Media without a matching `X-TalkMap-Session-Id` is never transcribed, archived or exported. A
  part whose audio is missing marks the recording incomplete, which blocks export.

Acceptance for the TalkMap change: two synthetic browser clients; a delayed old Stop arriving after
a new Start; a lost Start reply; Cancel before Start runs; audio and slice reads after a newer
capture began. The Site's test double for this contract is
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
