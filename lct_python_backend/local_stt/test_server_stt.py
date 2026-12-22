"""Regression tests for the STT anti-hallucination fix (#1).

Test intent:
  1. The repeat-loop attractor (endless "thank you"/"excuse me") — broken by
     condition_on_previous_text=False in ANTI_HALLUCINATION_OPTS.
  2. Hallucinated filler on silence/ambient — caught by the silero-vad no-speech
     gate, while speech regions and relative levels remain visible as JSON-safe
     evidence for later cropping policy.
  3. Blocking model compute must not freeze health checks, and excess requests
     must receive an explicit retryable saturation response instead of queueing
     or materializing another parsed/spooled upload in memory.
  4. Optional speaker diarization failing (e.g. a decoder ABI break) must not
     discard a completed transcript.
  5. Watchdog /health polls must not flood the log, while failed or slow probes
     and every other request stay visible in a size-capped rotating file.
  6. An upload is only ever read as its own audio: one that names another file is
     refused, whatever it is called and whatever else the request asks for. (These
     need the ffmpeg CLI and an Apple GPU, as the server does; without them they fail,
     they do not skip. In a macOS sandbox without Metal most of them fail.)

Run: lct_python_backend/local_stt/.venv/bin/python -m pytest test_server_stt.py -q
(Set STT_SPEECH_FIXTURE=/path/to/speech.wav to also exercise the speech-passes case;
skipped by default so CI needs no private audio.)
"""
import asyncio
import logging
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import types
import wave
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO

import httpx
import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.datastructures import UploadFile

sys.path.insert(0, os.path.dirname(__file__))
import server  # noqa: E402


@pytest.fixture
def anyio_backend():
    # The async tests drive the ASGI app on asyncio only (the server's own loop).
    # anyio's pytest plugin ships with Starlette, so no extra test dependency.
    return "asyncio"


def _write_silence_wav(path, seconds=5.0, sr=16000):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(b"\x00\x00" * int(seconds * sr))


def _wav_bytes(seconds=0.5, channels=1, sr=16000, level=8000):
    """A 440 Hz tone, the same in every channel, as a WAV file."""
    out = BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(2)
        w.setframerate(sr)
        for i in range(int(seconds * sr)):
            w.writeframesraw(struct.pack("<h", int(level * math.sin(2 * math.pi * 440 * i / sr))) * channels)
    return out.getvalue()


def test_anti_hallucination_opts_break_the_repeat_loop():
    # condition_on_previous_text=False is THE fix for the endless-repeat attractor;
    # if a future change flips it back on, the loop bug returns — fail here first.
    assert server.ANTI_HALLUCINATION_OPTS["condition_on_previous_text"] is False
    assert server.ANTI_HALLUCINATION_OPTS["no_speech_threshold"] >= 0.5


def test_vad_gate_finds_no_speech_in_silence():
    if server._get_vad() is None:
        pytest.skip("silero-vad unavailable in this env")
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        path = f.name
    try:
        _write_silence_wav(path, seconds=5.0)
        # No voice activity -> the handler's gate returns empty instead of letting
        # the model hallucinate. _has_speech must be exactly False (not None).
        assert server._has_speech(path) is False
    finally:
        os.unlink(path)


def test_vad_gate_passes_real_speech():
    fixture = os.getenv("STT_SPEECH_FIXTURE")
    if not fixture or not os.path.exists(fixture):
        pytest.skip("set STT_SPEECH_FIXTURE to a speech wav to run this")
    if server._get_vad() is None:
        pytest.skip("silero-vad unavailable in this env")
    assert server._has_speech(fixture) is True


@pytest.mark.anyio
async def test_blocking_transcription_keeps_health_live_and_sheds_overflow(monkeypatch):
    entered = threading.Event()
    release = threading.Event()

    def blocking_transcribe(_path, **_kwargs):
        entered.set()
        if not release.wait(timeout=5):
            raise TimeoutError("test did not release the fake model")
        return {"text": "hello", "segments": [], "language": "en"}

    monkeypatch.setitem(
        sys.modules,
        "mlx_whisper",
        types.SimpleNamespace(transcribe=blocking_transcribe),
    )
    monkeypatch.setattr(server, "VAD_GATE", False)
    monkeypatch.setattr(server, "MAX_CONCURRENCY", 1)
    monkeypatch.setattr(server, "RETRY_AFTER_S", 7)
    monkeypatch.setattr(server, "_slots", asyncio.BoundedSemaphore(1))
    server._inflight["n"] = 0

    transport = httpx.ASGITransport(app=server.app)
    first_request = None
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            first_request = asyncio.create_task(
                client.post(
                    "/v1/audio/transcriptions",
                    files={"file": ("first.wav", _wav_bytes(), "audio/wav")},
                )
            )
            assert await asyncio.to_thread(entered.wait, 15), "fake model was never entered"

            health = await asyncio.wait_for(client.get("/health"), timeout=1.0)
            assert health.status_code == 200
            assert health.json()["busy"] is True
            assert health.json()["inflight"] == 1

            async def rejected_upload_must_not_be_read(_upload):
                raise AssertionError("saturated request materialized its upload")

            # FastAPI has already parsed the multipart body into UploadFile by
            # endpoint dispatch. The processing lane rejects here, before a
            # second body is copied from its spool into application memory.
            # Patch Starlette's class: the multipart parser builds
            # starlette.datastructures.UploadFile instances, and FastAPI's
            # UploadFile is only a subclass, so patching it is never reached.
            monkeypatch.setattr(UploadFile, "read", rejected_upload_must_not_be_read)

            overflow = await asyncio.wait_for(
                client.post(
                    "/v1/audio/transcriptions",
                    files={"file": ("second.wav", b"not-real-audio", "audio/wav")},
                ),
                timeout=1.0,
            )
            assert overflow.status_code == 503
            assert overflow.headers["Retry-After"] == "7"
            assert overflow.json()["code"] == "local_stt_saturated"
            assert overflow.json()["max_concurrency"] == 1
            assert overflow.json()["error"] == "Local STT is at processing capacity; retry later."
    finally:
        release.set()
        if first_request is not None:
            response = await first_request
            assert response.status_code == 200
        server._inflight["n"] = 0


