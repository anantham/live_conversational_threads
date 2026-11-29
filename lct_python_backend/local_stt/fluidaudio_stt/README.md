# fluidaudio-stt

Standalone Swift HTTP transcription service. Drop-in replacement for the local
mlx-whisper STT server, but backed by **FluidAudio's Parakeet TDT 0.6b v3** ASR
(which does not hallucinate-loop on short/silent chunks the way whisper does).

- Port: **5096** (the whisper server on **5095** is untouched — fully isolated).
- Engine: `fluidaudio-parakeet`, model `parakeet-tdt-0.6b-v3`.
- Models loaded **once at startup** (warm, persistent); never per request.
- Network egress disabled at runtime (`DownloadUtils.enforceOffline = true`):
  if a model file is missing it fails loudly rather than hitting HuggingFace.

## Endpoints

- `GET /health`
  → `{"status":"healthy","engine":"fluidaudio-parakeet","model":"parakeet-tdt-0.6b-v3"}`
  (returns `status:"loading"` + HTTP 503 until models finish loading).
- `POST /v1/audio/transcriptions` — `multipart/form-data` with a `file` field
  (WAV; 16 kHz mono PCM s16le is ideal, but any AVFoundation-decodable audio is
  converted internally). Other fields (`diarize`, `response_format`, `language`,
  `word_timestamps`, …) are accepted and ignored. Returns the whisper-server JSON
  shape exactly:

  ```json
  {"text": "...",
   "segments": [{"id": 0, "start": 0.08, "end": 1.2, "text": "..."}],
   "language": null,
   "speakers": null, "speaker_embeddings": null, "diarization": null, "embeddings": null,
   "_engine": "fluidaudio-parakeet", "_model": "parakeet-tdt-0.6b-v3", "_elapsed_seconds": 5.85}
  ```

  Segments carry **real** start/end timestamps derived from FluidAudio's per-token
  timings (grouped into sentences at sentence-ending punctuation). If timings are
  ever absent, a single segment with the whole text and null start/end is returned.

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

- Unset: off, and every upload is transcribed by Parakeet as before.
- Set to something that is not an http(s) address: the server refuses to start.
- The second server busy (503), down, slower than 15 s for the whole exchange,
  replying with something unreadable, or replying with no words where Parakeet
  heard some: that slice uses Parakeet's text. Parakeet runs for every slice anyway.
- After a reply that ran past the 15 s limit the second server is treated as
  wedged and not asked for 60 s, so a recording loses 15 s once rather than on
  every slice.
- `/health` reports `"live_text": "configured" | "off"` (configured, not reachable).
- Each transcription reply names what produced its text: `_text_engine`,
  `_text_model`, and `_text_fallback` (`null`, or `busy` / `unreachable` /
  `http_<code>` / `malformed_reply` / `empty_reply` / `timeout` /
  `paused_after_timeout`). `_engine` is always this server.
- A `language` form field is forwarded to the second server as its primary code
  (`en` for `en-US`); anything that is not a language code is not forwarded.
- The second server takes one request at a time on the M5, so another job using
  it makes live slices fall back for as long as that job runs.

`python3 scripts/check_live_text.py` (after `swift build -c release`) checks all of
the above through HTTP, with a stand-in second server and a scratch copy of the
binary on free loopback ports. It does not touch the installed service.

Measured 2026-11-29 on six synthetic recordings (467 s, 1,201 scripted words) cut
into 6 s slices, 79 of which held at least 2 s of speech: Parakeet alone recovered
75% of the scripted words and returned no text for 6 slices; the whisper server
recovered 92% and returned text for all 79. Real voices were not measured.

## Build

```sh
swift build -c release
```

## Run

```sh
# Foreground:
.build/release/fluidaudio-stt

# Background (survives the launching shell):
nohup .build/release/fluidaudio-stt > /tmp/fa-stt.log 2>&1 < /dev/null &
echo $! > /tmp/fa-stt.pid; disown
```

Wait for the log line `Models loaded and warm in N.NNs — ready`, then:

```sh
curl -s http://localhost:5096/health
curl -s -F "file=@/path/to.wav" http://localhost:5096/v1/audio/transcriptions
```

## Stop

```sh
kill "$(cat /tmp/fa-stt.pid)"        # or: pkill -f '.build/release/fluidaudio-stt'
```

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
