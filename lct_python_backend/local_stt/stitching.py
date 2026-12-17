"""Putting per-window results back together as one recording.

docs/adr/2026-12-18-mlx-stt-bounded-windows.md. Plain Python and numpy, no models.

* ``stitch_transcripts``: Whisper results per window -> one result with absolute times.
* ``link_speakers``: one voice vector per (window, local speaker) -> a global speaker
  per local one. Average-linkage agglomerative clustering on cosine distance; two
  speakers of the same window are never merged (pyannote already told them apart).
* ``overlap_pairs``: in the overlap of two windows, which local speakers talk at the
  same time. That is evidence independent of the vectors: it is counted against the
  linking and it places speakers that have no vector.
* ``stitch_turns``: each window keeps its turns up to the middle of its overlaps.
"""
from __future__ import annotations

from typing import Iterable, Sequence

import numpy as np

Turn = tuple[float, float, str]          # (start, end, label)
LocalKey = tuple[int, str]               # (window index, label pyannote gave inside it)


# --- Whisper -------------------------------------------------------------------

def _shift(value, offset: float):
    return None if value is None else float(value) + offset


def clamp_times(result: dict, duration_s: float) -> dict:
    """A window's Whisper result with segment and word times kept inside [0, duration_s].

    A small negative start or an end past the window would otherwise land on top of the
    neighbouring window once offset."""
    def clamp(v):
        return None if v is None else min(max(float(v), 0.0), duration_s)

    out = dict(result or {})
    segments = []
    for seg in out.get("segments") or []:
        seg = dict(seg)
        seg["start"], seg["end"] = clamp(seg.get("start")), clamp(seg.get("end"))
        if seg.get("words") is not None:
            seg["words"] = [{**w, "start": clamp(w.get("start")), "end": clamp(w.get("end"))} for w in seg["words"]]
        segments.append(seg)
    out["segments"] = segments
    return out


def stitch_transcripts(window_results: Sequence[tuple[float, dict]]) -> dict:
    """[(window start in seconds, mlx-whisper result)] -> {text, segments, language}.

    Segment and word times are moved by the window start; segments keep every field
    mlx-whisper gave them. The text is the windows' texts joined by one space, and the
    language is the first window's (later windows are pinned to it).
    """
    segments, texts, language = [], [], None
    for offset, result in window_results:
        result = result or {}
        language = language or result.get("language")
        text = (result.get("text") or "").strip()
        if text:
            texts.append(text)
        for seg in result.get("segments") or []:
            moved = dict(seg)
            moved["start"], moved["end"] = _shift(seg.get("start"), offset), _shift(seg.get("end"), offset)
            if seg.get("words") is not None:
                moved["words"] = [
                    {**w, "start": _shift(w.get("start"), offset), "end": _shift(w.get("end"), offset)}
                    for w in seg.get("words") or []
                ]
            segments.append(moved)
    return {"text": " ".join(texts), "segments": segments, "language": language}


# --- Speakers --------------------------------------------------------------------

def turns_of(diarization) -> list[Turn]:
    """pyannote 3.x Annotation or 4.x DiarizeOutput -> [(start, end, label)]."""
    ann = diarization if hasattr(diarization, "itertracks") else getattr(diarization, "speaker_diarization", diarization)
    return [(float(turn.start), float(turn.end), spk) for turn, _, spk in ann.itertracks(yield_label=True)]


def assign_speakers(segments: list[dict], turns: Sequence[Turn]):
    """Tag each segment with the label of maximum temporal overlap -> (segments, sorted labels)."""
    for seg in segments:
        s, e = float(seg.get("start") or 0.0), float(seg.get("end") or 0.0)
        best, best_ov = None, 0.0
        for ts, te, spk in turns:
            ov = min(e, te) - max(s, ts)
            if ov > best_ov:
                best_ov, best = ov, spk
        seg["speaker"] = best
    return segments, sorted({t[2] for t in turns})


def _unit(vector) -> np.ndarray:
    v = np.asarray(vector, dtype=np.float64).reshape(-1)
    n = np.linalg.norm(v)
    return v / n if n > 0 else v


