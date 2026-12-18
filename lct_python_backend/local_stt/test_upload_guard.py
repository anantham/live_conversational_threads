"""Upload deadlines (upload_guard.py, TemporalCoordination ADR-105 §3.1 item 3).

Test intent:
  1. A client that sends headers and part of the body, then goes silent, gets a
     408 after the idle deadline (logged with request id, bytes, age and client),
     and the request stops counting as open work, so the idle recycle can fire.
  2. A slow upload that keeps sending is never cut by the idle deadline, even when
     the whole upload takes many times longer than it.
  3. The total deadline cuts an upload that keeps trickling past it.
  4. Work after the body has arrived (transcription) is never cut by either deadline.

Run: ~/Library/Application\\ Support/mlx-stt/.venv/bin/python -m pytest test_upload_guard.py -q
"""
import asyncio
import logging
import os
import sys
import time

import httpx
import pytest

sys.path.insert(0, os.path.dirname(__file__))
import server  # noqa: E402
import upload_guard  # noqa: E402

from test_memory_recycle import _fake_model, _settle, recycler  # noqa: E402,F401  (fixture)
from test_server_stt import _wav_bytes  # noqa: E402

BOUNDARY = "b0undary"
HEADERS = {"Content-Type": f"multipart/form-data; boundary={BOUNDARY}"}


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _multipart(audio):
    head = (f"--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.wav\"\r\n"
            "Content-Type: audio/wav\r\n\r\n").encode()
    return head + audio + f"\r\n--{BOUNDARY}--\r\n".encode()


def _client():
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://test")


async def _trickle(payload, pieces, interval):
    step = -(-len(payload) // pieces)
    for i in range(0, len(payload), step):
        yield payload[i:i + step]
        await asyncio.sleep(interval)


@pytest.mark.anyio
async def test_a_stalled_upload_gets_408_and_the_recycle_can_proceed(recycler, monkeypatch, caplog):
    monkeypatch.setattr(upload_guard, "UPLOAD_IDLE_S", 0.3)
    r = recycler()
    _fake_model(monkeypatch)
    caplog.set_level(logging.INFO, logger="lct_local_stt")
    never = asyncio.Event()

    async def stalls():
        yield _multipart(_wav_bytes())[:1500]
        await never.wait()  # the client is gone; nothing more ever comes

    async with _client() as client:
        t0 = time.monotonic()
        resp = await asyncio.wait_for(
            client.post("/v1/audio/transcriptions", content=stalls(), headers=HEADERS), timeout=5)
        waited = time.monotonic() - t0
        await _settle()
    never.set()
    assert resp.status_code == 408
    assert resp.json()["code"] == "local_stt_upload_timeout" and resp.json()["bytes_received"] == 1500
    assert 0.25 < waited < 2.0
    msgs = [rec.getMessage() for rec in caplog.records]
    rid = next(m for m in msgs if "--> POST /v1/audio/transcriptions" in m).split("]")[0]
    aborted = [m for m in msgs if m.startswith(rid + "] upload ABORTED with 408")]
    assert len(aborted) == 1 and "received 1500 bytes" in aborted[0] and "from 127.0.0.1" in aborted[0]
    assert any(m.startswith(rid + "] <-- POST /v1/audio/transcriptions 408") for m in msgs)
    assert r.open_requests == 0 and len(r.exits) == 1


@pytest.mark.anyio
async def test_a_slow_upload_that_keeps_sending_completes(recycler, monkeypatch, caplog):
    monkeypatch.setattr(upload_guard, "UPLOAD_IDLE_S", 0.3)
    recycler(footprint_reader=lambda: 0)
    _fake_model(monkeypatch)
    caplog.set_level(logging.INFO, logger="lct_local_stt")
    async with _client() as client:
        t0 = time.monotonic()
        resp = await asyncio.wait_for(client.post(
            "/v1/audio/transcriptions", content=_trickle(_multipart(_wav_bytes()), 12, 0.1),
            headers=HEADERS), timeout=10)
    assert time.monotonic() - t0 > 1.0           # > 3x the idle deadline in total
    assert resp.status_code == 200 and resp.json()["text"] == "hi"
    done = [rec.getMessage() for rec in caplog.records if "upload complete" in rec.getMessage()]
    assert len(done) == 1 and "longest gap 0.1" in done[0]


@pytest.mark.anyio
async def test_the_total_deadline_cuts_an_endless_trickle(recycler, monkeypatch):
    monkeypatch.setattr(upload_guard, "UPLOAD_IDLE_S", 0.3)
    monkeypatch.setattr(upload_guard, "UPLOAD_MAX_S", 0.5)
    recycler(footprint_reader=lambda: 0)
    _fake_model(monkeypatch)
    async with _client() as client:
        resp = await asyncio.wait_for(client.post(
            "/v1/audio/transcriptions", content=_trickle(_multipart(_wav_bytes()), 30, 0.1),
            headers=HEADERS), timeout=10)
    assert resp.status_code == 408
    assert "did not finish within" in resp.json()["error"]


@pytest.mark.anyio
async def test_processing_after_the_upload_is_not_cut(recycler, monkeypatch):
    monkeypatch.setattr(upload_guard, "UPLOAD_IDLE_S", 0.2)
    monkeypatch.setattr(upload_guard, "UPLOAD_MAX_S", 0.4)
    recycler(footprint_reader=lambda: 0)

    def slow_model(_a, **_k):
        time.sleep(0.8)
        return {"text": "done", "segments": [], "language": "en"}

    _fake_model(monkeypatch, slow_model)
    async with _client() as client:
        resp = await asyncio.wait_for(client.post(
            "/v1/audio/transcriptions", files={"file": ("a.wav", _wav_bytes(), "audio/wav")}), timeout=10)
    assert resp.status_code == 200 and resp.json()["text"] == "done"


@pytest.mark.anyio
async def test_waiting_for_a_disconnect_after_the_body_is_not_cut(monkeypatch):
    """Starlette's streaming replies listen for a disconnect with receive() after the
    body. That wait can be long and must not be treated as a stalled upload."""
    monkeypatch.setattr(upload_guard, "UPLOAD_IDLE_S", 0.2)
    monkeypatch.setattr(upload_guard, "UPLOAD_MAX_S", 0.3)
    seen = []

    async def app(scope, receive, send):
        seen.append((await receive())["type"])        # the whole body
        seen.append((await receive())["type"])        # then: wait for the client to leave

    messages = [{"type": "http.request", "body": b"abc", "more_body": False}]

    async def receive():
        if messages:
            return messages.pop()
        await asyncio.sleep(0.6)
        return {"type": "http.disconnect"}

    async def send(_message):
        raise AssertionError("the guard answered a request whose body had arrived")

    scope = {"type": "http", "method": "POST", "client": ("127.0.0.1", 1), "state": {}}
    await upload_guard.UploadDeadlineMiddleware(app)(scope, receive, send)
    assert seen == ["http.request", "http.disconnect"]
