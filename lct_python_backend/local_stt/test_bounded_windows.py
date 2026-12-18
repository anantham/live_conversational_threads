"""Long recordings are processed in bounded windows and put back together correctly.

docs/adr/2026-12-18-mlx-stt-bounded-windows.md.

Test intent:
  1. Window plans cover the whole recording with no gap; Whisper cuts land in silence
     (a VAD gap, else the quietest moment) and never leave a sliver; a recording up to
     window + tail is one window, i.e. today's whole-file path.
  2. Stitched transcripts carry absolute times (segments and words), keep every segment,
     and pin the first window's language for the rest.
  3. Speakers are linked across windows by their voice vectors: one voice in two windows
     is one speaker, two voices stay two, two speakers of one window are never merged,
     and a speaker with no vector is placed by the overlap. Disagreements are counted.
  4. Through the HTTP endpoint, a recording longer than a window comes back with absolute
     timestamps and one label per voice across every window, from model stand-ins that
     only ever see one window, and leaves no file behind.
Run: <mlx-stt venv>/bin/python -m pytest test_bounded_windows.py -q
"""
import os
import sys
import types
import wave
from io import BytesIO

import numpy as np
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(__file__))
import long_audio  # noqa: E402
import server  # noqa: E402
import stitching  # noqa: E402
import windowing  # noqa: E402

SR = 16000


# --- 1. planning --------------------------------------------------------------------

def _covers(windows, total):
    assert windows[0][0] == 0.0 and windows[-1][1] == pytest.approx(total)
    for (_a, b), (c, _d) in zip(windows, windows[1:]):
        assert b == pytest.approx(c), "windows must touch: no gap, no overlap"


def test_short_recording_is_one_window():
    assert windowing.plan_cut_windows(1499.0, 1200, 60, 300) == [(0.0, 1499.0)]
    assert windowing.plan_overlapped_windows(1499.0, 1200, 30, 300) == [(0.0, 1499.0)]


def test_cuts_land_in_the_silence_nearest_the_target():
    gaps = [(1100.0, 1101.0), (1230.0, 1232.0), (1250.0, 1260.0), (2390.0, 2391.0)]
    windows = windowing.plan_cut_windows(3600.0, 1200, 60, 300, gaps)
    _covers(windows, 3600.0)
    assert [round(b, 1) for _a, b in windows[:-1]] == [1231.0, 2390.5]  # 1231 is nearer 1200 than 1255


def test_without_silence_the_cut_goes_to_the_quietest_moment():
    rng = np.random.default_rng(0)
    samples = (rng.standard_normal(200 * SR) * 0.3).astype(np.float32)
    samples[int(117.3 * SR):int(117.5 * SR)] = 0.0
    windows = windowing.plan_cut_windows(
        200.0, 100, 30, 20, (), fallback=lambda lo, hi: windowing.quietest_point(samples, SR, lo, hi))
    _covers(windows, 200.0)
    assert 117.3 <= windows[0][1] <= 117.5


def test_no_window_is_a_sliver_and_every_one_is_bounded():
    for total in (1501.0, 2700.0, 3601.0, 50400.0):
        windows = windowing.plan_cut_windows(total, 1200, 60, 300)
        _covers(windows, total)
        assert all(b - a <= 1200 + 300 + 1e-6 for a, b in windows)
        assert all(b - a >= 1200 - 60 - 1e-6 for a, b in windows[:-1])
        assert windows[-1][1] - windows[-1][0] >= 300 - 60 - 1e-6  # the last is never shorter than tail - tolerance
        over = windowing.plan_overlapped_windows(total, 1200, 30, 300)
        assert over[0][0] == 0 and over[-1][1] == total
        for (a, b), (c, _d) in zip(over, over[1:]):
            assert c - a == 1200 and b - c == 30
        assert over[-1][1] - over[-1][0] <= 1500


def test_silence_gaps_and_region_merging():
    assert windowing.silence_gaps([(1.0, 2.0), (2.1, 5.0), (6.0, 7.0)], 10.0) == [(0.0, 1.0), (5.0, 6.0), (7.0, 10.0)]
    assert windowing.merge_regions([(5, 6), (0, 1), (0.5, 2), (2, 3)]) == [(0.0, 3.0), (5.0, 6.0)]
    slices = windowing.plan_slices(1250.0, 600, 1)
    assert slices == [(0, 601), (600, 1201), (1200, 1250.0)]


