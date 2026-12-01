// @vitest-environment node
/*
 * Test intent: who the map shows.
 * - A speaker is drawn only when the app knows who it is: a given name, a source name, or one of at
 *   least two voices that were told apart. Ids of one slice or of nobody are never drawn.
 * - No two people end up with the same words unless they were given the same name.
 * - The reading copy changes speaker fields only, never the map it was made from, and reading a copy
 *   again changes nothing.
 * - The naming list has one entry per voice, under its original id, and no two entries read alike.
 */
import { describe, expect, it } from "vitest";
import { isNobody, readingCopy, speakersToName, speakersToShow, wordsForRow } from "./mapSpeakers";
import { renameArtifactSpeaker } from "./youtubeMedia";

const row = (speaker_id, fields = {}) => ({ speaker_id, text: "Some words.", ...fields });
const typed = (speaker_id, name, fields = {}) =>
  row(speaker_id, { speaker_name: name, speaker_display: name, speaker_source: "human_review", ...fields });
const shown = (rows, nodes) => Object.fromEntries(speakersToShow(rows, nodes));
const shownIds = (...ids) => shown(ids.map((id) => row(id)));
const bundleOf = (utterances, rest = {}) =>
  ({ format: "lct.threads", format_version: 2, utterances, graph_data: [], ...rest });
const labels = (utterances, graph_data = []) => speakersToName({ utterances, graph_data }).map(({ label }) => label);

// A live recording of two people on the M5: one numbering, then slices of their own, then one voice named.
const liveRecording = () => ({
  format: "lct.threads",
  format_version: 2,
  title: "Garden plans",
  full_transcript: "[1] We could plant beans.\n[segment-4:1] And peas.",
  utterances: [
    { id: "u1", speaker_id: "1", speaker_name: "1", speaker_source: "diarization", text: "We could plant beans.", timestamp_start: 0, timestamp_end: 4, words: [{ text: "We", start: 0 }] },
    { id: "u2", speaker_id: "2", speaker_name: "Priya", speaker_display: "Priya", speaker_source: "human_review", text: "And peas.", timestamp_start: 4, timestamp_end: 6 },
    { id: "u3", speaker_id: "segment-4:1", speaker_name: "segment-4:1", text: "Yes.", timestamp_start: 18.4, timestamp_end: 19 },
    { id: "u4", speaker_id: "Speaker not identified", text: "Hm.", timestamp_start: 20, timestamp_end: 21 },
    { id: "u5", text: "Nobody wrote who said this." },
  ],
  graph_data: [[
    { id: "n1", speaker_id: "1", speaker_display: "1", node_name: "Beans", source_turns: [
      { utterance_id: "u1", speaker_id: "1", text: "We could plant beans." },
      { utterance_id: "u3", speaker_id: "segment-4:1", speaker_name: "segment-4:1" },
    ] },
    { id: "n2", speaker_id: "2", speaker_name: "Priya", speaker_display: "Priya", speaker_source: "human_review" },
  ], [{ id: "n3", node_name: "Planting" }]],
  diarization: [
    { start: 0, end: 4, speaker: "1" },
    { start: 4, end: 6, speaker: "2" },
    { start: 18, end: 19, speaker: "segment-4:1" },
    { start: 20, end: 21, speaker: "Speaker not identified" },
  ],
});

describe("isNobody", () => {
  it.each([
    null, undefined, "", "  ", "unknown", "UNKNOWN", "Unknown Speaker", "unidentified", "Unidentified speaker", "Speaker",
    " Speaker not identified ", "segment-3:Speaker not identified", "tracker-2:unknown", "segment-1: UNKNOWN",
  ])("%j is nobody", (id) => expect(isNobody(id)).toBe(true));

  it.each([
    0, 7, "0", "1", "segment-3:1", "segment-001", "Priya Sharma", "Speaker 1", "Unknown Pleasures", "part-3:unknown", false,
  ])("%j is somebody", (id) => expect(isNobody(id)).toBe(false));
});

