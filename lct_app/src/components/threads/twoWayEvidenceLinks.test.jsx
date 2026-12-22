/**
 * Test intent: lct_app/tests/intent/two-way-evidence-links.md (ADR-077).
 * - Transcript → map: a cited passage shows a calm, collapsed "cited" marker that opens to the
 *   citing nodes (lowest tier first) and quoted links; choosing one selects that node.
 * - Uncited passages and gap placeholders show nothing.
 * - Map → transcript: a link's quotes open the exact quoted turn.
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TextSourcePanel from "./TextSourcePanel";
import NodeDetail from "../NodeDetail";
import { buildCitationIndex } from "./citationIndex";

const utterances = [
  { id: "u1", speaker_id: "S1", text: "Plants need water every day." },
  { id: "u2", speaker_id: "S2", text: "And shade in the afternoon." },
  { id: "u3", speaker_id: "S1", text: "Unrelated aside." },
];
const nodes = [
  { id: "topic", semantic_level: 3, node_name: "Plant care", source_ref: { utterance_ids: ["u1", "u2"] } },
  { id: "water", semantic_level: 1, node_name: "Daily water", source_ref: { utterance_ids: ["u1"] } },
  { id: "shade", semantic_level: 1, node_name: "Afternoon shade", source_ref: { utterance_ids: ["u2"] } },
  { id: "gap", semantic_level: 1, node_name: "Uncovered turns", generated_gap: true, source_ref: { utterance_ids: ["u3"] } },
];
const edges = [{ id: "e1", from_node_id: "water", to_node_id: "shade", relation_type: "follows",
  evidence: [{ node_id: "water", utterance_id: "u1", quote: "need water", start: 7, end: 17 },
    { node_id: "shade", utterance_id: "u2", quote: "shade in the afternoon", start: 4, end: 26 }] }];

let host, root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

describe("citation index", () => {
  it("lists citing nodes lowest tier first, quoted links, and skips gap placeholders", () => {
    const index = buildCitationIndex(nodes, edges);
    expect(index.get("u1").nodes.map((n) => n.id)).toEqual(["water", "topic"]);
    expect(index.get("u1").links).toEqual([{ id: "e1", relation: "follows", quote: "need water", nodeId: "water",
      from: "Daily water", to: "Afternoon shade" }]);
    expect(index.has("u3")).toBe(false);
  });
  it("uses the viewer's derived provenance when present", () => {
    const index = buildCitationIndex([{ id: "idea", semantic_level: 2, node_name: "Idea", provenance_utterance_ids: ["u9"] }]);
    expect(index.get("u9").nodes[0]).toMatchObject({ id: "idea", tier: "idea" });
  });
});

describe("transcript → map", () => {
  const render = (onSelectCitation) => act(() => root.render(<TextSourcePanel bundle={{ utterances }}
    citations={buildCitationIndex(nodes, edges)} onSelectCitation={onSelectCitation} onClose={vi.fn()} />));

  it("marks only cited passages, collapsed until asked", () => {
    render(vi.fn());
    const markers = [...host.querySelectorAll("button[aria-expanded]")];
    expect(markers.map((b) => b.getAttribute("aria-label"))).toEqual(["Cited by 3 map items", "Cited by 3 map items"]);
    expect(markers.every((b) => b.getAttribute("aria-expanded") === "false")).toBe(true);
    expect(host.textContent).not.toContain("Daily water");
  });

  it("opens one passage's citations and selects the chosen node", () => {
    const onSelect = vi.fn();
    render(onSelect);
    act(() => host.querySelector("button[aria-expanded]").click());
    const items = [...host.querySelectorAll("li button")].map((b) => b.textContent);
    expect(items[0]).toBe("chunkDaily water");
    expect(items[1]).toBe("topicPlant care");
    expect(items[2]).toContain("Daily water → Afternoon shade");
    expect(items[2]).toContain("need water");
    expect(host.textContent).not.toContain("Afternoon shadechunk");
    act(() => host.querySelectorAll("li button")[1].click());
    expect(onSelect).toHaveBeenCalledWith("topic");
  });

  it("shows nothing for a map without citations", () => {
    act(() => root.render(<TextSourcePanel bundle={{ utterances }} onClose={vi.fn()} />));
    expect(host.querySelector("button[aria-expanded]")).toBeNull();
  });
});

describe("map → transcript", () => {
  it("opens the exact turn a link quotes", () => {
    const onOpenPassage = vi.fn();
    act(() => root.render(<NodeDetail node={{ id: "water", node_name: "Daily water", explicit_edges_in: [], explicit_edges_out: edges }}
      contextNodes={nodes} onOpenPassage={onOpenPassage} onClose={vi.fn()} />));
    expect(host.textContent).toContain("2 cited turns");
    const quote = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("shade in the afternoon"));
    act(() => quote.click());
    expect(onOpenPassage).toHaveBeenCalledWith({ id: "u2" });
  });
});