@pytest.mark.anyio
async def test_vad_regions_are_exposed_as_json_safe_response_evidence(monkeypatch):
    def transcribe(_path, **_kwargs):
        return {"text": "hello", "segments": [], "language": "en"}

    monkeypatch.setitem(
        sys.modules,
        "mlx_whisper",
        types.SimpleNamespace(transcribe=transcribe),
    )
    monkeypatch.setattr(server, "VAD_GATE", True)
    monkeypatch.setattr(
        server,
        "_vad_analyze",
        lambda _path: {
            "regions": [(0.4, 1.2), (1.6, 2.0)],
            "speech_dbfs": -23.5,
            "head_dbfs": float("-inf"),
            "tail_dbfs": -61.0,
            "total_s": 2.5,
        },
    )

    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/v1/audio/transcriptions",
            files={"file": ("regions.wav", _wav_bytes(), "audio/wav")},
        )

    assert response.status_code == 200
    evidence = response.json()["_vad_analysis"]
    assert evidence["regions"] == [
        {"start": 0.4, "end": 1.2},
        {"start": 1.6, "end": 2.0},
    ]
    assert evidence["speech_seconds"] == 1.2
    assert evidence["speech_dbfs"] == -23.5
    assert evidence["head_dbfs"] is None
    assert evidence["tail_dbfs"] == -61.0
    assert evidence["total_seconds"] == 2.5
    assert response.json()["_vad_gated"] is False


async def _post_with_vad(monkeypatch, regions):
    calls = []

    def transcribe(path, **kwargs):
        calls.append(kwargs)
        return {"text": "hello", "segments": [], "language": "en"}

    monkeypatch.setitem(sys.modules, "mlx_whisper", types.SimpleNamespace(transcribe=transcribe))
    monkeypatch.setattr(server, "VAD_GATE", True)
    monkeypatch.setattr(server, "_vad_analyze", lambda _path: {
        "regions": regions, "speech_dbfs": -30.0, "head_dbfs": -70.0,
        "tail_dbfs": -70.0, "total_s": 5.0,
    })
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/v1/audio/transcriptions",
            files={"file": ("clip.wav", _wav_bytes(), "audio/wav")},
        )
    return response, calls


@pytest.mark.anyio
async def test_vad_gate_skips_the_model_when_no_speech_is_found(monkeypatch):
    response, calls = await _post_with_vad(monkeypatch, regions=[])

    assert response.status_code == 200
    assert response.json()["_vad_gated"] is True
    assert response.json()["text"] == ""
    assert calls == []


@pytest.mark.anyio
async def test_speech_is_transcribed_with_the_anti_hallucination_options(monkeypatch):
    response, calls = await _post_with_vad(monkeypatch, regions=[(0.5, 3.0)])

    assert response.status_code == 200
    assert response.json()["_vad_gated"] is False
    assert len(calls) == 1
    for key, value in server.ANTI_HALLUCINATION_OPTS.items():
        assert calls[0][key] == value


def test_diarization_failure_preserves_the_transcript(monkeypatch):
    """Test intent: optional speaker enrichment never turns usable STT into HTTP 500."""
    def fail_diarization(audio):
        assert audio["sample_rate"] == 16000 and audio["waveform"].shape[0] == 1
        raise RuntimeError("decoder unavailable")

    monkeypatch.setitem(sys.modules, "mlx_whisper", types.SimpleNamespace(
        transcribe=lambda _path, **_kwargs: {
            "text": "Radhika's message",
            "language": "en",
            "segments": [{"start": 0.0, "end": 1.0, "text": "Radhika's message"}],
        },
    ))
    monkeypatch.setattr(server, "VAD_GATE", False)
    monkeypatch.setattr(server, "_get_diarizer", lambda: fail_diarization)

    response = asyncio.run(server.transcribe(
        UploadFile(filename="voice.wav", file=BytesIO(_wav_bytes())),
        model=None,
        language=None,
        response_format="json",
        diarize="true",
        include_embeddings=None,
        word_timestamps=None,
        timestamp_granularities=None,
    ))

    assert response.status_code == 200
    assert b'Radhika\'s message' in response.body
    assert b'RuntimeError: decoder unavailable' in response.body


