// Test intent: lct_app/tests/intent/intent-signals-review.md. Synthetic signals only.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SitesIntentSignals from "./SitesIntentSignals";
import { SitesRuntimeContext } from "../contexts/SitesRuntimeContext";
import { LCT_BACKEND_ORIGIN } from "../services/tailnetEndpoint";

const ID = "12345678-1234-4123-8123-123456789abc";
const signal = { id: ID, conversation_id: "c1", conversation_name: "Garden call", raw_text: "Could we keep this open?",
  context_window: "Before. Could we keep this open? After.", speaker_id: "S1", source_utterance_ids: ["u1"],
  status: "active", sighting_count: 2, sightings: [] };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let host, root, calls;

function mockFetch(owner) {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (url === "/api/cloud/owner") return json({ owner });
    if (init.method === "PATCH") return json({ ...signal, status: "ready", human_reviewed: true });
    return json({ count: 1, items: [signal] });
  }));
}

async function render(keys, setKey = vi.fn()) {
  await act(async () => root.render(<MemoryRouter><SitesRuntimeContext.Provider value={{ keys, setKey }}>
    <SitesIntentSignals /></SitesRuntimeContext.Provider></MemoryRouter>));
  await act(async () => { await Promise.resolve(); });
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

it("stays closed to anyone but the owner and never contacts the backend", async () => {
  mockFetch(false);
  await render({ lct_backend: "tok" });
  expect(host.textContent).toContain("only for the Site owner");
  expect(calls.map((c) => c.url)).toEqual(["/api/cloud/owner"]);
  expect(host.querySelector("input")).toBeNull();
});

it("asks the owner for the backend token before loading", async () => {
  mockFetch(true);
  const setKey = vi.fn();
  await render({}, setKey);
  expect(calls.map((c) => c.url)).toEqual(["/api/cloud/owner"]);
  const input = host.querySelector("#lct-backend-token");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "owner-token");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => host.querySelector("form").requestSubmit());
  expect(setKey).toHaveBeenCalledWith("lct_backend", "owner-token");
});

it("lists the owner's signals and keeps one", async () => {
  mockFetch(true);
  await render({ lct_backend: "tok" });
  expect(calls[1].url).toBe(`${LCT_BACKEND_ORIGIN}/api/intent-signals?status=active%2Caccumulating%2Cready&limit=200`);
  expect(calls[1].init.headers.Authorization).toBe("Bearer tok");
  expect(host.textContent).toContain("Could we keep this open?");
  expect(host.textContent).toContain("Garden call");
  const keep = [...host.querySelectorAll("button")].find((b) => b.textContent === "Keep");
  await act(async () => keep.click());
  await act(async () => { await Promise.resolve(); });
  expect(calls.at(-1).init.method).toBe("PATCH");
  expect(host.textContent).toContain("kept");
});
