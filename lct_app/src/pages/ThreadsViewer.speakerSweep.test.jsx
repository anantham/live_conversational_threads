// @vitest-environment jsdom
// Test intent ("Who the map shows", section D):
// - Every screen of the map page (private and public, desktop and phone) and the live map is really drawn, and
//   no internal voice id is in any text, title, aria-label, placeholder or option label. Option values may hold ids.
// - With nobody to show there is no invented "Speaker N", no filler ("Unknown speaker", "?", a lone colon), and
//   a pause says neither who spoke nor whether the speaker changed.
// - A name a person typed is on every screen that names people. Each colour key lists a person once.
// - Naming a voice sends its original id; what is downloaded is the original map, not the drawn one.
// Only React Flow's canvas, the video player, storage and routing are replaced; all panels are the real ones.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renameArtifactSpeaker } from "../services/youtubeMedia";

const context = vi.hoisted(() => ({ compact: false, publicId: undefined }));
vi.mock("react-router-dom", () => ({
  useNavigate: () => vi.fn(), useParams: () => ({ publicId: context.publicId }),
  useLocation: () => ({ pathname: "/view", search: "", state: null }), Link: "a",
}));
vi.mock("../services/dataProvider", () => ({ useDataProvider: () => ({ conversations: {} }) }));
vi.mock("../hooks/useMediaQuery", () => ({
  COMPACT_VIEWER_QUERY: "", mediaQueryMatches: () => context.compact, useMediaQuery: () => context.compact,
}));
vi.mock("../services/threadsLibraryStore", () => ({
  rememberThreadsArtifact: vi.fn(), getThreadsLibraryRecord: vi.fn(), getThreadsLibraryRecordByDriveFileId: vi.fn(),
}));
vi.mock("reactflow", () => {
  const flow = {
    getViewport: () => ({ x: 0, y: 0, zoom: 1 }), getZoom: () => 1, getNodes: () => [], getNode: () => undefined,
    setViewport: () => {}, fitView: () => {}, setCenter: () => {},
  };
  return {
    default: ({ nodes, nodeTypes, edges, onEdgeClick }) => <div data-testid="canvas">
      {nodes.map((node) => { const Card = nodeTypes[node.type]; return <div key={node.id} aria-label={node.ariaLabel}><Card id={node.id} data={node.data} /></div>; })}
      {edges.map((edge) => <button key={edge.id} data-testid="edge" onClick={(event) => onEdgeClick(event, edge)} />)}
    </div>,
    ReactFlowProvider: ({ children }) => children, useReactFlow: () => flow, useNodesInitialized: () => true,
    applyNodeChanges: (_changes, nodes) => nodes, Handle: () => null,
    Position: { Left: "left", Right: "right", Top: "top", Bottom: "bottom" },
  };
});
import ThreadsViewer from "./ThreadsViewer";
import LiveConversationGraph from "../components/recording/LiveConversationGraph";

