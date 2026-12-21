# mlx-stt processes long recordings in bounded windows

- **Date:** 2026-12-18 (evidence from 2026-12-17)
- **Status:** Accepted on 2026-12-18 with the owner's parameters (see the amendment at the end). Originally: Proposed. Nothing is implemented. On 2026-12-17 the owner asked for this: "write an ADR so we
  can process long files in pieces so memory isn't hogged by large processes". The record is accepted when the
  owner approves it and its PR merges. The code change follows as its own PR with the tests below.
- **Group:** integration / local speech
- **Related:** TemporalCoordination `docs/adr/105-m5-memory-residency-policy.md` (companion ADR A: the M5
  budget, mlx-stt self-recycle, counters, SraVaani residency), `2026-11-30-file-imports-without-soniox.md`
  (imports up to 4 h go to the M5), ADR-056 (M5 edge STT), ADR-066 (explicit local STT authority set).

Evidence classes: **[instrument]** is a direct measurement or a code read at a stated revision; **[correlation]**
is timing or adjacency; **[inference]** is reasoning from code without a measurement.

## Issue

mlx-stt (`lct_python_backend/local_stt/server.py`, deployed to `~/Library/Application Support/mlx-stt/` on
the M5 as `com.aditya.mlx-stt`, `:5095`) handles every request as one whole file in memory. Its memory therefore
grows with recording length, and the Asus sends very long recordings.

