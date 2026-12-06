import { validateExplicitEdgeContract } from "./edgeContract";

export const MAX_THREADS_BYTES = 25 * 1024 * 1024;
export const MAX_THREADS_NODES = 50000;

const REQUIRED_FORMAT_VERSION = 2;

export function flattenThreadsGraph(graphData) {
  return (graphData || []).flatMap((entry) =>
    Array.isArray(entry)
      ? entry.filter((node) => node && typeof node === "object" && !Array.isArray(node))
      : entry && typeof entry === "object"
        ? [entry]
        : [],
  );
}

export function validateThreadsArtifact(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Not a .threads object.");
  }
  if (data.format !== "lct.threads") {
    throw new Error("This file is not a .threads artifact.");
  }
  if (data.format_version === 1) {
    throw new Error(
      "Legacy .threads version 1 is no longer supported. Regenerate or re-export this artifact from the current pipeline.",
    );
  }
  if (data.format_version !== REQUIRED_FORMAT_VERSION) {
    throw new Error(
      `Unsupported .threads version (${data.format_version}). Update the viewer.`,
    );
  }
  if (data.utterances != null && !Array.isArray(data.utterances)) {
    throw new Error("Invalid utterances.");
  }
  if (data.media_refs != null && !Array.isArray(data.media_refs)) {
    throw new Error("Invalid media_refs.");
  }
  // Optional unsupported media does not invalidate the conversation itself.
  // Playback selectors validate identity/units independently; retain original
  // metadata so opening and re-exporting never silently discards source data.
  if (!Array.isArray(data.graph_data)) {
    throw new Error("Missing or invalid graph_data.");
  }
  if (data.chunk_dict != null && typeof data.chunk_dict !== "object") {
    throw new Error("Invalid chunk_dict.");
  }

  const nodeCount = flattenThreadsGraph(data.graph_data).length;
  if (nodeCount > MAX_THREADS_NODES) {
    throw new Error(`Artifact too large (${nodeCount} nodes).`);
  }
  if (data.conversation_threads != null) {
    const nodes = new Map(flattenThreadsGraph(data.graph_data).map(n => [n.id, n]));
    const utteranceIds = new Set((data.utterances || []).map(u => u.id));
    const ids = new Set();
    if (!Array.isArray(data.conversation_threads)) throw new Error("Invalid conversation threads.");
    if(data.conversation_threads.length>1000) throw new Error("Too many conversation threads.");
    let membershipCount=0;
    let evidenceCount=0;
    for (const thread of data.conversation_threads) {
      if (!thread || typeof thread.id !== "string" || ids.has(thread.id)
        || typeof thread.title !== "string" || !Array.isArray(thread.steps)
        || !thread.steps.length || (thread.returns != null && !Array.isArray(thread.returns))) {
        throw new Error("Invalid thread definition.");
      }
      ids.add(thread.id);
      membershipCount+=thread.steps.length+(thread.returns?.length || 0);
      if(membershipCount>100000) throw new Error("Too many thread memberships.");
      const steps = new Set();
      for (const step of thread.steps) {
        evidenceCount+=Array.isArray(step?.evidence_utterance_ids) ? step.evidence_utterance_ids.length : 0;
        if(evidenceCount>500000) throw new Error("Too much thread evidence.");
        if (!step || !nodes.has(step.moment_id) || steps.has(step.moment_id)
          || !Array.isArray(step.evidence_utterance_ids)
          || !step.evidence_utterance_ids.every(id => utteranceIds.has(id))) {
          throw new Error("Invalid thread step or evidence link.");
        }
        steps.add(step.moment_id);
      }
      if ((thread.returns || []).some(r => !r || !steps.has(r.from) || !steps.has(r.to))) {
        throw new Error("Invalid thread return.");
      }
    }
  }
  validateExplicitEdgeContract(
    data.edge_schema,
    data.edges,
    flattenThreadsGraph(data.graph_data),
  );
  return data;
}

function stableTextHash(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

const sorted = (value) => (Array.isArray(value) ? value.map(sorted)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value);

/** The same for two maps with the same content, whatever the order of their keys. Not for security: two 53-bit hashes. */
export function artifactFingerprint(bundle) {
  const text = JSON.stringify(sorted(JSON.parse(JSON.stringify(bundle))));
  const hash = (seed) => {
    let a = 0xdeadbeef ^ seed, b = 0x41c6ce57 ^ seed;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      a = Math.imul(a ^ code, 2654435761);
      b = Math.imul(b ^ code, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  };
  return `${text.length.toString(36)}-${hash(0)}-${hash(1)}`;
}

function fallbackTitle(sourceName) {
  const cleaned = String(sourceName || "").replace(/\.threads$/i, "").trim();
  return cleaned || "Untitled conversation";
}

export function threadsArtifactId(bundle) {
  const explicitId = String(bundle?.conversation_id || bundle?.conversation_name || "").trim();
  if (explicitId) return explicitId;

  const identityPayload = JSON.stringify({
    title: bundle?.conversation_title || "",
    exportedAt: bundle?.exported_at || "",
    graphData: bundle?.graph_data || [],
    edges: bundle?.edges || [],
  });
  return `local-${stableTextHash(identityPayload)}`;
}

// Where the map came from: what this save gives, else what is stored. Only when nothing is stored: `fallbackSource`
// (an edit's own memory of where its map was opened from). Never mixed into a stored copy: that came from elsewhere.
export function buildThreadsLibraryRecord(bundle, options = {}) {
  const validated = validateThreadsArtifact(bundle);
  const now = options.now || new Date().toISOString();
  const kept = options.existing || options.fallbackSource;
  const sourceName = String(options.sourceName || kept?.sourceName || "").trim();
  const driveFileId = String(options.driveFileId || kept?.driveFileId || "").trim();

  // What this copy is, kept through every save. Only while it is not stored (it was removed in another tab): `of`, what
  // the page that saves knows of it.
  const known = options.existing || options.of;
  // A second copy of a conversation has its own id; an edit of it must not land on the first.
  const id = options.recordId || threadsArtifactId(validated);
  const baseId = known?.baseId || options.baseId || id;
  const copy = known?.copy || options.copy || 0;
  // The versions of the file that open this copy without a question: the one it was opened from, and those declined.
  const versions = [...new Set([...(known?.versions || []), ...(options.versions || [])])];
  // The content it was opened with. Other content now means that it was changed since.
  const opened = options.opened || known?.opened;
  // Which copy this is, when another is stored under the same id later (after a removal, or a replacement).
  const instance = options.instance || known?.instance;
  const title = String(validated.conversation_title || validated.conversation_name || "").trim() || fallbackTitle(sourceName);

  return {
    id,
    ...(baseId !== id ? { baseId } : {}),
    ...(copy ? { copy } : {}),
    ...(versions.length ? { versions } : {}),
    ...(opened ? { opened } : {}),
    ...(instance ? { instance } : {}),
    title: copy ? `${title} (copy ${copy})` : title,
    sourceName,
    nodeCount: flattenThreadsGraph(validated.graph_data).length,
    firstOpenedAt: known?.firstOpenedAt || now,
    lastOpenedAt: now,
    ...(driveFileId ? { driveFileId } : {}),
    bundle: validated,
  };
}

export async function readThreadsFile(file) {
  if (!file) throw new Error("No file selected.");
  if (file.size > MAX_THREADS_BYTES) {
    throw new Error("That file is too large to open.");
  }

  const text = await file.text();
  return validateThreadsArtifact(JSON.parse(text));
}
