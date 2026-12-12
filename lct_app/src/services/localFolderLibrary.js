/**
 * Browser-local connected folder library using the File System Access API
 * (`showDirectoryPicker`). Persists the granted `FileSystemDirectoryHandle`
 * in IndexedDB so Chromium users can browse TalkMap or local `.threads` +
 * paired audio files directly from `/browse` without copying large audio files
 * into browser storage.
 */

const DB_NAME = "lct_connected_folder";
const DB_VERSION = 1;
const STORE_NAME = "handles";
const PRIMARY_KEY = "primary";

const THREADS_EXT = /\.(?:threads|threads\.json)$/i;
const AUDIO_EXT = /\.(?:wav|m4a|mp3|webm|ogg|flac|aac)$/i;
const MAX_TITLE_READ_BYTES = 2 * 1024 * 1024; // Only peek title metadata on files <= 2 MiB

export function supportsLocalFolderPicker() {
  return typeof globalThis.window?.showDirectoryPicker === "function";
}

function openFolderDb() {
  return new Promise((resolve, reject) => {
    if (typeof globalThis.indexedDB?.open !== "function") {
      reject(new Error("IndexedDB is unavailable in this browser."));
      return;
    }
    const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Could not open connected folder store."));
  });
}

export async function saveConnectedFolderHandle(handle) {
  const db = await openFolderDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(handle, PRIMARY_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Could not save folder handle."));
      tx.onabort = () => reject(tx.error || new Error("Saving folder handle was aborted."));
    });
  } finally {
    db.close();
  }
}

export async function loadConnectedFolderHandle() {
  const db = await openFolderDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(PRIMARY_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error("Could not load folder handle."));
    });
  } finally {
    db.close();
  }
}

export async function clearConnectedFolderHandle() {
  const db = await openFolderDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(PRIMARY_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Could not clear folder handle."));
    });
  } finally {
    db.close();
  }
}

export async function queryFolderPermission(handle) {
  if (!handle || typeof handle.queryPermission !== "function") return "prompt";
  try {
    return await handle.queryPermission({ mode: "read" });
  } catch {
    return "prompt";
  }
}

export async function requestFolderPermission(handle) {
  if (!handle || typeof handle.requestPermission !== "function") return "denied";
  try {
    return await handle.requestPermission({ mode: "read" });
  } catch {
    return "denied";
  }
}

function stemOf(filename) {
  return String(filename || "")
    .replace(/\.threads\.json$/i, "")
    .replace(/\.[^.]+$/, "");
}

function extensionOf(filename) {
  const match = /\.([^.]+)$/.exec(String(filename || ""));
  return match ? match[1].toUpperCase() : "";
}

async function readFileText(file) {
  if (typeof file?.text === "function") return file.text();
  if (typeof globalThis.FileReader === "function") {
    return new Promise((resolve, reject) => {
      const reader = new globalThis.FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("Could not read file."));
      reader.readAsText(file);
    });
  }
  return new Response(file).text();
}

async function peekThreadsMetadata(file) {
  if (!file || file.size > MAX_TITLE_READ_BYTES) return null;
  try {
    const parsed = JSON.parse(await readFileText(file));
    const title =
      (typeof parsed?.conversation_title === "string" && parsed.conversation_title.trim()) ||
      (typeof parsed?.metadata?.title === "string" && parsed.metadata.title.trim()) ||
      (typeof parsed?.title === "string" && parsed.title.trim()) ||
      "";
    const nodeCount = Array.isArray(parsed?.graph_data) ? parsed.graph_data.flat().length : 0;
    const utteranceCount = Array.isArray(parsed?.utterances) ? parsed.utterances.length : 0;
    return { title, nodeCount, utteranceCount };
  } catch {
    return null;
  }
}

async function collectEntries(dirHandle, prefix = "", depth = 0, out = []) {
  for await (const [name, entry] of dirHandle.entries()) {
    if (name.startsWith(".")) continue;
    const relPath = prefix ? `${prefix}/${name}` : name;
    if (entry.kind === "file") {
      if (THREADS_EXT.test(name) || AUDIO_EXT.test(name)) {
        out.push({ name, relPath, prefix, handle: entry });
      }
    } else if (entry.kind === "directory" && depth < 1) {
      // One level deep handles selecting e.g. `TalkMap/` instead of `TalkMap/sessions/`.
      await collectEntries(entry, relPath, depth + 1, out);
    }
  }
  return out;
}

/**
 * Scans a connected directory handle, pairing `.threads` files with matching
 * audio files that share the same folder + basename (as TalkMap writes in
 * `sessions/<UUID>.threads` + `sessions/<UUID>.wav`).
 */
export async function scanLocalFolder(dirHandle) {
  const files = await collectEntries(dirHandle);
  const groups = new Map();

  for (const item of files) {
    const stem = stemOf(item.name);
    const key = `${item.prefix}::${stem.toLowerCase()}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        stem,
        folder: item.prefix,
        title: stem,
        updatedAt: 0,
        nodeCount: 0,
        utteranceCount: 0,
        threadsHandle: null,
        threadsName: "",
        threadsBytes: 0,
        audioHandle: null,
        audioName: "",
        audioBytes: 0,
        audioExt: "",
      };
      groups.set(key, group);
    }

    const file = await item.handle.getFile();
    group.updatedAt = Math.max(group.updatedAt, file.lastModified || 0);

    if (THREADS_EXT.test(item.name)) {
      group.threadsHandle = item.handle;
      group.threadsName = item.name;
      group.threadsBytes = file.size || 0;
      const meta = await peekThreadsMetadata(file);
      if (meta?.title) group.title = meta.title;
      if (meta?.nodeCount) group.nodeCount = meta.nodeCount;
      if (meta?.utteranceCount) group.utteranceCount = meta.utteranceCount;
    } else if (AUDIO_EXT.test(item.name) && !group.audioHandle) {
      group.audioHandle = item.handle;
      group.audioName = item.name;
      group.audioBytes = file.size || 0;
      group.audioExt = extensionOf(item.name);
    }
  }

  return [...groups.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
}
