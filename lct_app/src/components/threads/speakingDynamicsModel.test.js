import { describe, expect, it } from "vitest";
import { buildSpeakingDynamics } from "./speakingDynamicsModel";
import { parseM5Segments } from "../../services/cloud/m5TailnetFileSession.js";
import { createRecordingTranscript } from "../../services/cloud/recordingTranscript.js";
import { UNATTRIBUTED_SPEAKER } from "../../services/speakerDisplay.js";

const timedUtterances = [
  { id: "u1", speaker_id: "s1", speaker_name: "Andre", timestamp_start: 0, timestamp_end: 6, text: "One two three four five six seven eight nine ten." }, // 100 wpm
  { id: "u2", speaker_id: "s1", speaker_name: "Andre", timestamp_start: 6.5, timestamp_end: 12.5, text: "One two three four five six seven eight nine ten." }, // 100 wpm
  { id: "u3", speaker_id: "s1", speaker_name: "Andre", timestamp_start: 13, timestamp_end: 16, text: "One two three four five six seven eight nine ten." }, // 200 wpm (+100% faster)
  { id: "u4", speaker_id: "s2", speaker_name: "Aditya", timestamp_start: 15.2, timestamp_end: 18, text: "Jumping in while Andre finishes." }, // 0.8s overlap
  { id: "u5", speaker_id: "s2", speaker_name: "Aditya", timestamp_start: 22.5, timestamp_end: 26, text: "After a 4.5 second silence, starting a new thread." }, // 4.5s silence
];

