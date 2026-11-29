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
const outside = () => host.querySelector('[aria-label="Landscape breadcrumb"] button');
const press = (key) => act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const stageEl = () => host.querySelector('[data-testid="landscape-stage"]');
// jsdom has no layout: say where centring would put the stage.
const restAt = (top) => {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el) =>
    (el.dataset?.testid === "landscape-stage" ? { marginTop: el.style.marginTop || top } : real(el)));
};
const signalOn = (id) => ({ id: "s", source: "audit", kind: "contradiction", node_id: id, utterance_ids: ["u1"], note: "Conflicts.", decision: "pending" });
const lensButton = () => [...host.querySelectorAll('[aria-label="Epistemic lenses"] button')].find((b) => b.title.includes("1 finding"));
const named = (label, within = host) => [...within.querySelectorAll("button, summary")].find((b) => (b.getAttribute("aria-label") || b.textContent.trim()).startsWith(label));
// Focus lost to a removed, hidden or disabled control is noticed from the document, a frame later at most.
const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 60); }); });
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
  const stage = stageEl();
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

it("closes a card that focus has left for outside the cards, keeping its space while the pointer is on another", () => {
  show();
  focus(title("a"));
  point(null, card("b"));
  expect(shown("Garden")).toBe(true);
  focus(outside());
  expect(shown("Garden")).toBe(false);
  expect(linesOf("Garden")).not.toBeNull();
  expect(shown("Lake")).toBe(true);
  point(card("b"), document.body);
  expect(linesOf("Garden")).toBeNull();
  expect(linesOf("Lake")).toBeNull();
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

it("shows cards at rest again after drilling in by keyboard and stepping back up", async () => {
  const child = { id: "a1", semantic_level: 3, parent_id: "a", node_name: "Tools", summary: "Tools.", source_ref: { utterance_ids: ["u1"] } };
  show({ nodes: [...pair, child] });
  focus(title("a"));
  act(() => title("a").click());
  expect(card("a1")).not.toBeNull();
  await settle();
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
  restAt("212px");
  show();
  const stage = stageEl();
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
  expect(button.hasAttribute("aria-controls")).toBe(false);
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

// ---- Focus that goes without a blur, and focus that leaves the cards ----

const manyUtterances = Array.from({ length: 14 }, (_, i) => ({ id: `u${i + 1}`, speaker_id: "s1", timestamp_start: i * 60, text: long(`turn ${i + 1}`) }));
// Every other turn cited: six separate visits, so two are behind "+2 visits".
const manyVisits = [{ ...pair[0], source_ref: { utterance_ids: ["u1", "u3", "u5", "u7", "u9", "u11"] } }, { ...pair[1], source_ref: { utterance_ids: ["u13"] } }];
const expectAtRest = () => {
  expect(linesOf("Garden")).toBeNull();
  expect(linesOf("Lake")).toBeNull();
  expect(stageEl().style.marginTop).toBe("");
};

it("collapses when the pointer leaves after a click on a control that removes itself", async () => {
  restAt("212px");
  show({ bundle: { utterances: manyUtterances }, nodes: manyVisits });
  point(null, card("a"));
  const more = named("+2 visits");
  focus(more);
  act(() => more.click());
  expect(more.isConnected).toBe(false);
  expect(document.activeElement).toBe(document.body);
  await settle();
  // The pointer is still on it.
  expect(shown("Garden")).toBe(true);
  point(card("a"), document.body);
  expectAtRest();
  point(null, card("b"));
  point(card("b"), document.body);
  expectAtRest();
});

it("collapses a keyboard-opened card when its focused control removes itself", async () => {
  show({ bundle: { utterances: manyUtterances }, nodes: manyVisits });
  focus(named("+2 visits"));
  expect(shown("Garden")).toBe(true);
  act(() => named("+2 visits").click());
  await settle();
  expectAtRest();
  // Its neighbours are still there to move on to, and doing so opens the card again.
  focus([...card("a").querySelectorAll("button")].at(-1));
  expect(shown("Garden")).toBe(true);
});

it("notices focus lost when a boundary menu closes around the focused action", async () => {
  show({ onFlagNode: vi.fn() });
  focus(title("a"));
  const menu = card("a").querySelector("details");
  menu.open = true;
  const flag = named("Flag misfiled", menu);
  focus(flag);
  await settle();
  act(() => flag.click());
  expect(menu.open).toBe(false);
  // A browser takes focus from a control inside a closed menu at the next draw; jsdom never does.
  const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
  await settle();
  active.mockRestore();
  expect(linesOf("Garden")).toBeNull();
});

it("notices focus lost to a claim's check, confirm and cancel buttons", async () => {
  const claim = { id: "c1", node_id: "a", utterance_ids: ["u1"], note: "Rain falls.", label: "Factual claim" };
  const steps = [["Check externally"], ["Check externally", "Cancel"], ["Check externally", "Confirm & check"]];
  for (const step of steps) {
    show({ bundle: { utterances: twoUtterances, epistemic: { cruxes: [], normative_assumptions: [], factual_claims: [claim] } }, onVerifyClaim: async () => true });
    act(() => lensButton().click());
    for (const name of step) {
      const control = named(name, card("a"));
      focus(control);
      await act(async () => { control.click(); });
      expect(control.isConnected).toBe(false);
    }
    await settle();
    // The lens shows the card at rest; with the lens off, only lost focus could keep it open.
    act(() => named("All").click());
    expectAtRest();
  }
});

it.each(["disabled", "hidden"])("notices focus lost when the focused control becomes %s, at the next draw", async (attribute) => {
  show();
  const open = named("Open passage: Garden");
  focus(open);
  await settle();
  expect(shown("Garden")).toBe(true);
  let lost = false;
  const active = vi.spyOn(document, "activeElement", "get").mockImplementation(() => (lost ? document.body : open));
  open[attribute] = true;
  await act(async () => { await Promise.resolve(); });
  expect(shown("Garden")).toBe(true);
  lost = true;
  await settle();
  active.mockRestore();
  expect(linesOf("Garden")).toBeNull();
});

it("closes before the next draw when the focused control is removed, also just after focus moved to it", async () => {
  show({ bundle: { utterances: manyUtterances }, nodes: manyVisits });
  focus(title("a"));
  await settle();
  focus(named("+2 visits"));
  act(() => named("+2 visits").click());
  await act(async () => { await Promise.resolve(); });
  expectAtRest();
});

it("closes when focus set out for another control that was gone before it arrived", async () => {
  show();
  focus(title("a"));
  await settle();
  const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
  act(() => { title("a").dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: lineButtons("Garden")[0] })); });
  expect(shown("Garden")).toBe(true);
  await settle();
  active.mockRestore();
  expect(linesOf("Garden")).toBeNull();
});

it("leaves a card open when something else in it is removed but its focus stays", async () => {
  show({ bundle: { utterances: manyUtterances }, nodes: manyVisits });
  focus(title("a"));
  const reading = lineButtons("Garden")[2];
  focus(reading);
  act(() => named("+2 visits").click());
  await settle();
  expect(document.activeElement).toBe(reading);
  expect(shown("Garden")).toBe(true);
});

it("closes the card that focus leaves for the rest of the page, with no pointer on it", () => {
  restAt("212px");
  show();
  focus(title("b"));
  expect(shown("Lake")).toBe(true);
  expect(stageEl().style.marginTop).toBe("212px");
  focus(outside());
  expectAtRest();
});

it("closes it too when focus goes to nothing", () => {
  show();
  focus(title("b"));
  act(() => document.activeElement.blur());
  expectAtRest();
});

it("keeps the card open under the pointer when focus leaves the cards", () => {
  show();
  point(null, card("b"));
  focus(title("b"));
  focus(outside());
  expect(shown("Lake")).toBe(true);
  point(card("b"), document.body);
  expectAtRest();
});

it("closes an arrow-picked card when focus goes anywhere else, and the pointer's card takes over", () => {
  show();
  press("ArrowRight");
  expect(shown("Garden")).toBe(true);
  focus(outside());
  expectAtRest();
  press("ArrowRight");
  expect(shown("Lake")).toBe(true);
  point(null, card("a"));
  expect(shown("Garden")).toBe(true);
  expect(shown("Lake")).toBe(false);
});

it("stays closed after Next then Previous", () => {
  const four = [...pair, { ...pair[1], id: "c", node_name: "Third" }, { ...pair[1], id: "d", node_name: "Fourth" }];
  show({ nodes: four });
  focus(title("b"));
  focus(named("Next siblings"));
  act(() => named("Next siblings").click());
  expect(card("d")).not.toBeNull();
  focus(named("Previous siblings"));
  act(() => named("Previous siblings").click());
  expectAtRest();
});

it("stays closed after Timeline then Map, also when no mouseleave came", async () => {
  show();
  const go = (name) => { act(() => [...host.querySelectorAll('[aria-label="Surface mode"] button')].find((b) => b.textContent === name).click()); };
  focus(title("b"));
  focus(outside());
  go("Timeline");
  go("Map");
  expectAtRest();
  // Switched from the keyboard with the pointer resting on a card: the card goes without a mouseleave.
  point(null, card("a"));
  go("Timeline");
  go("Map");
  expectAtRest();
  // Nor does a later focus change bring back the card the pointer was once on, or its kept space.
  focus(outside());
  focus(title("b"));
  focus(outside());
  expectAtRest();
});

it("forgets kept space when the cards change under a resting pointer", async () => {
  const child = { id: "a1", semantic_level: 3, parent_id: "a", node_name: "Tools", summary: "Tools.", source_ref: { utterance_ids: ["u1"] } };
  show({ nodes: [...pair, child] });
  point(null, card("a"));
  act(() => title("a").click());
  expect(card("a1")).not.toBeNull();
  await settle();
  press("Escape");
  expect(linesOf("Garden")).toBeNull();
  expect(linesOf("Lake")).toBeNull();
});

it("keeps the card under the pointer open when another card joins it", () => {
  restAt("212px");
  show();
  point(null, card("a"));
  expect(stageEl().style.marginTop).toBe("212px");
  show({ nodes: [...pair, { ...pair[1], id: "c", node_name: "Third" }] });
  expect(card("c")).not.toBeNull();
  expect(shown("Garden")).toBe(true);
  // Different cards have a different resting place: centre again rather than pin the old one.
  expect(stageEl().style.marginTop).toBe("");
  // Nor has it forgotten where the pointer is.
  focus(title("b"));
  focus(outside());
  expect(shown("Garden")).toBe(true);
});

it("keeps the space of a card opened by focus or arrow keys once the pointer is on the cards", () => {
  show();
  focus(title("a"));
  point(null, card("b"));
  focus(title("b"));
  expect(shown("Garden")).toBe(false);
  expect(linesOf("Garden")).not.toBeNull();
  point(card("b"), document.body);
  expect(linesOf("Garden")).toBeNull();
  focus(outside());

  press("ArrowRight");
  expect(shown("Garden")).toBe(true);
  point(null, card("b"));
  expect(shown("Garden")).toBe(false);
  expect(linesOf("Garden")).not.toBeNull();
});

it("does not close on the way between two controls of a card", () => {
  show();
  focus(title("a"));
  const line = lineButtons("Garden")[0];
  // A browser runs listeners, and React, while focus is between the two and nothing has it.
  const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
  act(() => { title("a").dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: line })); });
  expect(lineButtons("Garden")[0]).toBe(line);
  expect(shown("Garden")).toBe(true);
  active.mockRestore();
});