def test_levels_are_read_in_chunks_and_match_one_pass():
    rng = np.random.default_rng(1)
    x = (rng.standard_normal(5 * SR) * 0.1).astype(np.float32)
    whole = 20 * np.log10(np.sqrt(np.mean(x[SR:3 * SR].astype(np.float64) ** 2)))
    assert windowing.rms_dbfs(x, SR, [(1.0, 3.0)], chunk=777) == pytest.approx(whole, abs=1e-9)
    assert windowing.rms_dbfs(np.zeros(SR, np.float32), SR, [(0, 1)]) == float("-inf")


# --- 2. transcripts ---------------------------------------------------------------------

def test_stitched_transcript_has_absolute_times_and_every_segment():
    first = {"text": " Hello there.", "language": "en", "segments": [
        {"start": 0.5, "end": 1.5, "text": " Hello there.", "words": [{"word": "Hello", "start": 0.5, "end": 0.9}]}]}
    second = {"text": " Second window.", "language": "en", "segments": [
        {"start": 0.0, "end": 2.0, "text": " Second", "words": [{"word": "Second", "start": 0.1, "end": 0.6}]},
        {"start": 2.0, "end": 3.0, "text": " window."}]}
    out = stitching.stitch_transcripts([(0.0, first), (1231.0, second)])
    assert out["text"] == "Hello there. Second window."
    assert [(s["start"], s["end"]) for s in out["segments"]] == [(0.5, 1.5), (1231.0, 1233.0), (1233.0, 1234.0)]
    assert out["segments"][1]["words"] == [{"word": "Second", "start": 1231.1, "end": 1231.6}]
    assert "words" not in out["segments"][2] and out["language"] == "en"


def test_later_windows_use_the_first_windows_language():
    asked = []

    def transcribe(audio, **options):
        asked.append(options.get("language"))
        return {"text": "x", "language": "ml" if len(asked) == 1 else "en", "segments": []}

    samples = np.zeros(30 * SR, np.int16)
    long_audio.transcribe_windows(transcribe, lambda s: s, samples, [(0, 10), (10, 20), (20, 30)], {})
    assert asked == [None, "ml", "ml"]
    asked.clear()
    long_audio.transcribe_windows(transcribe, lambda s: s, samples, [(0, 10), (10, 30)], {"language": "en"})
    assert asked == ["en", "en"]


# --- 3. speakers ----------------------------------------------------------------------

