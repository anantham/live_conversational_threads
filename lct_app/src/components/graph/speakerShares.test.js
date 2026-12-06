// Test intent: tests/intent/map-speakers.md. Shares need two known people who hold nine tenths of the time.
import { describe, expect, it } from "vitest";
import { buildSpeakerContributions, shareLabel, sharesToShow } from "./speakerContributions";

const shares = (rows) => sharesToShow(buildSpeakerContributions([{ id: "n", utterance_ids: rows.map((_, i) => `u${i}`) }],
  rows.map(([speaker_id, duration_seconds], i) => ({ id: `u${i}`, speaker_id, duration_seconds }))).get("n"));
const printed = (rows) => shares(rows).map((share) => `${share.id} ${shareLabel(share)}`);

describe("sharesToShow", () => {
  it("gives no shares for one person, nobody, or incomplete timing", () => {
    expect(printed([["Ana", 10]])).toEqual([]);
    expect(printed([[null, 10], [null, 5]])).toEqual([]);
    expect(printed([["Ana", 10], ["Bob", null]])).toEqual([]);
    expect(sharesToShow(undefined)).toEqual([]);
  });
  it("needs nine tenths of the time, and never rescales", () => {
    expect(printed([["Ana", 60], ["Bob", 30], [null, 10]])).toEqual(["Ana 60%", "Bob 30%"]);
    expect(printed([["Ana", 60], ["Bob", 29], [null, 11]])).toEqual([]);
  });
  it("prints a real share that rounds to nothing as <1%", () => {
    expect(printed([["Ana", 1000], ["Bob", 1]])).toEqual(["Ana 100%", "Bob <1%"]);
    expect(shareLabel({ percent: 0, seconds: 0 })).toBe("0%");
  });
});