it("does not close when the page changes on the way between two controls of a card", async () => {
  show();
  focus(title("a"));
  const line = lineButtons("Garden")[0];
  const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
  await act(async () => {
    title("a").dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: line }));
    card("b").append(document.createElement("span"));
    await Promise.resolve();
  });
  expect(lineButtons("Garden")[0]).toBe(line);
  active.mockRestore();
});

it("goes on from the focused card with the arrow keys, as on main", () => {
  show();
  focus(title("a"));
  press("ArrowRight");
  expect(shown("Lake")).toBe(true);
  expect(shown("Garden")).toBe(true);
  focus(outside());
  press("ArrowLeft");
  expect(shown("Garden")).toBe(true);
  expect(linesOf("Lake")).toBeNull();
});

it("keeps the space of a card that focus opened and left while the pointer rests between the cards", () => {
  show();
  point(null, stageEl());
  focus(title("a"));
  focus(title("b"));
  expect(shown("Garden")).toBe(false);
  expect(linesOf("Garden")).not.toBeNull();
});

it("forgets the pointer once it has left: no kept space, and no card coming back", () => {
  show();
  point(null, card("a"));
  point(card("a"), document.body);
  focus(title("a"));
  focus(title("b"));
  expect(linesOf("Garden")).toBeNull();
  focus(outside());
  expectAtRest();
});