const WORDS = [
  "Rainwater tanks would keep the shared garden watered through every dry month",
  "Who would look after those tanks when everyone is away in summer?",
  "Compost from the kitchen could feed the beds without buying any bags",
  "Our council grant pays for timber but not for the pump",
  "A small pump costs less than the fence we built last year",
  "The fence kept the deer away from the beans all season long",
  "Beans and squash grow well together when the soil stays damp enough",
  "Let us meet again on Sunday and measure the corner by the gate",
];
// Eight passages of 6 s. The third begins 1 s before the second ends (an overlap); a 4 s pause before the fifth and
// the seventh. The last is said twice as fast, so that the pace list is not empty.
const STARTS = [0, 6, 11, 17, 27, 33, 43, 49];
const bundleOf = (voices, extra = {}) => {
  const utterances = voices.map((speaker_id, i) => ({
    id: `utterance-${i + 1}`, sequence_number: i + 1, speaker_id, text: WORDS[i],
    timestamp_start: STARTS[i], timestamp_end: STARTS[i] + (i === 7 ? 3 : 6), duration_seconds: i === 7 ? 3 : 6,
  }));
  const moment = (n, rows) => ({
    id: `moment-${n}`, semantic_level: 1, semantic_type: "chunk", node_name: `Moment ${"ABCD"[n]}`,
    summary: `Summary of moment ${"ABCD"[n]}`, parent_id: n < 2 ? "idea-water" : "idea-soil", argument_role: "claim",
    speaker_id: utterances[rows[0]].speaker_id, timestamp_start: STARTS[rows[0]],
    source_ref: { utterance_ids: rows.map((i) => utterances[i].id) },
    source_turns: rows.map((i) => ({ utterance_id: utterances[i].id, speaker_id: utterances[i].speaker_id, text: WORDS[i] })),
  });
  const idea = (id, name, children_ids) => ({ id, semantic_level: 2, semantic_type: "idea", node_name: name, summary: `Summary of ${name}`, parent_id: "topic", children_ids });
  return {
    format: "lct.threads", format_version: 2, conversation_id: "garden", conversation_title: "Garden plan",
    utterances,
    graph_data: [
      { id: "topic", semantic_level: 3, semantic_type: "topic", node_name: "Garden", summary: "Summary of Garden", children_ids: ["idea-water", "idea-soil"] },
      idea("idea-water", "Water", ["moment-0", "moment-1"]), idea("idea-soil", "Soil", ["moment-2", "moment-3"]),
      moment(0, [0, 1]), moment(1, [2, 3]), moment(2, [4, 5]), moment(3, [6, 7]),
    ],
    edges: [{ id: "e1", from_node_id: "moment-0", to_node_id: "moment-1", relation_type: "supports", edge_kind: "semantic" }],
    edge_schema: { version: 1, directed: true, endpoint_space: "graph_data.id" },
    conversation_threads: [{ id: "thread", title: "Water thread", steps: [{ moment_id: "moment-0", evidence_utterance_ids: ["utterance-1"] }, { moment_id: "moment-1", evidence_utterance_ids: ["utterance-3"] }] }],
    diarization: utterances.map((row) => ({ speaker: row.speaker_id, start: row.timestamp_start, end: row.timestamp_end })),
    epistemic: {
      factual_claims: [{ id: "claim", node_id: "moment-0", utterance_ids: ["utterance-1"], note: "Tanks last the summer" }],
      cruxes: [], normative_assumptions: [],
    },
    full_transcript: WORDS.join(" "),
    ...extra,
  };
};
const VIDEO = { media_refs: [{ provider: "youtube", video_id: "6HmR9IaqM88", view_url: "https://www.youtube.com/watch?v=6HmR9IaqM88", time_unit: "seconds" }] };
const CODE_A = "Fq7xT2mKd09RwZbL4sVhY8", CODE_B = "pN3cE6uJa15GoXiW_7tQk2";
const SLICES = ["segment-1:1", "segment-2:1", "segment-3:1", "segment-4:1", "tracker-2:1", "segment-5:2", "Speaker not identified", "segment-7:Speaker not identified"];
// Numbers carry zeros in front, so that the id (007041) can be told from the words to show (Speaker 7041).
const NOBODY = {
  "live slices": bundleOf(SLICES),
  "one numbered voice and the marker": bundleOf(["007041", "007041", "Speaker not identified", "007041", "007041", "007041", "007041", "007041"]),
  "one hosted voice on video": bundleOf([CODE_A, CODE_A, "UNKNOWN", CODE_A, CODE_A, CODE_A, CODE_A, CODE_A], VIDEO),
};
const SOMEBODY = {
  "two numbered voices among slices": bundleOf(["007041", "008052", "segment-3:1", "008052", "007041", "tracker-2:1", "007041", "008052"]),
  "an import with UNKNOWN": bundleOf(["SPEAKER_00", "SPEAKER_01", "SPEAKER_00", "UNKNOWN", "SPEAKER_01", "SPEAKER_00", "SPEAKER_00", "SPEAKER_01"]),
  "a hosted meeting on video": bundleOf([CODE_A, CODE_B, CODE_A, CODE_B, CODE_A, CODE_B, CODE_A, CODE_B], VIDEO),
};
const INTERNAL = new RegExp(["segment-\\d+:", "tracker-\\d+:", "SPEAKER_\\d+", "UNKNOWN", "Speaker not identified",
  "0{2}7041", "0{2}8052", CODE_A, CODE_B].join("|"), "g");

