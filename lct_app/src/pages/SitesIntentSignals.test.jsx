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
let host, root, calls, owner, patch, saved;

function mockFetch(initialOwner, { list, onPatch } = {}) {
  calls = []; owner = initialOwner; patch = onPatch; saved = signal;
  vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (url === "/api/cloud/owner") return typeof owner === "function" ? owner() : json({ owner });
    if (init.method === "PATCH") {
      if (patch) return patch(init);
      saved = { ...saved, ...JSON.parse(init.body), human_reviewed: true };
      return json(saved);
    }
    return list ? list(url, init) : json({ count: 1, items: [saved] });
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
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); globalThis.IS_REACT_ACT_ENVIRONMENT = false; });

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
  expect(host.textContent).toContain("kept");
  // The saved review is then reconciled by re-reading the current filter.
  expect(backendCalls().at(-1).init.method).toBe("GET");
});


const pendingChecks = [];
const holdOwnerChecks = (answer) => { owner = () => new Promise((resolve) => { pendingChecks.push(() => resolve(json({ owner: answer }))); }); };
const releaseChecks = async () => { while (pendingChecks.length) await act(async () => pendingChecks.shift()()); await flush(); };
const visibility = (state) => vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
const patches = () => backendCalls().filter((c) => c.init.method === "PATCH");

it("drops the token and every signal when ownership is lost on return to the tab", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  expect(host.textContent).toContain("Could we keep this open?");
  owner = false;
  visibility("hidden"); await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  visibility("visible"); await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await flush();
  expect(host.textContent).not.toContain("Could we keep this open?");
  expect(host.textContent).toContain("only for the Site owner");
  owner = true;
  visibility("hidden"); await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  visibility("visible"); await act(async () => document.dispatchEvent(new Event("visibilitychange")));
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
  holdOwnerChecks(true);
  await act(async () => button("Keep").click());
  await act(async () => button("Close and forget token").click());
  await releaseChecks();
  expect(patches()).toEqual([]);
  expect(host.querySelector("#lct-backend-token")).not.toBeNull();
});

it("hides private content when the tab is hidden, and a check started before cannot reopen it", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  holdOwnerChecks(true);
  await act(async () => button("Keep").click()); // its owner check is now pending
  visibility("hidden"); await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(host.textContent).not.toContain("Could we keep this open?");
  await releaseChecks();
  expect(host.textContent).not.toContain("Could we keep this open?");
  expect(patches()).toEqual([]);
  visibility("visible");
});

it("ends everything when the page is left, even into the back-forward cache", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  await act(async () => window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true })));
  expect(host.textContent).not.toContain("Could we keep this open?");
  await act(async () => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));
  await flush();
  expect(host.querySelector("#lct-backend-token")).not.toBeNull();
});

it("ends the token when the backend refuses it on a review, and asks again", async () => {
  mockFetch(true, { onPatch: () => json({ detail: "no" }, 401) });
  await render();
  await enterToken();
  await act(async () => button("Keep").click());
  await flush();
  expect(host.textContent).not.toContain("Could we keep this open?");
  expect(host.textContent).toContain("refused this token");
  expect(host.querySelector("#lct-backend-token")).not.toBeNull();
});

it.each([[404, "no longer available"], [409, "cannot be changed"]])("removes a signal refused with %i at once and keeps the reason", async (status, reason) => {
  let reads = 0;
  mockFetch(true, { onPatch: () => json({ detail: "x" }, status),
    list: () => (reads++ === 0 ? json({ count: 1, items: [signal] }) : new Promise(() => {})) });
  await render();
  await enterToken();
  await act(async () => button("Keep").click());
  await flush();
  expect(reads).toBe(2); // the re-read has started and is still pending
  expect(host.querySelector("blockquote")).toBeNull(); // the card is gone; the failure names it
  expect(host.textContent).toContain(reason);
});

it("re-checks ownership when a visible window regains focus", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  owner = false;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await flush();
  expect(host.textContent).not.toContain("Could we keep this open?");
  expect(host.textContent).toContain("only for the Site owner");
});