# --- Reading an upload ---------------------------------------------------------
# Test intent:
#   - a playlist, a script, or a file that is both audio and a script never gets the file it
#     names transcribed, under any name, with the speech gate on or off and with any flag,
#     and nothing in the reply tells whether that file exists. Each such upload is first
#     shown to work on an unrestricted ffmpeg, so a test that cannot fail shows up;
#   - everything a request starts is told what it may read, and no model is ever given a
#     path it could open by itself; no decode runs on the event loop;
#   - every container the callers send still gives its samples, whatever it is called;
#   - Whisper and embeddings get 16-bit samples, VAD and diarization float ones, as before;
#   - a fact about the file and this server's own trouble stay distinguishable to callers.
HOSTILE_KINDS = ["playlist", "playlist by url", "script", "script that is also an MP3"]


def _hostile_upload(kind, target):
    playlist = f"#EXTM3U\n#EXT-X-TARGETDURATION:9\n#EXTINF:9.0,\n{target}\n#EXT-X-ENDLIST\n".encode()
    script = f"ffconcat version 1.0\nfile '{target.name}'\n".encode()
    return {
        "playlist": playlist,
        "playlist by url": playlist.replace(str(target).encode(), b"file://" + str(target).encode()),
        "script": script,
        "script that is also an MP3": script + b"#" + (b"\xff\xfb\x90\xc4" + b"\x55" * 413) * 200,
    }[kind]


def _somebody_elses_recording(folder):
    """An MP3: ffmpeg's playlist reader opens those, and would not open a WAV."""
    target = folder / "private.mp3"
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=440:duration=2:sample_rate=16000",
                    "-c:a", "libmp3lame", str(target)], check=True)
    return target


class _Model:
    """Stands in for mlx_whisper and notes what it was asked to transcribe."""

    def __init__(self):
        self.given = []

    def transcribe(self, audio, **_kwargs):
        # An MLX array must be read in the thread that made it, as the real model does.
        self.given.append(audio if isinstance(audio, (str, bytes, os.PathLike)) else np.array(audio))
        return {"text": "the model ran", "language": "en", "segments": [{"start": 0.0, "end": 0.4, "text": "the model ran"}]}


class _Diarization:
    class Turn:
        start, end = 0.0, 0.5

    def itertracks(self, yield_label):
        return [(self.Turn, None, "SPEAKER_00")]


class _Served:
    def __init__(self, model):
        self.model, self.heard = model, {}
        self._client = TestClient(server.app)

    def post(self, payload, name="clip.wav", **fields):
        return self._client.post("/v1/audio/transcriptions", files={"file": (name, payload, "application/octet-stream")}, data=fields)


EVERYTHING = {"word_timestamps": "true", "diarize": "true", "include_embeddings": "true"}


@pytest.fixture(params=["gate on", "gate off"])
def served(request, monkeypatch, tmp_path):
    """The whole request path with the models replaced by stand-ins that note what they hear.

    Uploads are stored in tmp_path/uploads. The speech gate is on, as it runs, and off."""
    import torch

    uploads = tmp_path / "uploads"
    uploads.mkdir()
    served = _Served(_Model())
    monkeypatch.setitem(sys.modules, "mlx_whisper", served.model)
    monkeypatch.setattr(tempfile, "tempdir", str(uploads))
    monkeypatch.setattr(server, "VAD_GATE", request.param == "gate on")
    monkeypatch.setattr(server, "_get_vad", lambda: object())
    monkeypatch.setitem(sys.modules, "silero_vad", types.SimpleNamespace(
        get_speech_timestamps=lambda wav, *a, **k: served.heard.update(vad=wav.numpy()) or [{"start": 0, "end": 8000}]))

    class Ecapa:
        def encode_batch(self, clip):
            served.heard["embeddings"] = clip.numpy()
            return torch.ones(1, 1, 192)

    def diarizer(audio):
        served.heard.update(diarization=audio["waveform"].numpy(), rate=audio["sample_rate"])
        return _Diarization()

    monkeypatch.setattr(server, "_get_diarizer", lambda: diarizer)
    monkeypatch.setattr(server, "_get_ecapa", lambda: Ecapa())
    served.uploads = uploads
    served.decodes = 2  # with EVERYTHING asked for: s16 and f32, each once, whatever reads them
    return served


@pytest.mark.parametrize("name", ["clip.wav", "clip.mp3", "clip.webm", "list.m3u8", "list.M3U8", "list.ffconcat", "clip"])
@pytest.mark.parametrize("kind", HOSTILE_KINDS)
def test_an_upload_that_names_another_file_is_refused(served, kind, name):
    target = _somebody_elses_recording(served.uploads)
    response = served.post(_hostile_upload(kind, target), name, **EVERYTHING)

    assert served.model.given == [] and served.heard == {}, "a model was given something"
    assert response.status_code == 500
    assert str(served.uploads) not in response.text and "private" not in response.text
    # nothing is left behind, and the reply is the same when the named file does not exist
    assert os.listdir(served.uploads) == ["private.mp3"]
    target.unlink()
    assert served.post(_hostile_upload(kind, target), name, **EVERYTHING).text == response.text


