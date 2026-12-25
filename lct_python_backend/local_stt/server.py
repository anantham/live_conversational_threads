"""
LCT local on-device STT server (Apple Silicon, MLX).

Serves an OpenAI-compatible `POST /v1/audio/transcriptions` that LCT's existing
HTTP STT provider seam (`services/stt_http_transcriber.py`,
`services/stt_provider_transports.py`) already POSTs to. So LCT transcribes
fully on-device by pointing a provider URL at this server — **no change to LCT's
STT code, and cloud providers (OpenAI / OpenRouter / remote whisper) stay
selectable.** Local is just one more entry in the provider menu (local-first by
default; flip to cloud anytime — see README.md).

Engine: `mlx-whisper` (Metal/ANE). Default model is the multilingual
large-v3-turbo (~56x realtime on M5) — English now, Malayalam-capable for the
deferred multilingual mode (docs/FEATURE_MULTILINGUAL_TRANSCRIPTION.md).

NETWORK NOTE: binds IPv4 (0.0.0.0). Callers MUST use `http://127.0.0.1:<port>`
NOT `http://localhost:<port>` — on macOS `localhost` can resolve to IPv6 `::1`,
which this server does not listen on (this exact gotcha cost a debugging cycle).

Logging (AGENTS.md §9 — no silent failures): non-health requests are logged on
receipt and completion/error; healthy, fast `/health` probes are suppressed while
failures and slow probes remain visible. When launched as `python server.py`,
logs go to LOCAL_STT_LOG_PATH (default ~/Library/Logs/mlx-stt.log), rotating at
10 MiB with five backups. Set LOCAL_STT_DEBUG=1 for transcript previews + uvicorn debug.

Memory (TemporalCoordination ADR-105): GET /health reports `memory` (footprint,
resident, MLX and torch-MPS allocator counters; memory_counters.py) and `recycle`.
Every non-health request logs one `[rid] mem ...` line, before->after in MiB. When
the server is idle and its footprint is above MLX_STT_RECYCLE_FOOTPRINT_GIB (6), it
exits cleanly and launchd restarts it (idle_recycle.py; MLX_STT_RECYCLE=0 turns it off). Run:
    cd lct_python_backend/local_stt
    uv venv .venv --python 3.12 && uv pip install --python .venv/bin/python -r requirements.txt
    LOCAL_STT_PORT=5095 .venv/bin/python server.py
"""
from __future__ import annotations

import asyncio
import errno
import importlib
import logging
from logging.handlers import RotatingFileHandler
import math
import os
import shutil
import stat
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

import uvicorn
from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool
import numpy as np

import long_audio
import memory_counters
import stitching
import usage_log
import windowing
from idle_recycle import IdleRecycler
from upload_guard import UploadDeadlineMiddleware
from voice_interop import encode_scoped_voice

DEFAULT_MODEL = os.getenv("LOCAL_STT_MODEL", "mlx-community/whisper-large-v3-turbo")
PORT = int(os.getenv("LOCAL_STT_PORT", "5095"))
DEBUG = os.getenv("LOCAL_STT_DEBUG", "false").strip().lower() in ("1", "true", "yes", "on")
# No-speech VAD gate (#1): skip transcription when silero-vad finds no voice activity,
# so the model can't hallucinate filler ("thank you" / "¡Suscríbete!") on silence/
# ambient. On by default; tune the min speech-seconds or disable via env.
VAD_GATE = os.getenv("LOCAL_STT_VAD_GATE", "true").strip().lower() in ("1", "true", "yes", "on")
VAD_MIN_SPEECH_S = float(os.getenv("LOCAL_STT_VAD_MIN_SPEECH_S", "0.25"))
# Anti-hallucination decode options (#1). condition_on_previous_text=False breaks the
# repeat-loop attractor (endless "thank you"/"excuse me"); the thresholds route
# low-confidence/gibberish segments through the temperature fallback instead of
# emitting them verbatim. Applied to every mlx_whisper.transcribe call.
ANTI_HALLUCINATION_OPTS = {
    "condition_on_previous_text": False,
    "compression_ratio_threshold": 2.4,
    "logprob_threshold": -1.0,
    "no_speech_threshold": 0.6,
}
# Browser edge STT (ADR-056 Phase 1c) POSTs here directly from the web app's
# origin (e.g. https://threads.adityaarpitha.com over Tailscale Serve HTTPS) — a
# CROSS-ORIGIN request the browser blocks without CORS. Default "*" suits the
# personal/trusted-tailnet posture (this endpoint is tailnet-only anyway); set
# LOCAL_STT_CORS_ORIGINS to a comma-separated allowlist to tighten.
CORS_ORIGINS = os.getenv("LOCAL_STT_CORS_ORIGINS", "*").strip()

# LIVENESS CONTRACT (added 2026-07-26 after a 7-day wedge).
#
# The endpoint is `async def`, so its body runs ON THE EVENT LOOP. Every blocking
# call in it (mlx_whisper.transcribe, the VAD gate, the diarizer) therefore froze
# the whole server — including `/health`, which then could not answer at all. The
# process stayed alive and kept LISTENING, so launchd's KeepAlive saw nothing wrong
# (it only restarts on process EXIT) and the wedge persisted for 7 days at 47% CPU.
#
# Fix: blocking MLX/PyTorch work never runs on the ASGI event loop. Bound the
# complete request-processing lane as well: reject before a parsed/spooled
# UploadFile is copied into application memory by ``UploadFile.read()``, then
# retain the slot through import, temp-file I/O, VAD/inference/diarization, and
# cleanup. An unlimited worker or memory queue makes saturation look exactly
# like a dead server to callers/watchdogs.
#
# Contract for clients: refused = down · 503 = healthy but saturated (retry later)
# · accepts-but-silent must never happen again.
MAX_CONCURRENCY = max(1, int(os.getenv("MLX_STT_MAX_CONCURRENCY", "2")))
RETRY_AFTER_S = max(1, int(os.getenv("MLX_STT_RETRY_AFTER_S", "30")))
_slots = asyncio.BoundedSemaphore(MAX_CONCURRENCY)
_inflight = {"n": 0}

