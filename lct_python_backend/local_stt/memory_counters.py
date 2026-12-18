"""Memory counters for the local STT server (TemporalCoordination ADR-105 §3.4).

One snapshot answers "how big is this process, how much of it is actually in RAM,
and which GPU allocator holds what":

- ``footprint_bytes`` / ``lifetime_peak_footprint_bytes``: the kernel's
  ``ri_phys_footprint`` / ``ri_lifetime_max_phys_footprint`` from
  ``proc_pid_rusage(RUSAGE_INFO_V4)``. This is the figure Activity Monitor and
  ``footprint(1)`` report; it includes swapped and compressed pages and GPU buffers.
- ``resident_bytes``: ``ri_resident_size``.
- ``not_resident_estimate_bytes``: footprint minus resident, floored at 0. An
  estimate of what sits in swap or the compressor: resident also counts clean
  file-backed pages that are not in the footprint, so the true figure can be larger.
- ``mlx``: ``mx.get_active_memory()`` (live arrays), ``mx.get_cache_memory()``
  (allocator cache), ``mx.get_peak_memory()`` (since the last reset; the server
  resets it at the start of every request). Names verified in mlx 0.31.2.
- ``torch_mps``: ``torch.mps.current_allocated_memory()`` (live tensors) and
  ``torch.mps.driver_allocated_memory()`` (live plus cache). Verified in torch 2.12.

MLX and torch are only read when the server has already imported them: a health
probe must never be the thing that initialises Metal. Each part reports its own
``error`` instead of raising, so a broken counter cannot take ``/health`` down.
"""
from __future__ import annotations

import ctypes
import ctypes.util
import logging
import os
import sys
from typing import Any, Dict, Optional

log = logging.getLogger("lct_local_stt")

GIB = 1024 ** 3
MIB = 1024 ** 2
RUSAGE_INFO_V4 = 4


class _RusageInfoV4(ctypes.Structure):
    """``struct rusage_info_v4`` from <sys/resource.h> (macOS 10.14+)."""

    _fields_ = [("ri_uuid", ctypes.c_uint8 * 16)] + [
        (name, ctypes.c_uint64)
        for name in (
            "ri_user_time", "ri_system_time", "ri_pkg_idle_wkups", "ri_interrupt_wkups",
            "ri_pageins", "ri_wired_size", "ri_resident_size", "ri_phys_footprint",
            "ri_proc_start_abstime", "ri_proc_exit_abstime",
            "ri_child_user_time", "ri_child_system_time", "ri_child_pkg_idle_wkups",
            "ri_child_interrupt_wkups", "ri_child_pageins", "ri_child_elapsed_abstime",
            "ri_diskio_bytesread", "ri_diskio_byteswritten",
            "ri_cpu_time_qos_default", "ri_cpu_time_qos_maintenance", "ri_cpu_time_qos_background",
            "ri_cpu_time_qos_utility", "ri_cpu_time_qos_legacy", "ri_cpu_time_qos_user_initiated",
            "ri_cpu_time_qos_user_interactive", "ri_billed_system_time", "ri_serviced_system_time",
            "ri_logical_writes", "ri_lifetime_max_phys_footprint", "ri_instructions", "ri_cycles",
            "ri_billed_energy", "ri_serviced_energy", "ri_interval_max_phys_footprint",
            "ri_runnable_time",
        )
    ]


_libproc: Optional[Any] = None