@pytest.mark.parametrize("sample_format", ["s16le", "f32le"])
@pytest.mark.parametrize("kind", HOSTILE_KINDS)
def test_neither_decode_follows_an_upload_to_another_file(tmp_path, kind, sample_format):
    upload = tmp_path / "upload.m3u8"  # also when it is stored under the name that suits it best
    upload.write_bytes(_hostile_upload(kind, _somebody_elses_recording(tmp_path)))
    unrestricted = subprocess.run(["ffmpeg", "-nostdin", "-v", "quiet", "-i", str(upload), "-f", "s16le", "-ac", "1", "-ar", "16000", "pipe:1"],
                                  stdin=subprocess.DEVNULL, stdout=subprocess.PIPE)
    assert len(unrestricted.stdout) > 32000, "control: an unrestricted ffmpeg reads the other file"

    with pytest.raises(server.UndecodableUpload):
        server._decode_samples(str(upload), sample_format)
    assert sorted(os.listdir(tmp_path)) == ["private.mp3", "upload.m3u8"], "a failed decode left its output behind"


def _mov_that_points_at(neighbour, tmp_path):
    """A QuickTime file whose sound is in another file beside it (a data reference with an alias record)."""
    source = tmp_path / "source.mov"
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(neighbour), "-c:a", "copy", "-movflags", "+faststart", str(source)], check=True)
    data = source.read_bytes()
    moov = data[data.index(b"moov") - 4:]
    moov = moov[:struct.unpack(">I", moov[:4])[0]]
    name = neighbour.name.encode()
    path = b"uploads/" + name
    record = bytearray(150)
    struct.pack_into(">IHHH", record, 0, 0, 150, 2, 0)
    record[10] = 6
    record[10:38] = (b"\x06volume" + b"\0" * 28)[:28]
    record[50:114] = (bytes([len(name)]) + name + b"\0" * 64)[:64]
    struct.pack_into(">HH", record, 130, 1, 1)
    tail = b"".join(struct.pack(">HH", kind, len(value)) + value + (b"\0" if len(value) % 2 else b"") for kind, value in ((2, path), (18, path)))
    alias = bytes(record) + tail + struct.pack(">HH", 0xFFFF, 0)
    alias = alias[:4] + struct.pack(">H", len(alias)) + alias[6:]
    entry = struct.pack(">I", 12 + len(alias)) + b"alis" + b"\0\0\0\0" + alias
    at = moov.index(b"dref") - 4
    size = struct.unpack(">I", moov[at:at + 4])[0]
    dref = struct.pack(">I", 16 + len(entry)) + b"dref" + struct.pack(">II", 0, 1) + entry
    grown = len(dref) - size
    out = bytearray(moov[:at] + dref + moov[at + size:])
    for box in (b"moov", b"trak", b"mdia", b"minf", b"dinf"):
        k = out.index(box) - 4
        struct.pack_into(">I", out, k, struct.unpack(">I", out[k:k + 4])[0] + grown)
    return data[:data.index(b"moov") - 4] + bytes(out)


