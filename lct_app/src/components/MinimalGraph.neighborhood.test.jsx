import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Test intent: lct_app/tests/intent/node-neighborhood-focus.md
// The banner over a clicked card must describe the links the map really has:
// the same list inside an opened card as on the whole tier, and a different
// sentence when the map was never scanned for links.
vi.mock("reactflow", async () => {
  const React = await import("react");
  const flow = {
    getZoom: () => 1, getViewport: () => ({ x: 0, y: 0, zoom: 1 }), getNodes: () => [], getNode: () => null,
    fitView: () => Promise.resolve(true), setViewport: () => Promise.resolve(true), setCenter: () => Promise.resolve(true),
  };
  const h = React.createElement;
  return {
    default: ({ nodes, edges, onNodeClick }) => h("div", null,
      nodes.map((node) => h("div", { key: node.id },
        h("button", { "data-card": node.id, onClick: (event) => onNodeClick(event, node) }, node.data?.title),
        h("button", { "data-open": node.id, onClick: () => node.data?.onExpand?.() }, "open"))),
      edges.map((edge) => h("i", { key: edge.id, "data-line": `${edge.source}>${edge.target}` }))),
    ReactFlowProvider: ({ children }) => children,
    useReactFlow: () => flow,
    useNodesInitialized: () => true,
    applyNodeChanges: (_changes, nodes) => nodes,
    Handle: () => null,
    Position: { Left: "left", Right: "right", Top: "top", Bottom: "bottom" },
  };
});

import MinimalGraph from "./MinimalGraph";
import { indexExplicitEdges } from "../services/edgeContract";

const NONE = "No direct semantic links at this level";
const TYPES = [null, "chunk", "idea", "topic", "theme", "arc"];
const card = (id, level, parent, children = []) => ({
  id, node_name: id, semantic_level: level, semantic_type: TYPES[level], parent_id: parent, children_ids: children,
});
// One theme holding three topics; an idea of topic-a supports an idea of topic-b.
const cards = [
  card("theme", 4, null, ["topic-a", "topic-b", "topic-c"]), card("theme-2", 4, null, []),
  card("topic-a", 3, "theme", ["idea-a"]), card("topic-b", 3, "theme", ["idea-b"]), card("topic-c", 3, "theme", []),
  card("idea-a", 2, "topic-a"), card("idea-b", 2, "topic-b"),
];
const link = (from, to, extra = {}) => ({
  id: `${from}-${to}`, from_node_id: from, to_node_id: to, relation_type: "supports", edge_kind: "semantic", ...extra,
});
const supports = [link("idea-a", "idea-b")];

let host, root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount()); host.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

async function show(semanticEdges, props = {}, map = cards) {
  const graphData = indexExplicitEdges(map, semanticEdges || [], true);
  await act(async () => root.render(
    <MinimalGraph graphData={graphData} semanticEdges={semanticEdges} setSelectedNode={() => {}} diagnosticsEnabled={false} {...props} />,
  ));
}
const press = (selector) => act(async () => {
  const button = host.querySelector(selector);
  expect(button, selector).toBeTruthy();
  button.click();
});
const pressText = (text) => act(async () => {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent.trim().startsWith(text));
  expect(button, text).toBeTruthy();
  button.click();
});
const banner = () => host.querySelector('[data-testid="neighborhood-focus-status"]')?.textContent || "";
const lines = () => [...host.querySelectorAll("[data-line]")].map((item) => item.dataset.line);