# BOUNDED WINDOWS (docs/adr/2026-12-18-mlx-stt-bounded-windows.md). Every stage reads one
# window of the decoded audio from disk, so memory does not grow with recording length.
# A recording up to WINDOW_SECONDS + WINDOW_TAIL_SECONDS (25 min) is one window: the
# whole-file path as it was before windows.
WINDOW_SECONDS = max(60.0, float(os.getenv("MLX_STT_WINDOW_SECONDS", "1200")))
WINDOW_TAIL_SECONDS = 300.0              # what is left after a window joins it rather than make a sliver
WHISPER_CUT_TOLERANCE_SECONDS = 60.0     # a Whisper cut moves this far to land in silence
DIARIZE_OVERLAP_SECONDS = 30.0           # diarization windows overlap; speakers are checked there
VAD_SLICE_SECONDS, VAD_SLICE_OVERLAP_SECONDS = 600.0, 1.0
# Cosine distance under which two windows' ECAPA voice vectors are the same speaker.
# Calibrated on the synthetic golden set (local_stt/golden/README.md).
SPEAKER_LINK_MAX_DISTANCE = float(os.getenv("MLX_STT_SPEAKER_LINK_MAX_DISTANCE", "0.6"))
# Local speakers with less speech than this in their window are fragments: they join the
# nearest linked voice instead of taking part in the linking (stitching.link_speakers).
SPEAKER_LINK_MIN_MAJOR_SECONDS = 30.0

logging.basicConfig(
    level=logging.DEBUG if DEBUG else logging.INFO,
    format="%(asctime)s %(levelname)s [local_stt] %(message)s",
)
log = logging.getLogger("lct_local_stt")

LOG_MAX_BYTES = 10 * 1024 * 1024
LOG_BACKUP_COUNT = 5
HEALTH_SLOW_LOG_MS = 1000.0


def _configure_runtime_logging() -> None:
    """Route application and Uvicorn errors through a size-capped log file."""
    log_path = Path(os.getenv(
        "LOCAL_STT_LOG_PATH",
        str(Path.home() / "Library" / "Logs" / "mlx-stt.log"),
    )).expanduser()
    log_path.parent.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(
        log_path,
        maxBytes=LOG_MAX_BYTES,
        backupCount=LOG_BACKUP_COUNT,
        encoding="utf-8",
    )
    logging.basicConfig(
        level=logging.DEBUG if DEBUG else logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
        handlers=[handler],
        force=True,
    )

    # Uvicorn's access logger would otherwise bypass the middleware's
    # health-check filter. Keep its errors flowing to the rotating root handler.
    access_logger = logging.getLogger("uvicorn.access")
    access_logger.handlers.clear()
    access_logger.propagate = False
    access_logger.disabled = True
    error_logger = logging.getLogger("uvicorn.error")
    error_logger.handlers.clear()
    error_logger.propagate = True
    error_logger.disabled = False

def _saturated_response() -> JSONResponse:
    """503 + Retry-After: healthy but at capacity (see the client contract above)."""
    _state["saturated_rejections"] += 1
    log.warning(
        "STT saturated: inflight=%d max=%d; rejecting with retry_after=%ds",
        _inflight["n"],
        MAX_CONCURRENCY,
        RETRY_AFTER_S,
    )
    return JSONResponse(
        status_code=503,
        headers={"Retry-After": str(RETRY_AFTER_S)},
        content={
            "error": "Local STT is at processing capacity; retry later.",
            "code": "local_stt_saturated",
            "inflight": _inflight["n"],
            "max_concurrency": MAX_CONCURRENCY,
            "retry_after_seconds": RETRY_AFTER_S,
        },
    )


TRANSCRIBE_PATH = "/v1/audio/transcriptions"


class EarlySaturationGate:
    """Refuse a transcription with 503 before its body is read when every slot is taken.

    Before this gate the refusal came from the endpoint, which FastAPI calls only after
    it has received and parsed the whole multipart upload (up to 102 s of upload,
    2026-12, for an answer that was known when the headers arrived). Here the app never
    calls ``receive``, so:

    - a client that sent ``Expect: 100-continue`` gets the 503 instead of
      ``100 Continue`` and sends no body at all (uvicorn sends 100 only on the first
      ``receive``);
    - for any other client the server neither spools nor parses the body; uvicorn
      discards the bytes as they arrive and keeps the connection usable. A client that
      writes its whole body before reading (httpx, requests) still reads the 503 only
      after its upload ends.

    The endpoint keeps its own check for a request that passes here and finds the slot
    taken when its upload ends.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if (scope["type"] == "http" and scope.get("method") == "POST"
                and scope.get("path") == TRANSCRIBE_PATH and _slots.locked()):
            usage_log.note(model=DEFAULT_MODEL)
            await _saturated_response()(scope, receive, send)
            return
        await self.app(scope, receive, send)


app = FastAPI(title="LCT Local STT (mlx-whisper)")
# Innermost (the first added): its 503 still passes CORS, the upload guard, the access
# log and the usage log on its way out.
app.add_middleware(EarlySaturationGate)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if CORS_ORIGINS == "*" else [o.strip() for o in CORS_ORIGINS.split(",") if o.strip()],
    allow_methods=["POST", "OPTIONS"],
    allow_headers=["*"],
)
# Added before the access-log middleware below, so it runs inside it: a stalled
# upload ends as a logged 408 and stops counting as open work (upload_guard.py).
app.add_middleware(UploadDeadlineMiddleware)
_state = {"ready": False, "requests": 0, "failures": 0, "saturated_rejections": 0}


def _footprint_bytes():
    return memory_counters.read_process_memory().get("footprint_bytes")


# Idle self-recycle (TemporalCoordination ADR-105 §3.1, rules in idle_recycle.py).
# The middleware below keeps its open-request count; `_inflight` is checked too.
recycler = IdleRecycler.from_env(
    footprint_reader=lambda: _footprint_bytes(),
    counters_reader=lambda: memory_counters.snapshot(),
    extra_busy=lambda: _inflight["n"] > 0,
)


class RequestAccounting:
    """Count through the ASGI app's return, including streamed body and cleanup."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        await _access_log(Request(scope), self.app, receive, send)


app.add_middleware(RequestAccounting)
# Outermost: one per-caller usage line per request (usage_log.py; no bodies, no file names).
app.add_middleware(usage_log.UsageMiddleware, usage=usage_log.UsageLog("mlx-stt"))