def test_a_quicktime_file_that_points_at_another_one_gives_no_sound(served):
    """mov is on the list although it can refer to other files: ffmpeg follows that only when told to."""
    neighbour = served.uploads / "neighbour.mov"
    neighbour.write_bytes(b"")
    subprocess.run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=440:duration=2:sample_rate=16000", "-c:a", "pcm_s16le",
                    "-movflags", "+faststart", str(neighbour)], check=True)
    upload = _mov_that_points_at(neighbour, served.uploads)
    hostile = served.uploads / "hostile.mov"
    hostile.write_bytes(upload)
    told_to = subprocess.run(["ffmpeg", "-nostdin", "-v", "quiet", "-enable_drefs", "1", "-use_absolute_path", "1", "-i", str(hostile),
                              "-f", "s16le", "-ac", "1", "-ar", "16000", "pipe:1"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE)
    assert len(told_to.stdout) > 32000, "control: an ffmpeg that is told to follow it reads the other file"

    served.post(upload, "clip.mov", **EVERYTHING)
    heard = served.model.given + [audio for audio in served.heard.values()]
    assert all(np.size(audio) == 0 for audio in heard)


def test_everything_a_request_starts_is_told_what_it_may_read(served, tmp_path, monkeypatch):
    """Seen from outside the process: stand-ins first on PATH note every ffmpeg and ffprobe, however it was started."""
    folder, started = tmp_path / "bin", tmp_path / "started"
    folder.mkdir()
    for tool in ("ffmpeg", "ffprobe", "ffplay"):
        (folder / tool).write_text(f'#!/bin/sh\n{{ printf "%s|" {tool} "$@"; echo; }} >> "{started}"\nexec "{shutil.which(tool) or "/usr/bin/false"}" "$@"\n')
        (folder / tool).chmod(0o755)
    monkeypatch.setenv("PATH", f"{folder}:/usr/bin:/bin")
    response = served.post(_wav_bytes(), **EVERYTHING)

    assert response.status_code == 200
    assert response.json()["speakers"] == ["SPEAKER_00"] and len(response.json()["speaker_embeddings"]["SPEAKER_00"]) == 192
    lines = started.read_text().splitlines()
    assert len(lines) == served.decodes
    for line in lines:
        command = line.split("|")
        before_input = command[:command.index("-i")]
        assert command[0] == "ffmpeg" and "-nostdin" in before_input
        assert before_input[before_input.index("-v") + 1] == "fatal"  # its messages are kept in memory
        assert before_input[before_input.index("-protocol_whitelist") + 1] == "file"
        assert before_input[before_input.index("-format_whitelist") + 1].split(",") == list(server.UPLOAD_DEMUXERS)
        assert "enable_drefs" not in line
    assert len(served.model.given) == 1 and not isinstance(served.model.given[0], (str, bytes, os.PathLike))


def test_no_model_reads_the_upload_from_the_disk(served, monkeypatch):
    for library in ("torchaudio", "torchcodec.decoders", "soundfile"):
        module = pytest.importorskip(library) if library == "torchaudio" else sys.modules.get(library)
        for name in ("load", "info", "read", "AudioDecoder"):
            if hasattr(module, name):
                monkeypatch.setattr(module, name, lambda *a, _what=f"{library}.{name}", **k: pytest.fail(f"{_what} was called"))
    response = served.post(_wav_bytes(), **EVERYTHING)
    assert response.status_code == 200 and response.json()["embeddings"]["dim"] == 192


def test_the_containers_an_upload_may_be_are_these_and_no_others():
    """Adding one is a decision: check in ffmpeg's source that it cannot open another file."""
    assert set(server.UPLOAD_DEMUXERS) == {"aac", "aiff", "amr", "caf", "flac", "matroska", "mov", "mp3", "mpeg", "ogg", "wav"}


CONTAINERS = {
    "clip.wav": [], "float.wav": ["-c:a", "pcm_f32le"], "clip.mp3": ["-c:a", "libmp3lame"], "clip.m4a": ["-c:a", "aac"],
    "clip.mp4": ["-c:a", "aac"], "clip.mov": ["-c:a", "aac"], "clip.3gp": ["-c:a", "aac"], "clip.aac": ["-c:a", "aac"],
    "clip.flac": [], "clip.ogg": ["-c:a", "libopus"], "clip.opus": ["-c:a", "libopus"], "clip.webm": ["-c:a", "libopus"],
    "clip.mka": ["-c:a", "flac"], "clip.aiff": [], "clip.caf": ["-c:a", "pcm_s16le"], "clip.mpg": ["-c:a", "mp2", "-f", "mpeg"],
    "clip.mp2": ["-c:a", "mp2"],
}


@pytest.mark.parametrize("stored_as", ["own name", "voice", "voice.bin", "VOICE.WAV", "odd.m3u8", "long." + "w" * 300])
@pytest.mark.parametrize("container", sorted(CONTAINERS))
def test_every_container_the_callers_send_is_still_read(served, tmp_path, container, stored_as):
    (tmp_path / "tone.wav").write_bytes(_wav_bytes(0.6, sr=48000))
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(tmp_path / "tone.wav"), *CONTAINERS[container], str(tmp_path / container)], check=True)
    response = served.post((tmp_path / container).read_bytes(), container if stored_as == "own name" else stored_as)

    assert response.status_code == 200, response.text
    samples = served.model.given[0]
    assert samples.ndim == 1 and 0.5 * 16000 < samples.size < 0.8 * 16000
    assert 0.1 < np.sqrt(np.mean(samples ** 2)) < 0.25  # the tone, not silence or noise


def test_amr_is_read(served):  # nothing here can encode it: 100 silent frames by hand
    assert served.post(b"#!AMR\n" + (b"\x04" + b"\0" * 12) * 100, "voice.amr").status_code == 200
    assert served.model.given[0].size == 32000


@pytest.mark.parametrize("name, suffix", [
    ("c.mp3", ".mp3"), ("C.MP3", ".mp3"), ("a.b/../c.m4a", ".m4a"), ("c.mpa", ".mpa"), ("x", ".wav"), (None, ".wav"),
    ("x.m3u8", ".audio"), ("x.ffconcat", ".audio"), ("x." + "w" * 300, ".audio"), ("x.wav\0.m3u8", ".audio"),
])
def test_only_an_audio_extension_is_kept(name, suffix):
    assert server._upload_suffix(name) == suffix


def test_the_kept_extension_is_the_one_the_upload_is_stored_under(served, monkeypatch):
    stored, decode = [], server._decode_samples
    monkeypatch.setattr(server, "_decode_samples", lambda path, form: stored.append(path) or decode(path, form))
    served.post(_wav_bytes(), "CLIP.MP3")
    served.post(_wav_bytes(), "clip.m3u8")
    assert {os.path.splitext(path)[1] for path in stored} == {".mp3", ".audio"}


def _loudness(samples):
    return 20 * math.log10(float(np.sqrt(np.mean(np.square(np.asarray(samples, dtype=np.float64))))))


