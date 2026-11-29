// @vitest-environment jsdom
// Test intent: lct_app/tests/intent/ranked-evidence.md (card behaviour)
// A map with several cards shows no key lines at rest; hover, focus or a lens opens a card's, and
// never moves or drops what the reader is on. Without hover they sit behind a button.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SpatialLandscapeCanvas from "./SpatialLandscapeCanvas";

const utterances = [
  { id: "u1", speaker_id: "s1", timestamp_start: 5, text: "Yeah." },
  { id: "u2", speaker_id: "s1", timestamp_start: 65, text: "Rainwater collection would keep the shared garden watered through the dry months" },
  { id: "u3", speaker_id: "s2", timestamp_start: 70, text: "Mm, right." },
  { id: "u3b", speaker_id: "s1", timestamp_start: 90, text: "Okay." },
  { id: "u4", speaker_id: "s2", timestamp_start: 125, text: "I spent the morning reading about something else entirely, nothing related" },
];
const nodes = [
  { id: "arc", semantic_level: 5, node_name: "Watering the garden", summary: "Rainwater collection for the dry months.", source_ref: { utterance_ids: [] } },
  { id: "chunk-a", semantic_level: 1, parent_id: "arc", node_name: "Rain", summary: "Rain", source_ref: { utterance_ids: ["u1", "u2", "u3"] } },
  { id: "chunk-b", semantic_level: 1, parent_id: "arc", node_name: "Elsewhere", summary: "Elsewhere", source_ref: { utterance_ids: ["u4"] } },
];

let host, root;
beforeEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

it("shows an upper card's key lines from its descendants, without filler, and opens the source at exactly that line", () => {
  const onOpenVisit = vi.fn();
  act(() => root.render(<SpatialLandscapeCanvas bundle={{ utterances }} nodes={nodes} speakerDisplayNames={{ s1: "Asha" }} onOpenVisit={onOpenVisit} />));
  const keyLines = host.querySelector('[aria-label="Key lines for Watering the garden"]');
  expect(keyLines).toBeTruthy();
  const buttons = [...keyLines.querySelectorAll("button")];
  expect(buttons.map((b) => b.textContent)).toEqual([
    "“Rainwater collection would keep the shared garden watered through the dry months”Asha · 01:05",
    "“I spent the morning reading about something else entirely, nothing related”s2 · 02:05",
  ]);
  expect(keyLines.textContent).not.toContain("Yeah.");
  expect(keyLines.textContent).not.toContain("Mm, right.");
  act(() => buttons[0].click());
  expect(onOpenVisit).toHaveBeenCalledWith({ nodeId: "arc", utteranceId: "u2", endUtteranceId: "u2", seconds: 65 });
});

it("renders a card whose key line has a non-string speaker name", () => {
  const odd = [{ id: "u9", speaker_id: "s3", speaker_name: { toString: null }, timestamp_start: 9, text: "Rainwater collection would keep the garden watered all summer" }];
  act(() => root.render(<SpatialLandscapeCanvas bundle={{ utterances: odd }} nodes={[{ id: "n", semantic_level: 5, node_name: "Rain", summary: "rainwater", source_ref: { utterance_ids: ["u9"] } }]} />));
  expect(host.querySelector('[aria-label="Key lines for Rain"]').textContent).toContain("s3 · 00:09");
});

it("shows no key-lines block for a card whose citations are all filler", () => {
  act(() => root.render(<SpatialLandscapeCanvas bundle={{ utterances }} nodes={[{ id: "solo", semantic_level: 5, node_name: "Small talk", summary: "Greetings.", source_ref: { utterance_ids: ["u1", "u3"] } }]} />));
  expect(host.querySelector('[aria-label^="Key lines"]')).toBeNull();
  expect(host.textContent).toContain("Small talk");
});

const long = (about) => `a long enough spoken line that is clearly about ${about} and little else`;
const twoUtterances = ["u1", "u2", "u3"].map((id, i) => ({ id, speaker_id: "s1", timestamp_start: i * 60, text: long(id) }));
const pair = [
  { id: "a", semantic_level: 5, node_name: "Garden", summary: "Garden.", source_ref: { utterance_ids: ["u1", "u2"] } },
  { id: "b", semantic_level: 5, node_name: "Lake", summary: "Lake.", source_ref: { utterance_ids: ["u3"] } },
];
const card = (id) => host.querySelector(`[data-landscape-node="${id}"]`);
const title = (id) => card(id).querySelector("h2 button");
const linesOf = (name) => host.querySelector(`[aria-label="Key lines for ${name}"]`);
const lineButtons = (name) => [...(linesOf(name)?.querySelectorAll("button") || [])];
// What a reader can see, focus or have read to them; space kept with visibility:hidden is none of those.
const shown = (name) => Boolean(linesOf(name)) && getComputedStyle(linesOf(name)).visibility !== "hidden";
const show = (props = {}) => act(() => root.render(<SpatialLandscapeCanvas bundle={{ utterances: twoUtterances }} nodes={pair} {...props} />));
const point = (from, to) => act(() => {
  (from || document.body).dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: to }));
  to.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: from }));
});
const focus = (el) => act(() => el.focus());
const press = (key) => act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const cannotHover = () => vi.stubGlobal("matchMedia", (query) => ({ matches: query === "(hover: none)", addEventListener() {}, removeEventListener() {} }));

