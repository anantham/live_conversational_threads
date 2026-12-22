"""Memory counters and idle self-recycle (TemporalCoordination ADR-105 §3.1, §3.4).

Test intent:
  1. GET /health reports this process's footprint (the kernel's, not a guess) and
     the MLX / torch-MPS allocator counters, and every non-health request logs one
     before->after memory line under its request id.
  2. The server recycles itself only when it is idle AND its footprint is above the
     threshold: under the threshold it keeps running.
  3. It never recycles while work is in progress: neither while a transcription is
     running, nor while an upload is still being received (before the handler, and
     so the transcription semaphore, has seen it).
  4. The loop guard holds: no recycle while the process is younger than the minimum
     uptime (postponed, not dropped); no more than N per hour across restarts; and a
     process that starts above the threshold logs an error and never recycles.

The footprint the recycle rule sees is faked; the exit is a recorded hook. Run:
  ~/Library/Application\\ Support/mlx-stt/.venv/bin/python -m pytest test_memory_recycle.py -q
"""
import asyncio
import json
import logging
import os
import sys
import threading
import time
import types

import httpx
import pytest

sys.path.insert(0, os.path.dirname(__file__))
import server  # noqa: E402
from idle_recycle import GIB, IdleRecycler  # noqa: E402

from test_server_stt import _wav_bytes  # noqa: E402


@pytest.fixture
def anyio_backend():
    return "asyncio"


class Footprint:
    def __init__(self, gib):
        self.bytes = int(gib * GIB)

    def __call__(self):
        return self.bytes


@pytest.fixture
def recycler(monkeypatch, tmp_path):
    """A recycler with zero quiet window / min uptime, a fake 8 GiB footprint and a
    recorded exit, installed as the one the server's middleware drives."""
    exits = []

    def make(**overrides):
        opts = dict(
            enabled=True, threshold_bytes=6 * GIB, quiet_seconds=0.0, min_uptime_seconds=0.0,
            max_per_hour=3, history_path=tmp_path / "history.json", footprint_reader=Footprint(8),
            extra_busy=lambda: server._inflight["n"] > 0,
        )
        opts.update(overrides)
        r = IdleRecycler(**opts)
        r.exit_hook = lambda: exits.append(time.monotonic())
        r.exits = exits
        monkeypatch.setattr(server, "recycler", r)
        return r

    server._inflight["n"] = 0
    yield make
    server._inflight["n"] = 0


def _fake_model(monkeypatch, transcribe=None):
    monkeypatch.setitem(sys.modules, "mlx_whisper", types.SimpleNamespace(
        transcribe=transcribe or (lambda _a, **_k: {"text": "hi", "segments": [], "language": "en"})))
    monkeypatch.setattr(server, "VAD_GATE", False)
    monkeypatch.setattr(server, "_whisper_audio", lambda path: path)


def _client():
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://test")


async def _settle():
    for _ in range(20):  # let the scheduled evaluation run
        await asyncio.sleep(0.01)


# -- 1. counters ---------------------------------------------------------------

@pytest.mark.anyio
async def test_health_reports_the_kernel_footprint_and_allocator_counters(recycler):
    recycler()
    async with _client() as client:
        body = (await client.get("/health")).json()
    proc = body["memory"]["process"]
    assert "error" not in proc, proc
    # Nonzero and below the machine's RAM: a real reading, not a placeholder.
    assert 10 * 1024 ** 2 < proc["footprint_bytes"] < 512 * GIB
    assert proc["lifetime_peak_footprint_bytes"] >= proc["footprint_bytes"]
    assert proc["not_resident_estimate_bytes"] >= 0
    assert set(body["memory"]) == {"process", "mlx", "torch_mps"}
    assert body["recycle"]["enabled"] is True and body["recycle"]["threshold_bytes"] == 6 * GIB


def test_mlx_and_torch_counters_are_read_once_loaded():
    import memory_counters
    import mlx.core as mx

    x = mx.zeros((512, 512)); mx.eval(x)
    snap = memory_counters.snapshot()
    assert snap["mlx"]["active_bytes"] >= 512 * 512 * 4
    assert {"cache_bytes", "peak_bytes"} <= set(snap["mlx"])
    torch_part = snap["torch_mps"]
    if torch_part.get("loaded") and torch_part.get("mps"):
        assert {"current_allocated_bytes", "driver_allocated_bytes"} <= set(torch_part)