def test_each_model_keeps_the_audio_it_has_always_had(served):
    """16-bit is mixed down within full scale, float is not: a stereo recording is 3 dB louder to VAD and
    diarization than to Whisper and embeddings. One decode for all would move what the speech gate hears."""
    tone = _loudness(np.frombuffer(_wav_bytes(1.0)[44:], "<i2") / 32768.0)
    assert served.post(_wav_bytes(1.0, channels=2), **EVERYTHING).status_code == 200

    whisper = served.model.given[0]
    assert whisper.shape == (16000,) and whisper.dtype == np.float32 and _loudness(whisper) == pytest.approx(tone, abs=0.05)
    assert served.heard["embeddings"].shape == (1, 6400) and _loudness(served.heard["embeddings"]) == pytest.approx(tone, abs=0.1)
    assert served.heard["diarization"].shape == (1, 16000) and served.heard["rate"] == 16000
    assert _loudness(served.heard["diarization"]) == pytest.approx(tone + 3.01, abs=0.05)
    if server.VAD_GATE:
        assert served.heard["vad"].shape == (16000,) and _loudness(served.heard["vad"]) == pytest.approx(tone + 3.01, abs=0.05)


def test_whisper_gets_exactly_what_its_own_loader_gave_it(tmp_path):
    load_audio = pytest.importorskip("mlx_whisper.audio").load_audio
    path = tmp_path / "stereo.wav"
    path.write_bytes(_wav_bytes(1.0, channels=2, sr=44100))
    assert np.array_equal(np.array(server._whisper_audio(server._decode_samples(str(path), "s16le"))),
                          np.array(load_audio(str(path))))


def test_the_samples_are_made_in_the_thread_that_transcribes(served, monkeypatch):
    """MLX aborts the process when another thread reads the array. Every pool call gets a thread of its own here."""
    made, used, pools = [], [], []

    async def in_a_new_thread(work, *args, **kwargs):
        pools.append(ThreadPoolExecutor(1))
        return await asyncio.get_running_loop().run_in_executor(pools[-1], lambda: work(*args, **kwargs))

    monkeypatch.setattr(server, "run_in_threadpool", in_a_new_thread)
    monkeypatch.setattr(server, "_whisper_audio", lambda _path: made.append(threading.current_thread()) or np.zeros(16000, np.float32))
    monkeypatch.setattr(served.model, "transcribe", lambda _audio, **_k: used.append(threading.current_thread()) or
                        {"text": "", "segments": [], "language": "en"})
    assert served.post(_wav_bytes()).status_code == 200
    assert len(made) == 1 and made == used
    for pool in pools:
        pool.shutdown()


@pytest.mark.anyio
async def test_no_decode_runs_on_the_event_loop(served, monkeypatch):
    here, decode, seen = threading.get_ident(), server._decode_samples, []
    monkeypatch.setattr(server, "_decode_samples", lambda *a: seen.append(threading.get_ident()) or decode(*a))
    monkeypatch.setattr(server, "_slots", asyncio.BoundedSemaphore(1))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://test") as client:
        response = await client.post("/v1/audio/transcriptions", files={"file": ("a.wav", _wav_bytes())}, data=EVERYTHING)
    assert response.status_code == 200
    assert len(seen) == served.decodes and here not in seen


def test_a_file_that_is_not_audio_is_reported_as_a_fact_about_the_file(served):
    """TemporalCoordination's reprocessing worker reads the first 200 characters; with both phrases there it does not retry."""
    response = served.post(b"this is not audio at all\n" * 40, **EVERYTHING)
    assert response.status_code == 500 and served.model.given == []
    assert "failed to load audio" in response.text[:200].lower() and "ffmpeg" in response.text[:200].lower()
    assert str(served.uploads) not in response.text


def _ffmpeg_stand_in(tmp_path, monkeypatch, script):
    folder = tmp_path / "bin"
    folder.mkdir()
    (folder / "ffmpeg").write_text("#!/bin/sh\n" + script)
    (folder / "ffmpeg").chmod(0o755)
    monkeypatch.setenv("PATH", f"{folder}:/usr/bin:/bin")


@pytest.mark.parametrize("trouble", ["missing", "killed", "told to stop", "stuck", "nowhere to store"])
def test_this_servers_own_trouble_is_not_blamed_on_the_file(served, tmp_path, monkeypatch, trouble):
    if trouble == "missing":
        monkeypatch.setenv("PATH", "/nonexistent")
    elif trouble == "nowhere to store":
        monkeypatch.setattr(tempfile, "tempdir", str(tmp_path / "gone"))
    else:
        _ffmpeg_stand_in(tmp_path, monkeypatch, {"killed": "kill -9 $$\n", "told to stop": "exit 255\n", "stuck": "exec sleep 30\n"}[trouble])
        monkeypatch.setattr(server, "DECODE_BASE_SECONDS", 0.5)
    response = served.post(_wav_bytes())

    assert response.status_code == 500 and served.model.given == []
    assert "DecoderUnavailable" in response.text
    for phrase in ("failed to load audio", "no such file", "unsupported"):  # words callers take as facts about the file
        assert phrase not in response.text.lower()
    for detail in (str(tmp_path), "Command", "ffmpeg', "):
        assert detail not in response.text
    assert os.listdir(served.uploads) == []