it("leaves the arrow-picked card open when the pointer leaves another", () => {
  show();
  point(null, card("a"));
  press("ArrowRight");
  expect(shown("Lake")).toBe(true);
  expect(shown("Garden")).toBe(false);
  point(card("a"), document.body);
  expect(shown("Lake")).toBe(true);
  expect(linesOf("Garden")).toBeNull();
});

it("shows the detail around open key lines when the arrow keys are elsewhere", () => {
  show();
  point(null, card("a"));
  focus(title("b"));
  focus(outside());
  expect(shown("Garden")).toBe(true);
  expect(linesOf("Garden").closest(".opacity-0")).toBeNull();
});

it("starts at rest after the cards have all gone and come back", () => {
  show();
  point(null, card("a"));
  show({ nodes: [] });
  expect(stageEl()).toBeNull();
  show();
  focus(title("a"));
  focus(title("b"));
  expect(linesOf("Garden")).toBeNull();
});

it("ignores focus on something outside the landscape that names the same card", () => {
  const foreign = document.createElement("div");
  foreign.dataset.landscapeNode = "a";
  foreign.innerHTML = "<button>elsewhere</button>";
  document.body.append(foreign);
  show();
  focus(foreign.firstChild);
  expectAtRest();
  foreign.remove();
});

it("leaves nothing listening when it goes", () => {
  const live = new Map();
  const count = (n) => (type) => { live.set(type, (live.get(type) || 0) + n); };
  const add = vi.spyOn(document, "addEventListener").mockImplementation(count(1));
  const remove = vi.spyOn(document, "removeEventListener").mockImplementation(count(-1));
  const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
  const host2 = document.createElement("div");
  const root2 = createRoot(host2);
  act(() => root2.render(<SpatialLandscapeCanvas bundle={{ utterances: twoUtterances }} nodes={pair} />));
  expect(live.get("focusin")).toBe(1);
  act(() => root2.unmount());
  expect([...live.values()]).toEqual([...live.values()].map(() => 0));
  expect(disconnect).toHaveBeenCalledTimes(1);
  add.mockRestore();
  remove.mockRestore();
});

