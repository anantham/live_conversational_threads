// Test intent: lct_app/tests/intent/intent-signals-review.md. Synthetic signals only.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SitesIntentSignals from "./SitesIntentSignals";
import { LCT_BACKEND_ORIGIN } from "../services/tailnetEndpoint";

const ID = "12345678-1234-4123-8123-123456789abc";
const signal = { id: ID, conversation_id: "c1", conversation_name: "Garden call", raw_text: "Could we keep this open?",
  context_window: "Before. Could we keep this open? After.", speaker_id: "S1", source_utterance_ids: ["u1"],
  status: "ready", human_reviewed: false, human_review_note: null, sightings: [] };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let host, root, calls, owner, patch;

function mockFetch(initialOwner, { list, onPatch } = {}) {
  calls = []; owner = initialOwner; patch = onPatch;
  vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (url === "/api/cloud/owner") return typeof owner === "function" ? owner() : json({ owner });
    if (init.method === "PATCH") return patch ? patch(init) : json({ ...signal, ...JSON.parse(init.body), human_reviewed: true });
    return list ? list(url, init) : json({ count: 1, items: [signal] });
  }));
}

const flush = async () => { for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); }); };
const backendCalls = () => calls.filter((c) => c.url.startsWith(LCT_BACKEND_ORIGIN));
const button = (label) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);

async function render() {
  await act(async () => root.render(<MemoryRouter><SitesIntentSignals /></MemoryRouter>));
  await flush();
}

async function enterToken(value = "owner-token") {
  const input = host.querySelector("#lct-backend-token");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => host.querySelector("form").requestSubmit());
  await flush();
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

it("stays closed to anyone but the owner and never contacts the backend", async () => {
  mockFetch(false);
  await render();
  expect(host.textContent).toContain("only for the Site owner");
  expect(backendCalls()).toEqual([]);
  expect(host.querySelector("input")).toBeNull();
});

it("tells a failed access check apart from a refusal", async () => {
  mockFetch("garbled");
  await render();
  expect(host.textContent).toContain("could not be checked");
  expect(backendCalls()).toEqual([]);
});

it("keeps the token in memory only, lists the owner's signals and keeps an unreviewed ready one", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  expect(localStorage.length).toBe(0);
  expect(backendCalls()[0].url).toBe(`${LCT_BACKEND_ORIGIN}/api/intent-signals?status=active%2Caccumulating%2Cready&limit=200`);
  expect(backendCalls()[0].init.headers.Authorization).toBe("Bearer owner-token");
  expect(host.textContent).toContain("Garden call");
  expect(host.textContent).toContain("ready, not yet reviewed");
  await act(async () => button("Keep").click());
  await flush();
  expect(backendCalls().filter((c) => c.init.method === "PATCH")).toHaveLength(1);
  // The saved review is reconciled by reloading the current filter.
  expect(backendCalls().at(-1).init.method).toBe("GET");
});

it("drops the token and every signal when ownership is lost while the page is open", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  expect(host.textContent).toContain("Could we keep this open?");
  owner = false;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await flush();
  expect(host.textContent).not.toContain("Could we keep this open?");
  expect(host.textContent).toContain("only for the Site owner");
  owner = true;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await flush();
  expect(host.querySelector("#lct-backend-token")).not.toBeNull();
});

it("shows the latest filter even when an earlier reply arrives last", async () => {
  let releaseFirst;
  mockFetch(true, { list: (url) => (url.includes("status=active")
    ? new Promise((resolve) => { releaseFirst = () => resolve(json({ count: 1, items: [signal] })); })
    : json({ count: 0, items: [] })) });
  await render();
  await enterToken();
  await act(async () => button("Let go").click());
  await flush();
  expect(host.textContent).toContain("No intent signals here.");
  await act(async () => releaseFirst());
  await flush();
  expect(host.textContent).toContain("No intent signals here.");
  expect(host.textContent).not.toContain("Could we keep this open?");
});

it("sends no review once the token is forgotten while the review's owner check is pending", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  let releaseCheck;
  owner = () => new Promise((resolve) => { releaseCheck = () => resolve(json({ owner: true })); });
  await act(async () => button("Keep").click());
  await act(async () => button("Close and forget token").click());
  await act(async () => releaseCheck());
  await flush();
  expect(backendCalls().filter((c) => c.init.method === "PATCH")).toEqual([]);
  expect(host.querySelector("#lct-backend-token")).not.toBeNull();
});

it("hides private content as soon as the tab is hidden, until a fresh check passes", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  let releaseCheck;
  owner = () => new Promise((resolve) => { releaseCheck = () => resolve(json({ owner: false })); });
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(host.textContent).not.toContain("Could we keep this open?");
  visibility.mockReturnValue("visible");
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(host.textContent).not.toContain("Could we keep this open?");
  await act(async () => releaseCheck());
  await flush();
  expect(host.textContent).toContain("only for the Site owner");
});

it("ends the session when the backend refuses the token on a review", async () => {
  mockFetch(true, { onPatch: () => json({ detail: "no" }, 401) });
  await render();
  await enterToken();
  await act(async () => button("Keep").click());
  await flush();
  expect(host.textContent).not.toContain("Could we keep this open?");
  expect(host.textContent).toContain("refused this token");
  expect(host.querySelector("#lct-backend-token")).not.toBeNull();
});