it("keeps unsent notes through a failed check and restores them after a successful retry", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  const input = host.querySelector(`#note-${ID}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "half a thought");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  owner = "garbled";
  await act(async () => window.dispatchEvent(new Event("focus")));
  await flush();
  expect(host.textContent).toContain("could not be checked");
  expect(host.textContent).not.toContain("Could we keep this open?");
  owner = true;
  await act(async () => button("Try again").click());
  await flush();
  expect(host.querySelector(`#note-${ID}`).value).toBe("half a thought");
});

it("retries a failed list by choosing the same filter again", async () => {
  let reads = 0;
  mockFetch(true, { list: () => (reads++ === 0 ? json({}, 500) : json({ count: 1, items: [signal] })) });
  await render();
  await enterToken();
  expect(host.textContent).toContain("HTTP 500");
  await act(async () => button("Open").click());
  await flush();
  expect(host.textContent).not.toContain("HTTP 500");
  expect(host.textContent).toContain("Could we keep this open?");
});

it("lets two overlapping reviews both complete", async () => {
  const second = { ...signal, id: "22345678-1234-4123-8123-123456789abc", raw_text: "Another thread to keep." };
  mockFetch(true, { list: () => json({ count: 2, items: [signal, second] }),
    onPatch: (init) => json({ ...(init.body && JSON.parse(init.body)), ...signal, status: "ready", human_reviewed: true,
      id: backendCalls().at(-1).url.split("/").pop() }) });
  await render();
  await enterToken();
  holdOwnerChecks(true);
  const keeps = [...host.querySelectorAll("li button")].filter((b) => b.textContent === "Keep");
  await act(async () => keeps[0].click());
  await act(async () => keeps[1].click());
  await releaseChecks();
  expect(patches().map((c) => c.url.split("/").pop()).sort()).toEqual([ID, second.id].sort());
});

it("shows a saved review even when re-reading the list then fails", async () => {
  let reads = 0;
  mockFetch(true, { list: () => (reads++ === 0 ? json({ count: 1, items: [signal] }) : json({}, 500)) });
  await render();
  await enterToken();
  await act(async () => button("Keep").click());
  await flush();
  expect(host.textContent).toContain("kept");
  expect(host.textContent).toContain("HTTP 500");
});

it("hides private content when the window loses focus, even while still visible", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  await act(async () => window.dispatchEvent(new Event("blur")));
  expect(host.textContent).not.toContain("Could we keep this open?");
  await act(async () => window.dispatchEvent(new Event("focus")));
  await flush();
  expect(host.textContent).toContain("Could we keep this open?");
});

it("locks the note while its review runs, and says so when a pause stops the review before it is sent", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  const input = host.querySelector(`#note-${ID}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "worth it");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  holdOwnerChecks(true);
  await act(async () => button("Keep").click());
  expect(host.querySelector(`#note-${ID}`).disabled).toBe(true);
  await act(async () => window.dispatchEvent(new Event("blur")));
  owner = true;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await releaseChecks();
  expect(patches()).toEqual([]);
  expect(host.textContent).toContain("paused before sending and not saved");
  expect(host.querySelector(`#note-${ID}`).value).toBe("worth it");
});

it("applies a review against the filter shown when its reply arrives", async () => {
  let release, abandoned = false;
  mockFetch(true, { onPatch: (init) => new Promise((resolve) => { release = () => { abandoned = true; resolve(json({ ...signal, ...JSON.parse(init.body), human_reviewed: true })); }; }),
    // Open never answers after the review, so only the immediate application can remove the card.
    list: (url) => (url.includes("status=all") || (url.includes("status=active") && !abandoned) ? json({ count: 1, items: [signal] }) : new Promise(() => {})) });
  await render();
  await enterToken();
  await act(async () => button("All").click());
  await flush();
  const letGo = [...host.querySelectorAll("li button")].find((b) => b.textContent === "Let go");
  await act(async () => letGo.click());
  await flush();
  await act(async () => button("Open").click());
  await flush();
  expect(host.textContent).toContain("Could we keep this open?");
  await act(async () => release());
  await flush();
  // The abandoned signal no longer belongs to Open, which is the filter now shown.
  expect(host.textContent).not.toContain("Could we keep this open?");
});

it("ignores a token refusal that arrives after its epoch ended", async () => {
  let refuse;
  mockFetch(true, { list: () => new Promise((resolve) => { refuse = () => resolve(json({}, 401)); }) });
  await render();
  await enterToken();
  const stale = refuse;
  await act(async () => window.dispatchEvent(new Event("blur")));
  await act(async () => window.dispatchEvent(new Event("focus")));
  await flush();
  await act(async () => stale());
  await flush();
  expect(host.textContent).not.toContain("refused this token");
  expect(host.querySelector("#lct-backend-token")).toBeNull();
});

