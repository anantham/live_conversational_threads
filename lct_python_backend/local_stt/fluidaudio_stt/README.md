# fluidaudio-stt

Standalone Swift HTTP transcription service. Drop-in replacement for the local
mlx-whisper STT server, but backed by **FluidAudio's Parakeet TDT 0.6b v3** ASR
(which does not hallucinate-loop on short/silent chunks the way whisper does),
with optional speaker diarization (pyannote segmentation + WeSpeaker).

- Port: **5096** (the whisper server on **5095** is untouched — fully isolated).
- Engine: `fluidaudio-parakeet`, model `parakeet-tdt-0.6b-v3`.
- Models loaded **once at startup** (warm, persistent); never per request.
- Requests are handled at user-initiated priority. Background priority
  stalls requests (and `/health`) when the Mac is busy.
- The ASR models are never downloaded at runtime (`DownloadUtils.enforceOffline
  = true` once the diarizer is loaded): a missing file fails loudly. The
  diarizer models are fetched from HuggingFace on the first run only.
- **No authentication.** See [Who can use it](#who-can-use-it).

## Endpoints

- `GET /health`
  → `{"status":"healthy","engine":"fluidaudio-parakeet","model":"parakeet-tdt-0.6b-v3","diarization":"ready","transcoder":"ffmpeg"}`
  (`status:"loading"` + HTTP 503 until the ASR models finish loading).
  `diarization` is `ready` or `unavailable`. `transcoder` is `ffmpeg` or
  `unavailable`; without ffmpeg the service stays `healthy` but refuses every
  upload CoreAudio cannot open, which includes Chrome's WebM recordings.
- `POST /v1/audio/transcriptions` — `multipart/form-data`:

  | Field | Meaning |
  |---|---|
  | `file` | The audio. Required. |
  | `diarize` | `true` adds speakers. |
  | `session_id` | With `diarize=true`: keep speaker numbers across the uploads of one recording (1–128 bytes; the app sends a random UUID per recording). |
  | `include_embeddings` | With `diarize=true`: return one voice vector per speaker. Ignored without `diarize=true`. |
  | `include_token_timings` | `true` adds `_text_timed_pieces` with recognizer text pieces and upload-relative start/end times in seconds. |
  | `include_voice_samples` | With `diarize=true`: ask for qualified, upload-local solo speech samples for human-confirmed voice identity. |

  The timed pieces use the same recognizer as `text`. They may be subwords
  and carry no speaker labels. An empty array means the recognizer supplied no
  timings. The response uses `null` for invalid timing metadata.

  Other fields (`response_format`, `language`, `word_timestamps`, `model`, …)
  are accepted and ignored. An `Authorization` header is accepted and ignored.

  ```json
  {"text": "...",
   "segments": [{"id": 0, "start": 0.08, "end": 1.2, "text": "...", "speaker": "1"}],
   "language": null,
   "speakers": ["1"],
   "diarization": [{"speaker": "1", "start": 0.0, "end": 5.6}],
   "speaker_embeddings": {"model_id": "wespeaker-256", "speakers": {"1": [0.12, "... 256 values"]}},
   "embeddings": null,
   "_engine": "fluidaudio-parakeet", "_model": "parakeet-tdt-0.6b-v3", "_elapsed_seconds": 0.42,
   "_diarized": true, "_session_tracked": true, "_session_tracking_epoch": "0BD8A69E-..."}
  ```

  - `text`, `segments` and `language` have the whisper server's shape.
    Segments carry real start/end times from FluidAudio's per-token timings,
    grouped into sentences at sentence-ending punctuation. If timings are
    absent, one segment holds the whole text with null times.
  - `segments[].speaker` is present only when a diarization interval overlaps
    the segment. `speakers` and `diarization` are null when diarization was not
    asked for, failed, or found nobody (FluidAudio drops speech runs under one
    second). `_diarized` tells those apart: it is true when diarization ran.
  - Speaker ids are `"1"`, `"2"`, … Without a `session_id` they restart for
    every request. With one they continue across that recording's uploads for
    as long as its tracker lives. `_session_tracking_epoch` names the tracker;
    when it changes (restart, idle expiry), the numbers start again.
    `_session_tracked: false` means this reply's speakers are its own.
  - `speaker_embeddings` is **not** the Python server's shape, although the key
    is the same. That server returns a flat `{speaker: vector}` of ECAPA means.
    This one returns `{model_id, speakers}`: one raw (not normalised, not
    averaged) WeSpeaker vector per speaker, from a single window of about 10 s
    of this upload. The window is chosen by FluidAudio's `qualityScore`, which
    favours short fragments, so it is a pick, not a quality ranking.
    `model_id` is this server's own label; it does not name a model version.
  - `speaker_voice_samples` is null unless explicitly requested and a speaker
    qualifies. It has a `model_id` of `wespeaker-256` and a `speakers` object
    keyed by the upload’s diarization labels. Each value has a normalized
    `embedding`, `solo_seconds`, and `cohesion`. This path extracts at least
    two separate 2.5-second windows of detected solo speech and requires a
    minimum pairwise cosine similarity of 0.70. Qualification uses only speech
    in one upload. A live recording with short turns may produce no eligible
    sample. LCT keeps candidates in page memory and contacts Indra’s Net only
    after a user requests a match or confirms enrollment.

  Refusals are JSON `{"error": "..."}` with these statuses:

  | Status | When |
  |---|---|
  | 400 | No `file` field. |
  | 413 | The request body is over the upload limit (decided from `Content-Length`, before the body is read), or the audio is longer than the length limit. |
  | 415 | The upload is not audio the server can decode, or holds no audio. |
  | 431 | The request line and headers are over 64 KiB. |
  | 500 | The upload needs converting and ffmpeg is missing or could not start; or transcription failed. |
  | 503 | The models are still loading; or converting the upload took over 120 s and was stopped. |

### Sortformer speaker activity on live slices

A native client connecting directly to `127.0.0.1` or `localhost` on the service
port can opt into anonymous Sortformer 2.1. Remote, browser and forwarded
requests do not see this profile in health checks and receive HTTP 403 if
they request it. Local processes are trusted. Do not configure a proxy that
strips forwarding metadata and rewrites the host to the local address.
Reference clips require an explicitly loopback-bound instance. They remain
disabled on the shared service.

Request the profile with
`diarization_profile=sortformer`, `diarize=true`, `live_slice=true`, a
`session_id`, a zero-based `diarization_slice_index` and an explicit
`diarization_final=true` or `false`. Send six-second slices in order and
set the final flag on the last one. The final upload can be shorter, or
repeat the same audio at the most recent index to flush a recording that
ended exactly on a boundary. A missing model returns HTTP 503 for this
profile. The plain transcription route stays available while optional
model loading runs in the background.

Text continues through the service's configured recognition route. The
Sortformer receipt identifies the model and returns `_diarization_completed_slices`, whose entries contain
the original slice index, duration and relative speaker intervals.
An empty list means no slice finished yet. A response may repeat recently
completed slices, so clients should apply each completed source index
once. A gap starts a new tracker epoch. Timestamped overlap is preserved.
The profile rejects voice sample export.

With `include_embeddings=true` (also on a `diarization_only` request; Standard
and Short turns still refuse that combination) the reply carries one voice
vector per speaker heard alone in this upload:

```json
"speaker_embeddings": {"model_id": "wespeaker-256", "dimensions": 256,
  "speakers": {"0": [0.12, "... 256 values"]}, "solo_seconds": {"0": 4.64}}
```

- Keys are the Sortformer speaker labels used in `_diarization_completed_slices`.
- The vector is FluidAudio's WeSpeaker output (raw, not normalised) for up to
  10 s of the frames in this upload where Sortformer finds exactly that speaker
  active. Overlap is left out. Only finalized frames count, so the last second or
  so of a non-final slice does not contribute; a speaker with under 1 s of such
  speech gets no vector. With none, the value is `null`.
- `speaker_embeddings_status` (only on these replies) says why the vectors are
  what they are: `ok`, `partial` (some speakers' extraction failed),
  `no_solo_speech`, `busy` (two requests were already being encoded),
  `encoder_unavailable`, `failed`, `timed_out` (speakers not started within 2 s
  were skipped) or `diarization_failed`. It is on HTTP 200 replies only: a
  speaker-only request whose diarization fails still gets the usual 500.
  The encoder is a second copy of the WeSpeaker models (about 32 MB more
  resident memory, measured), loaded from the cache the Standard diarizer
  filled at startup.
- It reuses the decoded upload and a WeSpeaker copy of its own (loaded after
  Sortformer), so no second transcription runs and it never waits behind a
  Standard diarization of a long recording. Measured on the M5 (2026-12-28, load average about 7, on
  and off requests interleaved): a six-second text slice took 43 ms longer at the
  median (1168 against 1125 ms server time); the vector step itself took a median
  of 23 to 68 ms across runs. The vectors are returned to the
  caller only; the log records counts and time, never values.
- Without the flag the reply is unchanged.

Run `scripts/check_sortformer_live.py` with a reviewed six-second PCM16
fixture and a disposable loopback endpoint. Use `--unavailable` with an
instance configured without the Sortformer bundle to check degraded operation.

## What an upload can be

CoreAudio is tried first (WAV, MP3, M4A/AAC including Safari's fragmented MP4,
FLAC, AIFF, CAF, and Ogg/Opus on current macOS). Anything it cannot open goes
to **ffmpeg**, found at `/opt/homebrew/bin`, `/usr/local/bin` or `/usr/bin`
(never `$PATH`), which converts it to 16 kHz mono WAV. Chrome and Firefox record
WebM/Opus, so ffmpeg is needed for live transcription from those browsers.

ffmpeg is restricted on purpose:

- It may read the upload only as a real container: Matroska/WebM, Ogg,
  MP4/MOV, MP3, WAV, FLAC (`-format_whitelist`), and only from plain files
  (`-protocol_whitelist file`). ffmpeg also understands playlists and scripts
  (HLS, concat, DASH, SDP) that tell it to open *other* files. Before this
  restriction, an upload of a few lines of text named `x.m3u8` made the server
  transcribe another audio file on its disk and return the transcript.
- The uploader's file name does not choose how the upload is read. It is stored
  under its own extension only if that is `wav`, `mp3`, `m4a`, `mp4`, `flac`,
  `ogg` or `webm`, and as `.bin` otherwise.
- A QuickTime/MP4 file can point at another file (a data reference). ffmpeg
  skips those by default (`enable_drefs` is off and is never turned on here)
  and CoreAudio does not follow them; both were checked with crafted files.
- It is killed after 120 s, and stops writing just past the length limit.

## Limits and settings

All are read once at startup. **A setting that is present but unusable stops
the server with a message naming it**; it never falls back to a default.

| Variable | Default | Meaning |
|---|---|---|
| `FLUIDAUDIO_STT_PORT` | `5096` | Port, 1–65535. The server also refuses to start if another process already answers on that port. |
| `FLUIDAUDIO_STT_BIND_ADDRESS` | unset = every interface | A dotted IPv4 address, for example `127.0.0.1`. Host names and IPv6 are refused. |
| `FLUIDAUDIO_STT_MAX_UPLOAD_MB` | `512` | Largest request body, 1–4096 MiB. The body is held in memory about three times over. |
| `FLUIDAUDIO_STT_MAX_AUDIO_SECONDS` | `14400` (4 h) | Longest audio, 1–86400 s. Decoded samples are held in memory (about 230 MiB an hour, more than once). |
| `FLUIDAUDIO_STT_SORTFORMER_BUNDLE` | unset | Absolute path to the optional compiled `Sortformer_v2.1.mlmodelc` fast bundle. The service loads it from disk and advertises `sortformer` in `/health` after validation. |
| `LOCAL_STT_CORS_ORIGINS` | `*` | Which web pages may read replies; see below. |

Fixed: 120 s to convert one upload; 64 KiB of request line and headers; 16
speaker trackers, each forgotten after 5 minutes without an upload.

The defaults are sized for the known callers: browsers send at most 20 MiB, and
other services upload whole recordings as 16 kHz mono WAV (about 110 MiB an
hour). A caller that sends larger files gets 413 until the limit is raised.

Not limited: how many requests run at once, and how long a connection may stay
open without sending anything.

## What the server keeps

No audio and no transcripts: an upload and its converted copy are deleted when
the request ends. With `session_id` it keeps that recording's speaker state in
memory (FluidAudio's voice vectors for each speaker) so numbers stay stable
across slices. Standard and Short turns share 16 tracking slots. A tracker is forgotten after
5 minutes without an upload (checked once a minute) and on restart, and is
never taken away to make room: with all 16 in use, a new `session_id` is
diarized untracked and the reply says `_session_tracked: false`.

Per request, one usage line (no audio, no text, no upload name) goes to
`~/Library/Logs/m5-usage/fluidaudio-stt.jsonl` (`UsageLog.swift`, same format as mlx-stt's
`usage_log.py`): UTC time, caller IP, `X-Client` header or `unknown`, route, model, status,
duration, audio seconds; `X-Forwarded-For` only from loopback (Tailscale Serve). `GET /health`
is not logged. 20 MiB, then 3 rotated copies; `M5_USAGE_LOG=off` turns it off.
`scripts/check_usage_log.py` checks it against a scratch copy.

## Who can use it

**Anyone who can reach the port.** There is no authentication and no
per-caller limit. By default the server listens on every interface, so that
means every machine that can route to this one: the tailnet, and any other
network the Mac is on. Other services call it at `http://<tailnet address>:5096`;
the app's browser page calls it through Tailscale Serve
(`https://<host>.ts.net:5443` → `127.0.0.1:5096`). Set
`FLUIDAUDIO_STT_BIND_ADDRESS` to narrow where it listens.

A caller can spend the Mac's compute, and can take all 16 speaker trackers so
that new recordings run untracked. A caller that knows another recording's
`session_id` can add speakers to that recording's tracker; it receives speaker
numbers, never the stored vectors. Standard and Short turns return activity
for the current upload. Local Sortformer uses a separate pool of 16 trackers
and can repeat activity from the last three slices in a stream. Use a fresh
random session ID for every recording. A full pool refuses new streams.

### Browser access (CORS)

A browser page calling the server is a cross-origin request. The server:

- answers every `OPTIONS` preflight with `204`. When the request's `Origin`
  is allowed, the reply carries the allow-origin, methods (`GET, POST,
  OPTIONS`) and headers (`Authorization, Content-Type`) headers; when it is
  not, the reply carries none of them and the browser refuses the call;
- adds `Access-Control-Allow-Origin` to `/health` and transcription replies,
  errors included, when the request carries an allowed `Origin`.

Only `Authorization` and `Content-Type` are allowed as request headers. A
client that adds another custom header will fail its preflight.

`LOCAL_STT_CORS_ORIGINS` (same variable as `../server.py`) sets which pages may
read replies: `*` (default) for any origin, or a comma-separated allowlist such
as `https://threads.adityaarpitha.com,http://127.0.0.1:4173`. Entries are exact
origins (scheme, host, optional port); a list that includes `*` allows any
origin, and an empty value allows none.

**CORS is not access control**, with `*` or with an allowlist. It decides
whether a browser lets a page *read* a reply. Any page open in a browser that
can reach the server can still send a plain multipart POST, which the server
runs; and a caller that is not a browser ignores CORS altogether. With `*`, any
such page can also read the reply. Keeping other people's pages and programs
from using the server needs access control in front of it, which it does not
have.

Health responses use `Cache-Control: no-store` so an origin or a model-loading
state on an earlier request cannot determine what a later health check sees.

## Live slices: text from a second server

Parakeet returns no text, or drops the opening words, for a short clip that begins
mid-sentence. A live recording is uploaded as exactly such clips (~6 s each), so on
its own this server loses part of a live transcript and still answers 200. Whole
files are not affected.

Set `FLUIDAUDIO_STT_LIVE_TEXT_URL` to another OpenAI-style transcription endpoint
(on the M5: the whisper server, `http://127.0.0.1:5095/v1/audio/transcriptions`) and
uploads marked `live_slice=true` take their **text** from it. This server still does
the diarization and speaker tracking, and assigns speakers to the other server's
words by time.

- Unset: off, and text requests use Parakeet.
- Set to something that is not an http(s) address: the server refuses to start.
- The second server busy (503), down, slower than 15 s for the whole exchange,
  replying with something unreadable, or replying with no words where Parakeet
  heard some: that slice uses Parakeet's text. Parakeet runs for each text request.
- After a reply that ran past the 15 s limit the second server is treated as
  wedged and not asked for 60 s, so a recording loses 15 s once rather than on
  every slice.
- `/health` reports `"live_text": "configured" | "off"` (configured, not reachable).
- Each transcription reply names what produced its text: `_text_engine`,
  `_text_model`, and `_text_fallback` (`null`, or `busy` / `unreachable` /
  `http_<code>` / `malformed_reply` / `empty_reply` / `timeout` /
  `paused_after_timeout` / `not_converted`). `_engine` is always this server.
- The second server is only ever given a WAV this server converted, never the
  uploaded bytes: it runs ffmpeg without the restrictions used here. An upload
  ffmpeg will not read as plain audio is refused (415); one that only CoreAudio
  could read, because ffmpeg is missing or stuck, uses Parakeet's text
  (`not_converted`). `scripts/check_forwarding.py <binary> <work dir>` checks this.
- A `language` form field is forwarded to the second server as its primary code
  (`en` for `en-US`); anything that is not a language code is not forwarded.
- The second server takes one request at a time on the M5, so another job using
  it makes live slices fall back for as long as that job runs.

`python3 scripts/check_live_text.py` (after `swift build -c release`) checks all of
the above through HTTP, with a stand-in second server and a scratch copy of the
binary on free loopback ports. It does not touch the installed service.

Native capture can send `diarization_only=true` when it already has a caption
stream. Use `diarize=true`, `live_slice=true`, and a `session_id`, plus the
usual indexed fields for Sortformer. The service runs the requested diarizer
and returns speaker activity with empty `text` and `segments` and
`_text_engine: "not_requested"`. Text timing and voice exports are incompatible
with this request. This lets a diarizer process the exact final PCM tail even
when it is shorter than Parakeet's minimum. `/health` advertises the request
format in `diarization_only` and the loaded models in `diarization_profiles`.

Measured 2026-11-29 on six synthetic recordings (467 s, 1,201 scripted words) cut
into 6 s slices, 79 of which held at least 2 s of speech: Parakeet alone recovered
75% of the scripted words and returned no text for 6 slices; the whisper server
recovered 92% and returned text for all 79. Real voices were not measured.

## Build

```sh
swift build -c release
```

Needs ffmpeg installed for WebM uploads (`brew install ffmpeg`).

## Run

```sh
# Foreground:
.build/release/fluidaudio-stt

# Background (survives the launching shell):
nohup .build/release/fluidaudio-stt > /tmp/fa-stt.log 2>&1 < /dev/null &
echo $! > /tmp/fa-stt.pid; disown
```

The first log lines say where it listens, the limits in force and whether
ffmpeg was found. Wait for `ASR models loaded and warm in N.NNs — ready`, then:

```sh
curl -s http://localhost:5096/health
curl -s -F "file=@/path/to.wav" http://localhost:5096/v1/audio/transcriptions
```

## Stop

```sh
kill "$(cat /tmp/fa-stt.pid)"
```

`pkill -f fluidaudio-stt` stops every copy, the live service included.

## Checking a build

Export `M5_USAGE_LOG=off` (or a scratch `M5_USAGE_LOG_DIR`) first: the scratch servers the checks start
inherit it, and without it they add lines to the live `~/Library/Logs/m5-usage/fluidaudio-stt.jsonl`.

There is no Swift test target (the server is one `main.swift` executable), so
the regression check is `check_upload_safety.py`, run against a **second copy**
on loopback. It uploads only synthetic audio and refuses port 5096.

```sh
cp .build/release/fluidaudio-stt /tmp/stt-under-test    # see the note below
FLUIDAUDIO_STT_PORT=5297 FLUIDAUDIO_STT_BIND_ADDRESS=127.0.0.1 \
FLUIDAUDIO_STT_MAX_UPLOAD_MB=8 FLUIDAUDIO_STT_MAX_AUDIO_SECONDS=600 \
  /tmp/stt-under-test 2> /tmp/fa-check.log &
python3 check_upload_safety.py --url http://127.0.0.1:5297 --log /tmp/fa-check.log \
  --max-upload-mb 8 --max-audio-seconds 600 --binary /tmp/stt-under-test
kill %1
```

It proves: a playlist or script naming another file is refused and none of that
file's words come back; WebM/Opus is still transcribed; an upload that is not
audio, or holds none, gets 415; oversized and overlong uploads get 413 and a
request head naming an absurd length does not stop the server; a conversion
that hangs is killed at 120 s (this check alone takes two minutes); a recording
keeps its speaker tracker when 16 other ids arrive; an unusable port, address
or limit, or a port already answered, stops the server at startup; and a copy
started with ffmpeg hidden says so on `/health` and in its reply. The small
limits only keep the uploads small; run it without them to check the defaults.
A skipped check is not a pass: the script exits 0 only when every check ran
and passed.

The watchdog (`../fluidaudio_stt_watchdog.sh`) counts any process whose command
line contains `fluidaudio-stt` as the service, so run the copy under another
name, as above: otherwise a live service that dies while the copy runs is not
restarted until the copy stops.

CORS can be checked by hand:

```sh
curl -si -X OPTIONS http://127.0.0.1:5297/v1/audio/transcriptions \
  -H 'Origin: https://threads.adityaarpitha.com' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: authorization'   # 204 + Access-Control-Allow-*
curl -si http://127.0.0.1:5297/health -H 'Origin: https://threads.adityaarpitha.com'
```

Check `/health` with and without an allowed Origin and confirm both responses
carry `Cache-Control: no-store`.

## Model path note

FluidAudio resolves v3 models at `<parent>/parakeet-tdt-0.6b-v3-coreml/`. The real
models on this box live in `.../FluidAudio/Models/parakeet-tdt-0.6b-v3/` (no
`-coreml` suffix). A sibling directory `parakeet-tdt-0.6b-v3-coreml/` of **symlinks**
to those files was created so FluidAudio finds them without the originals being
touched or duplicated:

```sh
MODELS="$HOME/Library/Application Support/FluidAudio/Models"
mkdir -p "$MODELS/parakeet-tdt-0.6b-v3-coreml"
for f in Encoder.mlmodelc Decoder.mlmodelc Preprocessor.mlmodelc JointDecisionv3.mlmodelc \
         parakeet_vocab.json parakeet_v3_vocab.json config.json; do
  ln -s "$MODELS/parakeet-tdt-0.6b-v3/$f" "$MODELS/parakeet-tdt-0.6b-v3-coreml/$f"
done
```