describe("speakersToShow: who is shown", () => {
  it("shows nobody in a recording with one unnamed voice, however often it was renumbered", () => {
    expect(shownIds("1", "1")).toEqual({});
    expect(shownIds("1", "segment-2:1", "segment-2:2", "tracker-1:1", "tracker-1:2", "Speaker not identified", "", null)).toEqual({});
  });

  it("shows two voices told apart, and still no voice of a slice", () => {
    expect(shownIds("1", "2", "segment-4:1", "tracker-2:3", "Speaker not identified"))
      .toEqual({ 1: "Speaker 1", 2: "Speaker 2" });
  });

  it("reads ids trimmed and numbers as text", () => {
    expect(shownIds(0, "0", " 0 ")).toEqual({});
    expect(shownIds(0, " 1 ")).toEqual({ 0: "Speaker 0", 1: "Speaker 1" });
  });

  it("shows a typed name on any voice, also one of a slice", () => {
    expect(shown([typed("1", "Priya"), row("segment-2:1"), typed("segment-3:1", "Tom"), typed("tracker-1:2", " Ana ")]))
      .toEqual({ 1: "Priya", "segment-3:1": "Tom", "tracker-1:2": "Ana" });
  });

  it("counts a named voice as one of the two told apart", () => {
    expect(shown([row("1"), typed("2", "Priya")])).toEqual({ 1: "Speaker 1", 2: "Priya" });
  });

  it("does not count a named voice of a slice as one of the two", () => {
    expect(shown([row("1"), typed("segment-2:1", "Priya")])).toEqual({ "segment-2:1": "Priya" });
  });

  it("shows a source name as it is and counts it as a voice", () => {
    expect(shownIds("Priya Sharma")).toEqual({ "Priya Sharma": "Priya Sharma" });
    expect(shownIds("Bob", "A")).toEqual({ Bob: "Bob", A: "Speaker A" });
  });

  it("keeps nobody nobody even when somebody typed a name for it", () => {
    expect(shown([typed("Speaker not identified", "Priya"), typed("segment-2:unknown", "Tom"), typed("", "Ana"), row("1")]))
      .toEqual({});
  });

  it("does not read segment-N without a colon as a prefix", () => {
    expect(shownIds("segment-001")).toEqual({ "segment-001": "segment-001" });
  });

  it("takes names from nodes but never shows or counts an id that only nodes have", () => {
    expect(shown([row("1")], [typed("1", "Priya"), typed("2", "Tom")])).toEqual({ 1: "Priya" });
    expect(shown([row("1")], [row("2")])).toEqual({});
  });

  it("skips anything that is not a row", () => {
    const holes = new Array(2);
    for (const nothing of [null, undefined, "rows", 7, {}, holes]) expect(shown(nothing, nothing)).toEqual({});
    expect(shown([null, "1", 5, [row("9")], holes, row("1"), row("2")], null)).toEqual({ 1: "Speaker 1", 2: "Speaker 2" });
  });
});

describe("speakersToShow: given names", () => {
  it.each([["its own id", "1"], ["a machine form", "SPEAKER_00"], ["a number", "7"]])(
    "takes a typed name as it is, even %s", (_, name) => expect(shown([typed("1", name)])).toEqual({ 1: name }),
  );

  it.each(["Unknown", "Speaker not identified", "segment-2:1"])("does not take %s for anybody's name, even typed", (name) => {
    expect(shown([typed("1", name)])).toEqual({});
  });

  it("takes the passages inside the nodes when a map has no passages of its own", () => {
    expect(shown([], [[{ id: "n1", source_turns: [row("Priya"), row("segment-1:1")] }]])).toEqual({ Priya: "Priya" });
  });

  it("takes the typed display name when the typed name is blank", () => {
    expect(shown([typed("1", "Priya", { speaker_name: "  " })])).toEqual({ 1: "Priya" });
  });

  it.each(["1", " 1 ", "  ", "unknown", "Speaker not identified", "segment-2:Priya", "Speaker 4", "SPEAKER_00", "spk_1", "B", "a1b2c3d4e5f6a7b8"])(
    "does not take %j that nobody typed as a name", (name) =>
      expect(shown([row("1", { speaker_name: name, speaker_display: name })])).toEqual({}),
  );

  it("takes the first usable untyped name, trimmed", () => {
    expect(shown([row("1", { speaker_name: "Speaker 1", speaker_display: " Priya " })])).toEqual({ 1: "Priya" });
    expect(shown([row("1", { speaker_name: "Priya", speaker_display: "P. S." })])).toEqual({ 1: "Priya" });
  });

  it("prefers an untyped name over the source name", () => {
    expect(shown([row("priya.s", { speaker_name: "Priya Sharma" })])).toEqual({ "priya.s": "Priya Sharma" });
  });

  it("lets the last passage win, a typed name beat an untyped one, and passages beat nodes", () => {
    const untyped = (name) => row("1", { speaker_name: name });
    expect(shown([untyped("Ana"), untyped("Priya")])).toEqual({ 1: "Priya" });
    expect(shown([typed("1", "Ana"), typed("1", "Priya"), untyped("Tom")])).toEqual({ 1: "Priya" });
    expect(shown([untyped("Ana")], [untyped("Tom")])).toEqual({ 1: "Ana" });
    expect(shown([typed("1", "Ana")], [typed("1", "Tom")])).toEqual({ 1: "Ana" });
    expect(shown([untyped("Ana")], [typed("1", "Tom")])).toEqual({ 1: "Tom" });
  });
});

