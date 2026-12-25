"""Per-caller usage records for the M5's shared speech services.

TemporalCoordination ADR-105 follow-up ("who uses what, how often"): every request
except ``GET /health`` gets ONE JSON line in ``~/Library/Logs/m5-usage/<service>.jsonl``:

    {"ts": "2026-12-25T10:00:00.123Z", "service": "mlx-stt", "caller_ip": "100.81.65.74",
     "forwarded_for": null, "client": "indrasnet/transcription-service", "method": "POST",
     "route": "/v1/audio/transcriptions", "model": "...", "status": 200,
     "duration_ms": 1234, "audio_seconds": 12.3, "request_id": "...",
     "footprint_mb_before": 4100, "footprint_mb_after": 4180}

``footprint_mb_*`` is the service's physical footprint (the kernel's ``phys_footprint``,
as Activity Monitor's "Memory" column; it counts swapped and compressed pages and GPU
buffers) just before and just after the request, summed over the PIDs the service
names (a worker process included). It is cheap to read (one proc_pid_rusage call per
PID) and lets the daily summary show memory per caller and route next to counts and
durations.

What it never records: request or response bodies, file names, transcripts, query
strings, or any header other than ``X-Client`` / ``X-Request-ID`` (both sanitized)
and, for loopback callers only, ``X-Forwarded-For`` (Tailscale Serve fronts some
services on loopback, so the peer address alone would hide the real caller).

``client`` is the caller's ``X-Client`` header, or ``"unknown"``; callers that do not
send it are still counted by IP. The file is size-capped (``M5_USAGE_LOG_MAX_BYTES``,
default 20 MiB, 3 rotated copies). ``M5_USAGE_LOG=off`` turns it off;
``M5_USAGE_LOG_DIR`` moves it. A failure to write is reported by the logging module
on stderr and never fails the request.

Handlers add what only they know (model, audio length) with ``note(...)``; it reaches
the record through a context variable the middleware sets for each request.
"""
from __future__ import annotations

import contextvars
import ctypes
import ctypes.util
import json
import logging
import os
import re
import sys
import time
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path

DEFAULT_DIR = Path.home() / "Library" / "Logs" / "m5-usage"
DEFAULT_MAX_BYTES = 20 * 1024 * 1024
BACKUP_COUNT = 3
UNKNOWN_CLIENT = "unknown"
_MAX_CLIENT = 64
_MAX_ROUTE = 128
_NOT_CLIENT_CHARS = re.compile(r"[^A-Za-z0-9._:/@-]")
_REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
_LOOPBACK = frozenset({"127.0.0.1", "::1", "localhost"})
_NOTE_FIELDS = frozenset({"model", "audio_seconds"})

_details: contextvars.ContextVar[dict | None] = contextvars.ContextVar("m5_usage_details", default=None)


_RUSAGE_INFO_V4 = 4
_RUSAGE_FIELDS = (
    "ri_user_time", "ri_system_time", "ri_pkg_idle_wkups", "ri_interrupt_wkups", "ri_pageins",
    "ri_wired_size", "ri_resident_size", "ri_phys_footprint", "ri_proc_start_abstime", "ri_proc_exit_abstime",
    "ri_child_user_time", "ri_child_system_time", "ri_child_pkg_idle_wkups", "ri_child_interrupt_wkups",
    "ri_child_pageins", "ri_child_elapsed_abstime", "ri_diskio_bytesread", "ri_diskio_byteswritten",
    "ri_cpu_time_qos_default", "ri_cpu_time_qos_maintenance", "ri_cpu_time_qos_background",
    "ri_cpu_time_qos_utility", "ri_cpu_time_qos_legacy", "ri_cpu_time_qos_user_initiated",
    "ri_cpu_time_qos_user_interactive", "ri_billed_system_time", "ri_serviced_system_time",
    "ri_logical_writes", "ri_lifetime_max_phys_footprint", "ri_instructions", "ri_cycles",
    "ri_billed_energy", "ri_serviced_energy", "ri_interval_max_phys_footprint", "ri_runnable_time",
)


class _RusageInfoV4(ctypes.Structure):
    """``struct rusage_info_v4`` from <sys/resource.h> (macOS 10.14+); the kernel fills all of it."""
    _fields_ = [("ri_uuid", ctypes.c_uint8 * 16)] + [(name, ctypes.c_uint64) for name in _RUSAGE_FIELDS]


_libproc = None


def footprint_bytes(pids) -> int | None:
    """Summed phys_footprint of ``pids`` (macOS), or None when none could be read."""
    global _libproc
    if sys.platform != "darwin":
        return None
    try:
        if _libproc is None:
            _libproc = ctypes.CDLL(ctypes.util.find_library("proc") or "libproc.dylib", use_errno=True)
        total, seen = 0, False
        for pid in pids:
            info = _RusageInfoV4()
            if pid and _libproc.proc_pid_rusage(int(pid), _RUSAGE_INFO_V4, ctypes.byref(info)) == 0:
                total += int(info.ri_phys_footprint)
                seen = True
        return total if seen else None
    except Exception:  # memory accounting must never fail a request
        return None


