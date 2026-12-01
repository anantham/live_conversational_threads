// Test intent:
// - Strictly gated to timed audio recordings: returns available=false on approximate word-weighted
//   PDF transcripts (never fakes WPM, silences, or overlaps from PDF estimates).
// - Computes per-speaker baseline WPM and relative pace peaks/slowdowns, overlap/floor-yielding
//   events, and post-silence transitions (same speaker continued vs other answered vs new thread).
// - A passage with no identified speaker (isNobody, decided by the raw id so a rename cannot
//   hide it) is unknown: left out of pace baselines and overlap pairs, and a pause next to it is
//   "unknown_speaker". Diarization intervals with no speaker are dropped; speaker 0 stays "0".

import { formatVisitClock } from "./spatialLandscapeModel.js";
import { isNobody } from "../../services/mapSpeakers.js";
import { normalizeSpeakerId } from "../../services/speakerDisplay.js";

const countWords = (text) => String(text || "").match(/\S+/g)?.length || 0;
const MIN_PACE_SECONDS = 1.5;
const MIN_PACE_WORDS = 4;
const MIN_OVERLAP_SECONDS = 0.15;
const MIN_SILENCE_SECONDS = 2.5;

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function speakerNameOf(u, speakerDisplayNames) {
  const id = u?.speaker_id ? String(u.speaker_id) : "";
  return (id && speakerDisplayNames?.[id]) || u?.speaker_name || u?.speaker_display || id;
}

// Compared on the raw id, not the display name, so naming this speaker cannot make it count as a person.
const isUnattributed = (u) => isNobody(u?.speaker_id);

const round1 = (n) => Math.round(n * 10) / 10;

// One speaker's fragments less than this apart are one turn. The M5 diarizer (FluidAudio 0.15.4) closes
// every segment at its 10 s chunk boundaries, drops pieces under 1 s and does no post-processing. Its
// own config names 0.5 s (minSilenceGap) as the gap at which one speaker's speech is split, and never
// applies it.
const SAME_TURN_GAP_SECONDS = 0.5;

/** Joins each speaker's fragments into turns. Each turn keeps its first fragment's id and text. */
function mergeSpeakerTurns(intervals, speakerDisplayNames) {
  const openBySpeaker = new Map();
  const turns = [];
  for (const iv of intervals) {
    const speaker = speakerNameOf(iv, speakerDisplayNames);
    const fragment = { start: iv.timestamp_start, end: iv.timestamp_end };
    const open = openBySpeaker.get(speaker);
    if (open && iv.timestamp_start - open.timestamp_end < SAME_TURN_GAP_SECONDS) {
      const last = open.fragments[open.fragments.length - 1];
      // Keep the fragments a union, so no stretch of speech is counted twice.
      if (fragment.start <= last.end) last.end = Math.max(last.end, fragment.end);
      else open.fragments.push(fragment);
      open.timestamp_end = Math.max(open.timestamp_end, iv.timestamp_end);
      continue;
    }
    const turn = { ...iv, fragments: [fragment] };
    openBySpeaker.set(speaker, turn);
    turns.push(turn);
  }
  return turns;
}

/** Seconds in which both turns really have speech; the pauses a merged turn spans are not speech. */
function sharedSpeechSeconds(a, b) {
  let total = 0;
  for (const x of a.fragments) {
    for (const y of b.fragments) total += Math.max(0, Math.min(x.end, y.end) - Math.max(x.start, y.start));
  }
  return total;
}

