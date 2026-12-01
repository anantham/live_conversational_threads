// Test intent: who the outline shows.
// - A person is drawn only when known: a typed or source name, or two voices told apart in one numbering.
// - Without anyone known, every passage keeps its time link and words, and nothing hints at a speaker.
// - Two ids with the same words are one person: one chip, one colour, one share, one name.
// - Shares need complete timing, two people and nine tenths of the time, and are never rescaled.
// - Original rows and their reading copy give the same picture.
// Synthetic conversations only.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DiscussionView from "./DiscussionView";
import { buildSpeakerContributions } from "../graph/speakerContributions";
import { readingCopy } from "../../services/mapSpeakers";
import { renameArtifactSpeaker } from "../../services/youtubeMedia";

let host, root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

const typed = (name) => ({ speaker_name: name, speaker_display: name, speaker_source: "human_review" });

// A map with one topic over moments of up to `perMoment` passages. `turns` is [speaker id, seconds, extra fields?][].
function map(turns, { perMoment = turns.length } = {}) {
  let at = 0;
  const utterances = turns.map(([speaker_id, seconds, extra], index) => {
    const row = { id: `u${index + 1}`, speaker_id, text: `Synthetic words number ${index + 1}.`, sequence_number: index + 1,
      timestamp_start: at, timestamp_end: at + seconds, ...extra };
    at += seconds;
    return row;
  });
  const moments = [];
  for (let start = 0; start < utterances.length; start += perMoment) {
    const rows = utterances.slice(start, start + perMoment);
    moments.push({ id: `moment-${moments.length + 1}`, semantic_level: 1, node_name: `Moment ${moments.length + 1}`, parent_id: "topic",
      speaker_id: rows[0].speaker_id, source_ref: { utterance_ids: rows.map((row) => row.id) },
      source_turns: rows.map((row) => ({ utterance_id: row.id, speaker_id: row.speaker_id, text: row.text })) });
  }
  const topic = { id: "topic", semantic_level: 3, node_name: "The topic", children_ids: moments.map((node) => node.id) };
  return { utterances, graph_data: [topic, ...moments] };
}

// Draws the outline with every branch open.
function draw({ utterances, graph_data: nodes }, props) {
  act(() => root.render(<DiscussionView nodes={nodes} utterances={utterances} expandedIds={nodes.map((node) => node.id)}
    onExpandedChange={() => {}} onOpenPassage={() => {}} {...props} />));
}
const passage = (id) => host.querySelector(`[data-utterance-id="${id}"]`);
const avatarsIn = (element) => [...element.querySelectorAll('span[aria-hidden="true"]')]
  .filter((span) => !span.children.length && span.textContent.trim());
const avatarText = (element) => avatarsIn(element).map((span) => span.textContent.trim());
const legend = () => host.querySelector('[aria-label="Speaker colors"]');
const people = () => [...(legend()?.children || [])].map((chip) => chip.lastElementChild.textContent);
const branch = (id = "topic") => host.querySelector(`[data-discussion-node="${id}"] button[aria-expanded]`);
const spokenList = (id) => [...branch(id).querySelectorAll(".sr-only")].map((span) => span.textContent)
  .find((text) => text.startsWith("Speakers:"));
const shareRow = (id) => branch(id).querySelector('[aria-label="Share of speaking time"]');
const shareTitles = (id) => [...(shareRow(id)?.querySelectorAll("[title]") || [])].map((entry) => entry.title);
const timingNote = "Speaking-time shares unavailable: timing is incomplete.";
// Everything a person can read, hover or hear.
const everything = () => [host.textContent, ...[...host.querySelectorAll("[title], [aria-label]")]
  .flatMap((element) => [element.title, element.getAttribute("aria-label")])].join("\n");