def _agglomerate(keys: list, units: np.ndarray, max_distance: float) -> list[list[int]]:
    dist = 1.0 - units @ units.T
    clusters: list[list[int]] = [[i] for i in range(len(keys))]
    windows: list[set[int]] = [{keys[i][0]} for i in range(len(keys))]
    while True:
        best, pair = None, None
        for a in range(len(clusters)):
            for b in range(a + 1, len(clusters)):
                if windows[a] & windows[b]:
                    continue
                d = float(dist[np.ix_(clusters[a], clusters[b])].mean())
                if d <= max_distance and (best is None or d < best):
                    best, pair = d, (a, b)
        if pair is None:
            return clusters
        a, b = pair
        clusters[a] += clusters.pop(b)
        windows[a] |= windows.pop(b)


def link_speakers(vectors: dict[LocalKey, Sequence[float]], max_distance: float,
                  durations: dict[LocalKey, float] | None = None, min_major_s: float = 0.0) -> dict[LocalKey, int]:
    """Place local speakers in global clusters by voice -> {local key: cluster id}.

    Major speakers (at least ``min_major_s`` of speech in their window; a key without a
    duration counts as 0 s) are clustered first: average linkage on cosine distance
    (1 - cosine similarity), merging the closest pair of clusters while that distance is at
    most ``max_distance`` and the two share no window (pyannote already told two speakers of
    one window apart). Minor speakers, usually fragments pyannote split off a voice, then
    join the nearest cluster centroid within ``max_distance``, even one from their own
    window. A minor speaker far from every cluster is left out of the result, for
    ``resolve_labels`` to place by overlap or to cluster with the other leftovers.

    Order matters: clustered together, a fragment that sits close to a voice in another
    window takes that window's place in the cluster and keeps the voice's real turns there
    out of it (seen on the golden set: one voice became two speakers). Cluster ids are
    arbitrary; ``label_by_first_appearance`` names them.
    """
    if not vectors:
        return {}
    durations = durations or {}
    major = sorted(k for k in vectors if durations.get(k, 0.0) >= min_major_s) or sorted(vectors)
    units = {k: _unit(vectors[k]) for k in vectors}
    clusters = _agglomerate(major, np.stack([units[k] for k in major]), max_distance)
    out = {major[i]: cid for cid, members in enumerate(clusters) for i in members}
    centroids = {cid: _unit(np.mean([units[major[i]] for i in members], axis=0)) for cid, members in enumerate(clusters)}
    for key in sorted(set(vectors) - set(out)):
        cid, d = min(((c, 1.0 - float(units[key] @ v)) for c, v in centroids.items()), key=lambda cd: cd[1])
        if d <= max_distance:
            out[key] = cid
    return out


def overlap_pairs(
    left: Sequence[Turn], right: Sequence[Turn], lo: float, hi: float, min_shared_s: float = 1.0,
) -> list[tuple[str, str, float]]:
    """In [lo, hi], each left label's dominant right label: [(left, right, shared seconds)].

    Only labels that talk for at least ``min_shared_s`` together with their partner count,
    and only when that partner holds most of the left label's speech in the overlap.
    """
    def clip(turns):
        return [(max(s, lo), min(e, hi), k) for s, e, k in turns if min(e, hi) > max(s, lo)]

    shared: dict[tuple[str, str], float] = {}
    spoken: dict[str, float] = {}
    lc, rc = clip(left), clip(right)
    for s, e, k in lc:
        spoken[k] = spoken.get(k, 0.0) + (e - s)
        for rs, re_, rk in rc:
            ov = min(e, re_) - max(s, rs)
            if ov > 0:
                shared[(k, rk)] = shared.get((k, rk), 0.0) + ov
    pairs = []
    for k in sorted(spoken):
        candidates = [(sec, rk) for (lk, rk), sec in shared.items() if lk == k]
        if not candidates:
            continue
        sec, rk = max(candidates)
        if sec >= min_shared_s and sec > 0.5 * spoken[k]:
            pairs.append((k, rk, sec))
    return pairs