describe("speakersToShow: words for voices without a name", () => {
  it.each([
    ["1", "Speaker 1"], ["007", "Speaker 7"], ["0", "Speaker 0"], ["000", "Speaker 0"],
    ["9007199254740993", "Speaker 9007199254740993"], ["A", "Speaker A"], ["S2", "Speaker S2"], ["s2", "Speaker S2"],
    ["SPEAKER_00", "Speaker 1"], ["SPEAKER_9", "Speaker 10"], ["spk_1", "Speaker 2"], ["SPK-0", "Speaker 1"], ["spk7", "Speaker 8"],
    ["Speaker 1", "Speaker 1"], ["speaker-2", "Speaker 2"], ["speaker_01", "Speaker 1"], ["SPEAKER 3", "Speaker 3"],
    ["Speaker4", "Speaker 4"], ["speaker b", "Speaker B"], ["SPEAKER_A", "Speaker A"], ["speaker-0", "Speaker 0"],
  ])("%s is %s beside another voice, and not shown alone", (id, words) => {
    expect(shownIds(id, "Bob")).toEqual({ [id]: words, Bob: "Bob" });
    expect(shownIds(id)).toEqual({});
  });

  it.each(["a1b2c3d4e5f6a7b8", "spaces_AbC-dEf_0123456789", "00000000-0000-4000-8000-000000000000"])(
    "%s is a code: it takes the lowest number", (id) => {
      expect(shownIds(id, "Bob")[id]).toBe("Speaker 1");
      expect(shownIds(id)).toEqual({});
    },
  );

  it.each(["b", "Speaker  1", "Speaker AB", "spk 1", "S2x", "abcdefghijklmnop", "a1b2c3d4e5f6a7b", "Room 12 at the library"])(
    "%j is a name that came with the source", (id) => expect(shownIds(id)).toEqual({ [id]: id }),
  );

  it("gives a voice whose words are taken the lowest free number, after every voice that has its own", () => {
    expect(shownIds("SPEAKER_00", "1", "2", "a1b2c3d4e5f6a7b8", "4"))
      .toEqual({ SPEAKER_00: "Speaker 1", 1: "Speaker 3", 2: "Speaker 2", a1b2c3d4e5f6a7b8: "Speaker 5", 4: "Speaker 4" });
  });

  it("numbers codes in the order they first appear", () => {
    expect(shownIds("code-code-code-9", "code-code-code-1", "code-code-code-9"))
      .toEqual({ "code-code-code-9": "Speaker 1", "code-code-code-1": "Speaker 2" });
  });

  it("never gives a voice the words of somebody with a name, wherever that name appears", () => {
    expect(shown([row("1"), typed("2", "Speaker 1")])).toEqual({ 1: "Speaker 2", 2: "Speaker 1" });
    expect(shown([row("1"), row("Bob"), typed("segment-9:1", "Speaker 1")]))
      .toEqual({ 1: "Speaker 2", Bob: "Bob", "segment-9:1": "Speaker 1" });
    expect(shownIds("S2", "Speaker S2")).toEqual({ S2: "Speaker 1", "Speaker S2": "Speaker S2" });
  });

  it("never gives a voice the words that a passage without an id is drawn with", () => {
    expect(shown([row("1"), row("2"), typed("", "Speaker 1")])).toEqual({ 1: "Speaker 3", 2: "Speaker 2" });
  });

  it("makes voices with the same given name one person, also with a source name", () => {
    expect(shown([typed("1", "Bob"), typed("segment-2:1", "Bob"), row("Bob"), row("2")]))
      .toEqual({ 1: "Bob", "segment-2:1": "Bob", Bob: "Bob", 2: "Speaker 2" });
  });
});

