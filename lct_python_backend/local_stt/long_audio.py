"""Running the models over a long recording one bounded window at a time.

docs/adr/2026-12-18-mlx-stt-bounded-windows.md. The server passes in the models and the
decoded samples (read-only memory maps of 16 kHz mono audio on disk), so every function
here touches one window of audio at a time and nothing scales with recording length
except lists of times and one small vector per speaker and window.

The models are arguments, not imports, so tests drive these functions with stand-ins.
"""
from __future__ import annotations

import logging
import time
from typing import Callable, Sequence

import numpy as np

import stitching
import windowing

log = logging.getLogger("lct_local_stt")

SAMPLE_RATE = 16000


def _span(samples, start_s: float, end_s: float) -> np.ndarray:
    """A writable copy of one window of a (memory-mapped) 1-D array."""
    return np.array(samples[int(start_s * SAMPLE_RATE):int(end_s * SAMPLE_RATE)])


# --- VAD -----------------------------------------------------------------------------

def vad_analysis(samples_f32, detect: Callable[[np.ndarray], list], slice_s: float, overlap_s: float) -> dict:
    """{regions, speech_dbfs, head_dbfs, tail_dbfs, total_s} as the whole-file gate gave it.

    ``detect(window_samples)`` returns silero's [{"start", "end"}] in samples of that window.
    Slices overlap by ``overlap_s`` so speech across a slice edge is one merged region.
    """
    total_s = len(samples_f32) / SAMPLE_RATE
    found = []
    for start_s, end_s in windowing.plan_slices(total_s, slice_s, overlap_s):
        for item in detect(_span(samples_f32, start_s, end_s)) or []:
            found.append((start_s + float(item["start"]) / SAMPLE_RATE, start_s + float(item["end"]) / SAMPLE_RATE))
    regions = windowing.merge_regions(found)
    if not regions:
        level = windowing.rms_dbfs(samples_f32, SAMPLE_RATE, [(0.0, total_s)])
        return {"regions": [], "speech_dbfs": float("-inf"), "head_dbfs": level, "tail_dbfs": level, "total_s": total_s}
    return {
        "regions": regions,
        "speech_dbfs": windowing.rms_dbfs(samples_f32, SAMPLE_RATE, regions),
        "head_dbfs": windowing.rms_dbfs(samples_f32, SAMPLE_RATE, [(0.0, regions[0][0])]),
        "tail_dbfs": windowing.rms_dbfs(samples_f32, SAMPLE_RATE, [(regions[-1][1], total_s)]),
        "total_s": total_s,
    }


# --- Whisper -------------------------------------------------------------------------

def plan_whisper_windows(samples_s16, regions, target_s: float, tolerance_s: float, tail_s: float):
    """Windows for Whisper, cut in VAD silence when there is some near the target."""
    total_s = len(samples_s16) / SAMPLE_RATE
    gaps = windowing.silence_gaps(regions or [], total_s) if regions is not None else []
    return windowing.plan_cut_windows(
        total_s, target_s, tolerance_s, tail_s, gaps,
        fallback=lambda lo, hi: windowing.quietest_point(samples_s16, SAMPLE_RATE, lo, hi),
    )


def transcribe_windows(transcribe: Callable, to_audio: Callable, samples_s16, plan, kwargs: dict, request_id: str = "") -> dict:
    """mlx-whisper over each window, stitched -> {text, segments, language}.

    ``to_audio(int16 window)`` makes the model input; call this function in the thread that
    transcribes (MLX aborts when another thread reads its arrays). When no language was
    asked for, the one detected in the first window is used for the rest, as mlx-whisper
    does over a whole file.
    """
    options, results = dict(kwargs), []
    for index, (start_s, end_s) in enumerate(plan):
        t0 = time.perf_counter()
        result = transcribe(to_audio(_span(samples_s16, start_s, end_s)), **options)
        if len(plan) > 1:
            log.info("[%s] whisper window %d/%d %.1f-%.1fs: %d segment(s) in %.1fs", request_id, index + 1, len(plan),
                     start_s, end_s, len(result.get("segments") or []), time.perf_counter() - t0)
        if "language" not in options and result.get("language"):
            options["language"] = result["language"]
        results.append((start_s, result))
    return stitching.stitch_transcripts(results)


# --- Diarization -----------------------------------------------------------------------

