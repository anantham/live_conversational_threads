# API Documentation

Current backend API reference for Live Conversational Threads.

- Base URL: `http://localhost:43180`
- Interactive docs:
  - Swagger: `http://localhost:43180/docs`
  - ReDoc: `http://localhost:43180/redoc`

Source of truth is the mounted FastAPI routers in `lct_python_backend/backend.py`.

## Auth and Security

- HTTP auth is optional and environment-driven:
  - If `AUTH_TOKEN` is unset, requests are unauthenticated in local dev.
  - If `AUTH_TOKEN` is set, non-health endpoints require `Authorization: Bearer <token>`.
- WebSocket auth uses `?token=<AUTH_TOKEN>` when token auth is enabled.
- Rate limiting and body-size limits are enabled in middleware and configurable via env vars.

## WebSocket Endpoints

### `WS /ws/transcripts`

Primary realtime endpoint for audio-to-transcript-to-graph flow.

Typical message sequence:
1. Client connects to `/ws/transcripts`.
2. Client sends `session_meta`.
3. Client streams `audio_chunk` payloads.
4. Server emits transcript and graph updates:
   - `transcript_partial`
   - `transcript_final`
   - `existing_json`
   - `chunk_dict`
   - `processing_status`
5. Client sends `final_flush` before close.

### `GET /ws/audio` (legacy)

Deprecated compatibility endpoint; returns HTTP `410` with guidance to use `/ws/transcripts`.

## Calls That Overwrite

These replace or remove what is stored, at once. None takes a snapshot and none can be undone. Only a database backup
keeps everything: the `.threads` export holds the words and the map, without the analyses, participants or edit history. "Map" is the nodes and the links between them. Removing the map also removes the analyses
tied to its nodes, unless the table says otherwise.

| Call | Replaced or removed | Kept |
| --- | --- | --- |
| `POST /api/conversations/{id}/reprocess` | Every utterance (with its corrections, speaker names and word timings), the map, its analyses (claims, argument trees, is/ought, simulacra, bias, frame), the title, and the participants, which become a name and a count per speaker: the people picked, their contact links and their privacy choices are gone. Speaker-correction events and transcript events tied to an utterance go with it. | The recording. The edit log's before and after text, which nothing applies again. Bookmarks, whose utterance ids then point at nothing. |
| `POST /api/conversations/{id}/revisions/{revision_id}/approve` | Nothing by itself, except that the revision stops being pending. It returns `next`, the reprocess call above, and the page calls it. The proposed segments are **not** applied. | Everything, until `next` is called. |
| `POST /api/conversations/{id}/revisions` | A revision that was pending is superseded. | The conversation. |
| `POST /api/import/turns` with a `group_id` already imported | Every utterance, the map, its analyses, and the conversation's name if one is sent. Speaker-correction and transcript events tied to an utterance go with it. | The conversation's id, and metadata fields that are not sent. |
| `POST /api/import/turns/extract` | The map, its analyses, and the title and summary if new ones were made. | Utterances and their corrections. |
| `POST /api/import/turns/repair-hierarchy` | The map is written again from the stored one with repaired levels; its upper levels are made new. The analyses are removed and not made again. | Utterances and their corrections. |
| `POST /api/import/turns/repair-topology` | Argument links an earlier scan made. | Nodes, other links, analyses, utterances. |
| `PATCH /conversations/{id}/graph` (deprecated) | The map, its analyses, and the name if one is sent. Does nothing without nodes. | Utterances and their corrections. |
| `POST /api/graph/generate` with `save_to_db` | The map, by a plain one built from speaker turns. Simulacra, bias and frame analyses are not removed first, and may make the call fail. | Utterances and their corrections. |
| `DELETE /api/graph/{id}` | The map. Same limit as above. | Utterances and their corrections. |
| `POST /api/conversations/{id}/diarization/repair` | The speaker of utterances a model thinks are wrong, in place, and the speakers shown on nodes. Not written to the edit log. | Words, map, analyses. |
| `PUT /api/conversations/{id}/participants` | The whole participants list. | Everything else. |
| `POST /api/conversations/{id}/claims/analyze` | All claims of the conversation. | Everything else. |

A reprocess that yields words but no map still removes the old map. In the app, "Re-transcribe" and "Approve and
re-transcribe" ask first and name the losses (`lct_app/src/pages/confirmRetranscribe.js`). The calls themselves do not ask.

## Core REST Endpoints

### Import

- `GET /api/import/health`
- `POST /api/import/google-meet`
- `POST /api/import/google-meet/preview`
- `POST /api/import/from-url` (env-gated by `ENABLE_URL_IMPORT`)
- `POST /api/import/from-text`

### Conversations and Persistence

- `GET /conversations/`
- `GET /conversations/{conversation_id}`
- `DELETE /conversations/{conversation_id}`
- `POST /save_json/`
- `POST /get_chunks/`
- `POST /generate-context-stream/`
- `POST /generate_formalism/`

### STT + LLM Settings

- `GET /api/settings/stt`
- `PUT /api/settings/stt`
- `GET /api/settings/stt/telemetry`
- `POST /api/settings/stt/health-check`
- `GET /api/settings/llm`
- `PUT /api/settings/llm`
- `GET /api/settings/llm/models`

### Graph + Thematic

- `GET /api/graph/health`
- `POST /api/graph/generate`
- `GET /api/graph/{conversation_id}`
- `GET /api/graph/{conversation_id}/nodes`
- `GET /api/graph/{conversation_id}/edges`
- `DELETE /api/graph/{conversation_id}`
- `POST /api/conversations/{conversation_id}/themes/generate`
- `GET /api/conversations/{conversation_id}/themes`
- `GET /api/conversations/{conversation_id}/themes/levels`

### Analysis

- `POST /api/conversations/{conversation_id}/simulacra/analyze`
- `GET /api/conversations/{conversation_id}/simulacra`
- `POST /api/conversations/{conversation_id}/biases/analyze`
- `GET /api/conversations/{conversation_id}/biases`
- `POST /api/conversations/{conversation_id}/frames/analyze`
- `GET /api/conversations/{conversation_id}/frames`

### Analytics and Bookmarks

- `GET /api/analytics/conversations/{conversation_id}/analytics`
- `GET /api/analytics/conversations/{conversation_id}/timeline`
- `GET /api/analytics/conversations/{conversation_id}/roles`
- `POST /api/bookmarks`
- `GET /api/bookmarks`
- `PATCH /api/bookmarks/{bookmark_id}`
- `DELETE /api/bookmarks/{bookmark_id}`

### Prompt Management

- `GET /api/prompts`
- `GET /api/prompts/config`
- `GET /api/prompts/{prompt_name}`
- `PUT /api/prompts/{prompt_name}`
- `POST /api/prompts/{prompt_name}/validate`
- `POST /api/prompts/reload`

## Notes

- Some routes return legacy payload shapes for compatibility with existing frontend flows.
- `POST /save_json/` currently writes through the GCS helper path; in local environments without configured ADC/bucket, this endpoint can return a 500 until cloud credentials are configured.
- For latest request/response schemas, use Swagger (`/docs`) because those are generated from current Pydantic models and router signatures.
