// @vitest-environment jsdom
// Test intent:
// - Hidden when `window.showDirectoryPicker` is unavailable (Safari/Firefox).
// - Connects a folder, lists paired `.threads` + `.wav` items, and opens them into `/view` with the paired `audioFile`.
// - Opens standalone audio files into `/import-audio` with `audioFile` in route state.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PropTypes from "prop-types";
import ConnectedLocalFolder from "./ConnectedLocalFolder";

vi.mock("../../services/localFolderLibrary", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    saveConnectedFolderHandle: vi.fn(async () => {}),
    loadConnectedFolderHandle: vi.fn(async () => null),
    clearConnectedFolderHandle: vi.fn(async () => {}),
  };
});

function LocationProbe({ label, onVisit }) {
  const location = useLocation();
  onVisit({ label, state: location.state });
  return <div data-testid="dest">{label}</div>;
}
LocationProbe.propTypes = { label: PropTypes.string.isRequired, onVisit: PropTypes.func.isRequired };

function makeDirHandle() {
  const threadsJson = JSON.stringify({
    format: "lct.threads",
    format_version: 2,
    conversation_id: "talkmap-1",
    conversation_title: "TalkMap Call",
    graph_data: [{ id: "m1", semantic_level: 1, semantic_type: "chunk", node_name: "Intro", summary: "Hi", source_ref: { utterance_ids: ["u1"] } }],
    edges: [],
    edge_schema: { version: 1, directed: true, endpoint_space: "graph_data.id" },
    utterances: [{ id: "u1", text: "Hello there.", speaker_id: "1", sequence_number: 1 }],
  });
  const audioFile = new File(["wav-bytes"], "session-1.wav", { type: "audio/wav", lastModified: 2000 });
  const threadsFile = Object.assign(new File([threadsJson], "session-1.threads", { type: "application/json", lastModified: 2000 }), {
    text: async () => threadsJson,
  });
  const soloAudio = new File(["solo-bytes"], "raw-call.wav", { type: "audio/wav", lastModified: 1000 });
  const items = [
    { kind: "file", name: "session-1.threads", getFile: async () => threadsFile },
    { kind: "file", name: "session-1.wav", getFile: async () => audioFile },
    { kind: "file", name: "raw-call.wav", getFile: async () => soloAudio },
  ];
  return {
    kind: "directory",
    name: "sessions",
    queryPermission: async () => "granted",
    requestPermission: async () => "granted",
    async *entries() {
      for (const item of items) yield [item.name, item];
    },
  };
}

describe("ConnectedLocalFolder", () => {
  let host;
  let root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    delete window.showDirectoryPicker;
    vi.restoreAllMocks();
  });

  it("renders nothing when showDirectoryPicker is unavailable", async () => {
    delete window.showDirectoryPicker;
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ConnectedLocalFolder />
        </MemoryRouter>,
      );
    });
    expect(host.textContent).toBe("");
  });

  it("connects a folder and opens a paired .threads + .wav item into /view with audioFile", async () => {
    const dir = makeDirHandle();
    window.showDirectoryPicker = vi.fn(async () => dir);
    const visits = [];

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/browse"]}>
          <Routes>
            <Route path="/browse" element={<ConnectedLocalFolder />} />
            <Route path="/view" element={<LocationProbe label="view" onVisit={(v) => visits.push(v)} />} />
            <Route path="/import-audio" element={<LocationProbe label="import" onVisit={(v) => visits.push(v)} />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    const connectBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Connect folder"));
    expect(connectBtn).toBeTruthy();

    await act(async () => {
      connectBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(host.textContent).toContain("TalkMap Call");
    expect(host.textContent).toContain("Map + Audio");
    expect(host.textContent).toContain("raw-call");
    expect(host.textContent).toContain("Import audio");

    const openPaired = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("TalkMap Call"));
    await act(async () => {
      openPaired.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    const lastVisit = visits.at(-1);
    expect(lastVisit?.label).toBe("view");
    expect(lastVisit?.state?.threadsBundle?.conversation_title).toBe("TalkMap Call");
    expect(lastVisit?.state?.audioFile?.name).toBe("session-1.wav");
  });
});