// The drawn page without the ids React generates for each render.
function picture(bundle) {
  draw({ utterances: bundle.utterances, graph_data: bundle.graph_data.flat() });
  const copy = host.cloneNode(true);
  copy.querySelectorAll("[id], [aria-controls]").forEach((element) => {
    element.removeAttribute("id");
    element.removeAttribute("aria-controls");
  });
  return copy.innerHTML;
}

function expectNobody(bundle) {
  expect(legend()).toBeNull();
  expect(shareRow()).toBeNull();
  expect(avatarText(host)).toEqual([]);
  expect(host.querySelectorAll("[data-utterance-id]")).toHaveLength(bundle.utterances.length);
  for (const { id, text } of bundle.utterances) {
    expect(passage(id).textContent).toMatch(/^\d+:\d\d/); // the time is first: no name or leftover mark before it
    expect(passage(id).textContent.replace(/^\d+:\d\d/, "")).toBe(text); // and only the words follow
    expect(passage(id).style.backgroundColor).toBe("");
  }
  expect(everything()).not.toMatch(/%|Speakers?:|Unknown|segment-|tracker-|not identified|shares unavailable/i);
}

const liveSlices = (count = 18) => map(Array.from({ length: count }, (_, index) => [`segment-${index + 1}:1`, 6]), { perMoment: 3 });

describe("nobody is known", () => {
  it("shows an 18-slice live recording as times and words only, even with shares already attached to its branches", () => {
    const bundle = liveSlices();
    const shares = buildSpeakerContributions(bundle.graph_data, bundle.utterances);
    const nodes = bundle.graph_data.map((node) => ({ ...node, speaker_contributions: shares.get(node.id) }));
    draw({ ...bundle, graph_data: nodes }, { speakerColorMap: { "segment-1:1": "#7dd3fc" } });
    expectNobody(bundle);
  });

  it.each([
    ["one numbered voice", [["1", 6], ["1", 6]]],
    ["one numbered voice and voices of slices", [["1", 6], ["segment-2:1", 6], ["tracker-1:2", 6]]],
    ["one numbered voice and passages without a speaker", [["SPEAKER_00", 6], ["Speaker not identified", 6], ["segment-3:Speaker not identified", 6], [null, 6]]],
  ])("shows no speaker for %s", (_, turns) => {
    const bundle = map(turns);
    draw(bundle);
    expectNobody(bundle);
  });

  it("says nothing about shares when the timing is incomplete", () => {
    const bundle = liveSlices(3);
    bundle.utterances[1].timestamp_end = null;
    draw(bundle);
    expectNobody(bundle);
  });

  it("still opens a passage at its time", () => {
    const onOpenPassage = vi.fn();
    draw(liveSlices(), { onOpenPassage });
    act(() => passage("u4").querySelector('button[aria-label="Open source passage at 0:18"]').click());
    expect(onOpenPassage).toHaveBeenCalledWith({ id: "u4", seconds: 18 });
  });
});