@pytest.mark.parametrize("removable", [True, False])
def test_a_disk_that_fills_up_keeps_nothing_of_the_attempt(served, monkeypatch, removable):
    real = tempfile.NamedTemporaryFile

    class Full:
        def __init__(self, *a, **k):
            self.file = real(*a, **k)
            self.name = self.file.name

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            self.file.close()

        def write(self, _data):
            if not removable:  # already gone: removing it fails with "No such file", which callers take as a fact about the file
                os.unlink(self.name)
            raise OSError(28, "No space left on device", self.name)

    monkeypatch.setattr(server.tempfile, "NamedTemporaryFile", Full)
    response = served.post(_wav_bytes())
    assert response.status_code == 500 and "errno 28" in response.text and str(served.uploads) not in response.text
    assert "no such file" not in response.text.lower()
    assert os.listdir(served.uploads) == []


@pytest.mark.parametrize("sample_format", ["s16le", "f32le"])
def test_a_part_of_a_broken_recording_is_not_passed_off_as_the_whole(tmp_path, monkeypatch, sample_format, caplog):
    (tmp_path / "a.wav").write_bytes(_wav_bytes())
    _ffmpeg_stand_in(tmp_path, monkeypatch, "head -c 32000 /dev/zero; echo the reason >&2; exit 69\n")
    with caplog.at_level(logging.WARNING, logger="lct_local_stt"), pytest.raises(server.UndecodableUpload) as refused:
        server._decode_samples(str(tmp_path / "a.wav"), sample_format)
    assert "the reason" not in str(refused.value) and "the reason" in caplog.text  # in the log, never in the reply


@pytest.mark.parametrize("code", [1, 69, 183, 234, 250, 251, 254])
def test_only_exit_255_counts_as_stopped(tmp_path, monkeypatch, code):
    (tmp_path / "a.wav").write_bytes(_wav_bytes())
    _ffmpeg_stand_in(tmp_path, monkeypatch, f"exit {code}\n")
    with pytest.raises(server.UndecodableUpload):
        server._decode_samples(str(tmp_path / "a.wav"), "s16le")


def test_the_log_gets_one_short_line_with_the_end_of_what_ffmpeg_said(tmp_path, monkeypatch, caplog):
    (tmp_path / "a.wav").write_bytes(_wav_bytes())
    _ffmpeg_stand_in(tmp_path, monkeypatch, "printf 'start%01000d\\nforged line\\377 the end' 0 >&2; exit 69\n")
    with caplog.at_level(logging.WARNING, logger="lct_local_stt"), pytest.raises(server.UndecodableUpload):
        server._decode_samples(str(tmp_path / "a.wav"), "s16le")
    message, = [r.getMessage() for r in caplog.records if "ffmpeg ended" in r.getMessage()]
    assert "the end" in message and "start" not in message and "\n" not in message and len(message) < 300


def test_an_upload_that_vanishes_is_this_servers_trouble(tmp_path):
    with pytest.raises(server.DecoderUnavailable):
        server._decode_samples(str(tmp_path / "gone.wav"), "s16le")


def test_an_embedding_is_made_from_its_own_segment(served, monkeypatch):
    monkeypatch.setattr(served.model, "transcribe", lambda _audio, **_k: {
        "text": "x", "language": "en", "segments": [{"start": 0.25, "end": 0.75, "text": "x"}]})
    ramp = np.arange(16000, dtype="<i2")
    out = BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(ramp.tobytes())
    assert served.post(out.getvalue(), **EVERYTHING).status_code == 200
    assert np.array_equal(served.heard["embeddings"][0], ramp[4000:12000].astype(np.float32) / 32768.0)


def test_decode_time_follows_size_and_is_generous(tmp_path, monkeypatch):
    assert server._decode_budget(0) == server.DECODE_BASE_SECONDS == 120
    assert server._decode_budget(50 * 1024 * 1024) == pytest.approx(620)
    assert server._decode_budget(10 ** 12) == server.MAX_DECODE_SECONDS == 1800
    given, run = [], subprocess.run
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: given.append(k.get("timeout")) or run(*a, **k))
    path = tmp_path / "a.wav"
    path.write_bytes(_wav_bytes() + b"\0" * (3 << 20))
    server._decode_samples(str(path), "s16le")
    assert given == [server._decode_budget(path.stat().st_size)] and given[0] > 149


