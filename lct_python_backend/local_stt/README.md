# LCT Local On-Device STT Server

A tiny OpenAI-compatible STT server so LCT can transcribe **fully on-device** on
Apple Silicon — **without giving up cloud flexibility.** It's a drop-in for LCT's
existing HTTP STT provider seam: LCT already POSTs audio to
`<provider_url>/v1/audio/transcriptions`, so pointing a provider URL here makes
transcription local. Cloud STT (OpenAI realtime, OpenRouter, remote whisper) stays
fully selectable — **local is just one entry in the provider menu; local-first by
default, switch to cloud anytime.** This is the STT half of the
"provider-pluggable, local *or* cloud, user's choice" principle (see ADR-009).

Engine: [`mlx-whisper`](https://github.com/ml-explore/mlx-examples) (Metal/ANE).
Default model `mlx-community/whisper-large-v3-turbo` (~56× realtime on M5 in the
benchmark; multilingual, so it also future-proofs the deferred Malayalam mode —
see `docs/FEATURE_MULTILINGUAL_TRANSCRIPTION.md`). No external/private dependency;
all deps are public PyPI packages.

## Run

```bash
cd lct_python_backend/local_stt
uv venv .venv --python 3.12
uv pip install --python .venv/bin/python -r requirements.txt
LOCAL_STT_PORT=5095 .venv/bin/python server.py
# health: curl localhost:5095/health
```

Config via env: `LOCAL_STT_MODEL` (default `mlx-community/whisper-large-v3-turbo`),
`LOCAL_STT_PORT` (default `5095`), `LOCAL_STT_LOG_PATH` (default
`~/Library/Logs/mlx-stt.log`; rotates at 10 MiB, five backups). Healthy `/health`
probes under 1 s are not logged, so a watchdog polling it doesn't flood the log;
failed or slow probes still are.

## Point LCT at it

In `lct_python_backend/.env` (gitignored), set the whisper provider URL to local:

```bash
DEFAULT_STT_PROVIDER=whisper
DEFAULT_STT_WHISPER_HTTP_URL=http://127.0.0.1:5095/v1/audio/transcriptions  # 127.0.0.1, NOT localhost
STT_UPLOAD_LOCAL_FIRST=true      # prefer on-device for uploads
# STT_LOCAL_ONLY=true            # optional: fully offline (no cloud fallback)
```

> **Use `127.0.0.1`, not `localhost`.** The server binds IPv4; some clients resolve
> `localhost` to IPv6 `::1` and fail with `ConnectError: All connection attempts failed`.

To use **cloud** instead (e.g. on a thin laptop): set `STT_LOCAL_ONLY=false` and
select a cloud provider (OpenAI / OpenRouter) in Settings, or point the URL back
at the remote whisper orchestrator. Same menu, different choice.

## Contract

- `POST /v1/audio/transcriptions` (multipart): `file`, optional `model`,
  `language` (`auto`/empty = detect; a code like `ml` forces it), `response_format`.
  Returns `{ "text", "segments": [{id,start,end,text}], "language" }` —
  exactly what `services/stt_response_parsers.py` expects.
- An upload is read only as its own audio, in one of these containers: WAV, MP3/MP2, M4A/MP4/MOV/3GP,
  FLAC, Ogg/Opus, WebM/Matroska, AAC (ADTS), AIFF, CAF, AMR, MPEG-PS. What counts is the content, not the
  extension. Anything else (WMA, AVI, MPEG-TS, FLV, WavPack, AC-3, a playlist, …) gets a 500 whose
  `error` normally starts `UndecodableUpload: Failed to load audio: ffmpeg …`; convert or repair it first. Other
  500s are usually the server's own trouble: retry (an unsupported `language` is the exception).
- There is no limit on length. One decode may take 120 s plus 10 s per MB, at most 30 minutes. Beyond that
  the transcription gets a retryable 500 (`DecoderUnavailable: …`); if only an optional step runs out of
  time, the reply is a 200 with the error in `diarization` or `embeddings`, or with the speech gate skipped.
- Long recordings are processed in bounded windows (`docs/adr/2026-12-18-mlx-stt-bounded-windows.md`):
  the audio is decoded once to temporary files on disk (about 0.35 GB per hour of audio), Whisper runs on
  20-minute windows cut in silence, and diarization on 20-minute windows with 30 s overlap whose speakers are
  linked by ECAPA voice vectors. Up to 25 minutes is one window, as before. Timestamps are absolute and the
  reply has the same fields; a windowed diarization adds `diarization.windowing` (window count and how the
  overlaps agreed with the voice linking). Tuning: `MLX_STT_WINDOW_SECONDS` (1200),
  `MLX_STT_SPEAKER_LINK_MAX_DISTANCE`, and the startup tripwires `MLX_STT_MLX_MEMORY_LIMIT_GIB` (8),
  `MLX_STT_MLX_CACHE_LIMIT_GIB` (1), `MLX_STT_TORCH_MPS_LIMIT_GIB` (16, and it includes MLX's memory; 0 leaves a limit unset).
- `GET /health` → `{status, engine, model, backend, ..., memory, recycle}`. `memory` (bytes,
  `memory_counters.py`): `process` (kernel `phys_footprint`, its lifetime peak, resident size and
  footprint minus resident as a not-resident estimate), `mlx` (active / cache / peak, once MLX is loaded)
  and `torch_mps` (current / driver allocated, once torch is loaded). Every non-health request also logs
  one `[rid] mem <path> MiB footprint=before->after(delta) ...` line.

## Idle self-recycle (TemporalCoordination ADR-105 §3.1)

A long-lived process keeps GPU buffers alive that it never uses again. After a request, once no
non-health request is open (counted from the moment its headers arrive, so an upload still being
received counts) for `MLX_STT_RECYCLE_QUIET_S` seconds and the footprint is above
`MLX_STT_RECYCLE_FOOTPRINT_GIB`, the server logs a `RECYCLE` line and shuts down gracefully (exit 0).
launchd's `KeepAlive` starts a fresh process. Rules and guards: `idle_recycle.py`.

| Variable | Default | Meaning |
|---|---|---|
| `MLX_STT_RECYCLE` | `1` | `0` turns recycling off (counters stay) |
| `MLX_STT_RECYCLE_FOOTPRINT_GIB` | `6` | footprint above which an idle process recycles |
| `MLX_STT_RECYCLE_QUIET_S` | `60` | how long it must stay idle first |
| `MLX_STT_RECYCLE_MIN_UPTIME_S` | `600` | no recycle before this age; an earlier check is postponed |
| `MLX_STT_RECYCLE_MAX_PER_HOUR` | `3` | cap across restarts; above it an ERROR is logged and the process stays |
| `MLX_STT_RECYCLE_HISTORY_PATH` | `~/Library/Application Support/mlx-stt/recycle_history.json` | where that count is kept |

An upload that stops sending would hold the recycle off forever, so uploads have deadlines
(`upload_guard.py`): no body bytes for `MLX_STT_UPLOAD_IDLE_S` (default 120) or a body not complete
after `MLX_STT_UPLOAD_MAX_S` (default 7200) gets `408` with `code: local_stt_upload_timeout` and the
connection is closed; resend the file. A slow upload that keeps sending is not cut. Each finished upload
logs its size, duration and longest gap between chunks. `0` turns a deadline off.

A process whose footprint is above the threshold at startup logs an ERROR and never recycles. Only run it
under a supervisor that restarts on exit; started by hand, a recycle simply stops it.

Install `windowing.py`, `stitching.py`, `long_audio.py`, `memory_counters.py`, `idle_recycle.py`,
`upload_guard.py`, `usage_log.py` and `voice_interop.py` beside `server.py`; the server imports them.
`golden/golden.py` compares two server builds on synthetic long recordings.

## Per-caller usage log

Every request except `GET /health` adds one JSON line to
`~/Library/Logs/m5-usage/mlx-stt.jsonl` (`usage_log.py`): UTC time, caller IP, the caller's
`X-Client` header (or `unknown`), route, model, status, duration and audio seconds. No
bodies, file names or transcripts. 20 MiB, then 3 rotated copies. `M5_USAGE_LOG=off` turns it
off and `M5_USAGE_LOG_DIR` moves it (the tests point it at a temporary directory, `conftest.py`).
TemporalCoordination's daily M5 usage summary reads it; callers should send `X-Client: <name>`.

## Scope

- **STT only.** Diarization ("who spoke") is a separate on-device backend
  (Senko ~742× / FluidAudio ~28× + speaker embeddings) per the STT/diarization
  split — this server returns words + timestamps; speakers are attached separately.
- macOS / Apple Silicon (MLX). On non-Apple hosts, use a cloud provider or a
  CPU/CUDA STT service instead — that's the flexibility point.

## Shared contact voice matching

The M5 Swift service can send consented, non-overlapping solo windows to the Python service at `/internal/voice/ecapa`. This endpoint accepts bounded 16 kHz mono PCM only from a same-machine, non-browser request. It encodes the windows with `speechbrain/spkrec-ecapa-voxceleb` and returns a unit 192-value vector by default. With `X-Voice-Window-Frames` of 40000 or 80000 it returns one vector for each of two to four windows. Swift qualifies each model independently and reports accepted half-open `source_frames`. Opt-in ECAPA `include_voice_suggestions=true` also allows lower-cohesion evidence in `speaker_voice_suggestions` for matching only. Install the Python update first. Install `voice_interop.py` beside `server.py` when updating a standalone Python LaunchAgent checkout. For ECAPA voice samples, the Swift `FLUIDAUDIO_STT_LIVE_TEXT_URL` must name that Python service using a numeric loopback address.

Run `swift build -c release` and `scripts/test-qualification.sh` from `fluidaudio_stt` for the synthetic isolation, outlier and overlap checks.

### Optional early text for voice notes

Clients requesting speaker work can set the form field `response_format=voice_frames_v1`.
With speech, check for `application/x-ndjson`. The first line contains the complete
recognized text and timed segments before speaker assignment. The second is
the normal enriched response for that same upload. Use the second line for
speaker data only. A missing second line means speaker work is incomplete.
Never replay a send or upload because this optional line was lost. Check the
response type first. Existing servers, ordinary requests, silence, empty text
and error responses still use one JSON document. Both frames share one model
slot and one temporary file. There is no separate result store or polling URL.