describe("people are known", () => {
  it("shows two voices told apart in one numbering", () => {
    draw(map([["1", 30], ["2", 10], ["1", 20]]));
    expect(people()).toEqual(["Speaker 1", "Speaker 2"]);
    expect(avatarText(legend())).toEqual(["1", "2"]);
    expect(passage("u2").textContent).toContain("Speaker 2");
    expect(avatarText(passage("u2"))).toEqual(["2"]);
    expect(passage("u1").style.backgroundColor).not.toBe("");
    expect(passage("u3").style.backgroundColor).toBe(passage("u1").style.backgroundColor);
    expect(passage("u2").style.backgroundColor).not.toBe(passage("u1").style.backgroundColor);
    expect(spokenList()).toBe("Speakers: Speaker 1, Speaker 2");
  });

  it.each([
    ["Speaker N keeps its number", ["Speaker 1", "Speaker 10"], ["Speaker 1", "Speaker 10"], ["1", "10"]],
    ["SPEAKER_NN counts from 0", ["SPEAKER_00", "SPEAKER_01"], ["Speaker 1", "Speaker 2"], ["1", "2"]],
    ["letters stay letters", ["A", "B"], ["Speaker A", "Speaker B"], ["A", "B"]],
    ["names from the source stay names", ["Priya Sharma", "Bob"], ["Priya Sharma", "Bob"], ["PS", "B"]],
  ])("%s", (_, ids, words, letters) => {
    draw(map(ids.map((id) => [id, 10])));
    expect(people()).toEqual(words);
    expect(avatarText(legend())).toEqual(letters);
  });

  it("shows a single voice once somebody typed its name, also for a voice of one slice", () => {
    const named = renameArtifactSpeaker(liveSlices(), "segment-5:1", "Priya Sharma");
    draw(named);
    expect(people()).toEqual(["Priya Sharma"]);
    expect(passage("u5").textContent).toContain("Priya Sharma");
    expect(avatarText(passage("u5"))).toEqual(["PS"]);
    expect(passage("u6").textContent).toBe("0:30Synthetic words number 6.");
    expect(spokenList("moment-2")).toBe("Speakers: Priya Sharma");
    expect(spokenList("moment-1")).toBeUndefined();
    expect(everything()).not.toMatch(/segment-|%|Unknown/);
  });

  it("counts ids with the same name as one person", () => {
    draw(map([["segment-1:1", 30, typed("Priya")], ["segment-2:1", 10, typed("Ravi")], ["segment-3:1", 60, typed("Priya")]]));
    expect(people()).toEqual(["Priya", "Ravi"]);
    expect(spokenList()).toBe("Speakers: Priya, Ravi");
    expect(passage("u3").style.backgroundColor).toBe(passage("u1").style.backgroundColor);
    expect(shareTitles()).toEqual(["Priya: 90% of linked speaking time", "Ravi: 10% of linked speaking time"]);
  });

  it("leaves passages without a person bare beside the people it knows", () => {
    draw(map([["1", 10], ["Speaker not identified", 10], ["2", 10], ["segment-4:1", 10]]));
    expect(people()).toEqual(["Speaker 1", "Speaker 2"]);
    for (const [id, text] of [["u2", "0:10Synthetic words number 2."], ["u4", "0:30Synthetic words number 4."]]) {
      expect(passage(id).textContent).toBe(text);
      expect(avatarText(passage(id))).toEqual([]);
      expect(passage(id).style.backgroundColor).toBe("");
    }
    expect(spokenList()).toBe("Speakers: Speaker 1, Speaker 2");
    expect(everything()).not.toMatch(/segment-|Unknown|not identified/);
  });

  it("uses the name of a passage that has no speaker id", () => {
    draw(map([[null, 10, { speaker_name: "Priya Sharma" }], [null, 10]]));
    expect(people()).toEqual(["Priya Sharma"]);
    expect(avatarText(passage("u1"))).toEqual(["PS"]);
    expect(passage("u2").textContent).toBe("0:10Synthetic words number 2.");
  });
});

