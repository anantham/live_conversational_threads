// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { listSaved, apiFetch, navigate, listLocal, loadDraft } = vi.hoisted(() => ({
  listSaved: vi.fn(), apiFetch: vi.fn(), navigate: vi.fn(), listLocal: vi.fn(), loadDraft: vi.fn(),
}));
const provider = { conversations: { listSaved } };
vi.mock("react-router-dom", async (importOriginal) => ({ ...(await importOriginal()), useNavigate: () => navigate }));
vi.mock("../services/dataProvider", () => ({ useDataProvider: () => provider }));
vi.mock("../services/apiClient", () => ({ apiFetch, API_BASE_URL: "https://owner.example" }));
vi.mock("../components/browse/IndrasNetAudioLibrary", () => ({ default: () => <div>Owner audio library</div> }));
vi.mock("../components/threads/ThreadsFileButton", () => ({ default: () => <button type="button">Open .threads file</button> }));
vi.mock("../hooks/useThreadsFileDrop", () => ({ useThreadsFileDrop: () => ({ isDraggingFile: false, dropTargetProps: {} }) }));
vi.mock("../services/threadsLibraryStore", () => ({
  listThreadsLibraryRecords: listLocal,
  removeThreadsLibraryRecord: vi.fn(),
}));
vi.mock("../services/localDraftStore", () => ({
  loadLatestDraft: loadDraft,
  summarizeLocalDraft: () => ({ title: "Device draft", nodeCount: 2 }),
}));

import { MemoryRouter } from "react-router-dom";
import Browse from "./Browse";

let root;
let container;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  listSaved.mockReset();
  apiFetch.mockReset();
  navigate.mockReset();
  listLocal.mockReset().mockResolvedValue([{
    id: "artifact-1", title: "Local file", lastOpenedAt: "2026-10-01T00:00:00Z", nodeCount: 2, sourceName: "test.threads",
  }]);
  loadDraft.mockReset().mockResolvedValue({ id: "draft-1" });
  listSaved.mockResolvedValue({ json: async () => ({ items: [] }) });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllEnvs();
});

async function renderBrowse() {
  await act(async () => root.render(<MemoryRouter><Browse /></MemoryRouter>));
}

describe("Browse Sites access", () => {
  it("keeps browser-local file and draft controls without mounting owner audio or server history", async () => {
    vi.stubEnv("VITE_SITES_MODE", "true");
    await renderBrowse();
    expect(container.textContent).toContain("Open .threads file");
    expect(container.textContent).toContain("Local file");
    expect(container.textContent).toContain("Device draft");
    expect(container.textContent).toContain("On this device");
    expect(container.textContent).toContain("Private cloud");
    expect(container.textContent).toContain("Public library");
    expect(container.textContent).toContain("Files opened here stay in this browser.");
    expect(container.querySelector('nav[aria-label="Page"] a[href="/"]').textContent).toBe("Home");
    expect([...container.querySelectorAll("h1")].map((h) => h.textContent)).toEqual(["Library"]);
    expect(container.textContent).not.toContain("Owner audio library");
    expect(container.textContent).not.toContain("Server history");
    expect(container.textContent).not.toContain("Start a live recording");
    expect(listSaved).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
    await act(async () => [...container.querySelectorAll("button")].find((button) => button.textContent.includes("Local file")).click());
    expect(navigate).toHaveBeenCalledWith("/view/artifact-1");
  });

  it("retains owner audio and server history outside Sites mode", async () => {
    vi.stubEnv("VITE_SITES_MODE", "false");
    await renderBrowse();
    expect(container.textContent).toContain("Owner audio library");
    expect(container.textContent).toContain("Server history");
    expect(listSaved).toHaveBeenCalledTimes(1);
  });

  it("downloads audio through the tokenized URL from the authenticated status call", async () => {
    // A bare /api/conversations/{id}/audio link 401s once AUDIO_DOWNLOAD_TOKEN is set; the
    // token comes only from the bearer-authenticated status response.
    vi.stubEnv("VITE_SITES_MODE", "false");
    listSaved.mockResolvedValue({ json: async () => ({ items: [
      { file_id: "conv-1", file_name: "Call", created_at: "2026-12-01T00:00:00Z", no_of_nodes: 1 },
    ] }) });
    apiFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ download_url: "/api/conversations/conv-1/audio?token=t0k" }) });
    const assign = vi.fn();
    const realLocation = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, assign } });
    try {
      await renderBrowse();
      const audio = [...container.querySelectorAll("button")].find((b) => b.textContent.trim() === "Audio");
      expect(audio).toBeTruthy();
      expect(container.querySelector('a[href*="/audio"]')).toBeNull();
      await act(async () => audio.click());
      expect(apiFetch).toHaveBeenCalledWith("/api/conversations/conv-1/audio/status", expect.anything());
      expect(assign).toHaveBeenCalledWith("https://owner.example/api/conversations/conv-1/audio?token=t0k");
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    }
  });
});