function computeFloorPartition(timed, speakerDisplayNames) {
  const intervals = timed.map((u) => ({
    start: u.timestamp_start,
    end: u.timestamp_end,
    speaker: speakerNameOf(u, speakerDisplayNames),
  }));
  const pts = [...new Set(intervals.flatMap((iv) => [iv.start, iv.end]))].sort((a, b) => a - b);
  if (pts.length < 2) return null;
  const totalSeconds = Math.max(0, pts[pts.length - 1] - pts[0]);
  if (totalSeconds <= 0) return null;

  const soloMap = new Map();
  let simultaneousSeconds = 0;
  let silenceSeconds = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dt = b - a;
    if (dt <= 0) continue;
    const mid = (a + b) / 2;
    const active = new Set();
    for (const iv of intervals) {
      if (iv.start <= mid && iv.end >= mid) active.add(iv.speaker);
    }
    if (active.size === 0) {
      silenceSeconds += dt;
    } else if (active.size === 1) {
      const [only] = active;
      soloMap.set(only, (soloMap.get(only) || 0) + dt);
    } else {
      simultaneousSeconds += dt;
    }
  }

  const soloBySpeaker = [...soloMap.entries()]
    .map(([speaker, seconds]) => ({
      speaker,
      seconds: round1(seconds),
      pct: Math.round((seconds / totalSeconds) * 100),
    }))
    .sort((a, b) => b.seconds - a.seconds);

  return {
    totalSeconds: round1(totalSeconds),
    soloBySpeaker,
    simultaneousSeconds: round1(simultaneousSeconds),
    simultaneousPct: Math.round((simultaneousSeconds / totalSeconds) * 100),
    silenceSeconds: round1(silenceSeconds),
    silencePct: Math.round((silenceSeconds / totalSeconds) * 100),
  };
}