def _mb(value) -> int | None:
    return None if value is None else round(value / (1024 * 1024))


def client_name(header: str | None) -> str:
    """The X-Client header as a short token: letters, digits and ``._:/@-``, at most 64."""
    cleaned = _NOT_CLIENT_CHARS.sub("", (header or "").strip())[:_MAX_CLIENT]
    return cleaned or UNKNOWN_CLIENT


def note(**fields) -> None:
    """Add ``model`` and/or ``audio_seconds`` to this request's usage record (no-op outside one)."""
    unknown = set(fields) - _NOTE_FIELDS
    if unknown:
        raise ValueError(f"usage_log.note: unsupported fields {sorted(unknown)}")
    details = _details.get()
    if details is not None:
        details.update({k: v for k, v in fields.items() if v is not None})


def _enabled_from_env() -> bool:
    return os.getenv("M5_USAGE_LOG", "on").strip().lower() not in ("0", "off", "false", "no")


class UsageLog:
    """Appends one JSON line per request to ``<dir>/<service>.jsonl``, size-capped."""

    def __init__(self, service: str, path: str | Path | None = None, enabled: bool | None = None,
                 max_bytes: int | None = None):
        self.service = service
        self.enabled = _enabled_from_env() if enabled is None else enabled
        directory = Path(os.getenv("M5_USAGE_LOG_DIR", str(DEFAULT_DIR))).expanduser()
        self.path = Path(path) if path is not None else directory / f"{service}.jsonl"
        self._logger = logging.getLogger(f"m5_usage.{service}.{id(self)}")
        self._logger.propagate = False
        self._logger.setLevel(logging.INFO)
        if self.enabled:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            limit = max_bytes if max_bytes is not None else int(
                os.getenv("M5_USAGE_LOG_MAX_BYTES", str(DEFAULT_MAX_BYTES)))
            handler = RotatingFileHandler(self.path, maxBytes=limit, backupCount=BACKUP_COUNT, encoding="utf-8",
                                          delay=True)  # no file until the first request
            handler.setFormatter(logging.Formatter("%(message)s"))
            self._logger.addHandler(handler)

    def write(self, record: dict) -> None:
        if self.enabled:
            self._logger.info(json.dumps(record, separators=(",", ":"), ensure_ascii=True))


def _header(scope, name: bytes) -> str | None:
    for key, value in scope.get("headers") or ():
        if key.lower() == name:
            return value.decode("latin-1")
    return None


class UsageMiddleware:
    """Pure ASGI middleware: one usage record per HTTP request, ``skip_paths`` excepted."""

    def __init__(self, app, usage: UsageLog, skip_paths=("/health",), pids=None):
        """``pids``: callable returning the PIDs whose footprint is this service's (default: this one)."""
        self.app = app
        self.usage = usage
        self.skip_paths = frozenset(skip_paths)
        self.pids = pids or (lambda: [os.getpid()])

    def _footprint(self):
        try:
            return footprint_bytes(self.pids())
        except Exception:
            return None

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("path") in self.skip_paths or not self.usage.enabled:
            return await self.app(scope, receive, send)
        started_wall = time.time()
        started = time.perf_counter()
        details: dict = {"footprint_before": self._footprint()}
        token = _details.set(details)
        status = 500

        async def observe(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, observe)
        finally:
            _details.reset(token)
            details["footprint_after"] = self._footprint()
            try:
                self.usage.write(self._record(scope, started_wall, started, status, details))
            except Exception:  # accounting must never fail the request it describes
                logging.getLogger("m5_usage").exception("could not write a usage record")

    def _record(self, scope, started_wall, started, status, details) -> dict:
        client = scope.get("client")
        caller_ip = client[0] if client else None
        forwarded = _header(scope, b"x-forwarded-for") if caller_ip in _LOOPBACK else None
        request_id = _header(scope, b"x-request-id") or ""
        audio_seconds = details.get("audio_seconds")
        return {
            "ts": datetime.fromtimestamp(started_wall, timezone.utc).isoformat(timespec="milliseconds")
                  .replace("+00:00", "Z"),
            "service": self.usage.service,
            "caller_ip": caller_ip,
            "forwarded_for": forwarded.split(",")[0].strip()[:64] if forwarded else None,
            "client": client_name(_header(scope, b"x-client")),
            "method": scope.get("method"),
            "route": (scope.get("path") or "")[:_MAX_ROUTE],
            "model": details.get("model"),
            "status": status,
            "duration_ms": round((time.perf_counter() - started) * 1000),
            "audio_seconds": round(float(audio_seconds), 2) if audio_seconds is not None else None,
            "request_id": request_id if _REQUEST_ID.fullmatch(request_id) else None,
            "footprint_mb_before": _mb(details.get("footprint_before")),
            "footprint_mb_after": _mb(details.get("footprint_after")),
        }
