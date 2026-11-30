// @vitest-environment jsdom
// Test intent: lct_app/tests/intent/ranked-evidence.md (live view). Opening a visit there only selects
// the idea, so a key line could not open its line: none are shown. Passage timestamps stay.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import LiveConversationGraph from "./LiveConversationGraph";

vi.mock("../MinimalGraph.jsx", () => ({ default: () => null }));

const bundle = {
  utterances: [{ id: "u1", speaker_id: "s1", timestamp_start: 65, text: "Rainwater collection would keep the shared garden watered through the dry months" }],
  graph_data: [{ id: "n", semantic_level: 5, node_name: "Rain", summary: "rainwater", source_ref: { utterance_ids: ["u1"] } }],
  edges: [],
};
let host, root;
beforeEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

const expectTimestampsOnly = () => {
  act(() => root.render(<LiveConversationGraph bundle={bundle} transcriptVisible recording />));
  // A lone card: the viewer would show its key lines at rest.
  expect(host.querySelector('[data-landscape-node="n"]')).not.toBeNull();
  expect(host.querySelector('[aria-label^="Key lines"]')).toBeNull();
  const timestamp = [...host.querySelectorAll("button")].find((b) => b.textContent === "01:05");
  expect(timestamp).toBeDefined();
  act(() => timestamp.click());
  expect(host.querySelector('[aria-label="Selected idea"]').textContent).toContain("Rainwater collection");
};

it("shows passage timestamps but no key lines", expectTimestampsOnly);

it("shows no Key lines button without hover either", () => {
  vi.stubGlobal("matchMedia", (query) => ({ matches: query === "(hover: none)", addEventListener() {}, removeEventListener() {} }));
  expectTimestampsOnly();
});