def test_a_long_recording_is_decoded_whole(tmp_path):
    with wave.open(str(tmp_path / "long.wav"), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(1)
        w.setframerate(8000)
        w.writeframes(b"\x80" * 8000 * 1200)
    assert server._decode_samples(str(tmp_path / "long.wav"), "s16le").size == 1200 * 16000


# --- Request logging (watchdog-noise suppression + rotating log file) ---------
# Test intent:
#   - a healthy, fast GET /health leaves no trace in the log (watchdog polls it);
#   - a slow /health is still logged, so a degrading server stays visible;
#   - every non-health request is logged on receipt and on completion;
#   - runtime logging writes to a size-capped rotating file and silences
#     uvicorn's own access log (which would bypass the health filter).
from logging.handlers import RotatingFileHandler  # noqa: E402


def _request_lines(caplog):
    return [r.getMessage() for r in caplog.records
            if r.name == "lct_local_stt" and ("-->" in r.getMessage() or "<--" in r.getMessage())]


def test_fast_healthy_health_probe_is_not_logged(caplog):
    caplog.set_level(logging.INFO, logger="lct_local_stt")
    response = TestClient(server.app).get("/health")
    assert response.status_code == 200
    assert _request_lines(caplog) == []


def test_slow_health_probe_is_still_logged(caplog, monkeypatch):
    monkeypatch.setattr(server, "HEALTH_SLOW_LOG_MS", 0.0)
    caplog.set_level(logging.INFO, logger="lct_local_stt")
    TestClient(server.app).get("/health")
    lines = _request_lines(caplog)
    assert len(lines) == 1 and "<-- GET /health 200" in lines[0]


def test_non_health_requests_are_logged_both_ways(caplog):
    caplog.set_level(logging.INFO, logger="lct_local_stt")
    response = TestClient(server.app).get("/no-such-route")
    assert response.status_code == 404
    lines = _request_lines(caplog)
    assert any("--> GET /no-such-route" in line for line in lines)
    assert any("<-- GET /no-such-route 404" in line for line in lines)


@pytest.fixture
def restore_logging():
    root = logging.getLogger()
    saved_root = (root.handlers[:], root.level)
    loggers = [logging.getLogger(n) for n in ("uvicorn.access", "uvicorn.error")]
    saved = [(lg.handlers[:], lg.propagate, lg.disabled) for lg in loggers]
    yield
    for h in root.handlers:
        if h not in saved_root[0]:
            h.close()
    root.handlers[:] = saved_root[0]
    root.setLevel(saved_root[1])
    for lg, (handlers, propagate, disabled) in zip(loggers, saved):
        lg.handlers[:], lg.propagate, lg.disabled = handlers, propagate, disabled


def test_runtime_logging_writes_a_rotating_file(tmp_path, monkeypatch, restore_logging):
    log_path = tmp_path / "nested" / "stt.log"
    monkeypatch.setenv("LOCAL_STT_LOG_PATH", str(log_path))
    server._configure_runtime_logging()

    handlers = logging.getLogger().handlers
    assert len(handlers) == 1 and isinstance(handlers[0], RotatingFileHandler)
    assert handlers[0].maxBytes == server.LOG_MAX_BYTES
    assert handlers[0].backupCount == server.LOG_BACKUP_COUNT
    assert logging.getLogger("uvicorn.access").disabled is True

    logging.getLogger("uvicorn.error").error("probe-marker")
    handlers[0].flush()
    assert "probe-marker" in log_path.read_text(encoding="utf-8")


@pytest.mark.anyio
@pytest.mark.parametrize("disconnect", [False, True])
async def test_voice_frames_precede_speaker_work_and_release_capacity(served, monkeypatch, disconnect):
    """Early text is observable before the model runs. Even a failed send releases the upload and slot."""
    import json

    seen = []
    started = []
    get_diarizer = server._get_diarizer

    def begin():
        started.append(len(seen))
        return get_diarizer()

    monkeypatch.setattr(server, "_get_diarizer", begin)
    response = await server.transcribe(
        UploadFile(filename="voice.wav", file=BytesIO(_wav_bytes())),
        model=None, language=None, response_format="voice_frames_v1",
        diarize="true", include_embeddings="true", word_timestamps=None, timestamp_granularities=None,
    )

    async def send(event):
        if event["type"] == "http.response.body":
            seen.append(json.loads(event["body"]))
            if disconnect:
                raise OSError("disconnected")

    if disconnect:
        with pytest.raises(OSError):
            await response({}, None, send)
        assert not started
    else:
        await response({}, None, send)
        assert started == [1]
        assert seen[1]["segments"][0]["speaker"] == "SPEAKER_00"
        assert len(seen[1]["segments"][0]["embedding"]) == 192
        assert seen[0]["text"] == seen[1]["text"]
    assert seen[0]["text"] == "the model ran"
    assert "speaker" not in seen[0]["segments"][0]
    assert server._inflight["n"] == 0 and not server._slots.locked()
    assert not list(served.uploads.iterdir())


def test_voice_frames_http_contract_and_default_compatibility(served):
    import json

    streamed = served.post(_wav_bytes(), response_format="voice_frames_v1", **EVERYTHING)
    assert streamed.headers["content-type"] == "application/x-ndjson"
    assert streamed.headers["cache-control"] == "no-store"
    assert "content-length" not in streamed.headers
    text, enriched = map(json.loads, streamed.content.splitlines())
    ordinary = served.post(_wav_bytes(), **EVERYTHING)
    assert ordinary.headers["content-type"] == "application/json"
    assert text["text"] == enriched["text"] == ordinary.json()["text"]
    assert enriched["segments"] == ordinary.json()["segments"]
    assert len(served.model.given) == 2
    assert server._inflight["n"] == 0
