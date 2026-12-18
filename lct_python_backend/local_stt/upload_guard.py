"""Upload deadlines for the local STT server (TemporalCoordination ADR-105 §3.1 item 3).

Why: an upload whose client has gone away without the M5 hearing about it (a
half-open TCP connection: the Asus process restarted and its reset never
arrived over the tailnet) is held open by the server for hours. While it is open
it counts as in-progress work, so the idle self-recycle can never fire, and the
request only ends when the kernel finally notices, as a FastAPI 400 ("error
parsing the body").

Rule, for requests that carry a body:

- **Idle deadline.** If no body bytes arrive for ``MLX_STT_UPLOAD_IDLE_S``
  (default 120 s), the request is answered ``408`` and the connection closed. A
  slow upload that keeps sending is never cut by this: every chunk restarts it.
- **Total deadline.** The whole body must arrive within ``MLX_STT_UPLOAD_MAX_S``
  (default 7200 s). Evidence, ``~/Library/Logs/mlx-stt.log`` to 2026-12-18: the
  largest upload was 263 MB, the slowest *successful* upload phase took 2,227 s
  (88 MB at 0.04 MB/s) and the median rate over 563 Asus uploads above 5 MB was
  0.33 MB/s. Two hours carries 263 MB down to 0.037 MB/s, about the slowest rate
  seen in a completed upload.

Each completed upload logs its size, duration and longest gap between chunks,
so the idle deadline can be tuned from evidence. Set either variable to 0 to
turn that deadline off.

It is a plain ASGI middleware placed *inside* the access-log middleware, so the
access log sees the 408 and the idle-recycle request count drops when it is sent.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from typing import Any, Callable, Optional

log = logging.getLogger("lct_local_stt")

BODY_METHODS = frozenset({"POST", "PUT", "PATCH"})
# Read on every request, so tests and a debugger can change them on a running app.
UPLOAD_IDLE_S = float(os.getenv("MLX_STT_UPLOAD_IDLE_S", "120"))
UPLOAD_MAX_S = float(os.getenv("MLX_STT_UPLOAD_MAX_S", "7200"))


class UploadTimedOut(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class UploadDeadlineMiddleware:
    def __init__(self, app: Callable, clock: Callable[[], float] = time.monotonic) -> None:
        self.app = app
        self.clock = clock

    @property
    def idle_seconds(self) -> float:
        return UPLOAD_IDLE_S

    @property
    def max_seconds(self) -> float:
        return UPLOAD_MAX_S

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        if scope["type"] != "http" or scope.get("method") not in BODY_METHODS:
            await self.app(scope, receive, send)
            return

        started = self.clock()
        state: dict = {"bytes": 0, "body_done": False, "timed_out": None, "response_started": False,
                       "last_chunk": started, "max_gap": 0.0}

        def _budget() -> Optional[float]:
            limits = []
            if self.idle_seconds > 0:
                limits.append(self.idle_seconds)
            if self.max_seconds > 0:
                limits.append(self.max_seconds - (self.clock() - started))
            return max(0.0, min(limits)) if limits else None

        async def guarded_receive() -> dict:
            if state["body_done"]:  # later receives wait for a disconnect: no deadline
                return await receive()
            budget = _budget()
            try:
                message = await (receive() if budget is None else asyncio.wait_for(receive(), budget))
            except asyncio.TimeoutError:
                age = self.clock() - started
                total_hit = self.max_seconds > 0 and age >= self.max_seconds - 1e-6
                state["timed_out"] = (
                    f"the upload did not finish within {self.max_seconds:.0f}s" if total_hit
                    else f"no upload bytes arrived for {self.idle_seconds:.0f}s"
                )
                raise UploadTimedOut(state["timed_out"]) from None
            if message["type"] == "http.request":
                now = self.clock()
                state["max_gap"] = max(state["max_gap"], now - state["last_chunk"])
                state["last_chunk"] = now
                state["bytes"] += len(message.get("body", b""))
                if not message.get("more_body", False):
                    state["body_done"] = True
                    if state["bytes"]:
                        log.info("[%s] upload complete: bytes=%d in %.1fs, longest gap %.1fs",
                                 _rid(scope), state["bytes"], now - started, state["max_gap"])
            return message

        async def guarded_send(message: dict) -> None:
            if state["timed_out"] is not None:
                return  # the app's own reply to the broken body (FastAPI: 400) is replaced below
            if message["type"] == "http.response.start":
                state["response_started"] = True
            await send(message)

        try:
            await self.app(scope, guarded_receive, guarded_send)
        except UploadTimedOut:
            pass  # reached only if nothing in the app turned it into a reply
        if state["timed_out"] is None or state["response_started"]:
            return
        client = scope.get("client") or ("?", 0)
        log.warning(
            "[%s] upload ABORTED with 408: %s; received %d bytes in %.0fs from %s:%s",
            _rid(scope), state["timed_out"], state["bytes"], self.clock() - started, client[0], client[1],
        )
        body = json.dumps({
            "error": f"Upload timed out: {state['timed_out']}. Resend the file.",
            "code": "local_stt_upload_timeout",
            "bytes_received": state["bytes"],
        }).encode()
        await send({"type": "http.response.start", "status": 408, "headers": [
            (b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
            (b"connection", b"close"),
        ]})
        await send({"type": "http.response.body", "body": body})


def _rid(scope: dict) -> Any:
    st = scope.get("state")
    return (st or {}).get("rid", "-") if isinstance(st, dict) else getattr(st, "rid", "-")
