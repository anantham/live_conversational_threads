/**
 * Test Intent:
 * - Verify `loadDeviceLibrarySnapshot` returns artifacts + summarized draft cleanly.
 * - Verify `removeDeviceArtifact` and `openArtifactFile` delegate through the repository boundary.
 * - Verify `listAllDeviceSources` merges artifacts, browser recordings, and connected-folder items newest-first while tolerating a failing store.
 */
import { describe, expect, it, vi } from "vitest";
import {
  DEVICE_SOURCES,
  listAllDeviceSources,
  loadDeviceLibrarySnapshot,
  openArtifactFile,
  removeDeviceArtifact,
} from "../conversationRepository";

describe("conversationRepository", () => {
  it("loads device library artifacts alongside summarized legacy draft", async () => {
    const result = await loadDeviceLibrarySnapshot({
      listArtifacts: async () => [{ id: "a1", title: "Team Sync" }],
      loadDraft: async () => ({ utterances: [{ text: "hello" }] }),
      summarizeDraft: (d) => (d ? { count: d.utterances.length } : null),
    });
    expect(result).toEqual({
      artifacts: [{ id: "a1", title: "Team Sync" }],
      draftSummary: { count: 1 },
    });
  });

  it("removes device artifacts and opens .threads files via repository", async () => {
    const removeArtifact = vi.fn().mockResolvedValue(undefined);
    await removeDeviceArtifact("a1", { removeArtifact });
    expect(removeArtifact).toHaveBeenCalledWith("a1");

    const file = { name: "call.threads" };
    const state = await openArtifactFile(file, {
      readFile: async () => ({ conversation_id: "c-1", graph_data: [] }),
    });
    expect(state).toEqual({
      threadsBundle: { conversation_id: "c-1", graph_data: [] },
      sourceName: "call.threads",
    });
  });

  it("normalizes and sorts all device sources newest-first even if one store rejects", async () => {
    const items = await listAllDeviceSources({
      listArtifacts: async () => [
        { id: "art-1", title: "Older Map", updatedAt: "2026-12-01T10:00:00Z" },
      ],
      listRecordings: async () => {
        throw new Error("IndexedDB locked");
      },
      folderItems: [
        { id: "f-1", title: "TalkMap Call", lastModified: Date.parse("2026-12-07T12:00:00Z"), hasAudio: true },
      ],
    });

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: "folder:f-1",
      source: DEVICE_SOURCES.FOLDER,
      title: "TalkMap Call",
      hasAudio: true,
    });
    expect(items[1]).toMatchObject({
      id: "artifact:art-1",
      source: DEVICE_SOURCES.ARTIFACT,
      title: "Older Map",
      hasAudio: false,
    });
  });
});