it.each([[true, 1], [false, 0]])("reads the list only after a fresh owner check says yes (%s)", async (answer, reads) => {
  mockFetch(true);
  await render();
  await enterToken();
  const before = backendCalls().length;
  holdOwnerChecks(answer);
  await act(async () => button("Ready").click());
  await flush();
  expect(backendCalls().length).toBe(before); // waiting on the check
  await releaseChecks();
  expect(backendCalls().length).toBe(before + reads);
});

it("stays closed in a window that becomes visible without focus", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  await act(async () => window.dispatchEvent(new Event("blur")));
  visibility("hidden"); await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  const before = calls.length;
  visibility("visible"); await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await flush();
  expect(host.textContent).not.toContain("Could we keep this open?");
  expect(calls.length).toBe(before);
  focus.mockReturnValue(true);
  await act(async () => window.dispatchEvent(new Event("focus")));
  await flush();
  expect(host.textContent).toContain("Could we keep this open?");
});

it("reports every review a pause stopped, unsent and unconfirmed alike", async () => {
  const second = { ...signal, id: "22345678-1234-4123-8123-123456789abc", raw_text: "Another thread to keep." };
  mockFetch(true, { list: () => json({ count: 2, items: [signal, second] }), onPatch: () => new Promise(() => {}) });
  await render();
  await enterToken();
  const keeps = () => [...host.querySelectorAll("li button")].filter((b) => b.textContent === "Keep");
  await act(async () => keeps()[0].click()); // its check passes and the PATCH is sent
  await flush();
  holdOwnerChecks(true);
  await act(async () => keeps()[1].click()); // its check is still pending
  await act(async () => window.dispatchEvent(new Event("blur")));
  owner = true;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await releaseChecks();
  expect(patches()).toHaveLength(1);
  expect(host.textContent).toContain("1 review was paused before sending and not saved");
  expect(host.textContent).toContain("1 review was sent but not confirmed");
});