// ---- The held top: when it is right to pin, and when it is stale ----

it("holds the top while only kept space is open", () => {
  restAt("212px");
  show();
  point(null, card("a"));
  point(card("a"), stageEl());
  expect(shown("Garden")).toBe(false);
  expect(stageEl().style.marginTop).toBe("212px");
});

it("holds the top for a card opened beside one a lens shows at rest", () => {
  restAt("212px");
  show({ bundle: { utterances: twoUtterances, audit_signals: [signalOn("a")] } });
  act(() => lensButton().click());
  expect(shown("Garden")).toBe(true);
  expect(stageEl().style.marginTop).toBe("");
  point(null, card("b"));
  expect(stageEl().style.marginTop).toBe("212px");
});

it("lets go when the lens, the width or the height changes while a card is open", () => {
  const sized = (name, value) => Object.defineProperty(stageEl().parentElement, name, { configurable: true, value });
  restAt("212px");
  show({ bundle: { utterances: twoUtterances, audit_signals: [signalOn("a")] } });
  point(null, card("b"));
  expect(stageEl().style.marginTop).toBe("212px");
  act(() => lensButton().click());
  expect(shown("Lake")).toBe(true);
  expect(stageEl().style.marginTop).toBe("");
  for (const side of ["offsetWidth", "offsetHeight"]) {
    point(card("b"), document.body);
    point(null, card("b"));
    expect(stageEl().style.marginTop).toBe("212px");
    sized(side, 400);
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(stageEl().style.marginTop).toBe("");
    // Still open: where it stands now is not a resting place either.
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(stageEl().style.marginTop).toBe("");
  }
});

it("holds the resting top again when the size comes back while the card is still open", () => {
  const height = (value) => {
    Object.defineProperty(stageEl().parentElement, "offsetHeight", { configurable: true, value });
    act(() => { window.dispatchEvent(new Event("resize")); });
  };
  restAt("212px");
  show();
  height(700);
  point(null, card("a"));
  expect(stageEl().style.marginTop).toBe("212px");
  // Centring the opened card would put the stage elsewhere: only the remembered top is right below.
  vi.restoreAllMocks();
  restAt("94px");
  height(500);
  expect(stageEl().style.marginTop).toBe("");
  height(700);
  expect(shown("Garden")).toBe(true);
  expect(stageEl().style.marginTop).toBe("212px");
});

it("does not hold the top for a card that has no key lines to open", () => {
  restAt("212px");
  show({ bundle: { utterances: [{ ...twoUtterances[0], text: "Yeah." }, { ...twoUtterances[1], text: "Mm." }, twoUtterances[2]] } });
  point(null, card("a"));
  expect(stageEl().style.marginTop).toBe("");
});

it("without hover, holds the top for a lone card too when its button opens the lines", () => {
  cannotHover();
  restAt("212px");
  show({ nodes: [pair[0]] });
  expect(stageEl().style.marginTop).toBe("");
  act(() => named("Key lines: Garden").click());
  expect(stageEl().style.marginTop).toBe("212px");
  act(() => named("Key lines: Garden").click());
  expect(stageEl().style.marginTop).toBe("");
});