def read_process_memory() -> Dict[str, Any]:
    """This process's footprint figures from the kernel, in bytes."""
    global _libproc
    if sys.platform != "darwin":
        return {"error": f"proc_pid_rusage is macOS-only (platform {sys.platform})"}
    try:
        if _libproc is None:
            _libproc = ctypes.CDLL(ctypes.util.find_library("proc") or "libproc.dylib", use_errno=True)
        info = _RusageInfoV4()
        rc = _libproc.proc_pid_rusage(os.getpid(), RUSAGE_INFO_V4, ctypes.byref(info))
        if rc != 0:
            return {"error": f"proc_pid_rusage returned {rc} (errno {ctypes.get_errno()})"}
    except Exception as exc:  # a missing library must not break /health
        return {"error": f"proc_pid_rusage unavailable: {type(exc).__name__}: {exc}"}
    footprint = int(info.ri_phys_footprint)
    resident = int(info.ri_resident_size)
    return {
        "footprint_bytes": footprint,
        "lifetime_peak_footprint_bytes": int(info.ri_lifetime_max_phys_footprint),
        "resident_bytes": resident,
        "not_resident_estimate_bytes": max(0, footprint - resident),
    }


def read_mlx_memory() -> Dict[str, Any]:
    mx = sys.modules.get("mlx.core")
    if mx is None:
        return {"loaded": False}
    try:
        return {
            "loaded": True,
            "active_bytes": int(mx.get_active_memory()),
            "cache_bytes": int(mx.get_cache_memory()),
            "peak_bytes": int(mx.get_peak_memory()),
        }
    except Exception as exc:
        return {"loaded": True, "error": f"{type(exc).__name__}: {exc}"}


def read_torch_mps_memory() -> Dict[str, Any]:
    torch = sys.modules.get("torch")
    if torch is None:
        return {"loaded": False}
    try:
        if not torch.backends.mps.is_available():
            return {"loaded": True, "mps": False}
        return {
            "loaded": True,
            "mps": True,
            "current_allocated_bytes": int(torch.mps.current_allocated_memory()),
            "driver_allocated_bytes": int(torch.mps.driver_allocated_memory()),
        }
    except Exception as exc:
        return {"loaded": True, "error": f"{type(exc).__name__}: {exc}"}


def reset_mlx_peak() -> None:
    """Start a new MLX peak window (per request). No-op when MLX is not loaded."""
    mx = sys.modules.get("mlx.core")
    if mx is None:
        return
    try:
        mx.reset_peak_memory()
    except Exception as exc:
        log.debug("mx.reset_peak_memory failed: %s", exc)


def snapshot() -> Dict[str, Any]:
    """All counters at once. The shape served under ``/health`` -> ``memory``."""
    return {"process": read_process_memory(), "mlx": read_mlx_memory(), "torch_mps": read_torch_mps_memory()}


def _mib(value: Optional[int]) -> str:
    return "-" if value is None else f"{value / MIB:.0f}"


def _flat(snap: Dict[str, Any]) -> Dict[str, Optional[int]]:
    p, m, t = snap.get("process", {}), snap.get("mlx", {}), snap.get("torch_mps", {})
    return {
        "footprint": p.get("footprint_bytes"),
        "not_resident": p.get("not_resident_estimate_bytes"),
        "mlx_active": m.get("active_bytes"),
        "mlx_cache": m.get("cache_bytes"),
        "mps_alloc": t.get("current_allocated_bytes"),
        "mps_driver": t.get("driver_allocated_bytes"),
    }


def format_request_line(before: Dict[str, Any], after: Dict[str, Any]) -> str:
    """One log fragment, MiB: ``footprint=900->1200(+300) ... mlx_peak=...``."""
    b, a = _flat(before), _flat(after)
    parts = []
    for key in b:
        if a[key] is None and b[key] is None:
            continue
        delta = "" if a[key] is None or b[key] is None else f"({(a[key] - b[key]) / MIB:+.0f})"
        parts.append(f"{key}={_mib(b[key])}->{_mib(a[key])}{delta}")
    peak = after.get("mlx", {}).get("peak_bytes")
    if peak is not None:
        parts.append(f"mlx_peak={_mib(peak)}")
    life = after.get("process", {}).get("lifetime_peak_footprint_bytes")
    if life is not None:
        parts.append(f"lifetime_peak={_mib(life)}")
    errors = [f"{k}:{v['error']}" for k, v in after.items() if isinstance(v, dict) and v.get("error")]
    if errors:
        parts.append("errors=" + ";".join(errors))
    return "MiB " + " ".join(parts)