def resolve_labels(
    local_keys: Iterable[LocalKey],
    clusters: dict[LocalKey, int],
    pairs_by_seam: dict[int, list[tuple[str, str, float]]],
    vectors: dict[LocalKey, Sequence[float]] | None = None,
    max_distance: float = 0.0,
) -> tuple[dict[LocalKey, int], dict]:
    """Global cluster for every local speaker, plus how the overlaps agree with the voices.

    ``clusters`` is ``link_speakers``'s placement by voice; ``pairs_by_seam[i]`` are the
    overlap pairs between window i and i+1. Pairs whose sides were both placed by voice are
    counted as agreements or disagreements and change nothing. The other pairs place
    speakers, strongest shared time first: an unplaced side takes its partner's cluster, two
    unplaced sides share a new one, and such a new cluster is absorbed when a later pair ties
    it to a voice cluster (two voice clusters are never merged). The speakers still
    unplaced are then clustered by voice among themselves (the same rule: never two of one
    window), so a quiet guest who speaks briefly in several windows stays one speaker; the
    rest get a cluster each. Returns (mapping, {"seam_pairs", "agreements",
    "disagreements", "placed_by_overlap", "unlinked"}).
    """
    keys = sorted(set(local_keys) | set(clusters))
    mapping = dict(clusters)
    next_id = max(mapping.values(), default=-1) + 1
    stats = {"seam_pairs": 0, "agreements": 0, "disagreements": 0, "placed_by_overlap": 0, "unlinked": 0}
    edges = []
    for seam in sorted(pairs_by_seam):
        for left, right, sec in pairs_by_seam[seam]:
            lk, rk = (seam, left), (seam + 1, right)
            stats["seam_pairs"] += 1
            if lk in clusters and rk in clusters:
                stats["agreements" if clusters[lk] == clusters[rk] else "disagreements"] += 1
            else:
                edges.append((-sec, lk, rk))
    # Strongest shared time first. A speaker joins its partner's group; a group with no voice
    # cluster (started by two unplaced speakers) is absorbed into the other group. Two voice
    # clusters are never merged here: that disagreement was already counted.
    edges.sort()
    voice = set(mapping.values())
    for _neg, lk, rk in edges:
        a, b = mapping.get(lk), mapping.get(rk)
        if a is None and b is None:
            mapping[lk] = mapping[rk] = next_id
            next_id += 1
            stats["placed_by_overlap"] += 2
        elif a is None or b is None:
            mapping[lk if a is None else rk] = b if a is None else a
            stats["placed_by_overlap"] += 1
        elif a != b and not (a in voice and b in voice):
            keep, gone = (a, b) if a in voice else (b, a)
            for key, cid in mapping.items():
                if cid == gone:
                    mapping[key] = keep
    left = [k for k in keys if k not in mapping and vectors is not None and k in vectors]
    if left:
        for members in _agglomerate(left, np.stack([_unit(vectors[k]) for k in left]), max_distance):
            for i in members:
                mapping[left[i]] = next_id
            next_id += 1
    for key in keys:
        if key not in mapping:
            mapping[key] = next_id
            next_id += 1
            stats["unlinked"] += 1
    return mapping, stats


def stitch_turns(
    windows: Sequence[tuple[float, float]], window_turns: Sequence[Sequence[Turn]], mapping: dict[LocalKey, int],
) -> list[tuple[float, float, int]]:
    """Absolute turns of all windows with global cluster ids.

    Window i keeps its turns between the middle of its overlap with window i-1 and the
    middle of its overlap with window i+1, so every instant is described by one window.
    """
    out = []
    for i, ((ws, we), turns) in enumerate(zip(windows, window_turns)):
        lo = ws if i == 0 else (ws + windows[i - 1][1]) / 2.0
        hi = we if i == len(windows) - 1 else (windows[i + 1][0] + we) / 2.0
        for s, e, k in turns:
            s, e = max(s, lo), min(e, hi)
            if e > s:
                out.append((s, e, mapping[(i, k)]))
    out.sort()
    return out


def label_by_first_appearance(turns: Sequence[tuple[float, float, int]]) -> list[Turn]:
    """Name cluster ids SPEAKER_00, SPEAKER_01, ... in order of first speech."""
    names: dict[int, str] = {}
    for _s, _e, cid in sorted(turns):
        names.setdefault(cid, f"SPEAKER_{len(names):02d}")
    return [(s, e, names[cid]) for s, e, cid in turns]