it("keeps one identity for a signal whose reply id differs only in letter case", async () => {
  let reads = 0, releaseRead;
  mockFetch(true, { onPatch: (init) => json({ ...signal, ...JSON.parse(init.body), id: ID.toUpperCase(), human_reviewed: true }),
    list: () => (reads++ === 0 ? json({ count: 1, items: [signal] })
      : new Promise((resolve) => { releaseRead = () => resolve(json({ count: 1, items: [{ ...signal, status: "ready", human_reviewed: true }] })); })) });
  await render();
  await enterToken();
  await act(async () => button("Keep").click());
  await flush();
  expect(host.textContent).toContain("kept");
  const input = host.querySelector(`#note-${ID}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "a later thought");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => releaseRead());
  await flush();
  expect(host.querySelector(`#note-${ID}`).value).toBe("a later thought");
});

it("reports a review whose owner check passes in a window that lost focus", async () => {
  mockFetch(true);
  await render();
  await enterToken();
  holdOwnerChecks(true);
  await act(async () => button("Keep").click());
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  await releaseChecks();
  expect(host.textContent).not.toContain("Could we keep this open?");
  focus.mockReturnValue(true);
  owner = true;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await flush();
  expect(patches()).toEqual([]);
  expect(host.textContent).toContain("paused before sending and not saved");
});

it("shows no earlier error to someone who is not the owner", async () => {
  mockFetch(true, { onPatch: () => json({}, 500) });
  await render();
  await enterToken();
  await act(async () => button("Keep").click());
  await flush();
  expect(host.textContent).toContain("HTTP 500");
  owner = false;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await flush();
  expect(host.textContent).not.toContain("HTTP 500");
});

it("keeps a saved review when an older list read arrives right after it", async () => {
  let reads = 0, releaseOld, releasePatch;
  mockFetch(true, {
    onPatch: (init) => new Promise((resolve) => { releasePatch = () => resolve(json({ ...signal, ...JSON.parse(init.body), human_reviewed: true })); }),
    list: () => {
      reads += 1;
      if (reads === 1) return json({ count: 1, items: [signal] });
      if (reads === 2) return new Promise((resolve) => { releaseOld = () => resolve(json({ count: 1, items: [signal] })); });
      return json({}, 500);
    } });
  await render();
  await enterToken();
  await act(async () => button("Open").click()); // starts a read that will answer late
  await flush();
  await act(async () => button("Keep").click());
  await flush();
  // Both answers land before React re-renders: the review first, the older read just after.
  await act(async () => {
    releasePatch();
    for (let k = 0; k < 20; k += 1) await Promise.resolve();
    releaseOld();
    for (let k = 0; k < 20; k += 1) await Promise.resolve();
  });
  await flush();
  expect(host.textContent).toContain("kept");
  expect(host.textContent).not.toContain("ready, not yet reviewed");
});

it("hides an earlier error while access cannot be confirmed", async () => {
  mockFetch(true, { onPatch: () => json({}, 500) });
  await render();
  await enterToken();
  await act(async () => button("Keep").click());
  await flush();
  expect(host.textContent).toContain("HTTP 500");
  owner = "garbled";
  await act(async () => window.dispatchEvent(new Event("focus")));
  await flush();
  expect(host.textContent).toContain("could not be checked");
  expect(host.textContent).not.toContain("HTTP 500");
});

it("keeps every concurrent review failure visible", async () => {
  const second = { ...signal, id: "22345678-1234-4123-8123-123456789abc", raw_text: "Another thread to keep." };
  mockFetch(true, { list: () => json({ count: 2, items: [signal, second] }), onPatch: () => json({}, 409) });
  await render();
  await enterToken();
  const keeps = [...host.querySelectorAll("li button")].filter((b) => b.textContent === "Keep");
  await act(async () => { keeps[0].click(); keeps[1].click(); });
  await flush();
  expect(host.textContent).toContain("“Could we keep this open?”: A formalized");
  expect(host.textContent).toContain("“Another thread to keep.”: A formalized");
});

it("says a review could not be confirmed when its reply is lost, keeps the note and re-reads", async () => {
  let reads = 0;
  mockFetch(true, { onPatch: () => { throw new TypeError("network down"); }, list: () => { reads += 1; return json({ count: 1, items: [signal] }); } });
  await render();
  await enterToken();
  const input = host.querySelector(`#note-${ID}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "keep this note");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Keep").click());
  await flush();
  expect(host.textContent).toContain("could not be confirmed");
  expect(reads).toBe(2);
  expect(patches()).toHaveLength(1);
  expect(host.querySelector(`#note-${ID}`).value).toBe("keep this note");
});

it("drops failure excerpts when the backend later refuses the token", async () => {
  const second = { ...signal, id: "22345678-1234-4123-8123-123456789abc", raw_text: "Another thread to keep." };
  let patchCount = 0;
  mockFetch(true, { onPatch: () => (patchCount++ === 0 ? json({}, 409) : json({}, 401)),
    list: () => json({ count: 2, items: [signal, second] }) });
  await render();
  await enterToken();
  const keeps = () => [...host.querySelectorAll("li button")].filter((b) => b.textContent === "Keep");
  await act(async () => keeps()[0].click());
  await flush();
  expect(host.querySelector('ul[role="alert"]').textContent).toContain("Could we keep this open?");
  await act(async () => keeps().at(-1).click());
  await flush();
  expect(host.querySelector("#lct-backend-token")).not.toBeNull();
  expect(host.textContent).not.toContain("Could we keep this open?");
});

it("locks a card whose review outcome is unknown until the list is read again", async () => {
  let reads = 0, releaseRead;
  mockFetch(true, { onPatch: () => { throw new TypeError("network down"); },
    list: () => (reads++ === 0 ? json({ count: 1, items: [signal] })
      : new Promise((resolve) => { releaseRead = () => resolve(json({ count: 1, items: [{ ...signal, human_reviewed: true }] })); })) });
  await render();
  await enterToken();
  await act(async () => button("Keep").click());
  await flush();
  expect(host.textContent).toContain("checking what was saved");
  expect([...host.querySelectorAll("li button")].every((b) => b.disabled)).toBe(true);
  await act(async () => releaseRead());
  await flush();
  expect(host.textContent).toContain("kept");
  expect(button("Let go") && [...host.querySelectorAll("li button")].some((b) => !b.disabled)).toBe(true);
});