it("renders no key lines at rest when there is more than one card", () => {
  show();
  expect(linesOf("Garden")).toBeNull();
  expect(linesOf("Lake")).toBeNull();
  expect(host.querySelector("[aria-expanded]")).toBeNull();
  // The card's other detail stays in the page.
  expect(card("a").textContent).toContain("00:00");
});

it("opens the pointed card's key lines only", () => {
  show();
  point(null, card("a"));
  expect(lineButtons("Garden")).toHaveLength(2);
  expect(shown("Garden")).toBe(true);
  expect(linesOf("Lake")).toBeNull();
});

it("keeps a passed card's space, unseen and unfocusable, until the pointer leaves the cards", () => {
  show();
  const stage = host.querySelector('[data-testid="landscape-stage"]');
  point(null, card("a"));
  point(card("a"), stage);
  expect(linesOf("Garden")).not.toBeNull();
  expect(shown("Garden")).toBe(false);
  point(stage, card("b"));
  expect(shown("Garden")).toBe(false);
  expect(linesOf("Garden")).not.toBeNull();
  expect(shown("Lake")).toBe(true);
  point(card("b"), document.body);
  expect(linesOf("Garden")).toBeNull();
  expect(linesOf("Lake")).toBeNull();
});

it("opens on keyboard focus, after the title and before the passages, and keeps focus where it was", () => {
  show();
  focus(title("a"));
  expect(document.activeElement).toBe(title("a"));
  expect(shown("Garden")).toBe(true);
  expect(linesOf("Lake")).toBeNull();
  const order = [...card("a").querySelectorAll("button")];
  const firstLine = order.indexOf(lineButtons("Garden")[0]);
  expect(firstLine).toBeGreaterThan(order.indexOf(title("a")));
  expect(firstLine).toBeLessThan(order.findIndex((b) => b.textContent === "00:00"));
});

it("collapses when focus moves to another card, and opens going backwards too", () => {
  show();
  focus(title("a"));
  focus(lineButtons("Garden")[1]);
  expect(shown("Garden")).toBe(true);
  focus(title("b"));
  expect(linesOf("Garden")).toBeNull();
  expect(shown("Lake")).toBe(true);
  // Shift+Tab from card b lands on card a's last control.
  const back = [...card("a").querySelectorAll("button")].at(-1);
  focus(back);
  expect(document.activeElement).toBe(back);
  expect(shown("Garden")).toBe(true);
  expect(linesOf("Lake")).toBeNull();
});

it("does not drop focus from a key line when the pointer or the arrow keys go to another card", () => {
  show();
  focus(title("a"));
  const reading = lineButtons("Garden")[1];
  focus(reading);
  point(null, card("b"));
  expect(document.activeElement).toBe(reading);
  expect(shown("Garden")).toBe(true);
  expect(shown("Lake")).toBe(true);
  point(card("b"), document.body);
  press("ArrowRight");
  expect(document.activeElement).toBe(reading);
  expect(shown("Garden")).toBe(true);
});

it("closes a card that focus has left for outside the cards, once the pointer is elsewhere", () => {
  show();
  focus(title("a"));
  point(null, card("b"));
  expect(shown("Garden")).toBe(true);
  focus(host.querySelector('[aria-label="Landscape breadcrumb"] button'));
  expect(linesOf("Garden")).toBeNull();
  expect(shown("Lake")).toBe(true);
});

it("keeps the key lines when the whole window loses focus, so focus can come back", () => {
  show();
  focus(title("a"));
  const reading = lineButtons("Garden")[0];
  focus(reading);
  point(null, card("b"));
  // Switching windows blurs the element but leaves it document.activeElement.
  act(() => { reading.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null })); });
  expect(document.activeElement).toBe(reading);
  expect(lineButtons("Garden")[0]).toBe(reading);
  expect(shown("Garden")).toBe(true);
});

it("opens the card the arrow keys pick, as they already make it the active one", () => {
  show();
  press("ArrowRight");
  expect(shown("Garden")).toBe(true);
  press("ArrowRight");
  expect(linesOf("Garden")).toBeNull();
  expect(shown("Lake")).toBe(true);
});

