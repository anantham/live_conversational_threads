import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Test intent: transcribing a saved conversation again replaces it for good, so
 * - the control says what it does in words, not only as an icon;
 * - pressing it asks first, and the question names what is lost, that there is no undo, and that an export is no full copy;
 * - approving a revision asks the same, before anything is sent, and says the revised text is not applied;
 * - without a yes nothing is sent, whether by the first press or a later one, and the revision stays;
 * - with a yes the same calls go out as before, once;
 * - while a run is under way a second press neither asks nor sends;
 * - dismissing a revision loses nothing and does not ask.
 */

const api = vi.hoisted(() => ({
  fetchCached: vi.fn(), fetchRevisions: vi.fn(), approveRevision: vi.fn(), rejectRevision: vi.fn(), fetchNext: vi.fn(), reprocess: vi.fn(),
}));

vi.mock("react-router-dom", () => ({ useParams: () => ({ conversationId: "conversation-123" }), useNavigate: () => vi.fn() }));
vi.mock("../components/MinimalGraph", () => ({ default: () => null }));
vi.mock("../components/MinimalLegend", () => ({ default: () => null }));
vi.mock("../components/NodeDetail", () => ({ default: () => null }));
vi.mock("../components/SearchDialog", () => ({ default: () => null }));
vi.mock("../components/TimelineRibbon", () => ({ default: () => null }));
vi.mock("../components/AnalyzeMenu", () => ({ default: () => null }));
vi.mock("../components/share/ShareManagerModal", () => ({ default: () => null }));
vi.mock("../components/transcript/TranscriptReview", () => ({ default: () => null }));
vi.mock("../components/audio/exportSessionDebug", () => ({ buildConversationDebugExport: vi.fn(), downloadConversationDebugExport: vi.fn() }));
vi.mock("../services/conversationDiagnosticsApi", () => ({ fetchConversationObservability: vi.fn(async () => ({})) }));
vi.mock("../services/apiClient", () => ({
  apiFetch: vi.fn(),
  apiFetchCached: (...args) => api.fetchCached(...args),
  apiHeaders: () => ({}),
  API_BASE_URL: "",
  invalidateApiCache: vi.fn(),
  readErrorMessage: vi.fn(async () => "request failed"),
}));
// One object for the whole file: the page's effects depend on its identity.
const provider = vi.hoisted(() => ({ conversations: {} }));
vi.mock("../services/dataProvider", () => ({ useDataProvider: () => provider }));
vi.mock("../services/participantsApi", () => ({ fetchConversationParticipants: vi.fn(async () => []) }));

const json = (body) => ({ ok: true, status: 200, json: async () => body });
const stream = (text) => ({ ok: true, status: 200, body: new Response(text).body });
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

describe("ViewConversation: transcribing again", () => {
  let container;
  let root;
  let asked;
  let answer;

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.values(api).forEach((mock) => mock.mockReset());
    Object.assign(provider.conversations, {
      fetchRevisions: api.fetchRevisions, approveRevision: api.approveRevision, rejectRevision: api.rejectRevision,
      fetchNext: api.fetchNext, reprocess: api.reprocess, fetchThreadsExport: vi.fn(),
    });
    api.fetchCached.mockImplementation(async (path) => {
      if (path.endsWith("/audio/status")) return json({ download_url: "/audio.wav" });
      if (path === "/conversations/") return json([]);
      return json({ graph_data: [[{ id: "node-1", node_name: "First idea" }]], edges: [], chunk_dict: {} });
    });
    api.fetchRevisions.mockResolvedValue(json({ revisions: [{ id: "rev-1", segment_count: 2, source: "slow pass" }] }));
    api.approveRevision.mockResolvedValue(json({ next: "/api/conversations/conversation-123/reprocess" }));
    api.rejectRevision.mockResolvedValue(json({}));
    api.fetchNext.mockResolvedValue(json({}));
    api.reprocess.mockResolvedValue(stream(""));
    asked = [];
    answer = false;
    vi.spyOn(window, "confirm").mockImplementation((question) => { asked.push(question); return answer; });
    container = document.createElement("div");
    document.body.appendChild(container);
    const { default: ViewConversation } = await import("./ViewConversation");
    await act(async () => {
      root = createRoot(container);
      root.render(<ViewConversation />);
    });
    await settle();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const button = (text) => [...container.querySelectorAll("button")].find((item) => item.textContent.trim().startsWith(text));
  const press = async (text) => { await act(async () => button(text).click()); await settle(); };
  const sent = () => [api.reprocess, api.approveRevision, api.fetchNext].map((mock) => mock.mock.calls.length);

  it.each([["Re-transcribe"], ["Approve"]])("%s asks first, and names what is lost", async (label) => {
    expect(button(label).textContent).toMatch(/re-transcribe/i);
    await press(label);
    expect(asked).toHaveLength(1);
    for (const lost of [/words/, /correction/, /title/, /speaker names/, /people picked/, /privacy/, /map and its links/, /analysis/, /for good/, /no undo/]) {
      expect(asked[0]).toMatch(lost);
    }
  });

  it.each([["Re-transcribe"], ["Approve"]])("%s sends nothing without a yes, however often it is pressed", async (label) => {
    await press(label);
    await press(label);
    expect(asked).toHaveLength(2);
    expect(sent()).toEqual([0, 0, 0]);
    expect(container.textContent).toContain("Revised transcript pending review");
  });

  it.each([["Re-transcribe"], ["Approve"]])("%s does not offer an export as a full copy", async (label) => {
    await press(label);
    expect(asked[0]).toContain("An export keeps the words and the map only");
    expect(asked[0]).toContain("Only a database backup keeps everything");
  });

  it("says that the revised text is not applied", async () => {
    await press("Approve");
    expect(asked[0]).toContain("revised text itself is not applied");
    expect(button("Approve").title).not.toMatch(/apply this revised transcript/i);
  });

  it("transcribes again on a yes, once, and not a second time while that runs", async () => {
    let end;
    api.reprocess.mockResolvedValue({ ok: true, status: 200, body: { getReader: () => ({ read: () => new Promise((resolve) => { end = resolve; }) }) } });
    answer = true;
    await press("Re-transcribe");
    expect(sent()).toEqual([1, 0, 0]);
    expect(api.reprocess.mock.calls[0][0]).toBe("conversation-123");
    await press("Re-transcribe");
    expect(asked).toHaveLength(1);
    expect(sent()).toEqual([1, 0, 0]);
    await act(async () => end({ done: true }));
  });

  it("approves and transcribes again on a yes", async () => {
    answer = true;
    await press("Approve");
    expect(asked).toHaveLength(1);
    expect(api.approveRevision.mock.calls[0].slice(0, 2)).toEqual(["conversation-123", "rev-1"]);
    expect(api.fetchNext.mock.calls.map((call) => call[0])).toEqual(["/api/conversations/conversation-123/reprocess"]);
    expect(api.reprocess).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Revised transcript pending review");
  });

  it("dismisses a revision without asking", async () => {
    await press("Dismiss");
    expect(asked).toEqual([]);
    expect(api.rejectRevision).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([0, 0, 0]);
  });
});