def _voice(seed, noise=0.05, dim=192):
    rng = np.random.default_rng(seed)
    base = np.random.default_rng(1000 + seed // 100).standard_normal(dim)
    return base + noise * np.linalg.norm(base) / np.sqrt(dim) * rng.standard_normal(dim)


def test_one_voice_in_many_windows_is_one_speaker_and_two_stay_two():
    vectors = {(0, "A"): _voice(100), (0, "B"): _voice(200), (1, "X"): _voice(201), (1, "Y"): _voice(101),
               (2, "P"): _voice(102)}
    got = stitching.link_speakers(vectors, max_distance=0.6)
    assert got[(0, "A")] == got[(1, "Y")] == got[(2, "P")]
    assert got[(0, "B")] == got[(1, "X")]
    assert got[(0, "A")] != got[(0, "B")]


def test_two_speakers_of_one_window_are_never_merged():
    same = _voice(300)
    got = stitching.link_speakers({(0, "A"): same, (0, "B"): same * 1.01, (1, "C"): same}, max_distance=0.6)
    assert got[(0, "A")] != got[(0, "B")]
    assert got[(1, "C")] in (got[(0, "A")], got[(0, "B")])


def test_a_fragment_does_not_keep_a_voice_out_of_its_own_cluster():
    # Seen on the 60-minute golden file: window 1 had the voice's real turns (Y, 250 s) and a
    # 15 s fragment (f) whose vector sat even closer to window 0's voice (X). Clustered as
    # equals, X took f, and Y, from f's window, could no longer join: one voice, two speakers.
    rng = np.random.default_rng(5)
    voice = rng.standard_normal(192)
    x = voice + 0.10 * rng.standard_normal(192)
    f = x + 0.05 * rng.standard_normal(192)
    y = voice + 0.25 * rng.standard_normal(192)
    other = rng.standard_normal(192)
    vectors = {(0, "X"): x, (1, "f"): f, (1, "Y"): y, (1, "O"): other}
    durations = {(0, "X"): 587.0, (1, "f"): 15.0, (1, "Y"): 253.0, (1, "O"): 300.0}
    plain = stitching.link_speakers(vectors, 0.6)
    assert plain[(0, "X")] == plain[(1, "f")] != plain[(1, "Y")], "control: equal clustering splits the voice"
    got = stitching.link_speakers(vectors, 0.6, durations, min_major_s=30.0)
    assert got[(0, "X")] == got[(1, "Y")] == got[(1, "f")] != got[(1, "O")]


def test_a_fragment_far_from_every_voice_stays_its_own_speaker():
    rng = np.random.default_rng(6)
    a, b = rng.standard_normal(192), rng.standard_normal(192)
    vectors = {(0, "A"): a, (1, "A2"): a, (1, "tiny"): b}
    placed = stitching.link_speakers(vectors, 0.6, {(0, "A"): 100.0, (1, "A2"): 90.0, (1, "tiny"): 3.0}, min_major_s=30.0)
    assert (1, "tiny") not in placed
    got, _ = stitching.resolve_labels(vectors, placed, {}, vectors, 0.6)
    assert got[(0, "A")] == got[(1, "A2")] != got[(1, "tiny")]


def test_a_quiet_guest_in_every_window_stays_one_speaker():
    # Under 30 s per window and far from the host: still one speaker across three windows.
    rng = np.random.default_rng(8)
    host, guest = rng.standard_normal(192), rng.standard_normal(192)
    vectors = {(w, k): (host if k == "H" else guest) + 0.05 * rng.standard_normal(192) for w in range(3) for k in "HG"}
    durations = {k: (500.0 if k[1] == "H" else 12.0) for k in vectors}
    placed = stitching.link_speakers(vectors, 0.6, durations, min_major_s=30.0)
    got, _ = stitching.resolve_labels(vectors, placed, {}, vectors, 0.6)
    assert len({got[(w, "G")] for w in range(3)}) == 1 and got[(0, "G")] != got[(0, "H")]


def test_overlap_placement_does_not_depend_on_pair_order():
    # A and R have no vector; B is placed. Overlap: A-R (listed first) and B-R. Before the fix
    # A-R was skipped (both unplaced), then B placed R, and A ended up a speaker of its own.
    pairs = {0: [("A", "R", 5.0), ("B", "R", 3.0)]}
    got, stats = stitching.resolve_labels([(0, "A"), (0, "B"), (1, "R")], {(0, "B"): 1}, pairs)
    assert got[(0, "A")] == got[(1, "R")] == 1 and stats["unlinked"] == 0
    # a long overlap between two unplaced speakers outranks their weak ties to two other voices
    pairs = {0: [("A", "R", 10.0), ("A", "B", 1.0)], 1: [("R", "Q", 1.0)]}
    got, _ = stitching.resolve_labels([(0, "A"), (1, "R"), (1, "B"), (2, "Q")], {(1, "B"): 1, (2, "Q"): 2}, pairs)
    assert got[(0, "A")] == got[(1, "R")]
    # two unplaced partners with nothing placed share one new speaker
    got, _ = stitching.resolve_labels([(0, "A"), (1, "R"), (1, "Q")], {}, {0: [("A", "R", 5.0)]})
    assert got[(0, "A")] == got[(1, "R")] != got[(1, "Q")]


def test_a_speaker_absent_from_the_overlap_is_still_linked_by_voice():
    # Window 0 has A only early on; window 2 has A again. Nothing in any overlap ties them.
    vectors = {(0, "A"): _voice(400), (1, "B"): _voice(500), (2, "C"): _voice(401)}
    got = stitching.link_speakers(vectors, max_distance=0.6)
    assert got[(0, "A")] == got[(2, "C")] != got[(1, "B")]


def test_overlap_places_a_speaker_without_a_vector_and_counts_disagreement():
    left = [(1190.0, 1205.0, "A"), (1205.5, 1220.0, "B")]
    right = [(1200.0, 1205.0, "R1"), (1205.5, 1215.0, "R2")]
    pairs = stitching.overlap_pairs(left, right, 1200.0, 1230.0)
    assert [(a, b) for a, b, _ in pairs] == [("A", "R1"), ("B", "R2")]
    mapping, stats = stitching.resolve_labels(
        [(0, "A"), (0, "B"), (1, "R1"), (1, "R2"), (1, "Q")],
        {(0, "A"): 0, (0, "B"): 1, (1, "R1"): 1}, {0: pairs})
    assert mapping[(1, "R2")] == 1 and stats["placed_by_overlap"] == 1
    assert stats["disagreements"] == 1 and stats["agreements"] == 0
    assert mapping[(1, "Q")] not in (0, 1) and stats["unlinked"] == 1


def test_turns_are_cut_at_the_middle_of_each_overlap_and_named_by_first_speech():
    windows = [(0.0, 130.0), (100.0, 200.0)]
    turns = [[(0.0, 50.0, "a"), (60.0, 130.0, "b")], [(100.0, 140.0, "x"), (150.0, 200.0, "y")]]
    mapping = {(0, "a"): 7, (0, "b"): 3, (1, "x"): 3, (1, "y"): 7}
    stitched = stitching.stitch_turns(windows, turns, mapping)
    assert stitched == [(0.0, 50.0, 7), (60.0, 115.0, 3), (115.0, 140.0, 3), (150.0, 200.0, 7)]
    named = stitching.label_by_first_appearance(stitched)
    assert [k for *_, k in named] == ["SPEAKER_00", "SPEAKER_01", "SPEAKER_01", "SPEAKER_00"]


def test_segments_take_the_speaker_they_overlap_most():
    segs, labels = stitching.assign_speakers([{"start": 9.0, "end": 12.0}, {"start": 20, "end": 21}],
                                             [(0.0, 10.0, "S0"), (10.0, 15.0, "S1")])
    assert [s["speaker"] for s in segs] == ["S1", None] and labels == ["S0", "S1"]


def _ramp_embed(clip):
    return np.array([1.0, float(np.mean(clip)), float(clip.size)])


def test_a_speaker_of_short_turns_still_gets_a_voice():
    samples = (np.ones(60 * SR) * 1000).astype(np.int16)
    turns = [(float(t), t + 0.8, "fast") for t in range(0, 20, 2)]
    got = long_audio.speaker_vectors(0, turns, samples, lambda c: [1.0, float(c.size)])
    assert (0, "fast") in got
    assert long_audio.speaker_vectors(0, [(0.0, 0.5, "tiny")], samples, lambda c: [1.0]) == {}


def test_a_turn_starting_just_before_zero_reads_the_start_of_the_recording():
    samples = np.concatenate([np.full(12 * SR, 1000, np.int16), np.full(48 * SR, -1000, np.int16)])
    seen = []
    long_audio.speaker_vectors(0, [(-0.001, 12.0, "A")], samples, lambda c: seen.append(c) or [1.0, 0.0])
    assert len(seen) == 1 and seen[0].size == 12 * SR and np.all(seen[0] > 0)


def test_exclusive_speech_missing_falls_back_to_the_regular_turns():
    samples_s16 = np.full(400 * SR, 1000, np.int16)
    samples_f32 = samples_s16.astype(np.float32) / 32768.0

    def run(window):
        regular = _Annotation([(0.0, 60.0, "A"), (60.0, 100.0, "B")])
        return types.SimpleNamespace(speaker_diarization=regular, exclusive_speaker_diarization=_Annotation([]))

    embedded = []
    turns, speakers, info = long_audio.diarize_windows(
        run, samples_f32, samples_s16, lambda c: embedded.append(c.size) or [1.0, 0.0], [(0.0, 215.0), (200.0, 400.0)], 0.6)
    assert embedded, "no voice vector was made"
    assert info["unlinked"] == 0


def test_one_window_returns_whispers_own_answer():
    raw = {"text": " Hello there.", "language": "en", "segments": [{"start": -0.02, "end": 1.0, "text": " Hello"}],
           "extra": 1}
    got = long_audio.transcribe_windows(lambda a, **k: raw, lambda s: s, np.zeros(10 * SR, np.int16), [(0.0, 10.0)], {})
    assert got is raw


def test_a_window_word_before_its_start_stays_inside_its_window():
    second = {"text": "x", "segments": [{"start": -0.2, "end": 1.0, "text": "x",
                                         "words": [{"word": "x", "start": -0.2, "end": 0.4}]},
                                        {"start": 9.0, "end": 10.7, "text": "y"}]}
    clamped = stitching.clamp_times(second, 10.0)
    out = stitching.stitch_transcripts([(0.0, {"text": "a", "segments": []}), (100.0, clamped)])
    assert out["segments"][0]["start"] == 100.0 and out["segments"][0]["words"][0]["start"] == 100.0
    assert out["segments"][1]["end"] == 110.0


def test_cuts_always_advance_even_when_tolerance_reaches_back_to_the_start():
    windows = windowing.plan_cut_windows(1000.0, 60, 60, 20, gaps=[(0.0, 0.4)])
    assert [round(b - a, 1) for a, b in windows[:-1]] == [60.0] * len(windows[:-1])  # the target, not a sliver
    # a silence that advances far enough is kept, one that barely advances is not
    assert windowing.plan_cut_windows(200.0, 60, 60, 20, gaps=[(39.5, 40.5)])[0] == (0.0, 40.0)
    assert windowing.plan_cut_windows(200.0, 60, 60, 20, gaps=[(19.5, 20.5)])[0] == (0.0, 60.0)


def test_a_recording_that_is_one_window_is_one_vad_slice(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setitem(sys.modules, "silero_vad", types.SimpleNamespace(
        get_speech_timestamps=lambda wav, *a, **k: calls.append(wav.numel()) or [{"start": 0, "end": 8000}]))
    monkeypatch.setattr(server, "_get_vad", lambda: object())
    monkeypatch.setattr(server, "WINDOW_SECONDS", 60.0)
    monkeypatch.setattr(server, "WINDOW_TAIL_SECONDS", 20.0)
    monkeypatch.setattr(server, "VAD_SLICE_SECONDS", 30.0)
    for seconds, slices in ((75, 1), (100, 4)):
        path = tmp_path / f"{seconds}.wav"
        with wave.open(str(path), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(SR)
            w.writeframes(np.full(seconds * SR, 500, np.int16).tobytes())
        audio = server._UploadAudio(str(path))
        calls.clear()
        server._vad_analyze(audio)
        audio.remove_decodes()
        assert len(calls) == slices


def test_a_decode_can_run_again_and_tightens_an_old_file(tmp_path):
    path = tmp_path / "a.wav"
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(np.zeros(SR, np.int16).tobytes())
    (tmp_path / "a.wav.s16le").write_bytes(b"old")
    os.chmod(tmp_path / "a.wav.s16le", 0o644)
    assert server._decode_samples(str(path), "s16le").size == SR
    assert server._decode_samples(str(path), "s16le").size == SR
    assert os.stat(tmp_path / "a.wav.s16le").st_mode & 0o777 == 0o600
    os.unlink(tmp_path / "a.wav.f32le") if (tmp_path / "a.wav.f32le").exists() else None
    os.symlink(tmp_path / "elsewhere", tmp_path / "a.wav.f32le")
    with pytest.raises(server.DecoderUnavailable):
        server._decode_samples(str(path), "f32le")
    assert not (tmp_path / "elsewhere").exists()
    # a hard link to someone's file and a FIFO are refused without touching them
    assert not os.path.lexists(tmp_path / "a.wav.f32le"), "the refused link is cleared, its target untouched"
    (tmp_path / "theirs").write_bytes(b"keep me")
    os.link(tmp_path / "theirs", tmp_path / "a.wav.f32le")
    with pytest.raises(server.DecoderUnavailable):
        server._decode_samples(str(path), "f32le")
    assert (tmp_path / "theirs").read_bytes() == b"keep me"
    os.unlink(tmp_path / "a.wav.s16le") if os.path.lexists(tmp_path / "a.wav.s16le") else None
    os.mkfifo(tmp_path / "a.wav.s16le")
    with pytest.raises(server.DecoderUnavailable):  # returns at once instead of blocking in open
        server._decode_samples(str(path), "s16le")


def test_the_decodes_are_owner_only(tmp_path):
    path = tmp_path / "a.wav"
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(np.zeros(SR, np.int16).tobytes())
    for fmt in ("s16le", "f32le"):
        server._decode_samples(str(path), fmt)
        assert os.stat(f"{path}.{fmt}").st_mode & 0o777 == 0o600


def _stand_in_ffmpeg(tmp_path, monkeypatch, script):
    folder = tmp_path / "bin"
    folder.mkdir(exist_ok=True)
    (folder / "ffmpeg").write_text("#!/bin/sh\n" + script)
    (folder / "ffmpeg").chmod(0o755)
    monkeypatch.setenv("PATH", f"{folder}:/usr/bin:/bin")


def test_a_full_disk_is_this_servers_trouble_and_a_bad_file_is_still_the_files(tmp_path, monkeypatch):
    (tmp_path / "a.wav").write_bytes(b"RIFF....")
    # 228 = -ENOSPC & 0xff: what ffmpeg 9.0.1 exits with when its output volume fills (measured)
    _stand_in_ffmpeg(tmp_path, monkeypatch, "exit 228\n")
    with pytest.raises(server.DecoderUnavailable):
        server._decode_samples(str(tmp_path / "a.wav"), "s16le")
    # a damaged upload that already wrote some samples, on a nearly full disk, is still damaged
    _stand_in_ffmpeg(tmp_path, monkeypatch, 'for a; do out=$a; done; head -c 64000 /dev/zero > "${out#file:}"; exit 1\n')
    monkeypatch.setattr(server.shutil, "disk_usage", lambda _p: types.SimpleNamespace(free=1024))
    with pytest.raises(server.UndecodableUpload):
        server._decode_samples(str(tmp_path / "a.wav"), "s16le")
    assert sorted(os.listdir(tmp_path)) == ["a.wav", "bin"]


# --- 4. through the endpoint ---------------------------------------------------------------

TONES = {"low": 300.0, "high": 900.0}
TURN_S, GAP_S, TOTAL_TURNS = 9.0, 1.0, 36          # 360 s of alternating voices


def _conversation():
    """Alternating 'voices' (tones) in 9 s turns with 1 s silences; returns (wav bytes, [(start, end, voice)])."""
    t = np.arange(int(TURN_S * SR)) / SR
    parts, truth, at = [], [], 0.0
    for i in range(TOTAL_TURNS):
        voice = "low" if (i // 2) % 2 == 0 else "high"      # low, low, high, high, ...
        parts.append((0.3 * np.sin(2 * np.pi * TONES[voice] * t) * 32767).astype(np.int16))
        parts.append(np.zeros(int(GAP_S * SR), np.int16))
        truth.append((at, at + TURN_S, voice))
        at += TURN_S + GAP_S
    out = BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(np.concatenate(parts).tobytes())
    return out.getvalue(), truth


def _which_tone(samples):
    spectrum = np.abs(np.fft.rfft(np.asarray(samples, np.float64)))
    freqs = np.fft.rfftfreq(len(samples), 1 / SR)
    return {name: float(spectrum[np.argmin(np.abs(freqs - f))]) for name, f in TONES.items()}


class _Annotation:
    def __init__(self, turns):
        self.turns = turns

    def itertracks(self, yield_label):
        return [(types.SimpleNamespace(start=s, end=e), None, k) for s, e, k in self.turns]


def test_a_long_recording_comes_back_whole_with_one_label_per_voice(monkeypatch, tmp_path):
    payload, truth = _conversation()
    seen = {"whisper": [], "diarize": [], "vad": []}

    def transcribe(audio, **_options):
        samples = np.asarray(audio)
        seen["whisper"].append(samples.size)
        # one segment per stretch of sound, in window time (0.1 s resolution)
        frame = SR // 10
        voiced = np.sqrt(np.mean(samples[: samples.size // frame * frame].reshape(-1, frame) ** 2, axis=1)) > 0.05
        segs, start = [], None
        for i, v in enumerate(list(voiced) + [False]):
            if v and start is None:
                start = i
            if not v and start is not None:
                segs.append({"start": start / 10, "end": i / 10, "text": f"w{len(segs)}",
                             "words": [{"word": "w", "start": start / 10, "end": start / 10 + 0.5}]})
                start = None
        return {"text": " ".join(s["text"] for s in segs), "language": "en", "segments": segs}

    def diarizer(audio):
        wav = audio["waveform"].numpy()[0]
        seen["diarize"].append(wav.size)
        names = {"low": f"L{len(seen['diarize'])}", "high": f"H{len(seen['diarize'])}"}  # local names differ per window
        turns = []
        for sec in range(int(wav.size / SR)):
            chunk = wav[sec * SR:(sec + 1) * SR]
            if np.sqrt(np.mean(chunk ** 2)) > 0.05:
                levels = _which_tone(chunk)
                turns.append((float(sec), float(sec + 1), names[max(levels, key=levels.get)]))
        return types.SimpleNamespace(speaker_diarization=_Annotation(turns), exclusive_speaker_diarization=_Annotation(turns))

    class Ecapa:
        def encode_batch(self, clip):
            import torch
            levels = _which_tone(clip.numpy()[0])
            return torch.tensor([[[levels["low"], levels["high"]] + [0.0] * 190]])

    def speech(wav, *_a, **_k):
        x = wav.numpy()
        seen["vad"].append(x.size)
        frames = x[: x.size // SR * SR].reshape(-1, SR)
        voiced = np.sqrt(np.mean(frames ** 2, axis=1)) > 0.05
        out, start = [], None
        for i, v in enumerate(list(voiced) + [False]):
            if v and start is None:
                start = i
            if not v and start is not None:
                out.append({"start": start * SR, "end": i * SR})
                start = None
        return out

    uploads = tmp_path / "uploads"
    uploads.mkdir()
    import tempfile
    monkeypatch.setattr(tempfile, "tempdir", str(uploads))
    monkeypatch.setitem(sys.modules, "mlx_whisper", types.SimpleNamespace(transcribe=transcribe))
    monkeypatch.setitem(sys.modules, "silero_vad", types.SimpleNamespace(get_speech_timestamps=speech))
    monkeypatch.setattr(server, "VAD_GATE", True)
    monkeypatch.setattr(server, "_get_vad", lambda: object())
    monkeypatch.setattr(server, "_get_diarizer", lambda: diarizer)
    monkeypatch.setattr(server, "_get_ecapa", lambda: Ecapa())
    monkeypatch.setattr(server, "WINDOW_SECONDS", 100.0)
    monkeypatch.setattr(server, "WINDOW_TAIL_SECONDS", 20.0)
    monkeypatch.setattr(server, "WHISPER_CUT_TOLERANCE_SECONDS", 10.0)
    monkeypatch.setattr(server, "DIARIZE_OVERLAP_SECONDS", 15.0)
    monkeypatch.setattr(server, "VAD_SLICE_SECONDS", 50.0)

    response = TestClient(server.app).post("/v1/audio/transcriptions", files={"file": ("long.wav", payload)},
                                           data={"diarize": "true", "word_timestamps": "true"})
    assert response.status_code == 200, response.text
    body = response.json()

    # every model saw bounded windows only
    total = len(truth) * (TURN_S + GAP_S) * SR
    assert len(seen["whisper"]) == 4 and max(seen["whisper"]) <= (100 + 20 + 10) * SR and sum(seen["whisper"]) == total
    assert len(seen["diarize"]) == 4 and max(seen["diarize"]) <= (100 + 20 + 15) * SR
    assert max(seen["vad"]) <= 51 * SR
    # the VAD evidence is still whole-recording: one region per turn, merged across slices
    assert len(body["_vad_analysis"]["regions"]) == len(truth)
    # absolute times: every turn of the recording, each exactly once, in order, words moved too
    segs = body["segments"]
    assert [s["id"] for s in segs] == list(range(len(truth)))
    assert np.allclose([(s["start"], s["end"]) for s in segs], [(a, b) for a, b, _v in truth], atol=0.051)
    assert np.allclose([s["words"][0]["start"] for s in segs], [s["start"] for s in segs])
    # one label per voice in every window
    labels = {}
    for seg, (_a, _b, voice) in zip(segs, truth):
        labels.setdefault(voice, set()).add(seg["speaker"])
    assert labels == {"low": {"SPEAKER_00"}, "high": {"SPEAKER_01"}}
    assert body["speakers"] == ["SPEAKER_00", "SPEAKER_01"]
    linking = body["diarization"]["windowing"]
    assert linking["windows"] == 4 and linking["local_speakers"] == 8 and linking["disagreements"] == 0
    assert os.listdir(uploads) == [], "the upload or a decode was left behind"
