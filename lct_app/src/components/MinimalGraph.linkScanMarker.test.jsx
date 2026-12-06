// @vitest-environment jsdom
// Test intent: lct_app/tests/intent/node-neighborhood-focus.md
// Every page that shows a saved, shared or live map hands the graph that map's link-scan marker.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRecordingThreads } from "../services/cloud/recordingThreads.js";

const context = vi.hoisted(() => ({ bundle: null, generatedMapId: null }));
vi.mock("./MinimalGraph", () => ({
  default: ({ argumentTopology }) => <div data-testid="graph" data-scan={argumentTopology?.status ?? "missing"} />,
}));
vi.mock("./MinimalLegend", () => ({ default: () => null }));
vi.mock("./NodeDetail", () => ({ default: () => null }));
vi.mock("./TimelineRibbon", () => ({ default: () => null }));
vi.mock("./threads/YouTubeSourcePanel", () => ({ default: () => null }));
vi.mock("react-router-dom", () => ({
  useNavigate: () => () => {}, useParams: () => ({ token: "fixture-token" }),
  useLocation: () => ({ pathname: "/view", search: "", state: { generatedMapId: context.generatedMapId, remember: false } }),
}));
vi.mock("../services/dataProvider", () => ({
  useDataProvider: () => ({ conversations: {}, share: { fetchShared: async () => ({ ok: true, status: 200, json: async () => context.bundle }) } }),
}));
import { stageGeneratedMap } from "../services/cloud/generatedMapHandoff.js";
import LiveConversationGraph from "./recording/LiveConversationGraph.jsx";
import ShareConversation from "../pages/ShareConversation.jsx";
import ThreadsViewer from "../pages/ThreadsViewer.jsx";

let host, root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; window.__MG_DEBUG__ = false; localStorage.clear();
  context.bundle = createRecordingThreads({
    recordingId: "fixture-scan", startedAt: 1_790_000_000_000, complete: true,
    finalTokens: [{ text: "Synthetic recorded words.", speaker: "s1", startMs: 1000, endMs: 2000 }],
    graph: { nodes: [{ id: "moment", node_name: "Synthetic moment", semantic_type: "chunk", semantic_level: 1,
      source_ref: { utterance_ids: ["utterance-0001"] } }], edges: [] },
  }).bundle;
  context.generatedMapId = stageGeneratedMap(context.bundle);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("no network in this test"); }));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  delete window.__MG_DEBUG__; globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});
const scan = () => host.querySelector('[data-testid="graph"]')?.dataset.scan;

it("the live map", async () => {
  await act(async () => root.render(<LiveConversationGraph bundle={context.bundle} transcriptVisible recording />));
  await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Graph view").click());
  expect(scan()).toBe("not_run");
});

it("a shared conversation", async () => {
  await act(async () => root.render(<ShareConversation />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(scan()).toBe("not_run");
});

it("an opened .threads map", async () => {
  await act(async () => root.render(<ThreadsViewer />));
  for (let turn = 0; turn < 4 && !scan(); turn += 1) {
    await act(async () => host.querySelector('[aria-label="Conversation view"] button').click());
  }
  expect(scan()).toBe("not_run");
});
