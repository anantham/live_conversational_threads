// Test intent:
// - Pairs `.threads` and matching audio files (`.wav`, `.m4a`, etc.) sharing the same stem (TalkMap layout).
// - Scans one subdirectory level deep so connecting `TalkMap/` finds `sessions/<UUID>.threads` + `.wav`.
// - Extracts title and node/utterance counts from `.threads` files and sorts newest-first.
// - Formats file sizes cleanly for display.
import { describe, expect, it } from "vitest";
import { formatBytes, scanLocalFolder } from "./localFolderLibrary";

function fakeFile(name, content, lastModified) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  return {
    kind: "file",
    name,
    async getFile() {
      return {
        name,
        size: bytes.byteLength,
        lastModified,
        async text() {
          return typeof content === "string" ? content : "";
        },
      };
    },
  };
}

function fakeDir(name, entries) {
  return {
    kind: "directory",
    name,
    async *entries() {
      for (const entry of entries) yield [entry.name, entry];
    },
  };
}

describe("localFolderLibrary", () => {
  it("pairs TalkMap .threads and .wav files by stem, ignores .json/dotfiles, and sorts newest first", async () => {
    const olderThreads = JSON.stringify({
      format: "lct.threads",
      format_version: 2,
      conversation_title: "Garden Cistern Plan",
      graph_data: [{ id: "n1" }, { id: "n2" }],
      utterances: [{ id: "u1", text: "Hello" }],
    });
    const newerThreads = JSON.stringify({
      format: "lct.threads",
      format_version: 2,
      metadata: { title: "PhD Applications Call" },
      graph_data: [{ id: "n1" }],
      utterances: [{ id: "u1", text: "Yep" }, { id: "u2", text: "Agreed" }],
    });

    const dir = fakeDir("TalkMap", [
      fakeFile(".DS_Store", "ignored", 9999),
      fakeDir("sessions", [
        fakeFile("AAA.threads", olderThreads, 1000),
        fakeFile("AAA.wav", new Uint8Array(4096), 1000),
        fakeFile("AAA.json", "{}", 1000),
        fakeFile("BBB.threads", newerThreads, 3000),
        fakeFile("BBB.wav", new Uint8Array(1024 * 1024 * 12), 3500),
        fakeFile("solo-recording.m4a", new Uint8Array(2048), 2000),
      ]),
    ]);

    const items = await scanLocalFolder(dir);
    expect(items).toHaveLength(3);
    expect(items.map((item) => item.stem)).toEqual(["BBB", "solo-recording", "AAA"]);

    expect(items[0]).toMatchObject({
      title: "PhD Applications Call",
      threadsName: "BBB.threads",
      audioName: "BBB.wav",
      audioExt: "WAV",
      nodeCount: 1,
      utteranceCount: 2,
      updatedAt: 3500,
    });
    expect(items[1]).toMatchObject({
      title: "solo-recording",
      threadsHandle: null,
      audioName: "solo-recording.m4a",
      audioExt: "M4A",
    });
    expect(items[2]).toMatchObject({
      title: "Garden Cistern Plan",
      threadsName: "AAA.threads",
      audioName: "AAA.wav",
      nodeCount: 2,
    });
  });

  it("formats byte sizes readably", () => {
    expect(formatBytes(0)).toBe("");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(32 * 1024)).toBe("32 KB");
    expect(formatBytes(2.5 * 1024 * 1024)).toBe("2.5 MB");
    expect(formatBytes(102 * 1024 * 1024)).toBe("102 MB");
  });
});