describe("speakingDynamicsModel", () => {
  it("stays strictly unavailable on approximate word-weighted PDF transcripts", () => {
    const res = buildSpeakingDynamics({ utterances: timedUtterances }, { approximateTiming: true });
    expect(res.available).toBe(false);
    expect(res.reason).toBe("approximate_pdf");
  });

  it("computes per-speaker pace peaks, floor-yielding overlaps, and post-silence transitions on timed audio", () => {
    const res = buildSpeakingDynamics(
      { utterances: timedUtterances },
      { approximateTiming: false, visitStarts: new Set(["u5"]) },
    );
    expect(res.available).toBe(true);
    expect(res.pacePeaks).toHaveLength(1);
    expect(res.pacePeaks[0]).toMatchObject({ utteranceId: "u3", direction: "faster", wpm: 200, baselineWpm: 100 });
    expect(res.overlaps).toHaveLength(1);
    expect(res.overlaps[0]).toMatchObject({ utteranceId: "u4", incomingSpeaker: "Aditya", priorSpeaker: "Andre", overlapSeconds: 0.8 });
    expect(res.silences).toHaveLength(1);
    expect(res.silences[0]).toMatchObject({ utteranceId: "u5", gapSeconds: 4.5, outcome: "new_thread" });
    expect(res.totalOverlaps).toBe(1);
    expect(res.directionalEntries).toEqual([
      { incoming: "Aditya", prior: "Andre", total: 1, priorContinued: 0, incomingTookFloor: 1 },
    ]);
  });

  it("measures exact overlap duration for a brief backchannel inside a long turn and credits the ongoing speaker", () => {
    const res = buildSpeakingDynamics({
      utterances: [
        { id: "a1", speaker_id: "s1", speaker_name: "Aditya", timestamp_start: 10, timestamp_end: 20, text: "Explaining the whole architecture in detail here." },
        { id: "b1", speaker_id: "s2", speaker_name: "Andre", timestamp_start: 12, timestamp_end: 12.4, text: "Yeah." },
        { id: "b2", speaker_id: "s2", speaker_name: "Andre", timestamp_start: 22, timestamp_end: 25, text: "That makes sense." },
      ],
    });
    expect(res.overlaps).toHaveLength(1);
    expect(res.overlaps[0]).toMatchObject({
      utteranceId: "b1",
      incomingSpeaker: "Andre",
      priorSpeaker: "Aditya",
      overlapSeconds: 0.4,
      continuedBy: "Aditya",
    });
    expect(res.directionalEntries).toEqual([
      { incoming: "Andre", prior: "Aditya", total: 1, priorContinued: 1, incomingTookFloor: 0 },
    ]);
    // Total span 10..25 = 15s: Aditya solo 9.6s, simultaneous 0.4s, silence 2.0s, Andre solo 3.0s
    expect(res.floorPartition.totalSeconds).toBe(15);
    expect(res.floorPartition.simultaneousSeconds).toBe(0.4);
    expect(res.floorPartition.silenceSeconds).toBe(2);
    expect(res.floorPartition.soloBySpeaker).toEqual([
      { speaker: "Aditya", seconds: 9.6, pct: 64 },
      { speaker: "Andre", seconds: 3, pct: 20 },
    ]);
    const summed = res.floorPartition.soloBySpeaker.reduce((s, r) => s + r.seconds, 0)
      + res.floorPartition.simultaneousSeconds
      + res.floorPartition.silenceSeconds;
    expect(summed).toBeCloseTo(res.floorPartition.totalSeconds, 1);
    // b2 starts 2.0s after Aditya's turn ends (not 9.6s after the backchannel), below the 2.5s threshold.
    expect(res.silences).toEqual([]);
  });

  it("measures a silence after an overlapping turn from the latest-ending turn, not the preceding utterance", () => {
    const res = buildSpeakingDynamics({
      utterances: [
        { id: "a1", speaker_id: "s1", speaker_name: "Aditya", timestamp_start: 10, timestamp_end: 20, text: "Explaining the whole architecture in detail here." },
        { id: "b1", speaker_id: "s2", speaker_name: "Andre", timestamp_start: 12, timestamp_end: 12.4, text: "Yeah." },
        { id: "b2", speaker_id: "s2", speaker_name: "Andre", timestamp_start: 24, timestamp_end: 26, text: "That makes sense." },
      ],
    });
    expect(res.silences).toHaveLength(1);
    expect(res.silences[0]).toMatchObject({ utteranceId: "b2", gapSeconds: 4, nextSpeaker: "Andre", outcome: "other_answered" });
    expect(res.floorPartition.silenceSeconds).toBe(4);
  });

  it("measures an overlap against the speaker still holding the floor, not an earlier backchannel", () => {
    const res = buildSpeakingDynamics({
      utterances: [
        { id: "a1", speaker_id: "s1", speaker_name: "Aditya", timestamp_start: 10, timestamp_end: 20, text: "Explaining the whole architecture in detail here." },
        { id: "b1", speaker_id: "s2", speaker_name: "Andre", timestamp_start: 12, timestamp_end: 12.4, text: "Yeah." },
        { id: "c1", speaker_id: "s3", speaker_name: "Mira", timestamp_start: 15, timestamp_end: 16, text: "Quick question there." },
      ],
    });
    expect(res.silences).toEqual([]);
    expect(res.totalOverlaps).toBe(2);
    expect(res.overlaps[1]).toMatchObject({
      utteranceId: "c1",
      incomingSpeaker: "Mira",
      priorSpeaker: "Aditya",
      overlapSeconds: 1,
      continuedBy: "Aditya",
    });
  });

  it("reports full totalOverlaps and directional denominators even when more than 15 overlaps occur", () => {
    const utterances = [];
    for (let i = 0; i < 18; i++) {
      const base = i * 5;
      utterances.push(
        { id: `p${i}`, speaker_id: "s1", speaker_name: "Aditya", timestamp_start: base, timestamp_end: base + 3, text: "Holding the floor." },
        { id: `c${i}`, speaker_id: "s2", speaker_name: "Andre", timestamp_start: base + 2, timestamp_end: base + 2.4, text: "Right." },
      );
    }
    const res = buildSpeakingDynamics({ utterances });
    expect(res.totalOverlaps).toBe(18);
    expect(res.overlaps).toHaveLength(15);
    expect(res.directionalEntries).toEqual([
      { incoming: "Andre", prior: "Aditya", total: 18, priorContinued: 18, incomingTookFloor: 0 },
    ]);
  });

  it("uses raw overlap-preserving bundle.diarization frames when ASR utterances are sequential", () => {
    const res = buildSpeakingDynamics(
      {
        utterances: [
          { id: "u1", speaker_id: "1", speaker_name: "1", timestamp_start: 0, timestamp_end: 8, text: "Walking through the lease terms." },
          { id: "u2", speaker_id: "2", speaker_name: "2", timestamp_start: 8.1, timestamp_end: 12, text: "Hold on, let me finish." },
        ],
        diarization: [
          { speaker: "1", start: 0, end: 8.5 },
          { speaker: "2", start: 8.0, end: 12.0 },
        ],
      },
      { speakerDisplayNames: { "1": "Maya", "2": "Devon" } },
    );
    expect(res.totalOverlaps).toBe(1);
    expect(res.overlaps[0]).toMatchObject({
      incomingSpeaker: "Devon",
      priorSpeaker: "Maya",
      overlapSeconds: 0.5,
      utteranceId: "u2",
      excerpt: "Hold on, let me finish.",
    });
    expect(res.floorPartition.simultaneousSeconds).toBe(0.5);
  });

  // 2026-11-29 merge: overlaps from raw diarization intervals keep the latest-ending-turn rule.
  it("measures diarization overlaps against the speaker still holding the floor, not an earlier backchannel", () => {
    const res = buildSpeakingDynamics(
      {
        utterances: [
          { id: "u1", speaker_id: "1", speaker_name: "1", timestamp_start: 0, timestamp_end: 19, text: "A long synthetic turn." },
          { id: "u2", speaker_id: "2", speaker_name: "2", timestamp_start: 19.1, timestamp_end: 25, text: "A reply." },
        ],
        diarization: [
          { speaker: "1", start: 0, end: 20 },
          { speaker: "2", start: 5, end: 6 },
          { speaker: "2", start: 19, end: 25 },
        ],
      },
      { speakerDisplayNames: { "1": "Maya", "2": "Devon" } },
    );
    expect(res.overlaps.map((o) => [o.seconds, o.overlapSeconds, o.utteranceId])).toEqual([[5, 1, "u1"], [19, 1, "u2"]]);
    // Devon's backchannel has no words of its own in the transcript: jump to Maya's turn, but never quote it as Devon's.
    expect(res.overlaps.map((o) => o.excerpt)).toEqual(["", "A reply."]);
    expect(res.silences).toEqual([]);
  });

  // 2026-11-29 review: one speaker's speech split into fragments is one turn, and an overlap is only the
  // time both speakers really have speech. FluidAudio cuts every segment at its 10 s chunk boundaries.
  describe("same-speaker fragments", () => {
    const CHUNK_END = 9.939375; // 589 frames x 0.016875 s, where a 10 s FluidAudio chunk's last segment closes
    const names = { S1: "Maya", S2: "Devon" };
    const utt = (id, speaker, start, end, text = "Synthetic words for this turn.") => ({
      id, speaker_id: speaker, speaker_name: speaker, timestamp_start: start, timestamp_end: end, text,
    });
    const utterances = [utt("u1", "S1", 0, 20), utt("u2", "S2", 20.1, 24)];
    const diar = (frames) => frames.map(([speaker, start, end]) => ({ speaker, start, end }));
    const ONE_INTERRUPTION = [{ incoming: "Devon", prior: "Maya", total: 1, priorContinued: 1, incomingTookFloor: 0 }];

    it.each([
      ["interrupter split with a 0.15 s gap", [["S1", 0, 20], ["S2", 5, 8], ["S2", 8.15, 12]]],
      ["chunk boundary, holder's piece first", [["S1", 0, CHUNK_END], ["S2", 8, CHUNK_END], ["S1", 10, 10 + CHUNK_END], ["S2", 10, 12]]],
      ["chunk boundary, interrupter's piece first", [["S1", 0, CHUNK_END], ["S2", 8, CHUNK_END], ["S2", 10, 12], ["S1", 10, 10 + CHUNK_END]]],
      ["chunk boundary, interrupter's piece under 1 s dropped", [["S1", 0, CHUNK_END], ["S2", 10, 12], ["S1", 10, 10 + CHUNK_END]]],
      ["chunk boundary, interrupter one frame late", [["S1", 0, CHUNK_END], ["S2", 8, CHUNK_END], ["S1", 10, 10 + CHUNK_END], ["S2", 10.016875, 12]]],
    ])("counts one interruption once (%s)", (_label, frames) => {
      const res = buildSpeakingDynamics({ utterances, diarization: diar(frames) }, { speakerDisplayNames: names });
      expect(res.totalOverlaps).toBe(1);
      expect(res.directionalEntries).toEqual(ONE_INTERRUPTION);
      // The event's duration is the simultaneous speech the floor partition measures.
      expect(res.overlaps[0].overlapSeconds).toBe(res.floorPartition.simultaneousSeconds);
    });

    it("does not report a reverse entry when the holder's utterance is split mid-overlap", () => {
      const res = buildSpeakingDynamics(
        { utterances: [utt("a1", "S1", 0, 7), utt("b1", "S2", 5, 8), utt("a2", "S1", 7.1, 14)] },
        { speakerDisplayNames: names },
      );
      expect(res.totalOverlaps).toBe(1);
      expect(res.directionalEntries).toEqual(ONE_INTERRUPTION);
      expect(res.overlaps[0]).toMatchObject({ utteranceId: "b1", overlapSeconds: 2.9, continuedBy: "Maya" });
    });

    it.each([
      ["a backchannel inside a 0.45 s pause", [utt("a1", "S1", 0, 5), utt("b1", "S2", 5.1, 5.3, "Yeah."), utt("a2", "S1", 5.45, 10)]],
      ["a quick A-B-A exchange", [utt("a1", "S1", 0, 3), utt("b1", "S2", 3.1, 3.4, "Right."), utt("a2", "S1", 3.45, 6), utt("b2", "S2", 6.1, 9)]],
    ])("never finds an overlap in a sequential transcript (%s)", (_label, list) => {
      const res = buildSpeakingDynamics({ utterances: list }, { speakerDisplayNames: names });
      expect(res.floorPartition.simultaneousSeconds).toBe(0);
      expect(res.totalOverlaps).toBe(0);
      expect(res.directionalEntries).toEqual([]);
    });

    it("counts speech once when one speaker's own fragments overlap each other", () => {
      const res = buildSpeakingDynamics(
        { utterances, diarization: diar([["S1", 0, 10], ["S1", 8, 20], ["S2", 9, 11]]) },
        { speakerDisplayNames: names },
      );
      expect(res.totalOverlaps).toBe(1);
      expect(res.overlaps[0].overlapSeconds).toBe(2);
      expect(res.floorPartition.simultaneousSeconds).toBe(2);
    });

    it("keeps two interruptions separated by real speech as two", () => {
      const res = buildSpeakingDynamics(
        { utterances, diarization: diar([["S1", 0, 20], ["S2", 5, 6], ["S2", 14, 15]]) },
        { speakerDisplayNames: names },
      );
      expect(res.totalOverlaps).toBe(2);
      expect(res.overlaps.map((o) => [o.seconds, o.overlapSeconds])).toEqual([[5, 1], [14, 1]]);
    });

    // A change of definition, pinned on purpose: Devon starts inside Maya's 0.45 s pause and keeps talking
    // after she resumes. Maya's two pieces are one turn, so Devon entered during Maya (shared speech
    // 5.45-6.2 s) and Maya kept the floor. Before, this read "Maya entered during Devon, Maya took floor".
    it("treats a speaker who starts in the holder's short pause as entering during the holder's turn", () => {
      const res = buildSpeakingDynamics(
        {
          utterances: [utt("u1", "S1", 0, 10), utt("u2", "S2", 10.1, 14)],
          diarization: diar([["S1", 0, 5], ["S1", 5.45, 10], ["S2", 5.1, 6.2]]),
        },
        { speakerDisplayNames: names },
      );
      expect(res.totalOverlaps).toBe(1);
      expect(res.overlaps[0]).toMatchObject({
        seconds: 5.1,
        incomingSpeaker: "Devon",
        priorSpeaker: "Maya",
        overlapSeconds: 0.8,
        continuedBy: "Maya",
      });
      expect(res.directionalEntries).toEqual(ONE_INTERRUPTION);
    });
  });

  // 2026-11-29 review: a diarization overlap quotes only words the incoming speaker said during it.
  describe("overlap quotes from raw diarization", () => {
    const names = { "1": "Maya", "2": "Devon" };
    const utt = (id, speaker, start, end, text = "Synthetic words for this turn.") => ({
      id, speaker_id: speaker, speaker_name: speaker, timestamp_start: start, timestamp_end: end, text,
    });
    const diar = (frames) => frames.map(([speaker, start, end]) => ({ speaker, start, end }));

    it("never quotes an untranscribed backchannel with the speaker's later turn", () => {
      const res = buildSpeakingDynamics(
        {
          utterances: [utt("u1", "1", 0, 8.9), utt("u2", "2", 9, 14, "Let's check the budget."), utt("u3", "1", 14.1, 20)],
          diarization: diar([["1", 0, 9.2], ["2", 5, 6], ["2", 9, 14], ["1", 14, 20]]),
        },
        { speakerDisplayNames: names },
      );
      // 00:05 has no words of Devon's: jump to what was being said then (Maya's turn) and quote nothing.
      expect(res.overlaps.map((o) => [o.label, o.utteranceId, o.excerpt])).toEqual([
        ["00:05", "u1", ""],
        ["00:09", "u2", "Let's check the budget."],
      ]);
    });

    it.each([
      ["ended just before it", 4.9],
      ["runs 0.1 s into it", 5.1],
    ])("quotes the turn inside the interval, not an earlier one that %s", (_label, earlierEnd) => {
      const res = buildSpeakingDynamics(
        {
          utterances: [
            utt("d1", "2", 2, earlierEnd, "First point finished."),
            utt("m1", "1", 4, 12),
            utt("d2", "2", 5.2, 8, "Real words spoken at five."),
          ],
          diarization: diar([["2", 2, 4.4], ["1", 4, 12], ["2", 5.0, 8]]),
        },
        { speakerDisplayNames: names },
      );
      expect(res.overlaps.find((o) => o.seconds === 5)).toMatchObject({
        incomingSpeaker: "Devon",
        utteranceId: "d2",
        excerpt: "Real words spoken at five.",
      });
    });

    it("quotes the words the speaker came in with when one diarization turn spans several sentences", () => {
      const res = buildSpeakingDynamics(
        {
          utterances: [
            utt("u1", "1", 0, 8),
            utt("u2", "2", 8.1, 12, "Hold on, let me finish."),
            utt("u4", "2", 12.5, 30, "The deposit clause is where the synthetic lease gets complicated."),
          ],
          diarization: diar([["1", 0, 8.5], ["2", 8.0, 30]]),
        },
        { speakerDisplayNames: names },
      );
      expect(res.overlaps.find((o) => o.seconds === 8)).toMatchObject({ utteranceId: "u2", excerpt: "Hold on, let me finish." });
    });

    it("breaks a tie in start distance by the larger shared time", () => {
      const res = buildSpeakingDynamics(
        {
          utterances: [
            utt("m1", "1", 0, 12),
            utt("x1", "2", 4, 5.5, "Short."),
            utt("x2", "2", 6, 9, "Longer words that fill the interval."),
          ],
          diarization: diar([["1", 0, 12], ["2", 5, 9]]),
        },
        { speakerDisplayNames: names },
      );
      expect(res.overlaps.find((o) => o.seconds === 5)).toMatchObject({ utteranceId: "x2", excerpt: "Longer words that fill the interval." });
    });
  });

  // 2026-11-29 review: a passage the diarizer did not attribute is an unknown speaker, never a person.
  describe("passages with no identified speaker", () => {
    const utt = (id, speaker, start, end, text = "Synthetic words for this turn.") => ({
      id, speaker_id: speaker, timestamp_start: start, timestamp_end: end, text,
    });
    const fromM5 = (payload) => ({
      utterances: createRecordingTranscript({ recordingId: "t1", startedAt: 0, complete: true, finalTokens: parseM5Segments(payload) }).document.utterances,
      diarization: payload.diarization,
    });

    it("matches M5 transcript speakers with M5 diarization speakers, so the overlap quotes the incoming speaker", () => {
      const res = buildSpeakingDynamics(fromM5({
        segments: [
          { start: 0, end: 8, speaker: "1", text: "Walking through the synthetic lease terms." },
          { start: 8.2, end: 12, speaker: "2", text: "Hold on, let me add one synthetic point here." },
          { start: 12.5, end: 18, speaker: "1", text: "Sure, go ahead with that point." },
        ],
        diarization: [{ speaker: "1", start: 0, end: 8.6 }, { speaker: "2", start: 8, end: 12.2 }, { speaker: "1", start: 12.4, end: 18 }],
      }));
      expect(res.overlaps[0]).toMatchObject({ incomingSpeaker: "2", priorSpeaker: "1", excerpt: "Hold on, let me add one synthetic point here." });
    });

    it("reports a pause before or after an unattributed reply as an unknown speaker, not as an answer", () => {
      const res = buildSpeakingDynamics(fromM5({
        segments: [
          { start: 0, end: 8, speaker: "1", text: "Did the synthetic budget pass the review?" },
          { start: 11, end: 11.6, text: "Yes." },
          { start: 14.5, end: 20, speaker: "1", text: "Good, then on to the next synthetic item." },
        ],
        diarization: [{ speaker: "1", start: 0, end: 8.2 }, { speaker: "1", start: 14.4, end: 20 }],
      }));
      expect(res.silences.map((s) => [s.seconds, s.outcome])).toEqual([[11, "unknown_speaker"], [14.5, "unknown_speaker"]]);
    });

    it("keeps the unknown outcome when the unattributed speaker has been given a name", () => {
      const res = buildSpeakingDynamics(
        { utterances: [utt("a", "1", 0, 8), utt("b", UNATTRIBUTED_SPEAKER, 11, 11.6, "Yes.")] },
        { speakerDisplayNames: { "1": "Maya", [UNATTRIBUTED_SPEAKER]: "Ravi" } },
      );
      expect(res.silences.map((s) => [s.nextSpeaker, s.outcome])).toEqual([["Ravi", "unknown_speaker"]]);
    });

    it("leaves an unattributed passage out of pace baselines and pace shifts", () => {
      const res = buildSpeakingDynamics({
        utterances: [
          utt("a1", "1", 0, 6, "One two three four five six seven eight nine ten."),
          utt("a2", "1", 6.5, 12.5, "One two three four five six seven eight nine ten."),
          utt("x1", UNATTRIBUTED_SPEAKER, 13, 16, "One two three four five six seven eight nine ten."),
        ],
      });
      expect(res.baselines.map((b) => b.speaker)).toEqual(["1"]);
      expect(res.pacePeaks).toEqual([]);
    });

    it("never pairs an overlap with an unattributed passage", () => {
      const res = buildSpeakingDynamics({
        utterances: [utt("a1", "1", 0, 10), utt("x1", UNATTRIBUTED_SPEAKER, 4, 4.6, "Yes."), utt("b1", "2", 12, 15)],
      });
      expect(res.totalOverlaps).toBe(0);
      expect(res.directionalEntries).toEqual([]);
    });

    it("does not let an unattributed passage decide who took the floor", () => {
      // Devon comes in at 5 and talks until 9; Maya stopped at 6. An unattributed "Okay." follows, then Devon again.
      const res = buildSpeakingDynamics(
        { utterances: [utt("a1", "1", 0, 6), utt("b1", "2", 5, 9), utt("x1", UNATTRIBUTED_SPEAKER, 9.6, 10, "Okay."), utt("b2", "2", 10.6, 14)] },
        { speakerDisplayNames: { "1": "Maya", "2": "Devon" } },
      );
      expect(res.overlaps).toHaveLength(1);
      expect(res.totalOverlaps).toBe(1); // the count too: an unattributed passage must not zero it
      expect(res.overlaps[0]).toMatchObject({ incomingSpeaker: "Devon", priorSpeaker: "Maya", continuedBy: "Devon" });
    });

    it.each([
      ["without display names", {}, ["0", "1"]],
      ["with display names", { "0": "Ana", "1": "Ben" }, ["Ana", "Ben"]],
    ])("keeps diarization speaker 0 apart from speaker 1 (%s)", (_label, speakerDisplayNames, expected) => {
      const res = buildSpeakingDynamics({
        utterances: [utt("u1", "A", 0, 6, "one two three four five"), utt("u2", "B", 5, 10, "one two three four five")],
        diarization: [{ speaker: 0, start: 0, end: 6 }, { speaker: 1, start: 5, end: 10 }],
      }, { speakerDisplayNames });
      expect(res.floorPartition.soloBySpeaker.map((s) => s.speaker).sort()).toEqual(expected);
      expect(res.floorPartition.simultaneousSeconds).toBe(1);
      expect(res.totalOverlaps).toBe(1);
    });

    it("does not credit a diarization interval with no speaker to speaker 1", () => {
      const res = buildSpeakingDynamics({
        utterances: [utt("u1", "A", 0, 6, "one two three four five"), utt("u2", "B", 5, 10, "one two three four five")],
        diarization: [{ start: 0, end: 6 }, { speaker: "1", start: 5, end: 10 }, { speaker: "2", start: 9, end: 12 }, { speaker: " ", start: 12, end: 13 }],
      });
      expect(res.floorPartition.soloBySpeaker).toEqual([
        { speaker: "1", seconds: 4, pct: 57 },
        { speaker: "2", seconds: 2, pct: 29 },
      ]);
    });
  });

  // 2026-11-29 follow-up to the fourth review: matched on the raw id like everything else about the marker.
  it("never quotes an unidentified passage as a named speaker's words, even if the marker is given that name", () => {
    const res = buildSpeakingDynamics(
      {
        utterances: [
          { id: "m1", speaker_id: "1", speaker_name: "1", timestamp_start: 0, timestamp_end: 20, text: "A long synthetic turn." },
          { id: "x1", speaker_id: UNATTRIBUTED_SPEAKER, speaker_name: UNATTRIBUTED_SPEAKER, timestamp_start: 5, timestamp_end: 6, text: "Yes." },
          { id: "d1", speaker_id: "2", speaker_name: "2", timestamp_start: 20.1, timestamp_end: 25, text: "A reply." },
        ],
        diarization: [{ speaker: "1", start: 0, end: 20 }, { speaker: "2", start: 5, end: 6.5 }, { speaker: "2", start: 20.1, end: 25 }],
      },
      { speakerDisplayNames: { "1": "Maya", "2": "Devon", [UNATTRIBUTED_SPEAKER]: "Devon" } },
    );
    expect(res.overlaps.map((o) => [o.seconds, o.incomingSpeaker, o.excerpt])).toEqual([[5, "Devon", ""]]);
  });

  it("anchors a merged turn at the fragment where its speaker came in", () => {
    const res = buildSpeakingDynamics(
      {
        utterances: [
          { id: "m1", speaker_id: "1", speaker_name: "1", timestamp_start: 0, timestamp_end: 20, text: "A long synthetic turn." },
          { id: "d1", speaker_id: "2", speaker_name: "2", timestamp_start: 5, timestamp_end: 8, text: "First words in." },
          { id: "d2", speaker_id: "2", speaker_name: "2", timestamp_start: 8.2, timestamp_end: 12, text: "Then more words." },
        ],
      },
      { speakerDisplayNames: { "1": "Maya", "2": "Devon" } },
    );
    expect(res.totalOverlaps).toBe(1);
    expect(res.overlaps[0]).toMatchObject({ id: "ov-d1", utteranceId: "d1", seconds: 5, excerpt: "First words in.", overlapSeconds: 6.8 });
  });

  // 2026-11-29 (fifth review): without diarization the floor partition is built from transcript turns, where an
  // unidentified passage is no one's solo time and its overlap with a real speaker is not known to be two people.
  it("leaves unidentified passages out of the floor partition built from transcript turns", () => {
    const res = buildSpeakingDynamics(
      {
        utterances: [
          { id: "m1", speaker_id: "1", speaker_name: "1", timestamp_start: 0, timestamp_end: 10, text: "A long synthetic turn here." },
          { id: "x1", speaker_id: UNATTRIBUTED_SPEAKER, speaker_name: UNATTRIBUTED_SPEAKER, timestamp_start: 4, timestamp_end: 6, text: "Yes." },
          { id: "d1", speaker_id: "2", speaker_name: "2", timestamp_start: 10.1, timestamp_end: 15, text: "A reply in turn." },
        ],
      },
      { speakerDisplayNames: { "1": "Maya", "2": "Devon" } },
    );
    expect(res.floorPartition.soloBySpeaker.map((s) => [s.speaker, s.seconds])).toEqual([["Maya", 10], ["Devon", 4.9]]);
    expect(res.floorPartition.simultaneousSeconds).toBe(0);
    expect(res.totalOverlaps).toBe(0);
  });
});
