/**
 * Unified ConversationRepository boundary over LCT's browser-local conversation stores:
 * - `threadsLibraryStore` (saved `.threads` artifacts on this device)
 * - `localConversationStore` (browser-recorded conversations)
 * - `localDraftStore` (legacy single-draft fallback)
 * - `localFolderLibrary` (connected local folder `.threads` + paired audio)
 *
 * Keeps page components (`Browse.jsx`) decoupled from individual storage implementations
 * and provides a normalized summary view across all device sources.
 */
import { loadLatestDraft, summarizeLocalDraft } from "./localDraftStore";
import { readThreadsFile } from "./threadsArtifact";
import {
  listThreadsLibraryRecords,
  removeThreadsLibraryRecord,
} from "./threadsLibraryStore";
import { listLocalConversations } from "./cloud/localConversationStore";

export const DEVICE_SOURCES = Object.freeze({
  ARTIFACT: "artifact",
  RECORDING: "recording",
  FOLDER: "folder",
});

/**
 * Loads the device `.threads` library alongside any legacy local draft summary in one call.
 */
export async function loadDeviceLibrarySnapshot({
  listArtifacts = listThreadsLibraryRecords,
  loadDraft = loadLatestDraft,
  summarizeDraft = summarizeLocalDraft,
} = {}) {
  const [artifacts, draft] = await Promise.all([listArtifacts(), loadDraft()]);
  return {
    artifacts: Array.isArray(artifacts) ? artifacts : [],
    draftSummary: summarizeDraft(draft),
  };
}

/**
 * Removes a saved `.threads` artifact from this browser's library.
 */
export async function removeDeviceArtifact(id, { removeArtifact = removeThreadsLibraryRecord } = {}) {
  return removeArtifact(id);
}

/**
 * Reads a `.threads` File object and returns the route state payload expected by `/view`.
 */
export async function openArtifactFile(file, { readFile = readThreadsFile } = {}) {
  const threadsBundle = await readFile(file);
  return { threadsBundle, sourceName: file.name };
}

function toTimestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/**
 * Aggregates and normalizes conversations across all device-local sources
 * (saved `.threads` artifacts, browser recordings, and optional connected-folder items)
 * into a single newest-first list.
 */
export async function listAllDeviceSources({
  listArtifacts = listThreadsLibraryRecords,
  listRecordings = listLocalConversations,
  folderItems = [],
} = {}) {
  const [artifacts, recordings] = await Promise.all([
    Promise.resolve(listArtifacts()).catch(() => []),
    Promise.resolve(listRecordings()).catch(() => []),
  ]);

  const normalizedArtifacts = (artifacts || []).map((record) => ({
    id: `artifact:${record.id}`,
    source: DEVICE_SOURCES.ARTIFACT,
    title: record.title || "Saved map",
    updatedAtMs: toTimestampMs(record.updatedAt || record.savedAt || record.createdAt),
    hasAudio: Boolean(record.hasAudio || record.audioFile),
    raw: record,
  }));

  const normalizedRecordings = (recordings || []).map((rec) => ({
    id: `recording:${rec.id}`,
    source: DEVICE_SOURCES.RECORDING,
    title: rec.title || rec.recording?.title || "Recorded conversation",
    updatedAtMs: toTimestampMs(rec.updatedAt || rec.recording?.startedAt),
    hasAudio: Boolean(rec.audio || rec.hasAudio),
    raw: rec,
  }));

  const normalizedFolder = (folderItems || []).map((item) => ({
    id: `folder:${item.id}`,
    source: DEVICE_SOURCES.FOLDER,
    title: item.title || item.threadsName || "Local folder file",
    updatedAtMs: toTimestampMs(item.lastModified),
    hasAudio: Boolean(item.hasAudio || item.audioHandle),
    raw: item,
  }));

  return [...normalizedArtifacts, ...normalizedRecordings, ...normalizedFolder]
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}