@pytest.mark.anyio
async def test_each_request_logs_memory_before_and_after_under_its_id(recycler, monkeypatch, caplog):
    recycler(footprint_reader=Footprint(1))
    _fake_model(monkeypatch)
    caplog.set_level(logging.INFO, logger="lct_local_stt")
    async with _client() as client:
        r = await client.post("/v1/audio/transcriptions", files={"file": ("a.wav", _wav_bytes(), "audio/wav")})
    assert r.status_code == 200
    msgs = [rec.getMessage() for rec in caplog.records]
    rid = next(m for m in msgs if "--> POST /v1/audio/transcriptions" in m).split("]")[0]
    mem = [m for m in msgs if m.startswith(rid + "] mem /v1/audio/transcriptions")]
    assert len(mem) == 1
    assert "footprint=" in mem[0] and "->" in mem[0] and "lifetime_peak=" in mem[0]


# -- 2. idle and over threshold -------------------------------------------------

@pytest.mark.anyio
async def test_recycles_once_idle_and_over_threshold(recycler, monkeypatch, caplog):
    r = recycler()
    _fake_model(monkeypatch)
    caplog.set_level(logging.WARNING, logger="lct_local_stt")
    async with _client() as client:
        resp = await client.post("/v1/audio/transcriptions", files={"file": ("a.wav", _wav_bytes(), "audio/wav")})
        assert resp.status_code == 200
        await _settle()
    assert len(r.exits) == 1
    assert any("RECYCLE" in rec.getMessage() and "8.00 GiB" in rec.getMessage() for rec in caplog.records)
    assert len(json.loads(r.history_path.read_text())["recycles"]) == 1


@pytest.mark.anyio
async def test_stays_up_under_threshold(recycler):
    r = recycler(footprint_reader=Footprint(5.9))
    async with _client() as client:
        await client.get("/no-such-route")
        await _settle()
    assert r.exits == [] and r.last_decision.startswith("under-threshold")


@pytest.mark.anyio
async def test_a_request_inside_the_quiet_window_postpones_the_recycle(recycler):
    r = recycler(quiet_seconds=0.3)
    async with _client() as client:
        await client.get("/no-such-route")
        await asyncio.sleep(0.15)
        await client.get("/no-such-route")      # the first window is cancelled
        await asyncio.sleep(0.2)                 # 0.35 s after the first, 0.2 s after the second
        assert r.exits == []
        await asyncio.sleep(0.25)
    assert len(r.exits) == 1


# -- 3. never while work is in progress -------------------------------------------

@pytest.mark.anyio
async def test_never_while_a_transcription_runs(recycler, monkeypatch):
    entered, release = threading.Event(), threading.Event()

    def slow(_a, **_k):
        entered.set()
        release.wait(5)
        return {"text": "hi", "segments": [], "language": "en"}

    r = recycler()
    _fake_model(monkeypatch, slow)
    async with _client() as client:
        job = asyncio.create_task(client.post(
            "/v1/audio/transcriptions", files={"file": ("a.wav", _wav_bytes(), "audio/wav")}))
        assert await asyncio.to_thread(entered.wait, 10)
        await client.get("/no-such-route")      # another request finishes meanwhile
        await _settle()
        assert r.exits == [], r.last_decision
        release.set()
        assert (await job).status_code == 200
        await _settle()
    assert len(r.exits) == 1


