"""Idle self-recycle for the local STT server (TemporalCoordination ADR-105 §3.1).

Why: a long-lived mlx-stt process keeps ~12.6 GB of GPU buffers alive that it never
touches again (a reference leak in MLX or torch-MPS, holder not yet identified), all
of it in swap. Restarting the process frees it whichever library holds it, and
launchd (``com.aditya.mlx-stt``, ``KeepAlive`` true) starts a fresh one in seconds.

The rule, evaluated after every non-health request finishes:

1. **Drain.** Nothing may be in progress: the count of open non-health HTTP
   requests is kept by the server's HTTP middleware, which runs as soon as request
   headers arrive and so *before* FastAPI reads a multipart upload. An upload still
   arriving therefore counts as in progress, even though the transcription
   semaphore (``_inflight``) has not seen it yet. The server's ``_inflight`` is
   checked as well.
2. **Quiet window.** That idle state must last ``MLX_STT_RECYCLE_QUIET_S`` (default
   60 s) with no request starting, so back-to-back calls (the Asus reprocessing
   worker, FluidAudio live text) are not cut between two requests.
3. **Fat.** ``phys_footprint`` above ``MLX_STT_RECYCLE_FOOTPRINT_GIB`` (default 6).
4. **Loop guards.**
   - no recycle before the process is ``MLX_STT_RECYCLE_MIN_UPTIME_S`` old (default
     600 s); a check that comes too early is postponed to that age;
   - at most ``MLX_STT_RECYCLE_MAX_PER_HOUR`` recycles (default 3) in any hour,
     counted across restarts in ``MLX_STT_RECYCLE_HISTORY_PATH``;
   - if the footprint is already above the threshold at startup, recycling cannot
     help: the process logs an ERROR and never recycles.
   Each suppression is logged at ERROR once per process, not once per request.
5. **Exit.** Log one ``RECYCLE`` line with every counter, record it in the history
   file, then ask uvicorn for a graceful shutdown (stop accepting, finish open
   connections, exit 0). launchd restarts the service.

``MLX_STT_RECYCLE=0`` turns all of this off (the counters stay).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

log = logging.getLogger("lct_local_stt")

GIB = 1024 ** 3


def _env_flag(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


class IdleRecycler:
    def __init__(
        self,
        *,
        enabled: bool,
        threshold_bytes: int,
        quiet_seconds: float,
        min_uptime_seconds: float,
        max_per_hour: int,
        history_path: Path,
        footprint_reader: Callable[[], Optional[int]],
        counters_reader: Callable[[], Dict[str, Any]] = dict,
        extra_busy: Callable[[], bool] = lambda: False,
        clock: Callable[[], float] = time.monotonic,
        wall_clock: Callable[[], float] = time.time,
    ) -> None:
        self.enabled = enabled
        self.threshold_bytes = threshold_bytes
        self.quiet_seconds = quiet_seconds
        self.min_uptime_seconds = min_uptime_seconds
        self.max_per_hour = max_per_hour
        self.history_path = history_path
        self.footprint_reader = footprint_reader
        self.counters_reader = counters_reader
        self.extra_busy = extra_busy
        self.clock = clock
        self.wall_clock = wall_clock
        self.exit_hook: Optional[Callable[[], None]] = None
        self.started_at = clock()
        self.open_requests = 0
        self.requests_served = 0
        self.disabled_reason: Optional[str] = None
        self.recycling = False
        self.last_decision = "no request finished yet"
        self._warned: set = set()
        self._pending: Optional[asyncio.Task] = None

    @classmethod
    def from_env(cls, **readers: Any) -> "IdleRecycler":
        default_history = Path.home() / "Library" / "Application Support" / "mlx-stt" / "recycle_history.json"
        return cls(
            enabled=_env_flag("MLX_STT_RECYCLE", True),
            threshold_bytes=int(float(os.getenv("MLX_STT_RECYCLE_FOOTPRINT_GIB", "6")) * GIB),
            quiet_seconds=float(os.getenv("MLX_STT_RECYCLE_QUIET_S", "60")),
            min_uptime_seconds=float(os.getenv("MLX_STT_RECYCLE_MIN_UPTIME_S", "600")),
            max_per_hour=int(os.getenv("MLX_STT_RECYCLE_MAX_PER_HOUR", "3")),
            history_path=Path(os.getenv("MLX_STT_RECYCLE_HISTORY_PATH", str(default_history))).expanduser(),
            **readers,
        )

    # -- request accounting (called by the HTTP middleware) -------------------
    def request_started(self) -> None:
        self.open_requests += 1
        if self._pending is not None:  # a request arrived inside the quiet window: start over
            self._pending.cancel()
            self._pending = None

    def request_finished(self) -> None:
        self.open_requests = max(0, self.open_requests - 1)
        self.requests_served += 1
        if self.enabled and self.disabled_reason is None and self.open_requests == 0:
            self._schedule(self.quiet_seconds)

    def busy(self) -> bool:
        return self.open_requests > 0 or self.extra_busy()

    # -- startup guard ---------------------------------------------------------
    def check_at_startup(self) -> None:
        if not self.enabled:
            log.info("idle recycle disabled (MLX_STT_RECYCLE=0)")
            return
        footprint = self.footprint_reader()
        if footprint is not None and footprint > self.threshold_bytes:
            self.disabled_reason = (
                f"footprint {footprint / GIB:.2f} GiB already above the {self.threshold_bytes / GIB:.2f} GiB "
                "recycle threshold at startup; a restart cannot bring it under, so recycling is off for this process"
            )
            log.error("idle recycle DISABLED: %s", self.disabled_reason)
            return
        log.info(
            "idle recycle armed: threshold=%.2fGiB quiet=%.0fs min_uptime=%.0fs max_per_hour=%d history=%s",
            self.threshold_bytes / GIB, self.quiet_seconds, self.min_uptime_seconds,
            self.max_per_hour, self.history_path,
        )

    # -- decision --------------------------------------------------------------
    def evaluate(self) -> str:
        """Decide now, synchronously (no await between the checks and the exit).

        Returns the decision: one of ``disabled``, ``busy``, ``too-young``,
        ``under-threshold``, ``rate-limited``, ``unreadable``, ``recycle``. The caller only acts on ``recycle`` (by this method itself).
        """
        decision, detail = self._decide()
        self.last_decision = f"{decision}: {detail}" if detail else decision
        if decision == "recycle":
            self._recycle(detail)
        return decision

    def _decide(self):
        if not self.enabled:
            return "disabled", "MLX_STT_RECYCLE=0"
        if self.disabled_reason is not None:
            return "disabled", self.disabled_reason
        if self.recycling:
            return "disabled", "recycle already requested"
        if self.busy():
            return "busy", f"open_requests={self.open_requests}"
        now = self.clock()
        footprint = self.footprint_reader()
        if footprint is None:
            self._warn_once("unreadable", "idle recycle: footprint unreadable; not recycling")
            return "unreadable", ""
        if footprint <= self.threshold_bytes:
            return "under-threshold", f"footprint {footprint / GIB:.2f} GiB"
        uptime = now - self.started_at
        if uptime < self.min_uptime_seconds:
            self._schedule(self.min_uptime_seconds - uptime)
            return "too-young", f"uptime {uptime:.0f}s < {self.min_uptime_seconds:.0f}s; re-check then"
        recent = self._recent_recycles()
        if len(recent) >= self.max_per_hour:
            self._warn_once(
                "rate",
                "idle recycle SUPPRESSED: %d recycles in the last hour (cap %d) and footprint is still %.2f GiB "
                "above the %.2f GiB threshold. Recycling is not bounding the memory: investigate the leak.",
                len(recent), self.max_per_hour, footprint / GIB, self.threshold_bytes / GIB,
            )
            return "rate-limited", f"{len(recent)} recycles in the last hour"
        return "recycle", f"footprint {footprint / GIB:.2f} GiB > {self.threshold_bytes / GIB:.2f} GiB"

    def _recycle(self, why: str) -> None:
        self.recycling = True
        counters = {}
        try:
            counters = self.counters_reader()
        except Exception as exc:  # the exit must not depend on a diagnostic
            counters = {"error": f"{type(exc).__name__}: {exc}"}
        log.warning(
            "RECYCLE: idle and %s; uptime=%.0fs requests_served=%d counters=%s. Exiting cleanly; "
            "launchd KeepAlive restarts the service.",
            why, self.clock() - self.started_at, self.requests_served, json.dumps(counters, sort_keys=True),
        )
        self._record_recycle()
        if self.exit_hook is None:
            log.error("RECYCLE requested but no exit hook is installed (not running under server.py main)")
            return
        self.exit_hook()

    # -- scheduling ------------------------------------------------------------
    def _schedule(self, delay: float) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._pending is not None:
            self._pending.cancel()
        self._pending = loop.create_task(self._after(delay))

    async def _after(self, delay: float) -> None:
        try:
            await asyncio.sleep(max(0.0, delay))
        except asyncio.CancelledError:
            return
        self._pending = None
        try:
            self.evaluate()
        except Exception:
            log.exception("idle recycle evaluation failed; the server keeps running")

    # -- history (survives restarts so the hourly cap holds) -------------------
    def _read_history(self) -> List[float]:
        try:
            data = json.loads(self.history_path.read_text(encoding="utf-8"))
            return [float(t) for t in data.get("recycles", [])]
        except FileNotFoundError:
            return []
        except Exception as exc:
            self._warn_once("history", "idle recycle: history %s unreadable (%s); treating as empty",
                            self.history_path, exc)
            return []

    def _recent_recycles(self) -> List[float]:
        cutoff = self.wall_clock() - 3600.0
        return [t for t in self._read_history() if t >= cutoff]

    def _record_recycle(self) -> None:
        kept = self._recent_recycles() + [self.wall_clock()]
        try:
            self.history_path.parent.mkdir(parents=True, exist_ok=True)
            self.history_path.write_text(json.dumps({"recycles": kept}), encoding="utf-8")
        except OSError as exc:
            log.error("idle recycle: could not write history %s (%s); the hourly cap may not hold",
                      self.history_path, exc)

    def _warn_once(self, key: str, msg: str, *args: Any) -> None:
        if key in self._warned:
            return
        self._warned.add(key)
        log.error(msg, *args)

    def status(self) -> Dict[str, Any]:
        return {
            "enabled": self.enabled and self.disabled_reason is None,
            "disabled_reason": self.disabled_reason,
            "threshold_bytes": self.threshold_bytes,
            "quiet_seconds": self.quiet_seconds,
            "min_uptime_seconds": self.min_uptime_seconds,
            "max_per_hour": self.max_per_hour,
            "open_requests": self.open_requests,
            "uptime_seconds": round(self.clock() - self.started_at, 1),
            "last_decision": self.last_decision,
        }
