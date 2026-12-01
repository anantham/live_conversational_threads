// Test intent: tests/intent/map-speakers.md. Source panels and share lines: a name where somebody is known, else time and words.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildSpeakerContributions } from "../graph/speakerContributions";
import DiscussionView from "../discussion/DiscussionView";
import { buildSpeakingDynamics } from "./speakingDynamicsModel";
import SpatialLandscapeCanvas from "./SpatialLandscapeCanvas";
import TextSourcePanel from "./TextSourcePanel";
import YouTubeSourcePanel from "./YouTubeSourcePanel";

let host, root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); globalThis.IS_REACT_ACT_ENVIRONMENT = false; });
const show = (element) => act(() => root.render(<MemoryRouter>{element}</MemoryRouter>));
const passages = () => [...host.querySelector('[aria-label="Original source passages"]').children].map((row) => row.textContent);

it("passages show the time and the words of an unknown speaker, and nothing else", () => {
  show(<TextSourcePanel onClose={vi.fn()} bundle={{ utterances: [
    { id: "a", speaker_id: "segment-1:1", text: "First words.", timestamp_start: 5 },
    { id: "b", speaker_id: "segment-2:1", text: "No time here." },
    { id: "c", speaker_id: "Priya", text: "Named words.", timestamp_start: 9 },
  ] }} />);
  expect(passages()).toEqual(["0:05First words.", "No time here.", "PriyaNamed words."]);
});

it("the video panel gives each passage its own speaker, also without passage ids", () => {
  show(<YouTubeSourcePanel onClose={vi.fn()} nodes={[]} bundle={{
    media_refs: [{ provider: "youtube", video_id: "6HmR9IaqM88", view_url: "https://www.youtube.com/watch?v=6HmR9IaqM88", time_unit: "seconds" }],
    utterances: [{ speaker_id: "Ann", text: "a words", timestamp_start: 1 }, { speaker_id: "Bob", text: "b words", timestamp_start: 5 }, { speaker_id: "segment-1:1", text: "c words", timestamp_start: 9 }],
  }} />);
  expect([...host.querySelectorAll('[aria-label="Source passages"] button')].map((b) => b.textContent)).toEqual(["0:01 · Ann a words", "0:05 · Bob b words", "0:09 · c words"]);
});

it.each([
  ["a share line for two known people", [["Ana", 1000], ["Bob", 1]], "Ana 100% · Bob <1%"],
  ["no share line when a tenth or more is nobody's", [["Ana", 60], ["Bob", 25], [null, 15]], null],
])("the landscape prints %s", (_, voices, line) => {
  const utterances = voices.map(([speaker_id, duration_seconds], i) => ({ id: `u${i}`, speaker_id, duration_seconds, text: "Words here." }));
  const nodes = [{ id: "n", semantic_level: 3, semantic_type: "topic", node_name: "Topic", utterance_ids: utterances.map((u) => u.id) }];
  nodes[0].speaker_contributions = buildSpeakerContributions(nodes, utterances).get("n");
  show(<SpatialLandscapeCanvas bundle={{ utterances, graph_data: nodes, edges: [] }} nodes={nodes} />);
  if (line) expect(host.textContent).toContain(line);
  else expect(host.textContent).not.toContain("%");
});

it("the outline draws no avatar, tint or name beside a passage of an unknown speaker", () => {
  show(<DiscussionView nodes={[]} utterances={[{ id: "u", speaker_id: "segment-1:1", text: "Only words." }]} />);
  act(() => host.querySelector("summary").click());
  const passage = host.querySelector('[data-utterance-id="u"]');
  expect(passage.textContent).toBe("Only words.");
  expect(passage.querySelector('[aria-hidden="true"]')).toBeNull();
  expect(passage.style.backgroundColor).toBe("");
});

it("a pause after an unknown speaker does not say who spoke next", () => {
  const utterances = [[null, 0, 3], ["Ann", 20, 25]].map(([speaker_id, timestamp_start, timestamp_end], i) => ({ id: `u${i}`, speaker_id, timestamp_start, timestamp_end, text: "Words." }));
  const { silences } = buildSpeakingDynamics({ utterances }, { visitStarts: new Set(["u1"]) });
  expect(silences.map(({ nextSpeaker, outcome }) => [nextSpeaker, outcome])).toEqual([["", "new_thread"]]);
});
