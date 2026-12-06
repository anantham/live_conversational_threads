import { describe, expect, it } from "vitest";
import { selectYouTubeRef } from "./youtubeMedia";
import { buildMediaSeekUrl, selectMediaRef } from "./mediaSeek";

import {
  artifactFingerprint,
  buildThreadsLibraryRecord,
  flattenThreadsGraph,
  validateThreadsArtifact,
} from "./threadsArtifact";

/**
 * Test Intent
 * - Accept flat and chunked v2 `.threads` graph payloads.
 * - Reject beta-era v1 artifacts with an actionable regeneration message.
 * - Accept v2 only when explicit edge endpoints are valid.
 * - Reject malformed and oversized artifacts before the graph renderer mounts.
 * - Produce a stable local-library identity and honest display metadata.
 */

const artifact = (overrides = {}) => ({
  format: "lct.threads",
  format_version: 2,
  conversation_id: "conversation-42",
  conversation_title: "A useful conversation",
  graph_data: [{ id: "n1" }, { id: "n2" }],
  chunk_dict: {},
  edge_schema: { version: 1, directed: true, endpoint_space: "graph_data.id" },
  edges: [],
  ...overrides,
});

describe("threads artifact contract", () => {
  it("rejects graph size before inspecting thread metadata",()=>{
    const value=artifact({graph_data:Array.from({length:50001},(_,i)=>({id:String(i)}))});
    Object.defineProperty(value,"conversation_threads",{get(){throw new Error("Thread metadata was accessed");}});
    expect(()=>validateThreadsArtifact(value)).toThrow("Artifact too large");
  });
  it("bounds the thread count",()=>{
    expect(()=>validateThreadsArtifact(artifact({conversation_threads:Array(1001).fill({})}))).toThrow("Too many conversation threads");
  });
  it("preserves explicit threads and rejects dangling evidence", () => {
    const value=artifact({utterances:[{id:"u1"}],conversation_threads:[{id:"t1",title:"Question",
      steps:[{moment_id:"n1",evidence_utterance_ids:["u1"]}],returns:[]}]});
    expect(validateThreadsArtifact(value).conversation_threads).toEqual(value.conversation_threads);
    value.conversation_threads[0].steps[0].evidence_utterance_ids=["missing"];
    expect(()=>validateThreadsArtifact(value)).toThrow("Invalid thread step");
  });
  // Optional unsupported media must not destroy the preexisting ability to
  // read a valid graph. Retain metadata losslessly but never activate its URL.
  it.each([
    { view_url: "https://youtu.be/6HmR9IaqM88", time_unit: "seconds" },
    { view_url: "https://www.youtube.com/watch?v=6HmR9IaqM88" },
    { view_url: "https://evil.test/watch?v=6HmR9IaqM88", time_unit: "seconds" },
  ])("preserves a readable artifact without enabling unsupported source metadata: %j", (fields) => {
    const ref = { provider: "youtube", video_id: "6HmR9IaqM88", ...fields };
    const bundle = artifact({ media_refs: [ref] });
    expect(validateThreadsArtifact(bundle)).toBe(bundle);
    expect(buildThreadsLibraryRecord(bundle).bundle.media_refs).toEqual([ref]);
    expect(selectYouTubeRef(bundle)).toBeNull();
    expect(selectMediaRef(bundle.media_refs)).toBeNull();
    expect(buildMediaSeekUrl(ref, 10)).toBeNull();
  });
  it.each([["sourceName"], ["driveFileId"]])("takes %s from this save, else from what is stored, else (nothing stored) from the fallback", (key) => {
    const from = (given, existing, fallbackSource) =>
      buildThreadsLibraryRecord(artifact(), { [key]: given, existing: existing === null ? null : { [key]: existing }, fallbackSource: fallbackSource && { [key]: fallbackSource } })[key];
    expect(from("given", "stored", "opened")).toBe("given");
    expect(from("", "stored", "opened")).toBe("stored");
    expect(from("", null, "opened")).toBe("opened");
    expect(from("", "", "opened") || "").toBe(""); // stored without one: the fallback belongs to the copy before it
    expect(from("", null, undefined) || "").toBe("");
  });

  it("never mixes the fallback into a stored copy that came from elsewhere", () => {
    const fallbackSource = { sourceName: "drive.threads", driveFileId: "drive-file" };
    const record = buildThreadsLibraryRecord(artifact(), { existing: { sourceName: "local.threads" }, fallbackSource });
    expect([record.sourceName, record.driveFileId]).toEqual(["local.threads", undefined]);
  });

  it("flattens flat and chunked graph data without dropping nodes", () => {
    expect(flattenThreadsGraph(artifact().graph_data)).toHaveLength(2);
    expect(
      flattenThreadsGraph([[{ id: "n1" }], [{ id: "n2" }, null], { id: "n3" }]),
    ).toEqual([{ id: "n1" }, { id: "n2" }, { id: "n3" }]);
  });

  it("rejects malformed artifacts with a readable contract error", () => {
    expect(() => validateThreadsArtifact({ format: "json", graph_data: [] })).toThrow(
      "not a .threads artifact",
    );
    expect(() => validateThreadsArtifact(artifact({ format_version: 99 }))).toThrow(
      "Unsupported .threads version",
    );
    [undefined, null, "2", 3].forEach((formatVersion) => {
      expect(() => validateThreadsArtifact(artifact({ format_version: formatVersion }))).toThrow(
        "Unsupported .threads version",
      );
    });
  });

  it("rejects legacy v1 artifacts and tells the operator how to recover", () => {
    expect(() => validateThreadsArtifact(artifact({ format_version: 1 }))).toThrow(
      "Regenerate or re-export",
    );
  });

  it("rejects malformed optional transcript and media arrays", () => {
    expect(() => validateThreadsArtifact(artifact({ utterances: {} }))).toThrow(
      "Invalid utterances",
    );
    expect(() => validateThreadsArtifact(artifact({ media_refs: "recording" }))).toThrow(
      "Invalid media_refs",
    );
  });

  it("accepts a version 2 artifact with explicit directed endpoints", () => {
    const v2 = artifact({
      format_version: 2,
      edge_schema: { version: 1, directed: true, endpoint_space: "graph_data.id" },
      edges: [{
        id: "edge-1",
        from_node_id: "n1",
        to_node_id: "n2",
        relation_type: "supports",
      }],
    });

    expect(validateThreadsArtifact(v2)).toBe(v2);
  });

  it("rejects a version 2 artifact whose endpoint is absent", () => {
    expect(() => validateThreadsArtifact(artifact({
      format_version: 2,
      edge_schema: { version: 1, directed: true, endpoint_space: "graph_data.id" },
      edges: [{
        id: "edge-1",
        from_node_id: "n1",
        to_node_id: "missing",
        relation_type: "supports",
      }],
    }))).toThrow("unknown to_node_id");
  });

  it("builds a stable browser-library record from the conversation id", () => {
    const record = buildThreadsLibraryRecord(artifact(), {
      sourceName: "meeting.threads",
      now: "2026-08-13T12:00:00.000Z",
    });

    expect(record).toMatchObject({
      id: "conversation-42",
      title: "A useful conversation",
      sourceName: "meeting.threads",
      nodeCount: 2,
      firstOpenedAt: "2026-08-13T12:00:00.000Z",
      lastOpenedAt: "2026-08-13T12:00:00.000Z",
    });
    expect(record.bundle).toEqual(artifact());
  });

  it("preserves first-opened time when an artifact is reopened", () => {
    const record = buildThreadsLibraryRecord(artifact(), {
      sourceName: "newer.threads",
      now: "2026-08-13T13:00:00.000Z",
      existing: { firstOpenedAt: "2026-08-12T10:00:00.000Z" },
    });

    expect(record.firstOpenedAt).toBe("2026-08-12T10:00:00.000Z");
    expect(record.lastOpenedAt).toBe("2026-08-13T13:00:00.000Z");
  });

  it("retains opaque Drive provenance without storing authorization", () => {
    const record = buildThreadsLibraryRecord(artifact(), {
      sourceName: "Google Drive",
      driveFileId: "abc_DEF-1234",
      now: "2026-08-13T13:00:00.000Z",
    });

    expect(record.driveFileId).toBe("abc_DEF-1234");
    expect(record).not.toHaveProperty("accessToken");
    expect(record).not.toHaveProperty("refreshToken");
  });

  it("keeps what a copy stands for through an edit, and the place of a second copy", () => {
    const first = buildThreadsLibraryRecord(artifact(), { recordId: "other~2", baseId: "other", copy: 2, versions: ["a"] });
    expect(first).toMatchObject({ id: "other~2", baseId: "other", copy: 2, versions: ["a"] });
    expect(first.title).toMatch(/ \(copy 2\)$/);
    const edited = buildThreadsLibraryRecord(artifact(), { recordId: "other~2", existing: first, versions: ["a", "b"] });
    expect(edited).toMatchObject({ id: "other~2", baseId: "other", copy: 2, versions: ["a", "b"], title: first.title });
  });
});

describe("artifactFingerprint", () => {
  it("does not depend on the order of keys, or on what JSON does not keep", () => {
    expect(artifactFingerprint({ b: [{ d: 1, c: undefined }], a: 2 })).toBe(artifactFingerprint({ a: 2, b: [{ d: 1 }] }));
  });
  it("tells every kind of change apart, the order of a list included", () => {
    const maps = [{ a: [1, 2] }, { a: [2, 1] }, { a: [1, 2], b: null }, { a: ["1", 2] }, { a: [1, 3] }, { a: { 0: 1, 1: 2 } }, { b: [1, 2] }, {}];
    expect(new Set(maps.map(artifactFingerprint)).size).toBe(maps.length);
  });
});