let host, root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; window.__MG_DEBUG__ = false; window.location.hash = ""; localStorage.clear();
  context.compact = false; context.publicId = undefined;
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("No network in this test"))));
  window.YT = { Player: function Player() { return { destroy() {}, getPlayerState: () => -1 }; } };
  Element.prototype.scrollTo = () => {}; // jsdom has none
  mount();
});
afterEach(() => { unmount(); delete window.YT; delete Element.prototype.scrollTo; vi.unstubAllGlobals(); vi.restoreAllMocks(); globalThis.IS_REACT_ACT_ENVIRONMENT = false; });
function mount() { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); }
function unmount() { act(() => root.unmount()); host.remove(); }

// A control that is missing is an error: otherwise a screen could drop out of the sweep unnoticed.
const all = (selector) => [...document.body.querySelectorAll(selector)];
const press = async (element, what) => { if (!element) throw new Error(`Not on screen: ${what}`); await act(async () => element.click()); };
const click = (selector) => press(all(selector)[0], selector);
const clickText = (text) => press(all("button").find((b) => b.textContent.trim().startsWith(text)), text);
const showView = async (name) => {
  for (let i = 0; i < 4 && !all(`[aria-label^="Current view: ${name}."]`).length; i++) await click('[aria-label="Conversation view"] button');
  expect(all(`[aria-label^="Current view: ${name}."]`)).toHaveLength(1);
};
const fill = async (selector, value) => {
  const input = all(selector)[0];
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set.call(input, value);
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
};

/** What a person can see or hear on the screen now. `pieces` are the texts that stand alone in their element. */
const capture = (name, selector) => {
  const area = typeof selector === "string" ? all(selector)[0] : (selector || document.body);
  if (!area) throw new Error(`Not on screen: ${selector}`);
  const elements = [area, ...area.querySelectorAll("*")];
  const spoken = elements.flatMap((el) => ["title", "aria-label", "placeholder"].map((a) => el.getAttribute(a)).filter(Boolean));
  // A colon right after a name is part of it; only one with nothing before it is left over.
  const leftOver = (el) => el.textContent.trim() !== ":" || !el.previousElementSibling?.textContent.trim();
  const pieces = elements.filter((el) => !el.children.length && !el.closest("label") && leftOver(el)).map((el) => el.textContent.trim());
  return { name, spoken, pieces, text: area.textContent, all: [area.textContent, ...spoken].join("\n") };
};

async function walkSourcePanel(screens, video) {
  if (video) {
    screens.push(capture("video panel", '[aria-label="YouTube source"]'));
  } else {
    screens.push(capture("text panel: transcript", '[aria-label="Text source"]'));
    await clickText("Passages");
    screens.push(capture("text panel: passages", '[aria-label="Original source passages"]'));
  }
  screens.push(capture("naming list", '[aria-label="Speaker to name"]'));
}