describe("readingCopy", () => {
  it("draws the words in passages, nodes, source turns and diarization, and changes nothing else", () => {
    expect(readingCopy(liveRecording())).toEqual({
      format: "lct.threads",
      format_version: 2,
      title: "Garden plans",
      full_transcript: "[1] We could plant beans.\n[segment-4:1] And peas.",
      all_voices_shown: false,
      utterances: [
        { id: "u1", speaker_id: "Speaker 1", speaker_name: "Speaker 1", text: "We could plant beans.", timestamp_start: 0, timestamp_end: 4, words: [{ text: "We", start: 0 }] },
        { id: "u2", speaker_id: "Priya", speaker_name: "Priya", speaker_display: "Priya", speaker_source: "human_review", text: "And peas.", timestamp_start: 4, timestamp_end: 6 },
        { id: "u3", speaker_id: null, speaker_name: null, text: "Yes.", timestamp_start: 18.4, timestamp_end: 19 },
        { id: "u4", speaker_id: null, text: "Hm.", timestamp_start: 20, timestamp_end: 21 },
        { id: "u5", speaker_id: null, text: "Nobody wrote who said this." },
      ],
      graph_data: [[
        { id: "n1", speaker_id: "Speaker 1", speaker_display: "Speaker 1", node_name: "Beans", source_turns: [
          { utterance_id: "u1", speaker_id: "Speaker 1", text: "We could plant beans." },
          { utterance_id: "u3", speaker_id: null, speaker_name: null },
        ] },
        { id: "n2", speaker_id: "Priya", speaker_name: "Priya", speaker_display: "Priya", speaker_source: "human_review" },
      ], [{ id: "n3", node_name: "Planting" }]],
      diarization: [
        { start: 0, end: 4, speaker: "Speaker 1" },
        { start: 4, end: 6, speaker: "Priya" },
        { start: 18, end: 19, speaker: "" },
        { start: 20, end: 21, speaker: "" },
      ],
    });
  });

  it("draws a name typed on a voice of a slice everywhere that voice is", () => {
    const copy = readingCopy(renameArtifactSpeaker(liveRecording(), "segment-4:1", "Tom"));
    expect(copy.utterances[2]).toMatchObject({ speaker_id: "Tom", speaker_name: "Tom", speaker_source: "human_review" });
    expect(copy.graph_data[0][0].source_turns[1].speaker_id).toBe("Tom");
    expect(copy.diarization[2].speaker).toBe("Tom");
    expect(copy.all_voices_shown).toBe(true);
  });

  it("handles a flat graph and keeps what is not a row", () => {
    const copy = readingCopy(bundleOf([null, row("1"), row("2")], { graph_data: [null, { id: "n1", speaker_id: "2" }], diarization: null }));
    expect(copy.utterances[0]).toBeNull();
    expect(copy.graph_data).toEqual([null, { id: "n1", speaker_id: "Speaker 2" }]);
    expect(copy.diarization).toBeNull();
  });

  it("takes names that only a nested node has", () => {
    expect(readingCopy(bundleOf([row("1")], { graph_data: [[typed("1", "Priya")]] })).utterances[0].speaker_id).toBe("Priya");
  });

  it("draws nobody for a node whose unnamed voice has no passage", () => {
    expect(readingCopy(bundleOf([row("Bob")], { graph_data: [row("9", { id: "n1", speaker_name: null, speaker_display: null })] })).graph_data[0])
      .toEqual({ id: "n1", text: "Some words.", speaker_id: null, speaker_name: null, speaker_display: null });
  });

  it("gives a passage without an id its own name, and does not make it a voice that is hidden", () => {
    const copy = readingCopy(bundleOf([row("", { speaker_name: "Priya" }), row(null, { speaker_name: "Speaker 3" }), typed(undefined, "Tom")]));
    expect(copy.utterances.map((entry) => entry.speaker_id)).toEqual(["Priya", null, "Tom"]);
    expect(copy.utterances.map((entry) => entry.speaker_source)).toEqual([undefined, undefined, "human_review"]);
    expect(copy.all_voices_shown).toBe(true);
  });

  it("keeps human_review only where the words are a typed name", () => {
    const blank = row("1", { speaker_name: "", speaker_source: "human_review" });
    const sources = (utterances) => readingCopy(bundleOf(utterances)).utterances.map((entry) => entry.speaker_source);
    expect(sources([blank, row("2")])).toEqual([undefined, undefined]);
    expect(sources([typed("1", "Priya"), row("1", { speaker_source: "diarization" })])).toEqual(["human_review", undefined]);
    expect(sources([typed("Speaker not identified", "Priya")])).toEqual([undefined]);
  });

  it.each([
    ["all shown", [row("1"), row("2"), row("Speaker not identified"), row("")], true],
    ["one voice only", [row("1")], false],
    ["a voice of a slice", [row("1"), row("2"), row("tracker-1:1")], false],
    ["no passages", [], true],
  ])("says whether all voices are shown: %s", (_, utterances, expected) =>
    expect(readingCopy(bundleOf(utterances)).all_voices_shown).toBe(expected));

  it("returns null and undefined as they are, and the same copy for the same map", () => {
    expect(readingCopy(null)).toBeNull();
    expect(readingCopy(undefined)).toBeUndefined();
    const map = liveRecording();
    expect(readingCopy(map)).toBe(readingCopy(map));
  });

  it("does not throw on a map whose parts are missing or malformed", () => {
    for (const part of [undefined, null, "x", 5, {}, [null, 5, "x", [], [null]]]) {
      expect(() => readingCopy({ utterances: part, graph_data: part, diarization: part })).not.toThrow();
      expect(() => speakersToName({ utterances: part, graph_data: part })).not.toThrow();
    }
  });

  it.each([
    ["a hidden voice", [row("1")]],
    ["a typed nobody word", [typed("1", "Unknown"), row("2")]],
    ["a typed name like a slice id", [typed("1", "segment-3:2"), row("2")]],
    ["names that swap numbers", [typed("1", "Speaker 2"), typed("2", "Speaker 1"), row("3")]],
    ["a count from zero", [row("SPEAKER_00"), row("SPEAKER_01")]],
  ])("reading a copy again changes nothing: %s", (_, utterances) => {
    const graph_data = [{ id: "n1", speaker_id: "", speaker_name: "Ana", source_turns: [{ speaker_id: null, speaker_name: "Ana" }] }];
    const copy = readingCopy(bundleOf(utterances, { graph_data }));
    expect(readingCopy(copy)).toBe(copy);
    // The outline reads the passages of a copy again.
    expect(copy.utterances.map((entry) => wordsForRow(entry, speakersToShow(copy.utterances)))).toEqual(copy.utterances.map((entry) => entry.speaker_id));
  });

  it("shares nothing that a change to the copy could reach", () => {
    const map = liveRecording();
    const copy = readingCopy(map);
    copy.utterances[0].words[0].text = "changed";
    copy.graph_data[0][0].source_turns[0].text = "changed";
    copy.graph_data[0].push({ id: "n9" });
    copy.diarization[0].start = 99;
    copy.utterances.reverse();
    expect(map).toEqual(liveRecording());
  });
});

