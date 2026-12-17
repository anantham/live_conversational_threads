"""Golden comparison of mlx-stt on long synthetic recordings: whole-file vs bounded windows.

docs/adr/2026-12-18-mlx-stt-bounded-windows.md, "Test strategy" 2 and 3. No private audio:
the speech is macOS ``say`` reading sentences from Python's own docstrings, in several
voices taking turns, so the reference words and speaker turns are known exactly.

    synth   --minutes 60 --out tmp/golden/conv60          # wav + truth.json
    measure --server-dir DIR --port 5199 --wav W --out R  # fresh server, one request, peak footprint
    score   --truth T --old OLD.json --new NEW.json       # WER, DER, drift, speakers

Run with the mlx-stt venv (it has numpy, httpx and pyannote.metrics). ``measure`` starts a
throwaway server on a spare port and stops it; never point it at the production port.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import inspect
import json
import os
import pkgutil
import random
import re
import signal
import subprocess
import sys
import tempfile
import time
import wave
from pathlib import Path

import numpy as np

SR = 16000
VOICES = ["Samantha", "Daniel", "Karen", "Rishi"]
WORD = re.compile(r"[a-z']+")


# --- synth -------------------------------------------------------------------------------

def _sentences(seed: int) -> list[str]:
    """Plain English sentences from stdlib docstrings (no code, digits or symbols)."""
    found = set()
    for mod in ("collections", "string", "textwrap", "difflib", "random", "statistics", "argparse", "logging",
                "threading", "pathlib", "json", "csv", "email", "http.client", "urllib.request", "inspect",
                "functools", "itertools", "contextlib", "unittest", "doctest", "pickle", "shutil", "tempfile",
                "subprocess", "socket", "asyncio", "dataclasses", "enum", "typing", "decimal", "fractions"):
        try:
            module = __import__(mod, fromlist=["_"])
        except Exception:
            continue
        for _name, obj in inspect.getmembers(module):
            doc = inspect.getdoc(obj) or ""
            for sentence in re.split(r"(?<=[.!?])\s+", " ".join(doc.split())):
                words = sentence.split()
                if 7 <= len(words) <= 28 and re.fullmatch(r"[A-Z][A-Za-z ,;']+[.]", sentence) and "  " not in sentence:
                    found.add(sentence)
    out = sorted(found)
    random.Random(seed).shuffle(out)
    return out


def _say(voice: str, text: str, path: str) -> np.ndarray:
    subprocess.run(["say", "-v", voice, "-o", path, "--file-format=WAVE", "--data-format=LEI16@16000", text], check=True)
    with wave.open(path) as w:
        return np.frombuffer(w.readframes(w.getnframes()), np.int16)


def _trim(x: np.ndarray) -> np.ndarray:
    loud = np.flatnonzero(np.abs(x.astype(np.int32)) > 300)
    return x[loud[0]:loud[-1] + 1] if loud.size else x[:0]


def synth(minutes: float, out: Path, seed: int = 7, voices=VOICES) -> None:
    rng = random.Random(seed)
    sentences = iter(_sentences(seed) * 20)
    plan, total, last = [], 0.0, None
    while total < minutes * 60:
        voice = rng.choice([v for v in voices if v != last])
        text = " ".join(next(sentences) for _ in range(rng.randint(1, 3)))
        gap = rng.uniform(0.2, 1.2) if rng.random() > 0.05 else rng.uniform(3.0, 6.0)
        plan.append((voice, text, gap))
        last = voice
        total += 2.6 * len(text.split()) / 7.0 + gap  # rough: ~2.7 words/s
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp, concurrent.futures.ThreadPoolExecutor(8) as pool:
        clips = list(pool.map(lambda iv: _trim(_say(iv[1][0], iv[1][1], f"{tmp}/{iv[0]}.wav")), enumerate(plan)))
    parts, turns, at = [], [], 0
    for (voice, text, gap), clip in zip(plan, clips):
        turns.append({"start": at / SR, "end": (at + clip.size) / SR, "speaker": voice, "text": text})
        parts += [clip, np.zeros(int(gap * SR), np.int16)]
        at += clip.size + int(gap * SR)
    audio = np.concatenate(parts)
    with wave.open(str(out / "audio.wav"), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(audio.tobytes())
    (out / "truth.json").write_text(json.dumps({"duration": audio.size / SR, "turns": turns}, indent=1))
    print(f"{out}: {audio.size / SR / 60:.1f} min, {len(turns)} turns, {len(set(t['speaker'] for t in turns))} voices")


# --- measure -------------------------------------------------------------------------------

def _footprint_peak(pid: int) -> tuple[int, int]:
    """(current phys_footprint, lifetime phys_footprint_peak) in bytes from macOS ``footprint``."""
    text = subprocess.run(["footprint", "-f", "bytes", str(pid)], check=True, capture_output=True, text=True).stdout
    now = int(re.search(r"Footprint: (\d+) B", text).group(1))
    peak = int(re.search(r"phys_footprint_peak: (\d+) B", text).group(1))
    return now, peak


def measure(server_dir: str, port: int, wav: str, out: str, python: str, extra_env: dict | None = None) -> None:
    import httpx

    if port in (5095, 5096, 5099, 5100):
        raise SystemExit("refusing a production port")
    env = dict(os.environ, LOCAL_STT_PORT=str(port), LOCAL_STT_HOST="127.0.0.1",
               LOCAL_STT_LOG_PATH=str(Path(out).with_suffix(".server.log")), MLX_STT_MAX_CONCURRENCY="1",
               DYLD_FALLBACK_LIBRARY_PATH="/opt/homebrew/opt/ffmpeg@8/lib", **(extra_env or {}))
    proc = subprocess.Popen([python, "server.py"], cwd=server_dir, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    samples, stop = [], False
    try:
        base = f"http://127.0.0.1:{port}"
        for _ in range(120):
            try:
                if httpx.get(base + "/health", timeout=2).status_code == 200:
                    break
            except httpx.HTTPError:
                time.sleep(1)
        idle_before, _ = _footprint_peak(proc.pid)
        import threading

        def sample():
            while not stop:
                try:
                    samples.append(_footprint_peak(proc.pid)[0])
                except Exception:
                    pass
                time.sleep(2)
        sampler = threading.Thread(target=sample, daemon=True)
        sampler.start()
        t0 = time.perf_counter()
        with open(wav, "rb") as f:
            r = httpx.post(base + "/v1/audio/transcriptions", files={"file": ("audio.wav", f, "audio/wav")},
                           data={"diarize": "true", "word_timestamps": "true"}, timeout=None)
        wall = time.perf_counter() - t0
        stop = True
        sampler.join()
        time.sleep(5)  # MLX releases cache asynchronously
        idle_after, peak = _footprint_peak(proc.pid)
        body = r.json()
        body["_golden"] = {"status": r.status_code, "wall_seconds": round(wall, 1), "idle_before": idle_before,
                           "idle_after": idle_after, "lifetime_peak": peak, "sampled_max": max(samples or [0]),
                           "server_dir": server_dir}
        Path(out).write_text(json.dumps(body))
        print(json.dumps(body["_golden"]))
    finally:
        proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(20)
        except subprocess.TimeoutExpired:
            proc.kill()


# --- score -------------------------------------------------------------------------------------

def _words(text: str) -> list[str]:
    return WORD.findall(text.lower().replace("’", "'"))


def _levenshtein(a: list[str], b: list[str]) -> int:
    prev = list(range(len(b) + 1))
    for i, ai in enumerate(a, 1):
        row = [i]
        for j, bj in enumerate(b, 1):
            row.append(min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (ai != bj)))
        prev = row
    return prev[-1]


def _align(a: list[str], b: list[str]):
    """Word edit count and the matched (i, j) pairs, anchored on difflib's equal blocks.

    Exact Levenshtein between anchors; across a whole hour the anchoring can only
    over-count edits slightly, and old and new are scored the same way."""
    import difflib

    edits, pairs = 0, []
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if tag == "equal":
            pairs += list(zip(range(i1, i2), range(j1, j2)))
        elif tag == "replace":
            edits += _levenshtein(a[i1:i2], b[j1:j2])
        else:
            edits += (i2 - i1) + (j2 - j1)
    return edits, pairs


def _hyp_words(body: dict) -> list[tuple[str, float]]:
    out = []
    for seg in body.get("segments") or []:
        for w in seg.get("words") or []:
            for token in _words(w.get("word") or ""):
                out.append((token, float(w.get("start") or 0.0)))
    return out


def _annotation(pairs):
    from pyannote.core import Annotation, Segment
    ann = Annotation()
    for k, (s, e, label) in enumerate(pairs):
        if e > s:
            ann[Segment(s, e), k] = label
    return ann


def score(truth_path: str, old_path: str, new_path: str) -> dict:
    from pyannote.metrics.diarization import DiarizationErrorRate

    truth = json.loads(Path(truth_path).read_text())
    ref_words = [w for t in truth["turns"] for w in _words(t["text"])]
    ref = _annotation([(t["start"], t["end"], t["speaker"]) for t in truth["turns"]])
    report = {"duration_min": round(truth["duration"] / 60, 1), "ref_words": len(ref_words),
              "ref_speakers": len({t["speaker"] for t in truth["turns"]})}
    bodies = {}
    for name, path in (("old", old_path), ("new", new_path)):
        body = json.loads(Path(path).read_text())
        bodies[name] = body
        hyp = [w for w, _t in _hyp_words(body)]
        edits, _ = _align(ref_words, hyp)
        segs = [(float(s["start"]), float(s["end"]), s.get("speaker") or "none") for s in body.get("segments") or []]
        der = DiarizationErrorRate(collar=0.25)(ref, _annotation(segs), uem=None)
        g = body.get("_golden", {})
        report[name] = {"wer": round(edits / len(ref_words), 4), "edits": edits, "hyp_words": len(hyp),
                        "der": round(float(der), 4), "speakers": len(body.get("speakers") or []),
                        "segments": len(segs), "wall_s": g.get("wall_seconds"),
                        "peak_gib": round(g.get("lifetime_peak", 0) / 2**30, 2),
                        "sampled_max_gib": round(g.get("sampled_max", 0) / 2**30, 2),
                        "idle_after_gib": round(g.get("idle_after", 0) / 2**30, 2),
                        "windowing": (body.get("diarization") or {}).get("windowing")}
    old_w, new_w = _hyp_words(bodies["old"]), _hyp_words(bodies["new"])
    edits, pairs = _align([w for w, _ in old_w], [w for w, _ in new_w])
    deltas = np.array([new_w[j][1] - old_w[i][1] for i, j in pairs])
    times = np.array([old_w[i][1] for i, _ in pairs])
    report["old_vs_new"] = {
        "word_edit_rate": round(edits / max(1, len(old_w)), 4), "matched_words": len(pairs),
        "drift_median_abs_s": round(float(np.median(np.abs(deltas))), 3) if len(pairs) else None,
        "drift_p99_abs_s": round(float(np.percentile(np.abs(deltas), 99)), 3) if len(pairs) else None,
        "drift_max_abs_s": round(float(np.max(np.abs(deltas))), 3) if len(pairs) else None,
        "drift_slope_s_per_hour": round(float(np.polyfit(times / 3600, deltas, 1)[0]), 4) if len(pairs) > 2 else None,
    }
    return report


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("synth"); s.add_argument("--minutes", type=float, required=True); s.add_argument("--out", required=True)
    s.add_argument("--seed", type=int, default=7)
    s.add_argument("--voices", default=",".join(VOICES), help="comma-separated macOS say voices")
    m = sub.add_parser("measure"); m.add_argument("--server-dir", required=True); m.add_argument("--port", type=int, required=True)
    m.add_argument("--wav", required=True); m.add_argument("--out", required=True)
    m.add_argument("--python", default=sys.executable); m.add_argument("--env", action="append", default=[])
    c = sub.add_parser("score"); c.add_argument("--truth", required=True); c.add_argument("--old", required=True)
    c.add_argument("--new", required=True)
    a = ap.parse_args(argv)
    if a.cmd == "synth":
        synth(a.minutes, Path(a.out), a.seed, a.voices.split(","))
    elif a.cmd == "measure":
        measure(a.server_dir, a.port, a.wav, a.out, a.python, dict(kv.split("=", 1) for kv in a.env))
    else:
        print(json.dumps(score(a.truth, a.old, a.new), indent=1))


if __name__ == "__main__":
    main()