export function buildSpeakingDynamics(bundle, { approximateTiming = false, speakerDisplayNames = {}, visitStarts = new Set() } = {}) {
  const utterances = Array.isArray(bundle?.utterances) ? bundle.utterances : [];
  if (approximateTiming) {
    return {
      available: false,
      reason: "approximate_pdf",
      baselines: [],
      pacePeaks: [],
      overlaps: [],
      totalOverlaps: 0,
      directionalEntries: [],
      floorPartition: null,
      silences: [],
    };
  }

  const timed = utterances
    .filter((u) => Number.isFinite(u?.timestamp_start) && Number.isFinite(u?.timestamp_end) && u.timestamp_end > u.timestamp_start)
    .sort((a, b) => a.timestamp_start - b.timestamp_start);
  if (timed.length < 2) {
    return {
      available: false,
      reason: "no_audio_timings",
      baselines: [],
      pacePeaks: [],
      overlaps: [],
      totalOverlaps: 0,
      directionalEntries: [],
      floorPartition: null,
      silences: [],
    };
  }

  const rawDiar = Array.isArray(bundle?.diarization)
    ? bundle.diarization
        // An interval with no speaker cannot say who held the floor; calling it "1" credits a real speaker.
        .filter((d) => normalizeSpeakerId(d?.speaker)
          && Number.isFinite(Number(d.start)) && Number.isFinite(Number(d.end)) && Number(d.end) > Number(d.start))
        .map((d, idx) => ({
          id: `diar-${idx + 1}`,
          speaker_id: normalizeSpeakerId(d.speaker),
          speaker_name: normalizeSpeakerId(d.speaker),
          timestamp_start: Number(d.start),
          timestamp_end: Number(d.end),
          text: "",
        }))
        .sort((a, b) => a.timestamp_start - b.timestamp_start)
    : [];

  const floorSource = rawDiar.length >= 2 ? rawDiar : timed;
  // An unidentified passage is no one's solo time, and its overlap with a speaker is not known to be two people.
  // When some voice has no words of its own, the time left over would be called silence, so there are no floor shares.
  const floorPartition = bundle?.all_voices_shown === false ? null
    : computeFloorPartition(floorSource.filter((u) => !isUnattributed(u)), speakerDisplayNames);

  // 1. Per-speaker baseline WPM + relative pace shifts
  const samplesBySpeaker = new Map();
  const turnRates = [];
  for (const u of timed) {
    if (isUnattributed(u)) continue;
    const dur = u.timestamp_end - u.timestamp_start;
    const words = countWords(u.text);
    if (dur < MIN_PACE_SECONDS || words < MIN_PACE_WORDS) continue;
    const wpm = Math.round((words / dur) * 60);
    const speaker = speakerNameOf(u, speakerDisplayNames);
    if (!samplesBySpeaker.has(speaker)) samplesBySpeaker.set(speaker, []);
    samplesBySpeaker.get(speaker).push(wpm);
    turnRates.push({ u, speaker, wpm, dur, words });
  }

  const baselineMap = new Map();
  const baselines = [];
  for (const [speaker, rates] of samplesBySpeaker.entries()) {
    const base = Math.round(median(rates));
    baselineMap.set(speaker, base);
    baselines.push({ speaker, baselineWpm: base, samples: rates.length });
  }

  const pacePeaks = [];
  for (const item of turnRates) {
    const base = baselineMap.get(item.speaker) || 0;
    if (base <= 0) continue;
    const ratio = item.wpm / base;
    if (ratio >= 1.25 || ratio <= 0.75) {
      pacePeaks.push({
        id: `pace-${item.u.id}`,
        utteranceId: String(item.u.id),
        seconds: item.u.timestamp_start,
        label: formatVisitClock(item.u.timestamp_start) || "00:00",
        speaker: item.speaker,
        wpm: item.wpm,
        baselineWpm: base,
        direction: ratio >= 1.25 ? "faster" : "slower",
        deltaPct: Math.round((ratio - 1) * 100),
        excerpt: String(item.u.text || "").trim(),
      });
    }
  }
  pacePeaks.sort((a, b) => Math.abs(b.deltaPct) - Math.abs(a.deltaPct));

  // 2. Floor-yielding / overlaps (prefer raw overlap-preserving diarization intervals when present)
  const overlaps = [];
  const directionalMap = new Map();
  // Jump target only, never a source of quoted words: the turn at or nearest to a moment, whoever spoke it.
  const findNearestUtterance = (sec) => {
    let best = null;
    let bestDist = Infinity;
    for (const u of timed) {
      const dist = sec >= u.timestamp_start && sec <= u.timestamp_end
        ? 0
        : Math.min(Math.abs(u.timestamp_start - sec), Math.abs(u.timestamp_end - sec));
      if (dist < bestDist) { bestDist = dist; best = u; }
    }
    return bestDist <= 5 ? best : null;
  };
  // The words a speaker said during an interval: of their turns that share time with it, the one starting
  // nearest its start (ties go to the larger shared time). Never a turn that ended before it or began after it.
  const findSpokenUtterance = (interval, speaker) => {
    let best = null;
    let bestDist = Infinity;
    let bestShared = 0;
    for (const u of timed) {
      // A passage nobody was identified for is no one's words, whatever name the marker has been given.
      if (isUnattributed(u) || speakerNameOf(u, speakerDisplayNames) !== speaker) continue;
      const shared = Math.min(u.timestamp_end, interval.timestamp_end) - Math.max(u.timestamp_start, interval.timestamp_start);
      if (shared <= 0) continue;
      const dist = Math.abs(u.timestamp_start - interval.timestamp_start);
      if (dist < bestDist || (dist === bestDist && shared > bestShared)) {
        best = u;
        bestDist = dist;
        bestShared = shared;
      }
    }
    return best;
  };

  // Measure overlaps (here) and gaps (below) against the latest-ending turn so far, not the previous
  // one: a short backchannel inside a long turn must not hide that the long turn still holds the floor.
  // Each speaker's fragments are joined into turns first, so one interruption split by the diarizer or
  // the ASR is counted once. A passage nobody was identified for takes no part: it can neither hold the
  // floor nor be the speaker who came next.
  const turns = mergeSpeakerTurns(floorSource.filter((u) => !isUnattributed(u)), speakerDisplayNames);
  let latestFloor = turns[0];
  for (let i = 1; i < turns.length; i++) {
    if (turns[i - 1].timestamp_end >= latestFloor.timestamp_end) latestFloor = turns[i - 1];
    const prev = latestFloor;
    const curr = turns[i];
    const next = turns[i + 1] || null;
    const prevSpeaker = speakerNameOf(prev, speakerDisplayNames);
    const currSpeaker = speakerNameOf(curr, speakerDisplayNames);
    const rawOverlap = sharedSpeechSeconds(prev, curr);

    if (rawOverlap >= MIN_OVERLAP_SECONDS && prevSpeaker !== currSpeaker) {
      const overlapSec = round1(rawOverlap);
      const nextSpeaker = next ? speakerNameOf(next, speakerDisplayNames) : currSpeaker;
      // If prev kept speaking past curr's end (e.g., a brief "yeah" backchannel), prev held the floor.
      const continuedBy = prev.timestamp_end > curr.timestamp_end + MIN_OVERLAP_SECONDS
        ? prevSpeaker
        : nextSpeaker === currSpeaker
          ? currSpeaker
          : prevSpeaker;
      const ownWords = curr.text ? curr : findSpokenUtterance(curr, currSpeaker);
      const matchedUtt = ownWords || findNearestUtterance(curr.timestamp_start);
      overlaps.push({
        id: `ov-${curr.id}`,
        utteranceId: String(matchedUtt?.id || curr.id),
        seconds: curr.timestamp_start,
        label: formatVisitClock(curr.timestamp_start) || "00:00",
        incomingSpeaker: currSpeaker,
        priorSpeaker: prevSpeaker,
        overlapSeconds: overlapSec,
        continuedBy,
        // Quote only words the incoming speaker said during this interval; otherwise jump to whatever was
        // being said then, and quote nothing.
        excerpt: ownWords ? String(ownWords.text || "").trim() : "",
      });
      const dirKey = `${currSpeaker}\0${prevSpeaker}`;
      const entry = directionalMap.get(dirKey) || {
        incoming: currSpeaker,
        prior: prevSpeaker,
        total: 0,
        priorContinued: 0,
        incomingTookFloor: 0,
      };
      entry.total += 1;
      if (continuedBy === prevSpeaker) entry.priorContinued += 1;
      else entry.incomingTookFloor += 1;
      directionalMap.set(dirKey, entry);
    }
  }

  // 3. Post-silence transitions (on timed utterances so visitStarts / thread links align)
  const silences = [];
  let latestTurn = timed[0];
  for (let i = 1; i < timed.length; i++) {
    if (timed[i - 1].timestamp_end >= latestTurn.timestamp_end) latestTurn = timed[i - 1];
    const prev = latestTurn;
    const curr = timed[i];
    const prevSpeaker = speakerNameOf(prev, speakerDisplayNames);
    const currSpeaker = speakerNameOf(curr, speakerDisplayNames);
    const gap = curr.timestamp_start - prev.timestamp_end;

    if (gap >= MIN_SILENCE_SECONDS) {
      const startedNewThread = visitStarts.has(String(curr.id));
      const outcome = startedNewThread
        ? "new_thread"
        : isUnattributed(prev) || isUnattributed(curr)
          ? "unknown_speaker"
          : prevSpeaker === currSpeaker
            ? "same_continued"
            : "other_answered";
      silences.push({
        id: `sil-${curr.id}`,
        utteranceId: String(curr.id),
        seconds: curr.timestamp_start,
        label: formatVisitClock(curr.timestamp_start) || "00:00",
        gapSeconds: round1(gap),
        nextSpeaker: isUnattributed(prev) || isUnattributed(curr) ? "" : currSpeaker,
        outcome,
        excerpt: String(curr.text || "").trim(),
      });
    }
  }

  const directionalEntries = [...directionalMap.values()].sort((a, b) => b.total - a.total);

  return {
    available: true,
    reason: null,
    baselines,
    pacePeaks: pacePeaks.slice(0, 15),
    overlaps: overlaps.slice(0, 15),
    totalOverlaps: overlaps.length,
    directionalEntries,
    floorPartition,
    silences: silences.slice(0, 15),
  };
}
