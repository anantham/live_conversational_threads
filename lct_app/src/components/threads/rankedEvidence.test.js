// Test intent: lct_app/tests/intent/ranked-evidence.md
import { describe, expect, it } from "vitest";
import { buildSpatialLandscape } from "./spatialLandscapeModel";
import { rankNodeEvidence } from "./rankedEvidence";
import { deriveParentEvidence } from "../../services/cloud/parentEvidence";
import { buildSpeakerDisplayNames } from "../../services/speakerDisplay";

const line = (id, text, extra = {}) => ({ id, speaker_id: "s1", speaker_name: "Mirela", timestamp_start: Number(id.slice(1)) * 10, text, ...extra });
const rank = (nodes, utterances, id, options) => rankNodeEvidence(id, buildSpatialLandscape(nodes, { utterances }), options);
const texts = (result) => result.map((l) => l.text);

describe("rankNodeEvidence", () => {
  it("shows nothing for a node that cites only filler, and never shows filler lines", () => {
    const utterances = [
      line("u1", "Yeah."), line("u2", "Right, garden."), line("u3", "um uh garden budget yes ok"),
      line("u10", "The shared garden needs a budget we can all agree to fund"),
    ];
    expect(rank([{ id: "n", node_name: "Garden", summary: "Garden budget", source_ref: { utterance_ids: ["u1", "u2", "u3"] } }], utterances, "n")).toEqual([]);
    // u3 mentions both summary words but has only four content words once fillers are dropped.
    const result = rank([{ id: "n", node_name: "Garden", summary: "Garden budget", source_ref: { utterance_ids: ["u1", "u2", "u3", "u10"] } }], utterances, "n");
    expect(texts(result)).toEqual(["The shared garden needs a budget we can all agree to fund"]);
  });

  it("puts a core topic's line ahead of an aside's line that shares more summary words", () => {
    const utterances = [
      line("u1", "We keep talking about the garden budget and the garden tools and garden plots"),
      line("u10", "What matters most is that neighbours decide together who looks after it"),
    ];
    const nodes = [
      { id: "arc", node_name: "Community garden", summary: "Planning the garden budget and tools", source_ref: { utterance_ids: [] } },
      { id: "aside", parent_id: "arc", salience: "aside", node_name: "Tangent", summary: "Tangent", source_ref: { utterance_ids: ["u1"] } },
      { id: "core", parent_id: "arc", salience: "core", node_name: "Shared care", summary: "Care", source_ref: { utterance_ids: ["u10"] } },
    ];
    const [first] = rank(nodes, utterances, "arc", { limit: 1 });
    expect(first.text).toMatch(/neighbours decide together/);
    expect(first.salience).toBe("core");
  });

  it("inherits salience from the topic above a cited chunk", () => {
    const utterances = [
      line("u1", "This tangent about the weather in the garden went on for quite a while"),
      line("u10", "The garden plan is that everyone gets a plot and shares the tools"),
    ];
    const nodes = [
      { id: "topicA", salience: "aside", node_name: "Weather", summary: "Weather", source_ref: { utterance_ids: [] } },
      { id: "topicB", salience: "core", node_name: "Plan", summary: "Plan", source_ref: { utterance_ids: [] } },
      { id: "arc", node_name: "Garden", summary: "garden", source_ref: { utterance_ids: [] } },
      { id: "chunkA", parent_id: "topicA", source_ref: { utterance_ids: ["u1"] } },
      { id: "chunkB", parent_id: "topicB", source_ref: { utterance_ids: ["u10"] } },
    ];
    // The arc parents both topics; chunks inherit their topic's salience.
    nodes[0].parent_id = "arc"; nodes[1].parent_id = "arc";
    expect(rank(nodes, utterances, "arc", { limit: 1 })[0].text).toMatch(/everyone gets a plot/);
  });

  it("lets summary overlap decide on a map without salience, and gives an uncited upper node its descendants' lines", () => {
    // Same length, neither shares a title word; only u10 shares summary words, and it comes later.
    const utterances = [
      line("u1", "I spent the whole morning reading about something else entirely, really"),
      line("u10", "Collecting rainwater would carry everyone through those long dry months"),
    ];
    const nodes = [
      { id: "arc", node_name: "Watering plan", summary: "Rainwater collection for dry months", source_ref: { utterance_ids: [] } },
      { id: "a", parent_id: "arc", source_ref: { utterance_ids: ["u1"] } },
      { id: "b", parent_id: "arc", source_ref: { utterance_ids: ["u10"] } },
    ];
    const result = rank(nodes, utterances, "arc", { limit: 1 });
    expect(result).toHaveLength(1);
    expect(result[0].utteranceId).toBe("u10");
  });

  it("gives a line cited by both an aside and a core topic the core rank", () => {
    const utterances = [
      line("u1", "We keep talking about the garden budget and the garden tools and plots"),
      line("u10", "Somebody should probably water the tomatoes before it gets dark tonight"),
    ];
    const nodes = [
      { id: "arc", node_name: "Garden", summary: "garden budget tools plots", source_ref: { utterance_ids: [] } },
      { id: "z-aside", parent_id: "arc", salience: "aside", source_ref: { utterance_ids: ["u1"] } },
      { id: "other", parent_id: "arc", salience: "supporting", source_ref: { utterance_ids: ["u10"] } },
      { id: "a-core", parent_id: "arc", salience: "core", source_ref: { utterance_ids: ["u1"] } },
    ];
    // Ids chosen so the walk meets the aside citer first: the result must not depend on visit order.
    const [first] = rank(nodes, utterances, "arc", { limit: 1 });
    expect(first).toMatchObject({ utteranceId: "u1", salience: "core" });
  });

  it("offers exactly the lines the card's passages open to when citations sit at several tiers", () => {
    const utterances = ["u1", "u2", "u3", "u4", "u5", "u6"].map((id) => line(id, `a long enough line called ${id} about the shared garden plans`));
    const nodes = [
      { id: "arc", node_name: "Garden", summary: "garden", source_ref: { utterance_ids: [] } },
      { id: "theme", parent_id: "arc", source_ref: { utterance_ids: ["u1", "u2"] } },
      { id: "topic", parent_id: "theme", source_ref: { utterance_ids: ["u3"] } },
      { id: "bare", parent_id: "arc", source_ref: { utterance_ids: [] } },
      { id: "chunk", parent_id: "bare", source_ref: { utterance_ids: ["u5", "u6"] } },
    ];
    const landscape = buildSpatialLandscape(nodes, { utterances });
    const opened = landscape.sourceVisitsById.get("arc").flatMap((visit) => {
      const from = landscape.utteranceIndex.get(visit.startUtteranceId);
      const to = landscape.utteranceIndex.get(visit.endUtteranceId);
      return utterances.slice(from, to + 1).map((u) => u.id);
    });
    const ranked = rankNodeEvidence("arc", landscape, { limit: 99 }).map((l) => l.utteranceId);
    expect(ranked).toEqual(opened);
    expect(ranked).toEqual(["u1", "u2", "u5", "u6"]);
  });

  it("keeps topic salience on a generated arc, whose citations repeat its topics'", () => {
    const utterances = [
      line("u1", "We keep talking about the garden budget and the garden tools and plots"),
      line("u10", "What matters most is that neighbours decide together who looks after it"),
    ];
    const generated = deriveParentEvidence({ nodes: [
      { id: "arc", semantic_level: 5, node_name: "Community garden", summary: "Planning the garden budget and tools", source_ref: { utterance_ids: [] } },
      { id: "aside", semantic_level: 3, parent_id: "arc", salience: "aside", source_ref: { utterance_ids: ["u1"] } },
      { id: "core", semantic_level: 3, parent_id: "arc", salience: "core", source_ref: { utterance_ids: ["u10"] } },
    ] }).nodes;
    expect(generated[0].source_ref.utterance_ids).toEqual(["u1", "u10"]);
    const [first] = rank(generated, utterances, "arc", { limit: 1 });
    expect(first).toMatchObject({ utteranceId: "u10", salience: "core" });
  });

  it("reads legacy top-level citations, as the card's passages do", () => {
    const utterances = [line("u1", "Rainwater collection would keep the garden watered through the summer")];
    const nodes = [{ id: "n", node_name: "Rain", summary: "rainwater", source_ref: { utterance_ids: [] }, utterance_ids: ["u1"] }];
    expect(rank(nodes, utterances, "n").map((l) => l.utteranceId)).toEqual(["u1"]);
    // A modern list holding only invalid ids must not hide valid legacy ones.
    for (const invalid of [[null], [""], ["   "]]) {
      const invalidModern = [{ ...nodes[0], source_ref: { utterance_ids: invalid } }];
      expect(rank(invalidModern, utterances, "n").map((l) => l.utteranceId)).toEqual(["u1"]);
    }
  });

  it("names speakers from the viewer's display-name Map, and renders only string names", () => {
    const utterances = [
      { id: "u1", speaker_id: "s1", speaker_name: "Asha", timestamp_start: 1, text: "Hi." },
      { id: "u2", speaker_id: "s1", timestamp_start: 2, text: "Rainwater collection would keep the garden watered through the summer" },
      { id: "u3", speaker_id: "s2", speaker_name: { toString: null }, timestamp_start: 3, text: "And the shared tools would live in the shed by the gate" },
    ];
    const names = buildSpeakerDisplayNames({ utterances });
    expect(names).toBeInstanceOf(Map);
    const result = rank([{ id: "n", node_name: "Garden", summary: "", source_ref: { utterance_ids: ["u2", "u3"] } }], utterances, "n", { speakerDisplayNames: names });
    expect(result.map((l) => l.speaker)).toEqual(["Asha", "s2"]);
  });

  it("counts words as the generation side does", () => {
    const utterances = [
      line("u1", "Yeah, that’s all I’d say."),
      line("u2", "Yeah, that's all I'd say."),
      line("u3", "one two three four five 🎉"),
      line("u4", "um uh one two three four five"),
    ];
    const nodes = [{ id: "n", node_name: "Words", summary: "", source_ref: { utterance_ids: ["u1", "u2", "u3", "u4"] } }];
    // Contractions are one word (five words: dropped); an emoji is a word (six: kept); fillers are not.
    expect(rank(nodes, utterances, "n").map((l) => l.utteranceId)).toEqual(["u3"]);
  });

  it("folds plurals and counts two-letter title terms, even against transcript order", () => {
    const pair = (match) => [
      line("u1", "the weather part is what this whole conversation kept coming back to"),
      line("u10", `the ${match} part is what this whole conversation kept coming back to`),
    ];
    const top = (title, match) => rank([{ id: "n", node_name: title, summary: "", source_ref: { utterance_ids: ["u1", "u10"] } }], pair(match), "n", { limit: 1 })[0].utteranceId;
    expect(top("AI", "AI")).toBe("u10");
    expect(top("Rate", "rates")).toBe("u10");
    expect(top("House", "houses")).toBe("u10");
    expect(top("Class", "classes")).toBe("u10");
    expect(top("Story", "stories")).toBe("u10");
    expect(top("Bus", "buses")).toBe("u10");
    expect(top("Status", "statuses")).toBe("u10");
    expect(top("Alias", "aliases")).toBe("u10");
    expect(top("Boxes", "box")).toBe("u10");
  });

  it("does not fold a plural into an unrelated shorter word, and ignores term order", () => {
    const pair = (match) => [
      line("u1", `the ${match} part is what this whole conversation kept coming back to`),
      line("u10", "the weather part is what this whole conversation kept coming back to"),
    ];
    const top = (title, match) => rank([{ id: "n", node_name: title, summary: "", source_ref: { utterance_ids: ["u1", "u10"] } }], pair(match), "n", { limit: 1 })[0];
    // A match would put u1 first anyway (transcript order), so compare overlap through a later rival.
    const rival = (title, word) => rank([{ id: "n", node_name: title, summary: "", source_ref: { utterance_ids: ["u1", "u10"] } }], [
      line("u1", "the weather part is what this whole conversation kept coming back to"),
      line("u10", `the ${word} part is what this whole conversation kept coming back to`),
    ], "n", { limit: 1 })[0].utteranceId;
    expect(rival("Notes", "not")).toBe("u1");
    expect(rival("Uses", "us")).toBe("u1");
    expect(rival("Will's decision", "Will")).toBe("u10");
    expect(rival("Doe", "does")).toBe("u1");
    expect(rival("Tomatoes", "tomato")).toBe("u10");
    expect(rival("Echoes", "echo")).toBe("u10");
    expect(rival("Rates", "rat")).toBe("u1");
    expect(rival("Rate Rates", "rates")).toBe("u10");
    expect(rival("Rates Rate", "rates")).toBe("u10");
    expect(rival("Rates Rate", "rate")).toBe("u10");
    expect(top("Notes", "notes").utteranceId).toBe("u1");
    // Order independence when one word bridges two groups: same pick either way.
    const bridge = (title) => rank([{ id: "n", node_name: title, summary: "", source_ref: { utterance_ids: ["u1", "u10"] } }], [
      line("u1", "the ax part is what this whole conversation kept coming back to"),
      line("u10", "the axes part is what this whole conversation kept coming back to"),
    ], "n", { limit: 1 })[0].utteranceId;
    expect(bridge("Ax Axe Axes")).toBe(bridge("Axes Ax Axe"));
  });

  it("spreads picks across stretches, returns them in transcript order, and respects the limit", () => {
    const strong = "the garden budget pays for shared tools and seeds every single spring";
    const utterances = [line("u1", `${strong} one`), line("u2", `${strong} two`), line("u3", "filler"),
      line("u4", "a weaker but distant point about the garden later on in the talk"), line("u5", "filler"),
      line("u6", "filler"), line("u7", "and one more different remark about the garden budget near the end")];
    const nodes = [{ id: "n", node_name: "Garden budget", summary: "shared tools seeds spring", source_ref: { utterance_ids: ["u1", "u2", "u4", "u7"] } }];
    const result = rank(nodes, utterances, "n", { limit: 2 });
    expect(result).toHaveLength(2);
    // u1 and u2 are adjacent: only the first of them is taken while a distant line exists.
    expect(result.map((l) => l.utteranceId)).toEqual(["u1", "u7"]);
    const all = rank(nodes, utterances, "n", { limit: 3 });
    expect(all.map((l) => l.utteranceId)).toEqual(["u1", "u4", "u7"]);
  });

  it("fills from one stretch when the node has only one", () => {
    const utterances = [1, 2, 3].map((n) => line(`u${n}`, `a long enough line number ${n} about the shared garden budget`));
    const result = rank([{ id: "n", node_name: "Garden", summary: "garden budget", source_ref: { utterance_ids: ["u1", "u2", "u3"] } }], utterances, "n");
    expect(result.map((l) => l.utteranceId)).toEqual(["u1", "u2", "u3"]);
  });

  it("returns display fields: named speaker, clock label, verbatim text", () => {
    const utterances = [line("u7", "  Rainwater collection would keep the garden watered all summer long  ", { speaker_id: "s9", timestamp_start: 2783 })];
    const [only] = rank([{ id: "n", node_name: "Rain", summary: "rainwater", source_ref: { utterance_ids: ["u7"] } }], utterances, "n", { speakerDisplayNames: { s9: "Asha" } });
    expect(only).toMatchObject({ utteranceId: "u7", speaker: "Asha", text: "Rainwater collection would keep the garden watered all summer long", startSeconds: 2783, label: "46:23" });
  });

  it("times a line as the card's passages do, when the transcript gives milliseconds", () => {
    const utterances = [{ id: "u1", speaker_id: "s1", startMs: 65000, endMs: 70000, text: "Rainwater collection would keep the garden watered through the summer" }];
    const nodes = [{ id: "n", node_name: "Rain", summary: "rainwater", source_ref: { utterance_ids: ["u1"] } }];
    const [visit] = buildSpatialLandscape(nodes, { utterances }).sourceVisitsById.get("n");
    const [only] = rank(nodes, utterances, "n");
    expect(only).toMatchObject({ startSeconds: 65, label: "01:05" });
    expect(only).toMatchObject({ startSeconds: visit.startSeconds, label: visit.label });
  });

  it("survives untrusted input: cycles, dangling ids, non-string text, unknown nodes", () => {
    const utterances = [line("u1", "a perfectly ordinary sentence about the garden budget and plans"), { id: "u2", text: 42 }, { id: "u3" }];
    const nodes = [
      { id: "a", parent_id: "b", node_name: "A", summary: "garden", source_ref: { utterance_ids: [] } },
      { id: "b", parent_id: "a", source_ref: { utterance_ids: [] }, children_ids: ["a"] },
      { id: "c", parent_id: "a", source_ref: { utterance_ids: ["u1", "u2", "u3", "missing"] } },
    ];
    expect(() => rank(nodes, utterances, "a")).not.toThrow();
    // Values whose string conversion throws must not crash the render.
    const hostile = { toString: null, valueOf: null };
    const odd = [
      { id: "x", node_name: hostile, summary: hostile, salience: hostile, source_ref: { utterance_ids: [] } },
      { id: "y", parent_id: "x", salience: hostile, source_ref: { utterance_ids: ["u1"] } },
    ];
    expect(texts(rankNodeEvidence("x", buildSpatialLandscape(odd, { utterances })))).toEqual(["a perfectly ordinary sentence about the garden budget and plans"]);
    const hostileId = [{ id: "z", node_name: "Z", summary: "garden", source_ref: { utterance_ids: [hostile, "u1"] } }];
    expect(texts(rankNodeEvidence("z", buildSpatialLandscape(hostileId, { utterances })))).toEqual(["a perfectly ordinary sentence about the garden budget and plans"]);
    expect(texts(rank(nodes, utterances, "a"))).toEqual(["a perfectly ordinary sentence about the garden budget and plans"]);
    expect(rank(nodes, utterances, "nope")).toEqual([]);
    expect(rankNodeEvidence("a", null)).toEqual([]);
    expect(rank(nodes, [], "a")).toEqual([]);
  });
});

