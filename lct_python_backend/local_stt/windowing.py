"""Where a long recording is cut, so no stage holds the whole file at once.

docs/adr/2026-12-18-mlx-stt-bounded-windows.md. Everything here is plain arithmetic on
seconds and numpy arrays: no model, no MLX, no torch, so it is tested directly.

Two kinds of window:

* Whisper windows (``plan_cut_windows``) touch end to end with no overlap. Each cut lands
  in silence: the middle of the VAD gap nearest the target, else the quietest 100 ms
  near it. No overlap means no words to de-duplicate at a seam.
* Diarization windows (``plan_overlapped_windows``) overlap, because the overlap is where
  a speaker in one window is checked against the next.

A recording no longer than ``target + tail`` is one window, which is the whole-file path
the server had before windows.
"""
from __future__ import annotations

import math
from typing import Callable, Iterable, Sequence

import numpy as np

Window = tuple[float, float]


def silence_gaps(regions: Iterable[Sequence[float]], total_s: float, min_gap_s: float = 0.3) -> list[Window]:
    """The stretches between VAD speech regions (head and tail included) at least ``min_gap_s`` long."""
    gaps, cursor = [], 0.0
    for start, end in sorted((float(a), float(b)) for a, b in regions):
        if start - cursor >= min_gap_s:
            gaps.append((cursor, start))
        cursor = max(cursor, end)
    if total_s - cursor >= min_gap_s:
        gaps.append((cursor, total_s))
    return gaps


def quietest_point(samples, sample_rate: int, lo_s: float, hi_s: float, frame_s: float = 0.1) -> float:
    """The centre of the quietest ``frame_s`` frame in [lo_s, hi_s] (reads only that range)."""
    lo, hi = int(lo_s * sample_rate), int(hi_s * sample_rate)
    frame = max(1, int(frame_s * sample_rate))
    chunk = np.asarray(samples[lo:hi], dtype=np.float64)
    n = len(chunk) // frame
    if n == 0:
        return (lo_s + hi_s) / 2.0
    energy = np.mean(chunk[: n * frame].reshape(n, frame) ** 2, axis=1)
    best = int(np.argmin(energy))
    return (lo + best * frame + frame / 2.0) / sample_rate


def plan_cut_windows(
    total_s: float,
    target_s: float,
    tolerance_s: float,
    tail_s: float,
    gaps: Sequence[Window] = (),
    fallback: Callable[[float, float], float] | None = None,
) -> list[Window]:
    """Contiguous windows covering [0, total_s] with no gap and no overlap.

    Each window ends near ``start + target_s``: at the middle of the silence gap whose
    middle is nearest that target within ``tolerance_s``; with no such gap, at
    ``fallback(lo, hi)`` (the quietest point), else exactly at the target. When what is
    left is at most ``target_s + tail_s`` it becomes the last window, so no window is
    a sliver.
    """
    if total_s <= 0:
        return [(0.0, max(0.0, total_s))]
    mids = sorted((a + b) / 2.0 for a, b in gaps)
    windows, start = [], 0.0
    while total_s - start > target_s + tail_s:
        target = start + target_s
        lo, hi = target - tolerance_s, target + tolerance_s
        near = [m for m in mids if lo <= m <= hi]
        if near:
            cut = min(near, key=lambda m: abs(m - target))
        elif fallback is not None:
            cut = float(fallback(lo, hi))
        else:
            cut = target
        if cut < start + max(1.0, target_s / 2.0):  # a cut that barely advances: take the target
            cut = target
        cut = min(cut, total_s)
        windows.append((start, cut))
        start = cut
    windows.append((start, total_s))
    return windows


def plan_overlapped_windows(total_s: float, window_s: float, overlap_s: float, tail_s: float) -> list[Window]:
    """Windows starting every ``window_s`` and running ``overlap_s`` into the next one.

    The last window takes whatever remains once that is at most ``window_s + tail_s``,
    so a recording up to ``window_s + tail_s`` long is a single window.
    """
    windows, start = [], 0.0
    while total_s - start > window_s + tail_s:
        windows.append((start, min(start + window_s + overlap_s, total_s)))
        start += window_s
    windows.append((start, total_s))
    return windows


def plan_slices(total_s: float, slice_s: float, overlap_s: float) -> list[Window]:
    """Fixed slices for VAD: [k*slice_s, (k+1)*slice_s + overlap_s] clipped to the recording."""
    if total_s <= 0:
        return [(0.0, 0.0)]
    count = max(1, math.ceil(total_s / slice_s))
    return [(k * slice_s, min((k + 1) * slice_s + overlap_s, total_s)) for k in range(count)]


def merge_regions(regions: Iterable[Sequence[float]]) -> list[Window]:
    """The union of possibly overlapping intervals, sorted."""
    merged: list[list[float]] = []
    for start, end in sorted((float(a), float(b)) for a, b in regions):
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return [(a, b) for a, b in merged]


def rms_dbfs(samples, sample_rate: int, spans: Iterable[Window], chunk: int = 1 << 22) -> float:
    """RMS level in dBFS over the given spans of a 1-D float array, read in chunks; -inf is silence."""
    total, count = 0.0, 0
    for start_s, end_s in spans:
        lo, hi = max(0, int(start_s * sample_rate)), min(len(samples), int(end_s * sample_rate))
        for at in range(lo, hi, chunk):
            part = np.asarray(samples[at:min(at + chunk, hi)], dtype=np.float64)
            total += float(np.dot(part, part))
            count += part.size
    if count == 0:
        return float("-inf")
    rms = math.sqrt(total / count)
    return float("-inf") if rms <= 1e-9 else 20.0 * math.log10(rms)