def speaker_vectors(window_index: int, turns, samples_s16, embed: Callable[[np.ndarray], Sequence[float]],
                    max_total_s: float = 60.0, max_clip_s: float = 15.0, min_clip_s: float = 1.0) -> dict:
    """One unit voice vector per local speaker: the mean of its longest turns' embeddings.

    ``turns`` are absolute (start, end, label), preferably exclusive (no overlapped speech).
    Up to ``max_total_s`` of a speaker's longest turns of at least ``min_clip_s`` are used,
    each cut to ``max_clip_s``. A speaker with no such turn gets no vector.
    """
    by_label: dict[str, list] = {}
    for s, e, k in turns:
        by_label.setdefault(k, []).append((e - s, s, e))
    vectors = {}
    for label, spans in by_label.items():
        used, units = 0.0, []
        for length, s, e in sorted(spans, reverse=True):
            if length < min_clip_s or used >= max_total_s:
                break
            e = min(e, s + max_clip_s)
            clip = _span(samples_s16, s, e).astype(np.float32) / 32768.0
            v = np.asarray(embed(clip), dtype=np.float64).reshape(-1)
            n = np.linalg.norm(v)
            if n > 0:
                units.append(v / n)
                used += e - s
        if units:
            vectors[(window_index, label)] = np.mean(units, axis=0)
    return vectors


def diarize_windows(run: Callable[[np.ndarray], object], samples_f32, samples_s16, embed, windows,
                    max_distance: float, request_id: str = "", min_major_s: float = 30.0):
    """pyannote per window, speakers linked across windows -> (turns, speakers, info).

    ``run(float32 window)`` returns pyannote's output for that window. ``embed`` is the
    ECAPA encoder (int16-level float clip -> vector). With one window this is pyannote's
    own answer unchanged.
    """
    if len(windows) == 1:
        turns = stitching.turns_of(run(_span(samples_f32, *windows[0])))
        return turns, sorted({t[2] for t in turns}), None
    if embed is None:
        raise RuntimeError("linking speakers across windows needs the ECAPA embedder, which is unavailable")

    window_turns, vectors = [], {}
    for index, (start_s, end_s) in enumerate(windows):
        t0 = time.perf_counter()
        output = run(_span(samples_f32, start_s, end_s))
        local = [(s + start_s, e + start_s, k) for s, e, k in stitching.turns_of(output)]
        exclusive = getattr(output, "exclusive_speaker_diarization", None)
        chosen = ([(t.start + start_s, t.end + start_s, k) for t, _, k in exclusive.itertracks(yield_label=True)]
                  if exclusive is not None else local)
        window_turns.append(local)
        vectors.update(speaker_vectors(index, chosen, samples_s16, embed))
        log.info("[%s] diarize window %d/%d %.1f-%.1fs: %d speaker(s), %d turn(s) in %.1fs", request_id, index + 1,
                 len(windows), start_s, end_s, len({k for *_, k in local}), len(local), time.perf_counter() - t0)

    durations: dict = {}
    for index, turns in enumerate(window_turns):
        for s, e, k in turns:
            durations[(index, k)] = durations.get((index, k), 0.0) + (e - s)
    clusters = stitching.link_speakers(vectors, max_distance, durations, min_major_s)
    pairs = {i: stitching.overlap_pairs(window_turns[i], window_turns[i + 1], windows[i + 1][0], windows[i][1])
             for i in range(len(windows) - 1)}
    keys = [(i, k) for i, turns in enumerate(window_turns) for *_, k in turns]
    mapping, stats = stitching.resolve_labels(keys, clusters, pairs)
    turns = stitching.label_by_first_appearance(stitching.stitch_turns(windows, window_turns, mapping))
    speakers = sorted({t[2] for t in turns})
    info = {"windows": len(windows), "local_speakers": len(set(keys)), "max_distance": max_distance,
            "min_major_seconds": min_major_s, **stats}
    level = logging.WARNING if stats["disagreements"] else logging.INFO
    log.log(level, "[%s] speaker linking: %d window(s), %d local -> %d global speaker(s); overlap agrees %d, "
            "disagrees %d, placed by overlap %d, unlinked %d", request_id, len(windows), len(set(keys)), len(speakers),
            stats["agreements"], stats["disagreements"], stats["placed_by_overlap"], stats["unlinked"])
    return turns, speakers, info