- **Workload** [instrument, `mlx-stt.log`, 14 Dec 22:20 – 17 Dec 14:00]: 811 successful transcriptions,
  131 h of audio, 331 of them diarized. The Asus reprocessing worker streams back-to-back multi-hour recordings
  overnight: 37,015 s (10.3 h), 35,718 s, 26,073 s, 22,866 s, 22,701 s, 19,854 s, 14,561 s and more, all
  diarized. The server deliberately sets no length limit (`server.py` L269–273: "recordings of nearly 14 hours
  come through here").
- **Peak** [instrument, `footprint`]: the running process (PID 76087, started 14 Dec 22:20) has a lifetime peak
  `phys_footprint` of **62.78 GiB** on a 64 GiB machine. Its idle footprint was 16.26 GiB at 14:13 and 17 GB at
  00:01 on 12-18.
- **Effect on the machine** (details in ADR A) [correlation]: 9 of the 11 swapfile creations between 16 Dec
  22:00 and 17 Dec 14:00 fell inside mlx-stt jobs of ≥ 10,797 s. Ollama's memory-driven evictions (1–4/day),
  10 s-scale embedding latencies during the overnight diarization run, and SraVaani's 8.2 s cold first requests
  all coincide with these bursts.

Two different problems show up in that process. This ADR addresses the first one:

1. **Per-request transient peak**, which scales with recording length. Fixed here.
2. **A leak between requests**: 12.6 GB of GPU buffers in a k × 25.03 MB staircase, k = 1..32, all fully
   swapped [instrument, `vmmap`]. ADR A bounds it with an idle self-recycle and counters that identify the holder.

## Where the whole-file copies are (revision `16d0521d`)

[instrument: code read; sizes are for 10.3 h of 16 kHz mono, 593 M samples]

| Step | Code | Copies held |
|---|---|---|
| Upload | L650 `payload = await file.read()` | the whole upload in RAM (≤ 512 MiB), then a temp file (L663) |
| VAD | L473 `_decode_audio_for_model` → L357/L360 | f32 numpy (2.4 GB) + `torch.from_numpy(samples.copy())` (2.4 GB); L492 `torch.cat` of all speech regions (up to another 2.4 GB) |
| Whisper | L713 `_whisper_audio` → L368 | s16 numpy (1.2 GB) → MLX f32 (2.4 GB) plus `astype`/divide temporaries |
| mlx-whisper | `mlx_whisper/transcribe.py:150` `log_mel_spectrogram(audio, padding=N_SAMPLES)` | the **whole file's** STFT and mel before decoding the first 30 s window: STFT ~3.7 M frames × 201 bins complex64 (~6 GB), magnitudes (~3 GB), mel (~1.9 GB). `clip_timestamps` does not help, because the mel is computed before clipping. |
| Diarization | L739 second f32 decode + torch copy (4.8 GB), then pyannote on the whole tensor on MPS | segmentation over 10 s windows with step 1 s (`segmentation_step=0.1`): ~37,000 chunks; one 256-d embedding per (chunk, local speaker), up to ~111,000 |
| Clustering | pyannote `AgglomerativeClustering` (`method: centroid`, `speaker-diarization-3.1` config) → `scipy.cluster.hierarchy.linkage(embeddings)` | [inference] linkage on N raw observations builds a condensed distance matrix of N(N−1)/2 float64: **~10 GB at N = 50,000, ~40 GB at N = 100,000**. Likely the largest CPU-side term for a 10 h file; not measured. |
| Embeddings | L560 third decode (s16) for ECAPA | 1.2 GB more |

Several of these coexist. Their sum for 10 h plausibly reaches tens of GB, which matches the 62.8 GB peak
[correlation: code read plus peak; there is no per-request memory log to tie the peak to one request].

## Decision (proposed)

**Every stage reads a bounded window of audio from disk. No stage holds a whole-file array, so per-request
memory no longer depends on recording length.**

1. **Decode once, to disk.** After the upload is stored, ffmpeg (`_decode_samples`, still the only decoder,
   with the same demuxer whitelist) writes the two formats the consumers already use: s16 (Whisper, ECAPA) and
   f32 (VAD, diarization). Their levels differ on purpose (the docstring at L308–311), so both are kept. Each
   is a temp file opened as `numpy.memmap`, so a window is a slice backed by page cache that the OS can drop.
   For 10 h that is 1.2 + 2.4 GB of disk, not RAM. The upload is streamed to its temp file instead of
   `file.read()`.
2. **VAD in windows.** silero runs over 10 min slices with 1 s overlap; regions are merged across slice edges.
   Head and tail levels are computed from the merged regions as now. The response's `_vad_analysis` is unchanged.
3. **Whisper in windows cut at silence.** Plan windows of target length **W = 20 min** (configurable
   `MLX_STT_WINDOW_SECONDS`), each ending at the VAD silence gap nearest its target end. Allow ±60 s; when there
   is no gap, make a hard cut with 2 s overlap and drop duplicated words at the seam. Each window's array goes
   to `mlx_whisper.transcribe`, and its timestamps are offset by the window start. Windowing costs little in
   quality: `condition_on_previous_text` is already `False` (L64), so no text context crosses Whisper's own 30 s
   windows today either. Peak mel for 20 min is ~60 MB.
4. **Diarization in windows, with global speaker linking.** pyannote runs per window: **D = 20 min, 30 s
   overlap**. The per-window clustering is tiny (~1,200 chunks). Each local speaker gets a centroid embedding
   from ECAPA (192-d, the space IndrasNet already stores, ADR-022). The centroids from all windows (at most a
   few hundred) are clustered once at the end, with agglomerative clustering at a cosine threshold calibrated on
   the golden set, which yields global labels. The overlap gives an independent check: the local labels that
   co-occur in it must map to the same global label, and disagreements are counted and logged. Labels stay
   `SPEAKER_00…` and are assigned in order of first appearance, so the response shape does not change.
5. **ECAPA per segment reads from the s16 memmap.** No third decode.
6. **Memory limits as tripwires, not the mechanism.** At startup, call `mx.set_memory_limit(8 GiB)` and
   `mx.set_cache_limit(1 GiB)` (mlx 0.31.2 names, verified in the installed venv; the `mx.metal.*` spellings are
   deprecated aliases), plus `torch.mps.set_per_process_memory_fraction(f)` sized to the same 8 GiB. Today
   MLX's default limit is 1.5 × `max_recommended_working_set_size` = 1.5 × 55.66 GB ≈ 83.5 GB, which is more
   than the machine's 64 GiB of RAM [instrument, `mx.device_info()`]. In effect there is no limit.
   `set_memory_limit` is documented as "a guideline", and it raises only when RAM and swap are both exhausted.
   So windowing does the bounding, and the limits catch regressions early.
7. **Counters in every request log** (shared with ADR A §3.4): per stage, footprint before and after; per
   request, `mx.get_peak_memory()` (after `mx.reset_peak_memory()`) and `torch.mps.driver_allocated_memory()`.
   A regression is then visible in the first long job.
8. **Contract unchanged.** Same endpoint, fields, absolute timestamps, contiguous segment ids, and the same
   failure semantics (`UndecodableUpload`/`DecoderUnavailable` texts that TC's worker matches on). The new code
   lives in its own modules (`local_stt/windowing.py`, `local_stt/stitching.py`), not in the 854-line `server.py`.

**Peak target:** ≤ 8 GiB transient above a ≤ 3 GiB steady state, for any length up to 14 h, measured as
`ri_lifetime_max_phys_footprint` on a fresh process (62.8 GiB today).

## Positions considered

| Option | Peak memory | Quality risk | Notes |
|---|---|---|---|
| **A. Bounded windows on the M5 (this decision)** | ~8 GiB, independent of length | Speaker linking across windows (measured by DER below) | Keeps M5-first (ADR-056, TC ADR-060). Medium complexity. |
| B. Route long jobs to the Asus GPU (WhisperX) | moves the problem | WhisperX diarization differs from today's | The Asus has 33 GB RAM, a disk-contention problem, and deadlocked on a 12 GB model (TC ADR-0XX). It also gives up M5-first. Rejected as the default; possible fallback. |
| C. Off-hours queue | unchanged | none | Long jobs already run overnight, and that is when the bursts hurt the Asus's own retrieval and embedding calls to the M5. It fixes timing, not memory. Rejected alone. |
| D. Size cap (refuse > N hours) | bounded | none | Breaks 10–14 h recordings, or pushes the same splitting onto every client. Rejected. |
| E. Keep whole-file pyannote and tune it (`segmentation_step` 0.1 → 0.5, VBx clustering) | linkage memory shrinks ~25× | coarser boundaries | Still O(N²) and still grows with length. It would delay the problem, not remove it. |
| F. Process-per-job worker (memory returned at job end) | unchanged per job | none | Bounds the **leak**, not the peak. Complementary (ADR A). |
| G. FluidAudio's CoreML offline diarizer (`:5096`, 0.35 GiB) for long files | low | unknown on 10 h audio; different speaker model | Worth a spike against the same golden set; not chosen without evidence. |

## Test strategy

Test intent (stored with the tests):

- A recording of any length produces the same response shape and absolute timestamps as today.
- Peak and idle memory do not grow with length or with repeated requests.
- Speaker labels stay consistent across window boundaries.
- Quality stays within stated bounds of the whole-file path where that path still fits in memory.

1. **Unit, through public functions:**
   - The window planner covers `[0, total]` with no gaps, its overlaps stay within the bound, and cuts land in
     silence when silence exists.
   - Timestamp offsetting works, and seam de-duplication drops repeated words.
   - Speaker linking holds on synthetic centroid sets: same voice in two windows gives one label, two voices
     give two, and a speaker absent from the overlap is still linked.
   - The memmap decode equals today's decode sample for sample.
2. **Golden long-file comparisons** on synthetic and public audio only, never private recordings:
   - Corpus: `say`-generated multi-voice speech (as used for the 2026-11-30 4 h test) at 1, 2, 6 and 10 h, and
     public AMI meetings (CC-BY) concatenated to 2 h and 6 h.
   - Up to 2 h, compare against today's whole-file output on the same build.
   - Above 2 h, compare against ground truth, because the old path is the memory problem.
   - **WER** (jiwer): |Δ| ≤ 0.5 pp absolute against whole-file.
   - **DER** (pyannote.metrics, 0.25 s collar): Δ ≤ +2 pp, with the same speaker count.
   - **Timestamp drift:** after aligning segments, median |Δstart| ≤ 0.2 s and max ≤ 1 s, with no trend over
     position (the slope of Δ against time ≈ 0, which catches a wrong window offset).
   - The cross-window disagreement count is reported.
3. **Memory**, on a spare port, never production:
   - A 2 h and a 10 h request leave peak footprint ≤ 11 GiB and idle footprint ≤ 3 GiB.
   - Five 2 h requests in a row leave idle footprint flat (a staircase regression test).
   - Run when no overnight batch is active. The M5 was 93–95 % swapped on 17–18 Dec, and a 10 h test on the
     old path would add pressure.
4. **Speed:** realtime factor ≥ 0.9× today's on the same files.

Predicted outcome: WER within 0.3 pp, DER within 1–2 pp (cross-window linking is the main risk), peak ~6–8 GiB.
Confidence that the memory target is met: 0.8. Confidence that DER stays within 2 pp at the first threshold:
0.6. Fallback if DER misses: tune the linking threshold on the golden set, then try longer windows (30–40 min),
then Option G.

## Consequences

- Long jobs stop pushing the M5 into swap. Ollama evictions and cold SraVaani requests during overnight batches
  should fall (measured through ADR A's metrics).
- Speaker labels in long recordings come from global linking instead of one clustering pass. Cross-window
  identity errors become a new failure mode; it is measured and logged, not silent.
- The temp files on disk grow to ~4 GB for 10 h of audio. They are deleted in the same `finally` as today, and
  the free-space check before decode must include them.
- Follow-up: compare the golden metrics with production one month after deployment, and amend this ADR with
  the results.

## Related, separate bug: Asus uploads that end in 400 after minutes to hours

[instrument, `~/Library/Logs/mlx-stt.log`, window 28 Sep – 17 Dec]

- 51 of 7,832 `POST /v1/audio/transcriptions` ended in 400.
- **48 of those 51 took > 60 s**: median 412 s, longest 232,421 s (64.6 h).
- None has a `transcribe request` line, so they failed before the handler ran, while the multipart body was
  still being received or parsed.
- The 17 Dec investigation saw these from the Asus (for example a request from 16 Dec 21:00 to 17 Dec 13:07).
- Likely cause: slow or stalled uploads over the tailnet [correlation].
- Impact: each holds a connection and a spooled temp file, and the recording is not transcribed.
- It also matters for ADR A's drain rule: a stalled upload must not block a recycle forever.
- Not fixed here. Tracked in `ISSUES.md`. Next step: add an upload idle timeout (SraVaani uses 15 s), and log
  the client, bytes received and elapsed time on parse failure.

## Open questions for the owner

1. Window length: 20 min (proposed), or longer (30–40 min) for fewer seams at slightly higher memory?
2. Global speaker linking with ECAPA (the IndrasNet space, proposed), or pyannote's own WeSpeaker embeddings?
3. Peak target: 8 GiB transient (proposed, fits ADR A's budget). Tighter or looser?
4. Should the golden corpus (synthetic + AMI) live in this repo as generated fixtures, or be generated in CI?

## Amendment 2026-12-18: accepted with the owner's parameters

On 2026-12-18 the owner approved this decision ("yes to all") and answered the open questions:

1. Window length: **20 minutes** (`MLX_STT_WINDOW_SECONDS=1200`).
2. Speakers are linked across windows with the **existing ECAPA voice embeddings** (the IndrasNet space), not
   pyannote's WeSpeaker vectors.
3. Peak target: **about 8 GiB extra per request** above the steady state.
4. The golden corpus is generated on demand into the gitignored `tmp/` (synthetic `say` speech), not stored.

The implementation is a separate PR (`feat/mlx-stt-bounded-windows`). Its golden results, including any quality
gate it misses, are recorded in that PR and in `docs/WORKLOG.md`; a missed gate goes back to the owner rather
than changing this record silently.