describe("readingCopy of names and voices outside the passages", () => {
  it("keeps a name that only nodes and their turns carry, and hides a bare voice that no passage has", () => {
    const { graph_data: [node, other] } = readingCopy(bundleOf([row(null), row("SPEAKER_00", { speaker_name: "Ann" })], { graph_data: [
      { id: "n1", speaker_id: "Priya Sharma", source_turns: [{ speaker_id: "Ann", speaker_display: "Ann" }, { speaker_id: "SPEAKER_07" }] },
      { id: "n2", speaker_id: "segment-9:1" },
    ] }));
    expect([node.speaker_id, ...node.source_turns.map((turn) => turn.speaker_id), other.speaker_id]).toEqual(["Priya Sharma", "Ann", null, null]);
  });

  it("does not say all voices are shown when the diarization has one that no passage has", () => {
    const passages = [row("Ana"), row("Bob")];
    expect(readingCopy(bundleOf(passages, { diarization: [{ speaker: "3", start: 0, end: 6 }] })).all_voices_shown).toBe(false);
    expect(readingCopy(bundleOf(passages, { diarization: [{ speaker: "Ana", start: 0, end: 6 }, { speaker: "" }] })).all_voices_shown).toBe(true);
  });

  it("names a voice in every spelling of its id, and one whose id is 0", () => {
    const named = (ids) => renameArtifactSpeaker(bundleOf(ids.map((id) => row(id))), ids[0], "Priya").utterances.map((entry) => entry.speaker_name);
    expect(named([1, "1", " 1"])).toEqual(["Priya", "Priya", "Priya"]);
    expect(named([0, 1])).toEqual(["Priya", undefined]);
  });

  it.each(["segment-1:", "SPEAKER_UNKNOWN"])("takes %s for nobody", (id) => expect(isNobody(id)).toBe(true));

  it("lists thousands of slices without stalling", () => {
    const started = performance.now();
    expect(new Set(labels(Array.from({ length: 8000 }, (_, i) => row(`segment-${i}:1`)))).size).toBe(8000);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe("speakersToName", () => {
  it("lists every voice once, in order, under its original id, without nobody", () => {
    expect(speakersToName(bundleOf([
      row("Speaker not identified"), row(" 2 "), row("1"), row("segment-3:unknown"), row("2"), typed("", "Ana"), row(0),
    ]))).toEqual([{ id: " 2 ", label: "Speaker 2" }, { id: "1", label: "Speaker 1" }, { id: 0, label: "Speaker 0" }]);
    expect(speakersToName(null)).toEqual([]);
  });

  it("labels given names, shown voices and hidden voices", () => {
    expect(labels([
      typed("1", "Priya"), row("2"),
      row("segment-4:1", { text: "  so the thing I\nkeep coming back to ", timestamp_start: 18.4 }),
      row("segment-4:2", { text: "one two three four five", timestamp_start: 3661 }),
      row("segment-5:1", { text: "No time here." }),
      row("segment-5:2", { text: " ", timestamp_start: 0 }),
      row("segment-6:1", { text: "" }),
    ])).toEqual(["Priya", "Speaker 2", "0:18 “so the thing I keep…”", "1:01:01 “one two three four five”", "“No time here.”", "0:00", "Voice 7"]);
  });

  it("describes a hidden voice by its first passage only", () => {
    expect(labels([row("segment-4:1", { text: "First." }), row("segment-4:1", { text: "Second.", timestamp_start: 30 })]))
      .toEqual(["“First.”"]);
  });

  it("calls the only unnamed voice everyone who spoke", () => {
    expect(labels([row("1"), row("1"), row("Speaker not identified")])).toEqual(["Everyone who spoke"]);
    expect(labels([row("segment-2:1", { timestamp_start: 5 })])).toEqual(["0:05 “Some words.”"]);
    expect(labels([row("1", { timestamp_start: 2 }), row("segment-2:1", { timestamp_start: 5 })]))
      .toEqual(["0:02 “Some words.”", "0:05 “Some words.”"]);
    expect(labels([typed("1", "Priya")])).toEqual(["Priya"]);
    expect(labels([row("Bob")])).toEqual(["Bob"]);
  });

  it("takes a name that only a node has", () => expect(labels([row("1")], [[typed("1", "Priya")]])).toEqual(["Priya"]));

  it("tells two voices with the same given name apart by their first timed passage", () => {
    expect(labels([
      typed("1", "Priya"), typed("1", "Priya", { timestamp_start: 65 }), typed("segment-2:1", "Priya", { timestamp_start: 80 }),
      typed("segment-3:1", "Priya"), typed("2", "Tom", { timestamp_start: 90 }),
    ])).toEqual(["Priya (1:05)", "Priya (1:20)", "Priya", "Tom"]);
  });

  it("numbers whatever still reads alike", () => {
    const same = { text: "Yes.", timestamp_start: 5 };
    expect(labels([row("segment-1:1", same), row("segment-1:2", same), row("segment-1:3", same)]))
      .toEqual(["0:05 “Yes.”", "0:05 “Yes.” (2)", "0:05 “Yes.” (3)"]);
    expect(labels([typed("1", "Bob"), row("Bob")])).toEqual(["Bob", "Bob (2)"]);
    expect(labels([typed("1", "Ana (2)"), typed("2", "Ana"), row("Ana"), typed("3", "Ana")])).toHaveLength(4);
    expect(new Set(labels([typed("1", "Ana (2)"), typed("2", "Ana"), row("Ana"), typed("3", "Ana")])).size).toBe(4);
  });
});

describe("any map (seeded)", () => {
  // Kinds are stated here, so that what is expected does not depend on the code under test.
  const VOICES = [
    ...["1", "2", "007", "A", "S2", "s2", "SPEAKER_00", "SPEAKER_01", "spk_1", "Speaker 1", "Speaker 2", "speaker b", 0, " 3 ",
      "code-code-code-1", "code-code-code-2"].map((id) => [id, "machine"]),
    ...["Priya", "Bob", "Speaker S2"].map((id) => [id, "name"]),
    ...["segment-1:1", "segment-2:1", "tracker-1:2", "segment-3:Bob"].map((id) => [id, "prefixed"]),
    ...["", null, undefined, "unknown", "Speaker not identified", "segment-4:Speaker not identified"].map((id) => [id, "nobody"]),
  ];
  const kindOf = new Map(VOICES.map(([id, kind]) => [String(id ?? "").trim(), kind]));
  const UNTYPED = ["Priya", "Bob", "Speaker S2", "Ana", "Speaker 3", "unknown", "segment-9:1", "  ", null];
  const TYPED = ["Priya", "Speaker 1", "Speaker 2", "7", " Ana "];

  function random(seed) {
    let state = seed * 7919 + 13;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let value = Math.imul(state ^ (state >>> 15), 1 | state);
      value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
      return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
    };
  }

  function makeBundle(seed) {
    const next = random(seed);
    const pick = (list) => list[Math.floor(next() * list.length)];
    const pool = Array.from({ length: 1 + Math.floor(next() * 7) }, () => pick(VOICES)[0]);
    const voice = (fields) => {
      const entry = { ...fields };
      const id = pick(pool);
      if (id !== undefined) entry.speaker_id = id;
      const chance = next();
      if (chance < 0.15) Object.assign(entry, { speaker_name: pick(TYPED), speaker_source: "human_review" });
      else if (chance < 0.35) entry.speaker_name = pick(UNTYPED);
      else if (chance < 0.45) Object.assign(entry, { speaker_display: pick(UNTYPED), speaker_source: "diarization" });
      return entry;
    };
    const list = (length, make) => Array.from({ length: Math.floor(next() * length) }, (_, index) => make(index));
    const utterances = list(12, (index) => next() < 0.05 ? null : voice({
      id: `u${index}`,
      text: pick(["Yes.", "We could plant some beans here.", "", " "]),
      ...(next() < 0.7 ? { timestamp_start: index * 4, timestamp_end: index * 4 + 3 } : {}),
      words: [{ text: "Yes" }],
    }));
    const node = (index) => voice({ id: `n${index}`, source_turns: list(3, () => voice({ utterance_id: "u0" })) });
    const nodes = list(5, node);
    if (!utterances.some(Boolean)) utterances.push(voice({ id: "u", text: "Yes." }));
    return bundleOf(utterances, {
      graph_data: next() < 0.5 ? nodes : [nodes, []],
      ...(next() < 0.7 ? { diarization: list(4, (index) => ({ start: index, end: index + 1, speaker: pick(pool) ?? null })) } : {}),
    });
  }

  function freeze(value) {
    if (value !== null && typeof value === "object") {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }

  const seeds = Array.from({ length: 300 }, (_, seed) => seed);
  const eachMap = (check) => seeds.forEach((seed) => {
    try {
      check(makeBundle(seed), makeBundle(seed));
    } catch (error) {
      error.message = `seed ${seed}: ${error.message}`;
      throw error;
    }
  });
  const rowsOf = (map) => map.utterances.filter(Boolean);
  const idOf = (entry) => String(entry.speaker_id ?? "").trim();
  const usableNames = (entry) => {
    const names = [entry.speaker_name, entry.speaker_display].map((name) => (name ?? "").trim()).filter(Boolean);
    return entry.speaker_source === "human_review"
      ? names : names.filter((name) => ["Priya", "Bob", "Speaker S2", "Ana"].includes(name) && name !== idOf(entry));
  };

  it("shows exactly the voices the rules allow", () => {
    eachMap((map) => {
      const ids = [...new Set(rowsOf(map).map(idOf))];
      const entries = [...rowsOf(map), ...map.graph_data.flat()];
      const apart = ids.filter((id) => ["machine", "name"].includes(kindOf.get(id))).length >= 2;
      const expected = ids.filter((id) => {
        const kind = kindOf.get(id);
        if (kind === "nobody") return false;
        return kind === "name" || (kind === "machine" && apart)
          || entries.some((entry) => idOf(entry) === id && usableNames(entry).length);
      });
      const result = speakersToShow(map.utterances, map.graph_data.flat());
      expect([...result.keys()].sort()).toEqual(expected.sort());
    });
  });

  it("never gives an unnamed voice words that somebody else has", () => {
    eachMap((map) => {
      const entries = [...rowsOf(map), ...map.graph_data.flat()];
      const result = [...speakersToShow(map.utterances, map.graph_data.flat())];
      for (const [id, words] of result) {
        const unnamed = kindOf.get(id) === "machine" && !entries.some((entry) => idOf(entry) === id && usableNames(entry).length);
        if (!unnamed) continue;
        expect(words).toMatch(/^Speaker (\d+|[A-Z]|S\d+)$/);
        expect(result.filter(([, other]) => other === words)).toEqual([[id, words]]);
      }
    });
  });

  it("never changes its input", () => {
    eachMap((map, same) => {
      freeze(map);
      speakersToShow(map.utterances, map.graph_data.flat());
      readingCopy(map);
      speakersToName(map);
      expect(map).toEqual(same);
    });
  });

  it("gives the same copy when a copy is read again", () => {
    eachMap((map) => {
      const copy = readingCopy(map);
      expect(readingCopy(copy)).toBe(copy);
    });
  });

  it("keeps order and every field that is not about the speaker", () => {
    const rest = (entry) => {
      if (Array.isArray(entry)) return entry.map(rest);
      if (entry === null || typeof entry !== "object") return entry;
      const kept = Object.entries(entry).filter(([key]) =>
        !["speaker_id", "speaker_name", "speaker_display", "speaker_source", "speaker", "all_voices_shown"].includes(key));
      return Object.fromEntries(kept.map(([key, value]) => [key, rest(value)]));
    };
    eachMap((map) => expect(rest(readingCopy(map))).toEqual(rest(map)));
  });

  it("draws in every row what speakersToShow says, and one value per row", () => {
    eachMap((map) => {
      const result = speakersToShow(map.utterances, map.graph_data.flat());
      const copy = readingCopy(map);
      map.utterances.forEach((entry, index) => {
        const drawn = copy.utterances[index];
        if (!entry) return expect(drawn).toBe(entry);
        const words = idOf(entry) ? result.get(idOf(entry)) ?? null : usableNames(entry)[0] ?? null;
        expect(drawn.speaker_id).toBe(words);
        for (const field of ["speaker_name", "speaker_display"]) {
          expect(drawn[field]).toBe(field in entry ? words : undefined);
        }
      });
      expect(copy.diarization?.map(({ speaker }) => speaker))
        .toEqual(map.diarization?.map(({ speaker }) => result.get(String(speaker ?? "").trim()) ?? ""));
    });
  });

  it("names every voice once and never twice alike", () => {
    eachMap((map) => {
      const list = speakersToName(map);
      const voices = [...new Set(rowsOf(map).map(idOf))].filter((id) => kindOf.get(id) !== "nobody");
      expect(list.map(({ id }) => String(id).trim())).toEqual(voices);
      expect(new Set(list.map(({ label }) => label)).size).toBe(list.length);
    });
  });
});