async def _access_log(request: Request, inner, receive, send):
    # Keep normal request traces, but suppress successful fast watchdog noise.
    rid = uuid.uuid4().hex[:8]
    request.state.rid = rid  # for the upload guard's log lines
    t0 = time.perf_counter()
    client = request.client.host if request.client else "?"
    health_probe = request.method == "GET" and request.url.path == "/health"
    if health_probe:
        mem_before = None
    else:
        # Counted here, when the headers arrive, so an upload whose body is still
        # being received is "in progress" for the idle-recycle drain rule.
        recycler.request_started()
        log.info("[%s] --> %s %s from %s", rid, request.method, request.url.path, client)
        memory_counters.reset_mlx_peak()
        mem_before = memory_counters.snapshot()
    status = 500

    async def observe_status(message):
        nonlocal status
        if message["type"] == "http.response.start":
            status = message["status"]
        await send(message)

    try:
        await inner(request.scope, receive, observe_status)
    except Exception:
        log.exception("[%s] !! unhandled error on %s %s", rid, request.method, request.url.path)
        raise
    finally:
        if mem_before is not None:
            # After the handler's own cleanup (mx.clear_cache / mps.empty_cache), so
            # a "before->after" that keeps growing is a leak, not cache.
            try:
                log.info("[%s] mem %s %s", rid, request.url.path,
                         memory_counters.format_request_line(mem_before, memory_counters.snapshot()))
            finally:
                recycler.request_finished()
    elapsed_ms = (time.perf_counter() - t0) * 1000
    if not health_probe or status >= 400 or elapsed_ms >= HEALTH_SLOW_LOG_MS:
        level = logging.WARNING if health_probe and status >= 400 else logging.INFO
        log.log(level, "[%s] <-- %s %s %d (%.0fms)", rid, request.method, request.url.path,
                status, elapsed_ms)


@app.get("/health")
def health() -> dict:
    # Reports SATURATION, not just liveness: a caller (or watchdog) can now tell
    # "busy" apart from "wedged" — previously indistinguishable, because a wedged
    # server simply never answered.
    return {
        "status": "healthy" if _state["ready"] else "starting",
        "engine": "mlx-whisper",
        "model": DEFAULT_MODEL,
        "backend": "mlx-metal-ane",
        "requests": _state["requests"],
        "failures": _state["failures"],
        "inflight": _inflight["n"],
        "max_concurrency": MAX_CONCURRENCY,
        "busy": _inflight["n"] >= MAX_CONCURRENCY,
        "saturated_rejections": _state["saturated_rejections"],
        "diarization": "available" if _diar.get("ok") else (_diar.get("error") or "not loaded"),
        # Bytes. ADR-105 §3.4: footprint (incl. swapped/compressed), resident, MLX and
        # torch-MPS allocator counters. A part that cannot be read carries "error".
        "memory": memory_counters.snapshot(),
        "recycle": recycler.status(),
    }


# ---------------------------------------------------------------------------
# Optional speaker diarization (pyannote speaker-diarization-3.1). Loaded lazily
# and cached (the pipeline is expensive to construct). Gated model -> needs an HF
# token (HF_TOKEN env, else the cached ~/.cache/huggingface/token). On Apple
# Silicon, MPS support is partial; default device is configurable and falls back
# to CPU on any device error. Kept optional so non-diarized calls stay fast.
# ---------------------------------------------------------------------------
_diar: dict = {"pipeline": None, "device": None, "error": None, "ok": False}


def _get_diarizer():
    """Lazy-load + cache the pyannote diarization pipeline. Returns the pipeline or None
    (with _diar['error'] set). Device via LOCAL_STT_DIARIZE_DEVICE (auto|mps|cpu)."""
    if _diar["pipeline"] is not None or _diar["error"] is not None:
        return _diar["pipeline"]
    try:
        import torch
        from pyannote.audio import Pipeline
        token = os.getenv("HF_TOKEN") or os.getenv("HUGGINGFACE_TOKEN") or True  # True -> cached token
        t0 = time.perf_counter()
        try:
            pipe = Pipeline.from_pretrained("pyannote/speaker-diarization-3.1", token=token)
        except TypeError:                            # pyannote.audio < 4 used use_auth_token=
            pipe = Pipeline.from_pretrained("pyannote/speaker-diarization-3.1", use_auth_token=token)
        want = os.getenv("LOCAL_STT_DIARIZE_DEVICE", "auto").strip().lower()
        dev = ("mps" if torch.backends.mps.is_available() else "cpu") if want == "auto" else want
        try:
            pipe.to(torch.device(dev))
        except Exception as e:  # MPS op gaps etc. -> CPU is always safe
            log.warning("diarizer .to(%s) failed (%s); falling back to cpu", dev, e)
            dev = "cpu"; pipe.to(torch.device("cpu"))
        _diar.update(pipeline=pipe, device=dev, ok=True)
        log.info("diarizer loaded: pyannote/speaker-diarization-3.1 on %s in %.1fs", dev, time.perf_counter() - t0)
    except Exception as e:  # missing dep / gated-model auth / download failure — surface it
        _diar["error"] = f"{type(e).__name__}: {e}"
        log.exception("diarizer load FAILED")
    return _diar["pipeline"]


# ---------------------------------------------------------------------------
# Reading an upload. ffmpeg runs on an upload in exactly ONE place, _decode_samples, and
# the models get the samples it returns. Never hand an upload's path to anything else:
# mlx_whisper, torchaudio and friends run a decoder of their own on a path, without the
# limits below.
# ---------------------------------------------------------------------------
SAMPLE_RATE = 16000
# The containers ffmpeg may read an upload as: those the callers send, and their close
# kin. ffmpeg also understands playlists and scripts that name OTHER files, and recognises
# some of them by content whatever the file is called; an upload must never be read as
# one. Never add a format that refers to other files. (mov can, too, but ffmpeg follows
# that only with -enable_drefs, which is off by default: never turn it on.)
UPLOAD_DEMUXERS = ("aac", "aiff", "amr", "caf", "flac", "matroska", "mov", "mp3", "mpeg", "ogg", "wav")
# The uploader's extension only helps ffmpeg recognise a damaged recording, so it is kept
# when it belongs to one of those containers and dropped otherwise.
UPLOAD_SUFFIXES = frozenset({
    ".3gp", ".aac", ".aif", ".aiff", ".amr", ".caf", ".flac", ".m2a", ".m4a", ".mka", ".mkv", ".mov",
    ".mp2", ".mp3", ".mp4", ".mpa", ".mpeg", ".mpg", ".mpga", ".oga", ".ogg", ".opus", ".wav", ".webm",
})
# How long ffmpeg may run on one decode. Generous, because a decode that runs out of time
# fails a good recording, and this machine has been seen at load 200: 14 hours of 16 kbps
# Opus need about 140 s of processor time and get 1000 s. It bounds ffmpeg only, not the
# work that a small file with many hours of audio causes afterwards: there is deliberately
# no limit on length, because recordings of nearly 14 hours come through here.
DECODE_BASE_SECONDS = 120.0
DECODE_SECONDS_PER_MB = 10.0
MAX_DECODE_SECONDS = 1800.0


class UndecodableUpload(RuntimeError):
    """The upload is not audio this server reads. Retrying cannot help.

    Callers recognise this by its words: TemporalCoordination's reprocessing worker takes
    a 500 that says "failed to load audio" and "ffmpeg" as a fact about the file (no
    retry) and, as a rule, other 500s as this server's problem (retry later). Keep both
    phrases at the start of the message (it reads 200 characters), and keep "failed to
    load audio" and "no such file" out of DecoderUnavailable's.
    """