async function walkDesktop(bundle) {
  const screens = [];
  const video = Boolean(bundle.media_refs);
  for (const path of ["Garden", "Water"]) {
    screens.push(capture(`landscape: ${path}`, "main"));
    await press(all("[data-landscape-node] h2 button").find((b) => b.textContent === path), path);
  }
  screens.push(capture("landscape: moments", "main"));
  await clickText("Open source");
  await walkSourcePanel(screens, video);
  await clickText("Close source");
  await press(all('[aria-label="Landscape breadcrumb"] button')[0], "breadcrumb");
  await clickText("Claims");
  screens.push(capture("landscape: lens quote", "main"));
  await clickText("All");
  await clickText("Timeline");
  for (const lanes of ["Strands", "Topics"]) {
    if (all('[aria-label="Timeline lane granularity"]').length) await clickText(lanes);
    for (const tab of ["Pace", "Overlaps", "Silences"]) {
      if (all('[aria-label="Dynamics view"]').length) await clickText(tab);
      screens.push(capture(`timeline: ${lanes}, ${tab}`, '[data-testid="conversation-timeline"]'));
    }
  }
  await clickText("Map");

  await clickText("Graph view");
  for (const tier of ["Topics", "Ideas", "Moments"]) {
    const button = all('[title^="Click to lock at"]').find((b) => b.textContent.startsWith(tier.slice(0, 5)));
    if (button) await press(button, tier);
    screens.push(capture(`graph cards: ${tier}`, '[data-testid="canvas"]'));
  }
  for (const edge of all('[data-testid="edge"]').slice(0, 1)) { await press(edge, "edge"); screens.push(capture("graph: link")); }
  for (let i = 0; i < 7; i++) {
    const mode = all('[aria-label$="(click to cycle)"]')[0];
    screens.push(capture(`graph: ${mode.textContent}`));
    await press(mode, "colour mode");
  }
  await click('[aria-label="Show legend: speakers and edge colors"]');
  screens.push(capture("graph: legend", '[aria-label="Speaker colors and edge key"]'));
  await click('[data-testid="canvas"] button[aria-label*="etails"], [data-testid="canvas"] button[title*="etails"]');
  screens.push(capture("graph: node details", "[aria-labelledby]"));
  await click('[aria-label="Show thread timeline"]');
  screens.push(capture("graph: thread timeline"));

  await showView("Discussion");
  for (let i = 0; i < 6; i++) for (const b of all('[aria-label="Discussion"] [aria-expanded="false"]')) await press(b, "branch");
  screens.push(capture("outline", '[aria-label="Discussion"]'));
  expect(screens.at(-1).text).toContain(WORDS[0]);
  await fill("#conversation-search", "garden");
  screens.push(capture("find", document.querySelector("#conversation-search")?.closest("details")));
  expect(screens.at(-1).text).toMatch(/Text matches · [1-9]/);
  return screens;
}

const openCards = () => clickText("Cards");
async function drillToPassage(onCard = () => {}) {
  const card = () => all('[data-testid="mobile-deck-card"]')[0];
  for (let i = 0; i < 5 && card().dataset.kind !== "utterance"; i++) {
    onCard();
    await click('[aria-label="Drill into a finer level of detail"]');
  }
  expect(card().dataset.kind).toBe("utterance");
  return card();
}

async function walkPhone(bundle) {
  const screens = [capture("phone landscape")];
  await clickText("Open source");
  await walkSourcePanel(screens, Boolean(bundle.media_refs));
  await clickText("Close source");
  await openCards();
  await drillToPassage(() => screens.push(capture("phone card")));
  screens.push(capture("phone passage", '[data-testid="mobile-deck-card"]'));
  expect(screens.at(-1).text).toContain(WORDS[0]);
  await click('[aria-label="More conversation options"]');
  screens.push(capture("phone options"));
  await click('[aria-label="Close options"]');
  await showView("Landscape");
  await clickText("Graph view");
  screens.push(capture("phone graph"));
  return screens;
}