@pytest.mark.anyio
async def test_never_while_an_upload_is_still_arriving(recycler, monkeypatch):
    """The transcription semaphore only sees a request after its multipart body has
    been read. An upload that is still arriving must hold the recycle off anyway."""
    r = recycler()
    _fake_model(monkeypatch)
    boundary = "b0undary"
    head = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.wav\"\r\n"
            "Content-Type: audio/wav\r\n\r\n").encode() + _wav_bytes()[:1000]
    tail = _wav_bytes()[1000:] + f"\r\n--{boundary}--\r\n".encode()
    first_part_sent, finish_upload = asyncio.Event(), asyncio.Event()

    async def body():
        yield head
        first_part_sent.set()
        await finish_upload.wait()
        yield tail

    async with _client() as client:
        upload = asyncio.create_task(client.post(
            "/v1/audio/transcriptions", content=body(),
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"}))
        await asyncio.wait_for(first_part_sent.wait(), 5)
        await _settle()
        assert server._inflight["n"] == 0        # the handler has not admitted it yet
        await client.get("/no-such-route")      # another request finishes meanwhile
        await _settle()
        assert r.exits == [], r.last_decision
        finish_upload.set()
        assert (await upload).status_code == 200
        await _settle()
    assert len(r.exits) == 1


# -- 4. loop guard ------------------------------------------------------------------

@pytest.mark.anyio
async def test_a_young_process_waits_until_the_minimum_uptime(recycler):
    r = recycler(min_uptime_seconds=0.4)
    async with _client() as client:
        await client.get("/no-such-route")
        await _settle()
        assert r.exits == [] and r.last_decision.startswith("too-young")
        await asyncio.sleep(0.5)                 # postponed, not dropped
    assert len(r.exits) == 1


@pytest.mark.anyio
async def test_no_more_than_the_hourly_cap_across_restarts(recycler, caplog):
    r = recycler(max_per_hour=3)
    now = time.time()
    r.history_path.write_text(json.dumps({"recycles": [now - 4000, now - 1800, now - 900, now - 60]}))
    caplog.set_level(logging.ERROR, logger="lct_local_stt")
    async with _client() as client:
        for _ in range(3):
            await client.get("/no-such-route")
            await _settle()
    assert r.exits == [] and r.last_decision.startswith("rate-limited")
    suppressed = [rec for rec in caplog.records if "SUPPRESSED" in rec.getMessage()]
    assert len(suppressed) == 1                  # loud, but once per process

    # The hour-old entry does not count: with only two in the last hour, it recycles.
    r2 = recycler(max_per_hour=3, history_path=r.history_path)
    r2.history_path.write_text(json.dumps({"recycles": [now - 4000, now - 1800, now - 60]}))
    async with _client() as client:
        await client.get("/no-such-route")
        await _settle()
    assert len(r2.exits) == 1


@pytest.mark.anyio
async def test_a_process_born_over_the_threshold_logs_and_never_recycles(recycler, caplog):
    r = recycler()
    caplog.set_level(logging.ERROR, logger="lct_local_stt")
    r.check_at_startup()
    async with _client() as client:
        await client.get("/no-such-route")
        await _settle()
        status = (await client.get("/health")).json()["recycle"]
    assert r.exits == []
    assert any("idle recycle DISABLED" in rec.getMessage() for rec in caplog.records)
    assert status["enabled"] is False and "at startup" in status["disabled_reason"]


@pytest.mark.anyio
async def test_the_off_switch(recycler, monkeypatch):
    monkeypatch.setenv("MLX_STT_RECYCLE", "0")
    r = recycler(enabled=IdleRecycler.from_env(footprint_reader=Footprint(8)).enabled)
    async with _client() as client:
        await client.get("/no-such-route")
        await _settle()
    assert r.exits == []


@pytest.mark.anyio
async def test_idle_window_begins_after_streamed_speaker_cleanup(recycler, monkeypatch):
    """A text frame must not start the quiet timer or consume its only check."""
    entered, release = threading.Event(), threading.Event()

    def slow_speakers(*args, **kwargs):
        entered.set()
        assert release.wait(10)
        return [], [], None

    _fake_model(monkeypatch)
    monkeypatch.setattr(server, "_get_diarizer", lambda: object())
    monkeypatch.setattr(server, "_diarize", slow_speakers)
    r = recycler(quiet_seconds=0.05)
    async with _client() as client:
        job = asyncio.create_task(client.post(
            "/v1/audio/transcriptions", files={"file": ("a.wav", _wav_bytes(), "audio/wav")},
            data={"diarize": "true", "response_format": "voice_frames_v1"}))
        try:
            assert await asyncio.to_thread(entered.wait, 10)
            await _settle()
            assert r.open_requests == 1 and r.requests_served == 0 and not r.exits
        finally:
            released_at = time.monotonic()
            release.set()
            response = await job
        assert response.status_code == 200 and len(response.content.splitlines()) == 2
        await _settle()
    assert r.open_requests == 0 and r.requests_served == 1
    assert len(r.exits) == 1 and r.exits[0] >= released_at + r.quiet_seconds