class DecoderUnavailable(RuntimeError):
    """This server could not run its decoder to the end. It does not show whether the
    upload is good, so callers may try again."""


def _upload_suffix(filename: str | None) -> str:
    suffix = Path(filename or "audio.wav").suffix.lower() or ".wav"
    return suffix if suffix in UPLOAD_SUFFIXES else ".audio"


def _decode_budget(size_bytes: int) -> float:
    """Seconds ffmpeg may spend on an upload of this size."""
    return min(DECODE_BASE_SECONDS + DECODE_SECONDS_PER_MB * size_bytes / (1024 * 1024), MAX_DECODE_SECONDS)


def _decode_samples(path: str, sample_format: str):
    """The upload's audio, 16 kHz mono, as a read-only 1-D numpy memory map.

    ffmpeg writes the samples to ``<path>.<format>`` beside the upload, and the array maps
    that file, so its pages are the OS's to drop and reread: a 14-hour recording costs disk,
    not memory (docs/adr/2026-12-18-mlx-stt-bounded-windows.md). Whoever stored the upload
    deletes that file with it; a failed decode deletes it here.

    Each consumer asks for the format it has always used, because they are not the same
    audio: "s16le" (Whisper, embeddings) is mixed down to stay within full scale, "f32le"
    (VAD, diarization) is not, so stereo comes out 3 dB louder. Feeding one to the other
    moves what the speech gate hears.

    ffmpeg's own words never go into a reply, they can name local files. Its last ones
    (-v fatal) go to the log; at -v error a 10 kB upload can make it write 400 MB.
    """
    dtype = {"s16le": "<i2", "f32le": "<f4"}[sample_format]
    out_path = _decoded_path(path, sample_format)
    try:
        try:
            budget = _decode_budget(os.path.getsize(path))
            # The decode is the whole recording: owner-only like the upload, and never through a
            # link planted at its name (ffmpeg's -y then truncates this file in place).
            fd = os.open(out_path, os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
            try:
                # Only a plain file of our own: never empty or re-mode a FIFO or another name's inode.
                st = os.fstat(fd)
                if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
                    raise DecoderUnavailable("the decode file is not a plain file of this server's own")
                os.fchmod(fd, 0o600)  # also tightens a file left by an older build
                os.ftruncate(fd, 0)
            finally:
                os.close(fd)
            decoded = subprocess.run(
                ["ffmpeg", "-nostdin", "-y", "-v", "fatal",
                 "-protocol_whitelist", "file", "-format_whitelist", ",".join(UPLOAD_DEMUXERS), "-i", path,
                 "-f", sample_format, "-acodec", "pcm_" + sample_format, "-ac", "1", "-ar", str(SAMPLE_RATE),
                 "file:" + out_path],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=budget,
            )
        except subprocess.TimeoutExpired:
            raise DecoderUnavailable(f"decoding the upload did not finish within {budget:.0f}s") from None
        except OSError as exc:  # not installed, or the machine cannot start a process
            raise DecoderUnavailable(f"the decoder could not be started (errno {exc.errno})") from None
        _check_decode(decoded, out_path)
        size = os.path.getsize(out_path) if os.path.exists(out_path) else 0
        if size == 0:
            return np.zeros(0, dtype=dtype)
        return np.memmap(out_path, dtype=dtype, mode="r")
    except BaseException:
        _unlink_quietly(out_path)
        raise


def _decoded_path(path: str, sample_format: str) -> str:
    return f"{path}.{sample_format}"


def _unlink_quietly(path: str) -> None:
    try:
        os.unlink(path)
    except OSError:
        pass


def _check_decode(decoded, out_path: str) -> None:
    """Raise for a decode that did not finish; see _decode_samples for what each case means."""
    if decoded.returncode != 0:
        log.warning("ffmpeg ended with %d: %r", decoded.returncode, decoded.stderr[-200:].decode(errors="replace"))
    # 255: ffmpeg caught SIGTERM or SIGINT (a shutdown, a pkill) and left by itself, or the
    # system refused it something (EPERM). A few crafted files end like that, too: retried,
    # because a good recording must not be written off. A signal in the few milliseconds of
    # opening can still look like a bad or an empty file.
    if decoded.returncode < 0 or decoded.returncode == 255:
        raise DecoderUnavailable(f"the decoder was stopped before it was done ({decoded.returncode})")
    if decoded.returncode != 0:
        # The decoded samples now go to disk, so a full disk also ends ffmpeg early. That is
        # this server's trouble, not a fact about the file.
        # ffmpeg ends with -ENOSPC & 0xff (228) when it cannot write the samples (measured with
        # ffmpeg 9.0.1 on a 4 MB volume). That is this server's trouble; every other exit is
        # still a fact about the file, whatever the free space.
        if decoded.returncode == 256 - errno.ENOSPC:
            free = shutil.disk_usage(os.path.dirname(out_path) or ".").free
            raise DecoderUnavailable(f"the decoded audio could not be stored ({free} bytes free)")
        raise UndecodableUpload(
            f"Failed to load audio: ffmpeg exit {decoded.returncode}; the upload could not be read as audio: it is "
            f"damaged, has no sound, or is none of {', '.join(UPLOAD_DEMUXERS)}"
        )


class _UploadAudio:
    """One stored upload and its decodes: each format is decoded at most once, when first asked
    for; ``remove_decodes`` deletes them and ``remove`` the upload as well. Asking again after a failed decode repeats
    the failure without running ffmpeg again."""

    def __init__(self, path: str):
        self.path = path
        self._decoded: dict = {}

    def samples(self, sample_format: str):
        if sample_format not in self._decoded:
            try:
                self._decoded[sample_format] = _decode_samples(self.path, sample_format)
            except Exception as exc:
                self._decoded[sample_format] = exc
        found = self._decoded[sample_format]
        if isinstance(found, Exception):
            raise found
        return found

    def s16(self):
        """Whisper and ECAPA's audio (mixed down within full scale)."""
        return self.samples("s16le")

    def f32(self):
        """VAD and diarization's audio (stereo 3 dB louder than s16, as it always was)."""
        return self.samples("f32le")

    def remove_decodes(self) -> None:
        self._decoded.clear()
        for sample_format in ("s16le", "f32le"):
            _unlink_quietly(_decoded_path(self.path, sample_format))

    def remove(self) -> None:
        """Delete the upload and its decodes."""
        self.remove_decodes()
        _unlink_quietly(self.path)


def _whisper_audio(samples):
    """What mlx_whisper.load_audio(path) returned for these int16 samples. Call it in the
    thread that transcribes: MLX aborts the process when another one reads the array."""
    import mlx.core as mx

    return mx.array(samples).astype(mx.float32) / 32768.0


# ---------------------------------------------------------------------------
# Optional speaker EMBEDDINGS — speechbrain ECAPA-TDNN (spkrec-ecapa-voxceleb, 192-dim).
# CRITICAL: this is the SAME embedding space Strix/IndrasNet store (ADR-022). pyannote
# computes its own embeddings internally (a DIFFERENT model / space), so cross-recording
# speaker identity requires re-emitting vectors in THIS ECAPA space — never mix spaces.
# ---------------------------------------------------------------------------
_ecapa: dict = {"model": None, "error": None}


def _get_ecapa():
    if _ecapa["model"] is not None or _ecapa["error"] is not None:
        return _ecapa["model"]
    try:
        try:
            from speechbrain.inference.speaker import EncoderClassifier   # speechbrain >= 1.0
        except ImportError:
            from speechbrain.pretrained import EncoderClassifier          # older
        dev = os.getenv("LOCAL_STT_EMBED_DEVICE", "cpu").strip().lower()  # ECAPA is small; CPU safe+fast
        t0 = time.perf_counter()
        m = EncoderClassifier.from_hparams(
            source="speechbrain/spkrec-ecapa-voxceleb",
            savedir=os.path.expanduser("~/.cache/speechbrain/spkrec-ecapa-voxceleb"),
            run_opts={"device": dev},
        )
        _ecapa["model"] = m
        log.info("ECAPA embedder loaded (spkrec-ecapa-voxceleb, 192-dim) on %s in %.1fs", dev, time.perf_counter() - t0)
    except Exception as e:
        _ecapa["error"] = f"{type(e).__name__}: {e}"
        log.exception("ECAPA load FAILED")
    return _ecapa["model"]


# ---------------------------------------------------------------------------
# No-speech gate — silero-vad. Lazy + cached. The single biggest source of Whisper
# hallucination on the live/relay path is silence/ambient chunks, where the model
# invents filler ("thank you", "¡Suscríbete al canal!"). If VAD finds no voice
# activity we skip transcription entirely.
# ---------------------------------------------------------------------------
_vad: dict = {"model": None, "error": None}


def _get_vad():
    if _vad["model"] is not None or _vad["error"] is not None:
        return _vad["model"]
    try:
        from silero_vad import load_silero_vad
        _vad["model"] = load_silero_vad()
        log.info("silero-vad loaded (no-speech gate)")
    except Exception as e:
        _vad["error"] = f"{type(e).__name__}: {e}"
        log.warning("silero-vad unavailable; no-speech gate DISABLED: %s", _vad["error"])
    return _vad["model"]


def _vad_analyze(audio: "_UploadAudio"):
    """{regions, speech_dbfs, head_dbfs, tail_dbfs, total_s} — or None if VAD can't run.

    THE REGIONS ARE THE POINT. silero already returns WHERE the speech is; the
    previous version summed them into a scalar and threw the locations away:

        speech_s = sum(t["end"] - t["start"] for t in ts) / 16000.0
        return speech_s >= VAD_MIN_SPEECH_S

    which makes the gate WHOLE-FILE. A 40-minute meeting with 10 minutes of
    silent lead-in has ~1800s of speech, sails past a 0.25s threshold, and the
    ENTIRE file — silence included — goes to the model. Whisper fills that
    silence with filler: 3,739 measured blocks of "Thank you." and similar from
    this engine, in exactly-30.0s spans (its window length), clustered at
    recording heads. Zero such blocks came from the whisperx path, which
    VAD-segments by design.

    ALSO RETURNS LEVELS, because silero is a NEURAL classifier, not a level
    meter, and acting on it alone is only safe in one direction. Failing to gate
    costs hallucinated filler — visible junk. Wrongly cropping costs REAL SPEECH
    — invisible loss. A soft talker, a distant mic, or a quiet non-English
    passage can all score as non-speech. So the caller gets the actual measured
    level of the dead air AND of the confirmed speech, and can require a real
    gap between them before deleting anything. Normalised per-recording, not an
    absolute threshold: what counts as silence in a loud room is not what counts
    in a quiet one.

    Audio is decoded by the service FFmpeg CLI (_decode_samples), not
    silero's read_audio, which goes through TorchCodec and broke under FFmpeg 9.
    silero runs over 10-minute slices of it (long_audio.vad_analysis), so the gate
    never holds a whole recording.
    """
    m = _get_vad()
    if m is None:
        return None
    try:
        import torch
        from silero_vad import get_speech_timestamps

        samples = audio.f32()
        if samples.size == 0:
            raise ValueError("FFmpeg decoded no audio samples for VAD")
        total_s = samples.size / SAMPLE_RATE
        # A recording that is one window for the models is one slice for the gate too:
        # silero starts cold on every slice, and short recordings must hear what they always did.
        slice_s = VAD_SLICE_SECONDS if total_s > WINDOW_SECONDS + WINDOW_TAIL_SECONDS else total_s + 1.0
        return long_audio.vad_analysis(
            samples,
            lambda window: get_speech_timestamps(torch.from_numpy(window), m, sampling_rate=SAMPLE_RATE),
            slice_s, VAD_SLICE_OVERLAP_SECONDS,
        )
    except Exception as e:
        log.warning("VAD check failed (%s) — not gating", e)
        return None


def _vad_speech_seconds(analysis) -> float:
    if not isinstance(analysis, dict):
        return 0.0
    return sum(
        max(0.0, float(end) - float(start))
        for start, end in (analysis.get("regions") or [])
    )


def _serialize_vad_analysis(analysis):
    """Convert internal tuples/-inf levels into a strict JSON-safe shape."""
    if not isinstance(analysis, dict):
        return None

    def finite_or_none(value):
        try:
            number = float(value)
        except (TypeError, ValueError):
            return None
        return number if math.isfinite(number) else None

    return {
        "regions": [
            {"start": float(start), "end": float(end)}
            for start, end in (analysis.get("regions") or [])
        ],
        "speech_seconds": round(_vad_speech_seconds(analysis), 3),
        "speech_dbfs": finite_or_none(analysis.get("speech_dbfs")),
        "head_dbfs": finite_or_none(analysis.get("head_dbfs")),
        "tail_dbfs": finite_or_none(analysis.get("tail_dbfs")),
        "total_seconds": finite_or_none(analysis.get("total_s")),
    }


def _has_speech(path: str):
    """True/False after VAD; None means unavailable/error and callers fail open."""
    audio = _UploadAudio(path)
    try:
        analysis = _vad_analyze(audio)
    finally:
        audio.remove_decodes()
    if analysis is None:
        return None
    return _vad_speech_seconds(analysis) >= VAD_MIN_SPEECH_S


def _ecapa_encoder(m):
    """ECAPA as a function of one float clip (int16 level / 32768) -> 192-dim numpy vector."""
    import torch

    def encode(clip):
        with torch.no_grad():
            return m.encode_batch(torch.from_numpy(np.ascontiguousarray(clip)).unsqueeze(0)).reshape(-1).detach().cpu().numpy()
    return encode


def _embed_segments(samples, segments):
    """ECAPA 192-dim embedding per segment (`segments[].embedding`) + per-speaker mean
    (`speaker_embeddings`). -> (segments, speaker_embeddings|None, dim|None). Same vector
    space as Strix so cross-recording speaker matching stays valid. ``samples`` is the
    upload's s16 decode; each segment reads only its own span of it."""
    m = _get_ecapa()
    if m is None:
        return segments, None, None
    import torch
    spk_vecs, dim = {}, None
    for seg in segments:
        s = int(max(0.0, float(seg.get("start") or 0.0)) * SAMPLE_RATE)
        e = int(float(seg.get("end") or 0.0) * SAMPLE_RATE)
        if e - s < int(0.2 * SAMPLE_RATE):          # too short to embed reliably
            seg["embedding"] = None
            continue
        clip = torch.from_numpy(samples[s:e].astype(np.float32) / 32768.0).unsqueeze(0)
        with torch.no_grad():
            vec = m.encode_batch(clip).reshape(-1).detach().cpu().tolist()
        seg["embedding"] = vec
        dim = dim or len(vec)
        spk = seg.get("speaker")
        if spk is not None:
            spk_vecs.setdefault(spk, []).append(vec)
    speaker_embeddings = ({spk: [sum(c) / len(c) for c in zip(*vs)] for spk, vs in spk_vecs.items()}
                          if spk_vecs else None)
    return segments, speaker_embeddings, dim


def _diarize(pipe, audio: "_UploadAudio", rid: str = ""):
    """Speaker turns for the whole upload, one bounded window at a time -> (turns, speakers, linking|None).

    A recording up to 25 minutes is one window and pyannote's answer is used as it is.
    Longer ones run pyannote per 20-minute window (30 s overlap) and link each window's
    speakers with ECAPA voice vectors (long_audio.diarize_windows)."""
    import torch

    samples = audio.f32()
    if samples.size == 0:
        raise ValueError("FFmpeg decoded no audio samples for diarization")
    windows = windowing.plan_overlapped_windows(
        samples.size / SAMPLE_RATE, WINDOW_SECONDS, DIARIZE_OVERLAP_SECONDS, WINDOW_TAIL_SECONDS)

    def run(window):
        return pipe({"waveform": torch.from_numpy(window).unsqueeze(0), "sample_rate": SAMPLE_RATE})

    embed, s16 = None, None
    if len(windows) > 1:
        m = _get_ecapa()
        embed = _ecapa_encoder(m) if m is not None else None
        s16 = audio.s16()
    return long_audio.diarize_windows(run, samples, s16, embed, windows, SPEAKER_LINK_MAX_DISTANCE, rid,
                                      SPEAKER_LINK_MIN_MAJOR_SECONDS)


@app.post("/internal/voice/ecapa")
async def encode_voice_windows(request: Request):
    usage_log.note(model="speechbrain/spkrec-ecapa-voxceleb")
    return await encode_scoped_voice(request, _get_ecapa)


class VoiceFrames(Response):
    """Two newline-delimited JSON objects on one request, without detached work."""

    media_type = "application/x-ndjson"

    def __init__(self, preview, finish, cleanup):
        super().__init__(headers={"Cache-Control": "no-store"})
        del self.headers["content-length"]
        self.preview = preview
        self.finish = finish
        self.cleanup = cleanup

    async def __call__(self, scope, receive, send):
        try:
            await send({"type": "http.response.start", "status": 200, "headers": self.raw_headers})
            await send({"type": "http.response.body", "body": self.preview + b"\n", "more_body": True})
            final = await self.finish()
            await send({"type": "http.response.body", "body": final.body + b"\n"})
        finally:
            # Hold the model slot and the private audio until speaker work ends.
            import anyio
            with anyio.CancelScope(shield=True):
                await self.cleanup()


@app.post("/v1/audio/transcriptions")
async def transcribe(
    file: UploadFile = File(...),
    model: str | None = Form(None),
    language: str | None = Form(None),
    response_format: str = Form("json"),
    diarize: str | None = Form(None),
    include_embeddings: str | None = Form(None),
    word_timestamps: str | None = Form(None),
    timestamp_granularities: str | None = Form(None),
) -> JSONResponse:
    """OpenAI-compatible transcription → {text, segments[], language}.

    Optional, all parity with Strix's WhisperX (gated by request flags so plain
    calls stay fast):
      - `diarize=true`         → pyannote speaker-diarization-3.1; tags
                                 `segments[].speaker` + top-level `speakers[]`.
      - `include_embeddings=true` → speechbrain ECAPA-TDNN (spkrec-ecapa-voxceleb,
                                 192-dim — the SAME space IndrasNet/Strix store, ADR-022)
                                 per segment (`segments[].embedding`) and per speaker
                                 (`speaker_embeddings`). Implies diarization.
      - `word_timestamps=true` (or `timestamp_granularities` containing "word", ADR-034)
                                 → `segments[].words: [{word,start,end}]`.
    Response stays OpenAI-compatible (top-level `text`).
    """
    def _truthy(v):
        return (v or "").strip().lower() in ("1", "true", "yes", "on")
    want_embeddings = _truthy(include_embeddings)
    want_diarize = _truthy(diarize) or want_embeddings          # embeddings need speaker turns
    want_words = _truthy(word_timestamps) or "word" in (timestamp_granularities or "").lower()
    usage_log.note(model=DEFAULT_MODEL)

    # Do not create an unbounded wait queue. In the single event loop there is
    # no suspension point between this check and the immediate semaphore
    # acquire, so an available slot cannot be stolen between the two operations.
    # EarlySaturationGate already refused a request that arrived while the slot was
    # taken; this check catches one whose upload began while the slot was free and
    # finished after another request took it.
    if _slots.locked():
        return _saturated_response()

    await _slots.acquire()
    _inflight["n"] += 1
    audio = None
    rid = uuid.uuid4().hex[:8]
    handed_off = False

    async def cleanup():
        try:
            def _cleanup_request() -> None:
                if audio is not None:
                    audio.remove()
                # Release GPU memory caches after every request. mlx-whisper
                # (Metal) and pyannote-on-MPS each keep a buffer cache at the
                # high-water mark of the largest allocation and never free it on
                # their own -> the server creeps (observed ~11 GB after 7 days).
                # clear_cache() returns those buffers; model weights stay resident.
                try:
                    import mlx.core as mx
                    mx.clear_cache()
                except Exception:
                    pass
                try:
                    import torch
                    if torch.backends.mps.is_available():
                        torch.mps.empty_cache()
                except Exception:
                    pass

            await run_in_threadpool(_cleanup_request)
        finally:
            _inflight["n"] -= 1
            _slots.release()

    try:
        # Lazy import remains cheap at module import time, but first-load work is
        # itself blocking and therefore belongs in the worker pool.
        mlx_whisper = await run_in_threadpool(importlib.import_module, "mlx_whisper")
        _state["requests"] += 1
        suffix = _upload_suffix(file.filename)

        def _write_temp_audio() -> tuple[str, int]:
            # Copied from Starlette's spool in 1 MiB pieces: the upload is never one bytes
            # object in this process (it used to be, up to 512 MiB).
            stored, size = None, 0
            try:
                file.file.seek(0)
                with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
                    stored = tmp.name
                    while True:
                        piece = file.file.read(1 << 20)
                        if not piece:
                            break
                        tmp.write(piece)
                        size += len(piece)
                return stored, size
            except OSError as exc:  # its own text names a local path and can read "no such file"
                if stored:  # a full disk must not keep half of every attempt
                    _unlink_quietly(stored)
                raise DecoderUnavailable(f"the upload could not be stored (errno {exc.errno})") from exc

        stored, size = await run_in_threadpool(_write_temp_audio)
        audio = _UploadAudio(stored)
        log.info(
            "[%s] transcribe request: file=%s bytes=%d model=%s language=%s format=%s",
            rid, file.filename, size, model or DEFAULT_MODEL, language or "auto", response_format,
        )
        if not size:
            _state["failures"] += 1
            log.warning("empty audio payload for file=%s", file.filename)
            return JSONResponse(status_code=400, content={"error": "empty audio payload"})

        # No-speech gate (#1): if silero-vad finds no voice activity, skip the model
        # entirely and return empty — otherwise it hallucinates filler on silence/
        # ambient. Fails OPEN (None -> transcribe) so a broken gate never drops audio.
        vad_analysis = (
            await run_in_threadpool(_vad_analyze, audio)
            if VAD_GATE
            else None
        )
        serialized_vad = _serialize_vad_analysis(vad_analysis)
        if isinstance(vad_analysis, dict):
            usage_log.note(audio_seconds=vad_analysis.get("total_s"))
        if vad_analysis is not None and _vad_speech_seconds(vad_analysis) < VAD_MIN_SPEECH_S:
            _state["ready"] = True
            log.info("VAD gate: no speech in file=%s -> empty result (transcription skipped)", file.filename)
            return JSONResponse({
                "text": "", "segments": [], "language": None,
                "speakers": None, "speaker_embeddings": None,
                "diarization": None, "embeddings": None,
                "_engine": "mlx-whisper", "_model": DEFAULT_MODEL,
                "_requested_model": model, "_elapsed_seconds": 0.0, "_vad_gated": True,
                "_vad_analysis": serialized_vad,
            })
        # OpenAI-compatible clients send a `model` form field (e.g. "whisper-1",
        # "whisper-large-v3-turbo"). This server serves ONE preloaded model, so IGNORE
        # the client value and always use DEFAULT_MODEL — otherwise mlx-whisper tries to
        # resolve the client string as an HF repo and 500s ("Repository Not Found").
        if model and model != DEFAULT_MODEL:
            log.info("ignoring client model=%r; serving preloaded %s", model, DEFAULT_MODEL)
        kwargs: dict = {"path_or_hf_repo": DEFAULT_MODEL, **ANTI_HALLUCINATION_OPTS}
        if language and language.strip().lower() not in ("", "auto", "none"):
            kwargs["language"] = language.strip()
        if want_words:
            kwargs["word_timestamps"] = True            # mlx-whisper emits per-word start/end
            kwargs["hallucination_silence_threshold"] = 2.0  # skip silent spans it tries to fill (needs word ts)

        t0 = time.perf_counter()

        def _transcribe_all() -> dict:
            # One thread for every window: MLX aborts when another thread reads its arrays.
            samples = audio.s16()
            usage_log.note(audio_seconds=len(samples) / SAMPLE_RATE)
            regions = vad_analysis.get("regions") if isinstance(vad_analysis, dict) else None
            plan = long_audio.plan_whisper_windows(samples, regions, WINDOW_SECONDS,
                                                   WHISPER_CUT_TOLERANCE_SECONDS, WINDOW_TAIL_SECONDS)
            if len(plan) > 1:
                log.info("[%s] whisper: %.1fs in %d window(s) cut at %s", rid, len(samples) / SAMPLE_RATE, len(plan),
                         [round(end, 1) for _start, end in plan[:-1]])
            return long_audio.transcribe_windows(mlx_whisper.transcribe, _whisper_audio, samples, plan, kwargs, rid)

        # BLOCKING (seconds-to-minutes of Metal/ANE compute) -> must not run on the loop
        result = await run_in_threadpool(_transcribe_all)
        elapsed = time.perf_counter() - t0

        segments = []
        for i, seg in enumerate(result.get("segments", []) or []):
            s = {"id": i, "start": seg.get("start"), "end": seg.get("end"),
                 "text": (seg.get("text") or "").strip()}
            if want_words:
                s["words"] = [{"word": (w.get("word") or "").strip(), "start": w.get("start"), "end": w.get("end")}
                              for w in (seg.get("words") or [])]
            segments.append(s)
        audio_dur = segments[-1]["end"] if segments and segments[-1]["end"] else None
        _state["ready"] = True
        text = (result.get("text") or "").strip()

        async def finish():
            nonlocal segments
            diar_info = None
            speakers = None
            if want_diarize:
                pipe = await run_in_threadpool(_get_diarizer)
                if pipe is None:                          # missing dep / auth / download — report, don't crash
                    diar_info = {"error": _diar.get("error") or "diarizer unavailable"}
                    log.warning("diarize requested but unavailable: %s", diar_info["error"])
                else:
                    d0 = time.perf_counter()
                    try:
                        turns, speakers, linking = await run_in_threadpool(_diarize, pipe, audio, rid)
                        segments, _labels = stitching.assign_speakers(segments, turns)
                        d_elapsed = time.perf_counter() - d0
                        diar_info = {"device": _diar.get("device"), "speakers": speakers, "n_speakers": len(speakers),
                                     "elapsed_seconds": round(d_elapsed, 3),
                                     "realtime_x": round(audio_dur / d_elapsed, 2) if (audio_dur and d_elapsed) else None}
                        if linking:
                            diar_info["windowing"] = linking
                        log.info("diarize ok: %d speaker(s) on %s in %.2fs (%.1fx realtime)", len(speakers),
                                 _diar.get("device"), d_elapsed, (audio_dur / d_elapsed) if (audio_dur and d_elapsed) else 0.0)
                    except Exception as exc:
                        # The transcript has already been computed. Speaker labels are optional
                        # enrichment, so a decoder/model failure must not throw the transcript
                        # away or make callers retry the whole recording on another machine.
                        diar_info = {"error": f"{type(exc).__name__}: {exc}"}
                        log.exception("diarize FAILED after transcription; returning unlabelled transcript")

            emb_info = None
            speaker_embeddings = None
            if want_embeddings:
                e0 = time.perf_counter()
                try:
                    segments, speaker_embeddings, edim = await run_in_threadpool(
                        lambda: _embed_segments(audio.s16(), segments)
                    )
                    if edim:
                        emb_info = {"model": "speechbrain/spkrec-ecapa-voxceleb", "dim": edim,
                                    "n_speaker_vectors": len(speaker_embeddings or {}),
                                    "elapsed_seconds": round(time.perf_counter() - e0, 3)}
                        log.info("embeddings ok: %d-dim ECAPA, %d speaker vec(s) in %.2fs",
                                 edim, len(speaker_embeddings or {}), time.perf_counter() - e0)
                    else:
                        emb_info = {"error": _ecapa.get("error") or "embedder unavailable"}
                        log.warning("embeddings requested but unavailable: %s", emb_info["error"])
                except Exception as e:  # never fail the whole transcription on embeddings
                    emb_info = {"error": f"{type(e).__name__}: {e}"}
                    log.exception("embeddings FAILED")

            log.info(
                "transcribe ok: file=%s audio=%.1fs in %.2fs (%.1fx realtime) segs=%d lang=%s chars=%d diarize=%s",
                file.filename, audio_dur or 0.0, elapsed,
                (audio_dur / elapsed) if audio_dur else 0.0, len(segments), result.get("language"), len(text), want_diarize,
            )
            if DEBUG:
                log.debug("transcript preview: %s", text[:300])
            return JSONResponse({
                "text": text,
                "segments": segments,
                "language": result.get("language"),
                "speakers": speakers,
                "speaker_embeddings": speaker_embeddings,
                "diarization": diar_info,
                "embeddings": emb_info,
                "_engine": "mlx-whisper",
                "_model": DEFAULT_MODEL,
                "_requested_model": model,
                "_elapsed_seconds": round(elapsed, 3),
                "_vad_gated": False,
                "_vad_analysis": serialized_vad,
            })

        if response_format == "voice_frames_v1" and want_diarize and text:
            preview = JSONResponse({
                "text": text, "segments": segments, "language": result.get("language"),
                "_engine": "mlx-whisper", "_model": DEFAULT_MODEL,
                "_elapsed_seconds": round(elapsed, 3), "_vad_gated": False,
                "_vad_analysis": serialized_vad,
            })
            response = VoiceFrames(preview.body, finish, cleanup)
            handed_off = True
            return response
        return await finish()
    except Exception as exc:  # fail loudly, never silently (AGENTS.md §9)
        _state["failures"] += 1
        log.exception("transcribe FAILED: file=%s", file.filename)
        return JSONResponse(status_code=500, content={"error": f"{type(exc).__name__}: {exc}"})
    finally:
        if not handed_off:
            await cleanup()


def _apply_memory_tripwires() -> None:
    """Startup limits that make a memory regression fail early instead of filling the machine.

    Windows bound the memory (docs/adr/2026-12-18-mlx-stt-bounded-windows.md); these only
    catch a change that brings whole-file arrays back. MLX's default limit is 1.5x the
    recommended working set (~83 GB on the 64 GiB M5), i.e. none. ``mx.set_memory_limit`` is
    a guideline (MLX waits and frees cache, and raises only when RAM and swap are gone);
    torch's MPS fraction is a hard limit that raises, and a diarization failure keeps the
    transcript. torch counts MLX's Metal memory as its "other allocations", so its limit
    must cover both: with 8 GiB it failed diarization of 30-minute windows on the golden
    set (MPS allocated 3.05 GiB + other 4.89 GiB), hence 16. Each is set by an environment
    variable in GiB; 0 leaves that one unset.
    """
    def gib(name: str, default: str) -> float:
        return max(0.0, float(os.getenv(name, default)))

    try:
        import mlx.core as mx
        limit, cache = gib("MLX_STT_MLX_MEMORY_LIMIT_GIB", "8"), gib("MLX_STT_MLX_CACHE_LIMIT_GIB", "1")
        if limit:
            mx.set_memory_limit(int(limit * 2**30))
        if cache:
            mx.set_cache_limit(int(cache * 2**30))
        log.info("MLX memory limit %.1f GiB, cache limit %.1f GiB (0 = MLX default)", limit, cache)
    except Exception:
        log.exception("could not set MLX memory limits; running without them")
    try:
        import torch
        mps = gib("MLX_STT_TORCH_MPS_LIMIT_GIB", "16")
        if mps and torch.backends.mps.is_available():
            fraction = min(1.0, mps * 2**30 / torch.mps.recommended_max_memory())
            torch.mps.set_per_process_memory_fraction(fraction)
            log.info("torch MPS limit %.1f GiB (fraction %.3f of the recommended working set)", mps, fraction)
    except Exception:
        log.exception("could not set the torch MPS memory limit; running without it")


if __name__ == "__main__":
    _configure_runtime_logging()
    _apply_memory_tripwires()
    # Loopback by default — the endpoint is unauthenticated, so don't expose it
    # on the LAN unless the operator explicitly opts in via LOCAL_STT_HOST.
    host = os.getenv("LOCAL_STT_HOST", "127.0.0.1").strip() or "127.0.0.1"
    log.info(
        "LCT local STT starting on %s:%d — reach via http://127.0.0.1:%d (IPv4; "
        "do NOT use 'localhost' if the caller may resolve it to IPv6 ::1). "
        "Set LOCAL_STT_HOST=0.0.0.0 to expose on the LAN (UNAUTHENTICATED). "
        "engine=mlx-whisper model=%s debug=%s",
        host, PORT, PORT, DEFAULT_MODEL, DEBUG,
    )
    server = uvicorn.Server(uvicorn.Config(
        app,
        host=host,
        port=PORT,
        log_level="debug" if DEBUG else "info",
        access_log=False,
        log_config=None,
    ))

    def _graceful_exit() -> None:
        # uvicorn stops accepting, lets open connections finish, then returns and
        # the process exits 0; launchd (KeepAlive) starts a fresh one.
        server.should_exit = True

    recycler.exit_hook = _graceful_exit
    recycler.check_at_startup()
    server.run()