it("shows cards at rest again after drilling in by keyboard and stepping back up", () => {
  const child = { id: "a1", semantic_level: 3, parent_id: "a", node_name: "Tools", summary: "Tools.", source_ref: { utterance_ids: ["u1"] } };
  show({ nodes: [...pair, child] });
  focus(title("a"));
  act(() => title("a").click());
  expect(card("a1")).not.toBeNull();
  press("Escape");
  expect(card("a")).not.toBeNull();
  expect(linesOf("Garden")).toBeNull();
});

it("shows a lone card's key lines at rest", () => {
  show({ nodes: [pair[0]] });
  expect(shown("Garden")).toBe(true);
});

it("shows the key lines of the cards a lens picks out, and only theirs", () => {
  const signal = { id: "s", source: "audit", kind: "contradiction", node_id: "a", utterance_ids: ["u1"], note: "Conflicts.", decision: "pending" };
  show({ bundle: { utterances: twoUtterances, audit_signals: [signal] } });
  const lens = [...host.querySelectorAll('[aria-label="Epistemic lenses"] button')].find((b) => b.title.includes("1 finding"));
  act(() => lens.click());
  expect(shown("Garden")).toBe(true);
  expect(linesOf("Lake")).toBeNull();
});

it("holds the cards' resting top while a reader has one open, so the title stays under the pointer", () => {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el) =>
    (el.dataset?.testid === "landscape-stage" ? { marginTop: el.style.marginTop || "212px" } : real(el)));
  show();
  const stage = host.querySelector('[data-testid="landscape-stage"]');
  expect(stage.style.marginTop).toBe("");
  point(null, card("a"));
  expect(stage.style.marginTop).toBe("212px");
  // A different window size means a different resting place: centre again rather than pin a stale one.
  Object.defineProperty(stage.parentElement, "offsetHeight", { value: 500 });
  act(() => { window.dispatchEvent(new Event("resize")); });
  expect(stage.style.marginTop).toBe("");
  point(card("a"), document.body);
  expect(stage.style.marginTop).toBe("");
});

it("without hover, puts key lines behind a button that starts closed", () => {
  cannotHover();
  const onOpenVisit = vi.fn();
  show({ onOpenVisit });
  const button = host.querySelector('[aria-label="Key lines: Garden"]');
  const other = host.querySelector('[aria-label="Key lines: Lake"]');
  expect(button.textContent).toBe("Key lines");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(linesOf("Garden")).toBeNull();
  // A tap also sends mouse and focus events; neither opens the lines.
  point(null, card("a"));
  focus(title("a"));
  expect(linesOf("Garden")).toBeNull();

  focus(button);
  act(() => button.click());
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById(button.getAttribute("aria-controls"))).toBe(linesOf("Garden"));
  expect(shown("Garden")).toBe(true);
  expect(other.getAttribute("aria-expanded")).toBe("false");
  expect(linesOf("Lake")).toBeNull();
  act(() => lineButtons("Garden")[1].click());
  expect(onOpenVisit).toHaveBeenCalledWith({ nodeId: "a", utteranceId: "u2", endUtteranceId: "u2", seconds: 60 });
  expect(onOpenVisit).toHaveBeenCalledTimes(1);

  focus(other);
  expect(shown("Garden")).toBe(true);
  focus(button);
  act(() => button.click());
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(button);
  expect(linesOf("Garden")).toBeNull();
});

it("without hover, a lone card and a lens match also start closed, and a card with no key lines has no button", () => {
  cannotHover();
  show({ nodes: [pair[0]] });
  expect(linesOf("Garden")).toBeNull();
  expect(host.querySelector('[aria-label="Key lines: Garden"]').getAttribute("aria-expanded")).toBe("false");
  const signal = { id: "s", source: "audit", kind: "contradiction", node_id: "a", utterance_ids: ["u1"], note: "Conflicts.", decision: "pending" };
  show({ bundle: { utterances: twoUtterances, audit_signals: [signal] } });
  act(() => [...host.querySelectorAll('[aria-label="Epistemic lenses"] button')].find((b) => b.title.includes("1 finding")).click());
  expect(linesOf("Garden")).toBeNull();
  show({ bundle: { utterances }, nodes: [{ id: "solo", semantic_level: 5, node_name: "Small talk", summary: "Greetings.", source_ref: { utterance_ids: ["u1", "u3"] } }] });
  expect(host.querySelector('[aria-label^="Key lines"]')).toBeNull();
});

it("shows none when the caller turns them off, whatever makes the card active", () => {
  show({ showKeyLines: false });
  point(null, card("a"));
  focus(title("a"));
  expect(host.querySelector('[aria-label^="Key lines"]')).toBeNull();
  show({ showKeyLines: false, nodes: [pair[0]] });
  expect(host.querySelector('[aria-label^="Key lines"]')).toBeNull();
});