describe("the links a clicked card shows", () => {
  it("counts rolled-up links on the whole topic tier", async () => {
    await show(supports);
    await pressText("topics");
    await press('[data-card="topic-a"]');
    expect(banner()).toContain("1 direct link");
    expect(lines()).toEqual(["topic-a>topic-b"]);
  });

  it("counts the same rolled-up links inside an opened theme", async () => {
    await show(supports);
    await pressText("themes");
    await press('[data-open="theme"]');
    expect(lines()).toEqual(["topic-a>topic-b"]);
    await press('[data-card="topic-a"]');
    expect(banner()).toContain("1 direct link");
    expect(lines()).toEqual(["topic-a>topic-b"]);
    expect([...host.querySelectorAll("[data-card]")].map((item) => item.dataset.card)).toEqual(["topic-a", "topic-b"]);
  });

  it("counts them when a deeper tier is chosen inside an opened arc", async () => {
    const arc = { ...card("arc", 5, null, ["theme", "theme-2"]) };
    const tree = [arc, ...cards.map((item) => (item.semantic_level === 4 ? { ...item, parent_id: "arc" } : item))];
    await act(async () => root.render(
      <MinimalGraph graphData={indexExplicitEdges(tree, supports, true)} semanticEdges={supports} setSelectedNode={() => {}} diagnosticsEnabled={false} />,
    ));
    await pressText("arcs");
    await press('[data-open="arc"]');
    await pressText("topics");
    await press('[data-card="topic-a"]');
    expect(banner()).toContain("1 direct link");
    expect(lines()).toEqual(["topic-a>topic-b"]);
  });

  const twoThemes = [
    card("theme", 4, null, ["topic-a", "topic-b"]), card("other", 4, null, ["topic-x", "topic-y"]),
    card("topic-a", 3, "theme", ["idea-a"]), card("topic-b", 3, "theme", ["idea-b"]),
    card("topic-x", 3, "other", ["idea-x"]), card("topic-y", 3, "other", ["idea-y"]),
    card("idea-a", 2, "topic-a"), card("idea-b", 2, "topic-b"), card("idea-x", 2, "topic-x"), card("idea-y", 2, "topic-y"),
  ];
  it.each([
    ["only outgoing links leave", [link("idea-a", "idea-x")], "No direct links here, 1 outside this view", 0],
    ["only incoming links arrive", [link("idea-x", "idea-a")], "No direct links here, 1 outside this view", 0],
    ["several leave", [link("idea-a", "idea-x"), link("idea-y", "idea-a")], "No direct links here, 2 outside this view", 0],
    ["some stay and some leave", [link("idea-a", "idea-b"), link("idea-a", "idea-x")], "1 direct link here, 1 outside this view", 1],
    ["all stay", [link("idea-a", "idea-b")], "1 direct link", 1],
    ["none", [link("idea-x", "idea-y")], NONE, 0],
  ])("in an opened card, on both of its tiers: %s", async (_name, edges, expected, drawn) => {
    for (const [tier, focus] of [[null, "topic-a"], ["ideas", "idea-a"]]) {
      await act(async () => root.render(null));
      await show(edges, {}, twoThemes);
      await pressText("themes");
      await press('[data-open="theme"]');
      if (tier) await pressText(tier);
      await press(`[data-card="${focus}"]`);
      expect(banner()).toBe(`Related to: ${focus}${expected}Show all`);
      expect(lines()).toHaveLength(drawn);
    }
  });

  it("counts the outside when the lines are hidden, too", async () => {
    await show([link("idea-a", "idea-x")], {}, twoThemes);
    await pressText("themes");
    await press('[data-open="theme"]');
    await pressText("Edges on");
    await press('[data-card="topic-a"]');
    expect(banner()).toBe("Related to: topic-aNo direct links here, 1 outside this viewShow all");
  });

  it("counts the outside in an opened card that skips a tier", async () => {
    // The arc holds topics directly, so only the chosen tier shows its cards.
    const skips = [card("arc", 5, null, ["topic-a"]), card("arc-2", 5, null, ["topic-x"]),
      card("topic-a", 3, "arc", ["idea-a"]), card("topic-x", 3, "arc-2", ["idea-x"]), card("idea-a", 2, "topic-a"), card("idea-x", 2, "topic-x")];
    await show([link("idea-a", "idea-x")], {}, skips);
    await pressText("arcs");
    await press('[data-open="arc"]');
    await pressText("topics");
    await press('[data-card="topic-a"]');
    expect(banner()).toBe("Related to: topic-aNo direct links here, 1 outside this viewShow all");
  });

  it("says nothing about an outside on a whole tier", async () => {
    await show([link("idea-a", "idea-x")], {}, twoThemes);
    await pressText("topics");
    await press('[data-card="topic-a"]');
    expect(banner()).toBe("Related to: topic-a1 direct linkShow all");
  });

  it("opens on a map without tiers", async () => {
    const flat = [{ id: "n1", node_name: "n1" }, { id: "n2", node_name: "n2" }, { id: "n3", node_name: "n3" }];
    await show([link("n1", "n2")], {}, flat);
    await press('[data-card="n1"]');
    expect(banner()).toBe("Related to: n11 direct linkShow all");
    await pressText("Show all");
    await press('[data-card="n3"]');
    expect(banner()).toBe(`Related to: n3${NONE}Show all`);
  });

  it("keeps the count when the reader hides the lines", async () => {
    await show(supports);
    await pressText("themes");
    await press('[data-open="theme"]');
    await pressText("Edges on");
    expect(lines()).toEqual([]);
    await press('[data-card="topic-a"]');
    expect(banner()).toContain("1 direct link");
    expect(lines()).toEqual([]);
  });

  it("keeps it on a deeper tier of an opened card too", async () => {
    await show(supports);
    await pressText("themes");
    await press('[data-open="theme"]');
    await pressText("ideas");
    await pressText("Edges on");
    await press('[data-card="idea-a"]');
    expect(banner()).toContain("1 direct link");
    expect(lines()).toEqual([]);
  });
});

