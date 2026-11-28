import { describe, expect, it } from "vitest";
import { buildSpeakingDynamics } from "./speakingDynamicsModel";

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
});