const openPrivate = (bundle) => act(async () => root.render(<ThreadsViewer privateBundle={bundle} onPrivateClose={() => {}} />));
const openPublic = async (bundle) => {
  context.publicId = "00000000-0000-4000-8000-000000000001";
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => structuredClone(bundle) })));
  await act(async () => root.render(<ThreadsViewer />));
  expect(document.body.textContent).toContain("visible to everyone");
};
async function walkLive(bundle) {
  await act(async () => root.render(<LiveConversationGraph bundle={bundle} transcriptVisible recording />));
  const screens = [capture("live landscape")];
  await clickText("Timeline");
  screens.push(capture("live timeline", '[data-testid="conversation-timeline"]'));
  await clickText("Map");
  await clickText("Graph view");
  screens.push(capture("live graph"));
  return screens;
}
const walked = new Map();
/** Every screen of a bundle, drawn once. Each surface starts from a fresh page. */
const walkEverything = async (bundle) => {
  if (walked.has(bundle)) return walked.get(bundle);
  await openPrivate(bundle);
  const screens = await walkDesktop(bundle);
  unmount(); mount(); context.compact = true;
  await openPrivate(bundle);
  screens.push(...await walkPhone(bundle));
  unmount(); mount(); context.compact = false;
  walked.set(bundle, [...screens, ...await walkLive(bundle)]);
  return walked.get(bundle);
};
const found = (screens, pattern) => [...new Set(screens.flatMap(({ name, all: words }) => (words.match(pattern) || []).map((hit) => `${name}: ${hit}`)))];
const fillers = (screens) => [...new Set(screens.flatMap(({ name, pieces, spoken }) => [
  ...pieces.filter((p) => /^(\?|:|Unknown( speaker)?|Speaker)$/.test(p)), ...spoken.filter((s) => /[—:·]\s*$/.test(s)),
].map((hit) => `${name}: ${hit}`)))];
const NO_SPEAKER_WORDS = /Unknown speaker|\bUnknown\b(?! dur)/g;

describe.each(Object.entries({ ...NOBODY, ...SOMEBODY }))("%s", (_name, bundle) => {
  it("shows no internal id and no filler on any screen", async () => {
    const screens = await walkEverything(bundle);
    expect(found(screens, INTERNAL)).toEqual([]);
    expect(found(screens, NO_SPEAKER_WORDS)).toEqual([]);
    expect(fillers(screens)).toEqual([]);
  }, 30000);
});

it.each(Object.entries(NOBODY))("%s: invents nobody, gives no shares, and lets a pause be a pause", async (_name, bundle) => {
  const screens = await walkEverything(bundle);
  expect(found(screens, /Speaker \d+|\b\d+ voices?\b|Speaking time unknown|Baselines:|wpm/g)).toEqual([]);
  const maps = screens.filter((s) => /landscape|timeline|outline/.test(s.name));
  expect(found(maps, /\d+%/g)).toEqual([]);
  const pauses = screens.filter((s) => /Silences/.test(s.name));
  expect(pauses[0].text).toContain("4s pause");
  expect(found(pauses, /started by|continued|answered|spoke|speaker changed/g)).toEqual([]);
}, 30000);

it("gives floor shares only when every voice is shown, and keeps quiet about a pause beside an unknown voice", async () => {
  const share = () => all('[aria-label="Conversation flow share"]');
  await openPrivate(SOMEBODY["a hosted meeting on video"]);
  await clickText("Timeline");
  expect(share()).toHaveLength(1);
  expect(share()[0].textContent).toContain("Speaker 1");
  unmount(); mount();
  await openPrivate(SOMEBODY["two numbered voices among slices"]);
  await clickText("Timeline");
  expect(share()).toHaveLength(0);
  await clickText("Silences");
  const pause = (words) => all('[aria-label="Speaking dynamics"] li').find((li) => li.textContent.includes(words)).textContent;
  expect(pause(WORDS[4])).toContain("Speaker 7041");
  expect(pause(WORDS[6]).match(/Speaker|started by|continued|answered|spoke/)).toBeNull();
});

it.each([["live slices", NOBODY["live slices"]], ["hosted meeting", SOMEBODY["a hosted meeting on video"]]])("a public copy shows no internal id either: %s", async (_name, bundle) => {
  await openPublic(bundle);
  expect(found(await walkDesktop(bundle), INTERNAL)).toEqual([]);
}, 30000);