describe("shares of speaking time", () => {
  it("names each person in the hover title and for screen readers, and draws no avatars at the right", () => {
    draw(map([["Speaker 1", 75], ["Speaker 2", 25]]));
    expect(shareTitles()).toEqual(["Speaker 1: 75% of linked speaking time", "Speaker 2: 25% of linked speaking time"]);
    expect([...shareRow().querySelectorAll(".sr-only")].map((span) => span.textContent))
      .toEqual(["Speaker 1 of linked speaking time", "Speaker 2 of linked speaking time"]);
    expect(avatarText(branch())).toEqual(["1", "2"]);
    expect(avatarsIn(branch()).every((avatar) => shareRow().contains(avatar))).toBe(true);
  });

  it("prints a share that rounds to zero as <1%", () => {
    draw(map([["1", 996], ["2", 4]]));
    expect(shareTitles()).toEqual(["Speaker 1: 100% of linked speaking time", "Speaker 2: <1% of linked speaking time"]);
    expect(shareRow().textContent).toContain("<1%");
    expect(everything()).not.toMatch(/\b0%/);
  });

  it("keeps the percentages as they are when a tenth of the time belongs to nobody", () => {
    draw(map([["1", 60], ["2", 30], ["Speaker not identified", 10]]));
    expect(shareTitles()).toEqual(["Speaker 1: 60% of linked speaking time", "Speaker 2: 30% of linked speaking time"]);
  });

  it.each([
    ["more than a tenth of the time belongs to nobody", [["1", 60], ["2", 29], ["segment-3:1", 11]], ["1", "2"]],
    ["only one person is linked", [["segment-1:1", 60, typed("Priya")], ["segment-2:1", 2, typed("Priya")]], ["P"]],
  ])("draws avatars instead of shares when %s", (_, turns, avatars) => {
    draw(map(turns));
    expect(shareRow()).toBeNull();
    expect(avatarText(branch())).toEqual(avatars);
    expect(everything()).not.toMatch(/%|shares unavailable/);
  });

  it("decides per branch", () => {
    draw(map([["1", 10], ["1", 10], ["1", 10], ["2", 10]], { perMoment: 2 }));
    expect(shareRow("topic")).not.toBeNull();
    expect(shareRow("moment-1")).toBeNull();
    expect(spokenList("moment-1")).toBe("Speakers: Speaker 1");
    expect(shareRow("moment-2")).not.toBeNull();
  });

  it("says that timing is incomplete only where two people are linked", () => {
    const bundle = map([["1", 10], ["1", 10], ["1", 10], ["2", 10]], { perMoment: 2 });
    bundle.utterances[0].timestamp_end = null;
    draw(bundle);
    expect(branch("topic").textContent).toContain(timingNote);
    expect(branch("moment-1").textContent).not.toContain(timingNote);
    expect(branch("moment-2").textContent).not.toContain(timingNote);
    expect(everything()).not.toMatch(/(^|\D)(75|25)%/);
  });

  it("counts people, not ids, in the avatars at the right", () => {
    const bundle = map([["1", 10, typed("Priya")], ["2", 10, typed("Priya")], ["3", 10], ["4", 10], ["5", 10], ["6", 10]]);
    bundle.utterances[0].timestamp_end = null;
    draw(bundle);
    expect(avatarText(branch())).toEqual(["P", "3", "4"]);
    expect(branch().textContent).toContain("+2");
    expect(branch().textContent).toContain(timingNote);
  });
});

describe("original rows and their reading copy", () => {
  it.each([
    ["an 18-slice live recording", liveSlices()],
    ["a live recording with one named slice", renameArtifactSpeaker(liveSlices(), "segment-5:1", "Priya Sharma")],
    ["voices, names and passages without a person", map([["1", 40], ["2", 30], ["segment-3:1", 20, typed("Priya")],
      ["Speaker not identified", 3], ["segment-5:2", 3], [null, 4, { speaker_name: "Ravi" }], ["tracker-1:1", 1, typed("Priya")]], { perMoment: 2 })],
    ["ids that count from 0", map([["SPEAKER_00", 10], ["SPEAKER_01", 5]])],
    ["a typed name that looks like a numbered voice", renameArtifactSpeaker(map([["1", 10], ["1", 5]]), "1", "Speaker 2")],
    ["a typed name that takes another voice's words", renameArtifactSpeaker(map([["1", 10], ["2", 5]]), "1", "Speaker 2")],
    ["hosted meeting codes", map([["c3f9a1d2-77b0-4e1c", 10], ["9b21ce04-55aa-4f0d", 5]])],
    ["nodes kept in groups", (() => { const bundle = map([["A", 10], ["B", 5]]); return { ...bundle, graph_data: [bundle.graph_data] }; })()],
  ])("give the same picture: %s", (_, bundle) => {
    expect(picture(readingCopy(bundle))).toBe(picture(bundle));
  });
});
