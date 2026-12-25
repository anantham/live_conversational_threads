"""A busy server refuses a transcription before it reads the upload.

Test intent:
  1. While the single slot is taken, POST /v1/audio/transcriptions is answered
     503 + Retry-After without the app reading one byte of the body (before this
     change the endpoint refused only after FastAPI had received and parsed it all).
  2. Over a real socket, a client that sends ``Expect: 100-continue`` gets the 503
     instead of ``100 Continue`` and never has to send its body.
  3. The refusal still writes its per-caller usage line (status 503).
  4. A request that passes the early check while the slot is free and finds it
     taken by the time its upload ends still gets the same 503 from the endpoint.
  5. Other routes and an idle server are not affected by the gate.

Run: <venv>/bin/python -m pytest test_early_saturation.py -q
"""
import asyncio
import json
import os
import socket
import sys
import threading
import time

import pytest

sys.path.insert(0, os.path.dirname(__file__))
import server  # noqa: E402

PATH = "/v1/audio/transcriptions"
BOUNDARY = "earlysaturationboundary"


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
def one_slot(monkeypatch):
    monkeypatch.setattr(server, "MAX_CONCURRENCY", 1)
    monkeypatch.setattr(server, "RETRY_AFTER_S", 7)
    slots = asyncio.BoundedSemaphore(1)
    monkeypatch.setattr(server, "_slots", slots)
    server._inflight["n"] = 0
    yield slots
    server._inflight["n"] = 0


def _multipart(payload: bytes) -> bytes:
    return (
        f"--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.wav\"\r\n"
        f"Content-Type: audio/wav\r\n\r\n"
    ).encode() + payload + f"\r\n--{BOUNDARY}--\r\n".encode()


def _scope(path=PATH, method="POST", length=0):
    return {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method,
        "scheme": "http", "path": path, "raw_path": path.encode(), "query_string": b"",
        "root_path": "", "client": ("100.64.0.9", 50000), "server": ("127.0.0.1", 5095),
        "headers": [
            (b"host", b"m5"), (b"x-client", b"test/early-503"),
            (b"content-type", f"multipart/form-data; boundary={BOUNDARY}".encode()),
            (b"content-length", str(length).encode()),
        ],
        "state": {},
    }


async def _call(scope, receive):
    sent = []

    async def send(message):
        sent.append(message)

    await asyncio.wait_for(server.app(scope, receive, send), timeout=5)
    start = next(m for m in sent if m["type"] == "http.response.start")
    body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    return start["status"], dict((k.decode().lower(), v.decode()) for k, v in start["headers"]), body


def _usage_lines():
    path = os.path.join(os.environ["M5_USAGE_LOG_DIR"], "mlx-stt.jsonl")
    if not os.path.exists(path):
        return []
    with open(path) as f:
        return [json.loads(line) for line in f if line.strip()]


@pytest.mark.anyio
async def test_a_busy_server_refuses_before_reading_any_of_the_body(one_slot):
    await one_slot.acquire()  # another transcription holds the only slot
    reads = []

    async def body_never_arrives():
        reads.append(1)
        await asyncio.sleep(3600)  # an upload that would take an hour

    before = len(_usage_lines())
    status, headers, body = await _call(_scope(length=50_000_000), body_never_arrives)

    assert status == 503
    assert headers["retry-after"] == "7"
    assert json.loads(body)["code"] == "local_stt_saturated"
    assert reads == [], "the refusal waited for the upload"
    lines = _usage_lines()[before:]
    assert [(r["route"], r["status"], r["client"]) for r in lines] == [(PATH, 503, "test/early-503")]
    assert lines[0]["model"] == server.DEFAULT_MODEL
    one_slot.release()


@pytest.mark.anyio
async def test_a_slot_taken_during_the_upload_still_gets_a_503(one_slot):
    payload = _multipart(b"RIFF" + b"\x00" * 64)
    taken = []

    async def upload_while_another_request_starts():
        if not taken:
            await one_slot.acquire()  # the slot was free at the headers, gone by the end
            taken.append(1)
            return {"type": "http.request", "body": payload, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.disconnect"}

    rejections = server._state["saturated_rejections"]
    status, headers, body = await _call(_scope(length=len(payload)), upload_while_another_request_starts)

    assert taken, "the gate refused a request that arrived while the slot was free"
    assert status == 503
    assert headers["retry-after"] == "7"
    assert json.loads(body)["code"] == "local_stt_saturated"
    assert server._state["saturated_rejections"] == rejections + 1
    one_slot.release()


@pytest.mark.anyio
async def test_the_gate_leaves_other_routes_and_methods_alone(one_slot):
    await one_slot.acquire()

    async def no_body():
        return {"type": "http.request", "body": b"", "more_body": False}

    status, _, _ = await _call(_scope(path="/no-such-route", length=0), no_body)
    assert status == 404
    status, _, _ = await _call(_scope(method="GET", length=0), no_body)
    assert status == 405
    one_slot.release()


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def live_server(one_slot):
    import uvicorn

    port = _free_port()
    config = uvicorn.Config(server.app, host="127.0.0.1", port=port, log_config=None, lifespan="off")  # leave logging to the other tests
    srv = uvicorn.Server(config)
    loop_holder = {}

    def run():
        loop = asyncio.new_event_loop()
        loop_holder["loop"] = loop
        asyncio.set_event_loop(loop)
        loop.run_until_complete(srv.serve())

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not srv.started:
        assert time.monotonic() < deadline, "uvicorn did not start"
        time.sleep(0.02)
    yield port, loop_holder["loop"], one_slot
    srv.should_exit = True
    thread.join(timeout=10)


def _post_headers(port, length, expect):
    lines = [
        f"POST {PATH} HTTP/1.1", f"Host: 127.0.0.1:{port}", "X-Client: test/early-503",
        f"Content-Type: multipart/form-data; boundary={BOUNDARY}", f"Content-Length: {length}",
    ]
    if expect:
        lines.append("Expect: 100-continue")
    return ("\r\n".join(lines) + "\r\n\r\n").encode()


def test_an_expect_100_client_is_refused_without_sending_its_body(live_server):
    port, loop, slots = live_server
    asyncio.run_coroutine_threadsafe(slots.acquire(), loop).result(5)
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
            t0 = time.monotonic()
            sock.sendall(_post_headers(port, 200 * 1024 * 1024, expect=True))  # a 200 MiB upload, never sent
            reply = b""
            while b"\r\n\r\n" not in reply:
                chunk = sock.recv(65536)
                assert chunk, "connection closed before a reply"
                reply += chunk
            elapsed = time.monotonic() - t0
        status_line = reply.split(b"\r\n", 1)[0]
        assert status_line.startswith(b"HTTP/1.1 503"), status_line
        assert b"100 Continue" not in reply
        assert b"retry-after: 7" in reply.lower()
        assert elapsed < 2.0, elapsed
    finally:
        loop.call_soon_threadsafe(slots.release)