describe("what the banner says when a card has no links", () => {
  const focus = async (semanticEdges, argumentTopology) => {
    await show(semanticEdges, { argumentTopology });
    await pressText("topics");
    await press('[data-card="topic-c"]');
    return banner();
  };
  const member = [link("idea-a", "topic-a", { relation_type: "member_of" })];
  const temporal = [link("idea-a", "idea-b", { relation_type: "next", edge_kind: "temporal" })];

  it.each([
    // not_run covers "never asked" and "the map maker looked and found none".
    ["no separate scan", [], { status: "not_run" }, "No links in this map; no link scan was run"],
    ["the scan failed or never started", [], { status: "failed", reason: "window_1" }, "No links in this map; the link scan did not complete"],
    ["only some of it was scanned", [], { status: "incomplete" }, "No links in this map; the link scan did not complete"],
    ["a partial experiment", [], { status: "partial" }, "No links in this map; the link scan did not complete"],
    ["a finished scan found nothing", [], { status: "complete", semantic_edge_count: 0 }, "The link scan found no links in this map"],
    ["a finished scan without a count", [], { status: "complete" }, "The link scan found no links in this map"],
    ["an edit removed the links the scan found", [], { status: "complete", semantic_edge_count: 2 }, "No links in this map"],
    ["nothing records whether a scan ran", [], undefined, "No links in this map"],
    ["a null marker", [], null, "No links in this map"],
    ["an unknown marker", [], { status: "??" }, "No links in this map"],
    ["time order is not a link", temporal, { status: "not_run" }, "No links in this map; no link scan was run"],
    ["grouping is not a link", member, { status: "not_run" }, "No links in this map; no link scan was run"],
    ["grouping in capitals is not a link", [link("idea-a", "topic-a", { relation_type: " Member_Of " })], { status: "not_run" }, "No links in this map; no link scan was run"],
    ["an unreadable entry is not a link", [null, {}], { status: "not_run" }, "No links in this map; no link scan was run"],
    ["other cards have links, scan finished", supports, { status: "complete" }, NONE],
    ["other cards have links from the map maker itself", supports, { status: "not_run" }, NONE],
    ["other cards have links, nothing recorded", supports, undefined, NONE],
    ["other cards have links, scan incomplete", supports, { status: "incomplete" }, "No direct links here; the link scan did not complete"],
    ["other cards have links, experiment partial", supports, { status: "partial" }, "No direct links here; the link scan did not complete"],
    ["other cards have links, a rescan failed", supports, { status: "failed" }, NONE],
    ["links are not supplied to this view", undefined, undefined, NONE],
  ])("%s", async (_name, edges, marker, expected) => {
    const text = await focus(edges, marker);
    expect(text).toBe(`Related to: topic-c${expected}Show all`);
  });

  // One idea belonging to 33 topics is refused by the projection's 32-representative bound.
  const wide = () => {
    const topics = Array.from({ length: 34 }, (_, index) => card(`t${index}`, 3, "all"));
    return [card("all", 4, null, topics.map((topic) => topic.id)), card("all-2", 4, null), ...topics,
      { ...card("wide", 2, "t0"), memberships: topics.slice(0, 33).map((topic) => ({ parent_id: topic.id, role: "secondary" })) },
      card("far", 2, "t33")];
  };
  it.each([["on the whole tier", false], ["inside an opened card", true]])("links that cannot be drawn %s", async (_name, opened) => {
    await show([link("wide", "far")], { argumentTopology: { status: "complete" } }, wide());
    await pressText(opened ? "themes" : "topics");
    if (opened) await press('[data-open="all"]');
    await press('[data-card="t33"]');
    expect(banner()).toBe("Related to: t33Links at this level could not be drawnShow all");
  });

  it("another tier's limit does not count", async () => {
    await show([link("wide", "far")], { argumentTopology: { status: "complete" } }, wide());
    await pressText("themes");
    await press('[data-card="all"]');
    expect(banner()).toBe(`Related to: all${NONE}Show all`);
  });
});