// The approved rule, one clause at a time (tests/intent/ranked-evidence.md). Word lists share no
// words with the titles unless a case says so, so only the clause under test can decide.
describe("the approved ranking rule", () => {
  const filler = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
  /** Lines u1, u11, u21 … with nine turns of "Mm." after each, so spread never applies. */
  const far = (...texts) => texts.flatMap((text, i) => [line(`u${1 + 10 * i}`, text), ...Array.from({ length: 9 }, (_, j) => line(`u${2 + 10 * i + j}`, "Mm."))]);
  const node = (id, ids, extra = {}) => ({ id, node_name: "Zebra", summary: "", source_ref: { utterance_ids: ids }, ...extra });
  const top = (nodes, utterances, id = "arc", options = { limit: 1 }) => rank(nodes, utterances, id, options).map((l) => l.utteranceId);
  /** An arc over one topic per mark; topic i cites u(1 + 10i). */
  const arcOf = (marks, lines) => ({
    nodes: [node("arc", []), ...marks.map((salience, i) => node(`t${i}`, [`u${1 + 10 * i}`], { parent_id: "arc", ...(salience === undefined ? {} : { salience }) }))],
    utterances: far(...lines),
  });
  const order = (marks, lines) => {
    const { nodes, utterances } = arcOf(marks, lines);
    // Each line's place in the ranking: the limit at which it first appears.
    const seen = [];
    for (let limit = 1; limit <= lines.length; limit += 1) {
      for (const l of rank(nodes, utterances, "arc", { limit })) if (!seen.includes(l.salience)) seen.push(l.salience);
    }
    return seen;
  };

  it("ranks core, then supporting, then aside, even when the lower tier shares the title's words and is longer and earlier", () => {
    const same = filler(8);
    expect(order(["aside", "supporting", "core"], [`zebra ${filler(30)}`, `zebra ${filler(20)}`, same])).toEqual(["core", "supporting", "aside"]);
  });

  it("ranks an unmarked line with supporting: below core and above aside, overlap deciding between the two", () => {
    const pick = (marks, lines) => { const { nodes, utterances } = arcOf(marks, lines); return top(nodes, utterances); };
    const strong = `zebra ${filler(30)}`;
    const weak = filler(8);
    expect(pick([undefined, "core"], [strong, weak])).toEqual(["u11"]);
    expect(pick(["aside", undefined], [strong, weak])).toEqual(["u11"]);
    expect(pick(["supporting", undefined], [weak, strong])).toEqual(["u11"]);
    expect(pick([undefined, "supporting"], [weak, strong])).toEqual(["u11"]);
  });

  it("treats an unknown salience value as unmarked", () => {
    const { nodes, utterances } = arcOf(["toString", "aside", "core"], [filler(8), `zebra ${filler(30)}`, filler(8)]);
    const ranked = rank(nodes, utterances, "arc", { limit: 3 });
    expect(ranked.map((l) => l.salience)).toEqual([null, "aside", "core"]);
    expect(top(nodes, utterances, "arc", { limit: 2 })).toEqual(["u1", "u21"]);
  });

  it("takes the nearest mark: a card's own mark over its parent's, and the parent's when it has none", () => {
    const utterances = far(filler(8), `zebra ${filler(30)}`);
    const nodes = [
      node("arc", [], { salience: "core" }),
      node("own", ["u11"], { parent_id: "arc", salience: "aside" }),
      node("inherits", ["u1"], { parent_id: "arc" }),
    ];
    expect(top(nodes, utterances)).toEqual(["u1"]);
    expect(rank(nodes, utterances, "arc").map((l) => l.salience)).toEqual(["core", "aside"]);
  });

  it("walks every unmarked parent up to the nearest mark", () => {
    const utterances = far(`zebra ${filler(30)}`, filler(8));
    const nodes = [
      node("top", []), node("aside", [], { parent_id: "top", salience: "aside" }), node("core", [], { parent_id: "top", salience: "core" }),
      node("a1", [], { parent_id: "aside" }), node("a2", ["u1"], { parent_id: "a1" }),
      node("c1", [], { parent_id: "core" }), node("c2", ["u11"], { parent_id: "c1" }),
    ];
    expect(rank(nodes, utterances, "top").map((l) => l.salience)).toEqual(["aside", "core"]);
    expect(top(nodes, utterances, "top")).toEqual(["u11"]);
    // Also when the card itself sits two levels below the mark.
    expect(rank(nodes, utterances, "c2")[0].salience).toBe("core");
  });

  it("takes a line's best mark among supporting and core citers, in either order", () => {
    const utterances = far(filler(8), `zebra ${filler(30)}`);
    for (const marks of [["core", "supporting"], ["supporting", "core"], ["aside", "supporting"], ["supporting", "aside"]]) {
      const nodes = [node("arc", []), node("x", ["u1"], { parent_id: "arc", salience: marks[0] }), node("y", ["u1"], { parent_id: "arc", salience: marks[1] }), node("z", ["u11"], { parent_id: "arc", salience: "aside" })];
      expect(rank(nodes, utterances, "arc")[0].salience).toBe(marks.includes("core") ? "core" : "supporting");
      expect(top(nodes, utterances)).toEqual(["u1"]);
    }
  });

  it("ranks by how many title and summary words a line shares, before its length", () => {
    const utterances = far(filler(30), `zebra ${filler(20)}`, `zebra yonder ${filler(8)}`, `zebra yonder river ${filler(8)}`);
    const nodes = [node("n", ["u1", "u11", "u21", "u31"], { summary: "Yonder river" })];
    expect(top(nodes, utterances, "n")).toEqual(["u31"]);
    expect(top(nodes, utterances, "n", { limit: 2 })).toEqual(["u21", "u31"]);
    expect(top(nodes, utterances, "n", { limit: 3 })).toEqual(["u11", "u21", "u31"]);
  });

  it("counts a word once however often the line repeats it, and reads the title as well as the summary", () => {
    const repeated = far(`zebra zebra zebra ${filler(8)}`, `zebra river ${filler(9)}`);
    expect(top([node("n", ["u1", "u11"], { summary: "river" })], repeated, "n")).toEqual(["u11"]);
    const titled = far(filler(9), `zebra ${filler(8)}`);
    expect(top([node("n", ["u1", "u11"])], titled, "n")).toEqual(["u11"]);
    // Older maps name a node with `title`.
    expect(top([node("n", ["u1", "u11"], { node_name: undefined, title: "Zebra" })], titled, "n")).toEqual(["u11"]);
  });

  it("gives a shared stopword or filler no weight", () => {
    const utterances = far(`with their about um ${filler(6)}`, filler(12));
    expect(top([node("n", ["u1", "u11"], { node_name: "With their um", summary: "about" })], utterances, "n")).toEqual(["u11"]);
  });

  it("prefers the longer line when salience and overlap tie, up to 40 words", () => {
    const pick = (first, second) => top([node("n", ["u1", "u11"])], far(filler(first), filler(second)), "n");
    expect(pick(8, 9)).toEqual(["u11"]);
    expect(pick(39, 40)).toEqual(["u11"]);
    // Past 40 words, length says nothing more and transcript order decides.
    expect(pick(40, 41)).toEqual(["u1"]);
    expect(pick(41, 90)).toEqual(["u1"]);
    // Fillers are not length.
    expect(top([node("n", ["u1", "u11"])], far(`um uh er ah ${filler(7)}`, filler(8)), "n")).toEqual(["u11"]);
  });

  it("keeps transcript order for lines that tie on everything, whatever order they are cited in", () => {
    const utterances = far(...Array(4).fill(filler(9)));
    expect(top([node("n", ["u31", "u21", "u11", "u1"])], utterances, "n")).toEqual(["u1"]);
    expect(top([node("n", ["u31", "u21", "u11", "u1"])], utterances, "n", { limit: 2 })).toEqual(["u1", "u11"]);
  });

  it("drops a line of exactly five words and keeps one of six", () => {
    const utterances = far(filler(5), filler(6));
    expect(top([node("n", ["u1", "u11"])], utterances, "n", undefined)).toEqual(["u11"]);
  });

  // Ten rows, strength set by length: spread works on position in the transcript, not on strength.
  const rows = (lengths) => lengths.map((n, i) => line(`u${i + 1}`, n ? filler(n) : "Mm."));
  const all = (lengths) => rows(lengths).filter((_, i) => lengths[i]).map((u) => u.id);
  const spread = (lengths, limit) => top([node("n", all(lengths))], rows(lengths), "n", limit ? { limit } : {});

  it("skips lines one or two turns from a chosen line, before or after it, and takes one three turns away", () => {
    expect(spread([0, 0, 0, 20, 19, 0, 0, 0, 0, 10], 2)).toEqual(["u4", "u10"]);
    expect(spread([0, 0, 0, 20, 0, 19, 0, 0, 0, 10], 2)).toEqual(["u4", "u10"]);
    expect(spread([0, 0, 0, 20, 0, 0, 19, 0, 0, 10], 2)).toEqual(["u4", "u7"]);
    expect(spread([10, 0, 0, 0, 0, 0, 0, 19, 20, 0], 2)).toEqual(["u1", "u9"]);
    expect(spread([10, 0, 0, 0, 0, 0, 19, 0, 20, 0], 2)).toEqual(["u1", "u9"]);
    expect(spread([10, 0, 0, 0, 0, 19, 0, 0, 20, 0], 2)).toEqual(["u6", "u9"]);
  });

  it("keeps clear of every chosen line, not only the strongest or the latest", () => {
    // u2 is next to u1, the strongest, and far from u9, chosen after it.
    expect(spread([30, 28, 0, 0, 10, 0, 0, 0, 29, 0], 3)).toEqual(["u1", "u5", "u9"]);
    // u10 is far from u1 but next to u9, which is already chosen; u5 is clear of both.
    expect(spread([30, 0, 0, 0, 10, 0, 0, 0, 29, 28], 3)).toEqual(["u1", "u5", "u9"]);
  });

  it("counts distance in transcript turns, uncited ones included", () => {
    // Uncited turns separate these lines; counted among cited lines alone, u4 would be too close.
    expect(spread([20, 0, 0, 19, 0, 0, 8, 0, 0, 9], 2)).toEqual(["u1", "u4"]);
  });

  it("fills a short first pass with the best remaining lines, not the earliest", () => {
    expect(spread([8, 9, 30, 10, 11], 2)).toEqual(["u3", "u5"]);
    expect(spread([8, 9, 30, 29, 10, 0, 0, 0, 0, 0], 3)).toEqual(["u3", "u4", "u5"]);
  });

  it("shows three by default, strongest three when all are spread out", () => {
    const utterances = far(...[8, 12, 9, 11, 10].map(filler));
    const ids = [0, 1, 2, 3, 4].map((i) => `u${1 + 10 * i}`);
    expect(top([node("n", ids)], utterances, "n", {})).toEqual(["u11", "u31", "u41"]);
  });

  it("labels a line without a time by its turn, as passages do", () => {
    const utterances = [line("u1", "Mm."), line("u2", "Mm."), { id: "u3", speaker_id: "s1", text: filler(9) }];
    const nodes = [node("n", ["u3"])];
    const [visit] = buildSpatialLandscape(nodes, { utterances }).sourceVisitsById.get("n");
    expect(rank(nodes, utterances, "n")[0]).toMatchObject({ label: "Turn 3", startSeconds: visit.startSeconds });
    expect(visit.label).toBe("Turn 3");
  });
});
