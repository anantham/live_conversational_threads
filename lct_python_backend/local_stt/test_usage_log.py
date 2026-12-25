"""Per-caller usage records (usage_log.py, TemporalCoordination ADR-105 follow-up).

Test intent:
  1. A transcription writes exactly ONE JSON line with the caller's IP, its X-Client
     name, route, model, status, duration and the audio length, and nothing from the
     request or response body (no file name, no transcript).
  2. GET /health writes nothing; a caller without X-Client is counted as "unknown";
     a hostile X-Client is reduced to a short safe token.
  3. A saturated 503 is recorded as a 503 (the summary counts sheds per caller).
  4. X-Forwarded-For is recorded only for loopback peers (Tailscale Serve), never
     taken from a remote caller.
  5. Each line carries the process footprint before and after the request (phys_footprint, MB).
  6. The file is size-capped: it rotates and keeps a bounded number of copies.

Run: ~/Library/Application\\ Support/mlx-stt/.venv/bin/python -m pytest test_usage_log.py -q
"""
import asyncio
import json
import os
import sys
import threading
import types
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, os.path.dirname(__file__))
import server  # noqa: E402
import usage_log  # noqa: E402

from test_server_stt import _wav_bytes  # noqa: E402

LOG = Path(os.environ["M5_USAGE_LOG_DIR"]) / "mlx-stt.jsonl"


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
def usage_lines(monkeypatch):
    monkeypatch.setitem(sys.modules, "mlx_whisper", types.SimpleNamespace(
        transcribe=lambda _a, **_k: {"text": "secret words", "segments": [], "language": "en"}))
    monkeypatch.setattr(server, "VAD_GATE", False)
    monkeypatch.setattr(server, "_whisper_audio", lambda samples: samples)
    server._inflight["n"] = 0
    LOG.parent.mkdir(parents=True, exist_ok=True)
    LOG.write_text("")

    def read():
        return [json.loads(line) for line in LOG.read_text().splitlines() if line.strip()]
    return read


def _client(ip="100.81.65.74"):
    transport = httpx.ASGITransport(app=server.app, client=(ip, 41234))
    return httpx.AsyncClient(transport=transport, base_url="http://test")


@pytest.mark.anyio
async def test_one_transcription_is_one_line_with_the_caller_and_no_content(usage_lines):
    async with _client() as client:
        health = await client.get("/health")
        resp = await client.post(
            "/v1/audio/transcriptions",
            files={"file": ("private-name.wav", _wav_bytes(seconds=1.5), "audio/wav")},
            headers={"X-Client": "indrasnet/transcription-service", "X-Request-ID": "req-42"},
        )
    assert health.status_code == 200 and resp.status_code == 200
    lines = usage_lines()
    assert len(lines) == 1, lines
    line = lines[0]
    assert line["service"] == "mlx-stt"
    assert line["caller_ip"] == "100.81.65.74"
    assert line["client"] == "indrasnet/transcription-service"
    assert line["method"] == "POST" and line["route"] == "/v1/audio/transcriptions"
    assert line["model"] == server.DEFAULT_MODEL
    assert line["status"] == 200
    assert line["audio_seconds"] == pytest.approx(1.5, abs=0.05)
    assert isinstance(line["duration_ms"], int) and line["duration_ms"] >= 0
    assert line["request_id"] == "req-42"
    assert line["ts"].endswith("Z") and line["forwarded_for"] is None
    own = usage_log.footprint_bytes([os.getpid()]) / (1024 * 1024)
    for key in ("footprint_mb_before", "footprint_mb_after"):
        assert isinstance(line[key], int) and 0 < line[key] <= own * 1.1, (key, line[key], own)
    raw = LOG.read_text()
    assert "private-name" not in raw and "secret words" not in raw


@pytest.mark.anyio
async def test_unknown_and_hostile_client_names(usage_lines):
    async with _client() as client:
        await client.post("/v1/audio/transcriptions", files={"file": ("a.wav", _wav_bytes(), "audio/wav")})
        await client.post("/v1/audio/transcriptions", files={"file": ("a.wav", _wav_bytes(), "audio/wav")},
                          headers={"X-Client": 'talkmap"}\n{"evil":1 ' + "x" * 200})
    first, second = usage_lines()
    assert first["client"] == "unknown"
    assert second["client"].startswith("talkmap") and len(second["client"]) <= 64
    assert set(second["client"]) <= set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._:/@-")


@pytest.mark.anyio
async def test_a_saturated_request_is_recorded_as_503(usage_lines, monkeypatch):
    entered, release = threading.Event(), threading.Event()

    def blocking(_a, **_k):
        entered.set()
        release.wait(timeout=5)
        return {"text": "", "segments": [], "language": "en"}

    monkeypatch.setitem(sys.modules, "mlx_whisper", types.SimpleNamespace(transcribe=blocking))
    monkeypatch.setattr(server, "_slots", asyncio.BoundedSemaphore(1))
    async with _client() as client:
        first = asyncio.create_task(client.post(
            "/v1/audio/transcriptions", files={"file": ("a.wav", _wav_bytes(), "audio/wav")},
            headers={"X-Client": "first"}))
        try:
            assert await asyncio.to_thread(entered.wait, 15)
            shed = await client.post("/v1/audio/transcriptions", files={"file": ("b.wav", b"x", "audio/wav")},
                                     headers={"X-Client": "second"})
            assert shed.status_code == 503
        finally:
            release.set()
            await first
    by_client = {line["client"]: line for line in usage_lines()}
    assert by_client["second"]["status"] == 503
    assert by_client["first"]["status"] == 200


@pytest.mark.anyio
async def test_forwarded_for_is_trusted_only_from_loopback(usage_lines):
    async with _client("127.0.0.1") as local, _client("100.81.65.74") as remote:
        await local.post("/v1/audio/transcriptions", files={"file": ("a.wav", _wav_bytes(), "audio/wav")},
                         headers={"X-Forwarded-For": "100.64.0.9, 10.0.0.1", "X-Client": "via-serve"})
        await remote.post("/v1/audio/transcriptions", files={"file": ("a.wav", _wav_bytes(), "audio/wav")},
                          headers={"X-Forwarded-For": "1.2.3.4", "X-Client": "direct"})
    by_client = {line["client"]: line for line in usage_lines()}
    assert by_client["via-serve"]["forwarded_for"] == "100.64.0.9"
    assert by_client["direct"]["forwarded_for"] is None


def test_the_file_is_size_capped(tmp_path):
    log = usage_log.UsageLog("cap-test", path=tmp_path / "cap-test.jsonl", enabled=True, max_bytes=2000)
    for i in range(200):
        log.write({"i": i, "pad": "x" * 50})
    files = sorted(p.name for p in tmp_path.iterdir())
    assert len(files) <= usage_log.BACKUP_COUNT + 1, files
    assert all((tmp_path / f).stat().st_size <= 2100 for f in files)


def test_disabled_log_writes_nothing(tmp_path):
    log = usage_log.UsageLog("off", path=tmp_path / "off.jsonl", enabled=False)
    log.write({"a": 1})
    assert not (tmp_path / "off.jsonl").exists()