it("a phone card without a person keeps an accessible name", async () => {
  context.compact = true;
  await openPrivate(NOBODY["live slices"]);
  await openCards();
  const card = await drillToPassage();
  const label = card.getAttribute("aria-label")
    || (card.getAttribute("aria-labelledby") || "").split(" ").map((id) => document.getElementById(id)?.textContent || "").join(" ");
  expect(label.trim()).not.toBe("");
  expect(label.match(INTERNAL)).toBeNull();
}, 30000);

describe("names a person typed", () => {
  // Every odd slice is Asha, every even one Bela: eight ids, two people.
  const named = (bundle) => [...new Set(bundle.utterances.map((u) => u.speaker_id))].reduce((map, id, i) => renameArtifactSpeaker(map, id, i % 2 ? "Bela" : "Asha"), bundle);
  const eightSlices = Array.from({ length: 8 }, (_, i) => `segment-${i + 1}:1`);
  const bundle = named(bundleOf(eightSlices));

  it.each([
    "landscape: Garden", "landscape: lens quote", "timeline: Strands, Pace", "timeline: Strands, Overlaps", "timeline: Strands, Silences",
    "text panel: passages", "naming list", "graph cards: Moments", "graph: Color: Speaker", "graph: legend",
    "graph: node details", "outline", "find", "phone passage", "live timeline", "live graph",
  ])("appear on: %s", async (name) => {
    const typedScreens = await walkEverything(bundle);
    const matching = typedScreens.filter((s) => s.name === name);
    expect(matching).not.toEqual([]);
    expect(matching.map((s) => s.all).join("\n")).toContain("Asha");
  }, 30000);

  it("make the Landscape share line, and each colour key lists a person once", async () => {
    const typedScreens = await walkEverything(bundle);
    const screen = (name) => typedScreens.find((s) => s.name === name);
    // 8 passages of 6 s, the last (Bela) 3 s: 24 s and 21 s of 45 s.
    expect(screen("landscape: Garden").text).toContain("Asha 53% · Bela 47%");
    for (const name of ["graph: legend"]) {
      expect(screen(name).pieces.filter((p) => p === "Asha"), name).toHaveLength(1);
    }
  }, 30000);

  it("appear in the video panel", async () => {
    await openPrivate(named(bundleOf(eightSlices, VIDEO)));
    await clickText("Open source");
    const list = capture("video", '[aria-label="Source passages"]');
    expect(list.text).toContain(`Asha ${WORDS[0]}`);
    expect(list.text).toContain(`Bela ${WORDS[1]}`);
  });

  it("stand in front of the lines of a transcript that was imported with ids", async () => {
    const voices = Array.from({ length: 8 }, (_, i) => `SPEAKER_0${i % 2}`);
    await openPrivate(named(bundleOf(voices, { full_transcript: WORDS.map((w, i) => `${voices[i]}: ${w}`).join("\n") })));
    await clickText("Open source");
    const panel = capture("transcript", '[aria-label="Original source passages"]');
    expect(panel.text).toContain(`Asha: ${WORDS[0]}`);
    expect(panel.text.match(INTERNAL)).toBeNull();
  });
});

it("naming a voice changes every passage of that id in the original map, and the download keeps all ids", async () => {
  const bundle = NOBODY["live slices"];
  const original = structuredClone(bundle);
  let saved;
  URL.createObjectURL = (blob) => { saved = blob; return "blob:synthetic"; };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await openPrivate(bundle);
  await clickText("Open source");
  await fill('[aria-label="Speaker to name"]', "segment-2:1");
  await fill('[aria-label="Speaker name"]', "Asha");
  await clickText("Apply name");
  await clickText("Passages");
  expect(capture("passages", '[aria-label="Original source passages"]').text).toContain(`Asha${WORDS[1]}`);
  await clickText("Download .threads");
  const read = new FileReader();
  const json = await new Promise((resolve) => { read.onload = () => resolve(read.result); read.readAsText(saved); });
  expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(renameArtifactSpeaker(original, "segment-2:1", "Asha"))));
  expect(bundle).toEqual(original);
});
