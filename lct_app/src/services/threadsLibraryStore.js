import { artifactFingerprint, buildThreadsLibraryRecord, threadsArtifactId, validateThreadsArtifact } from "./threadsArtifact";

const DB_NAME = "lct_threads_library";
const DB_VERSION = 1;
const STORE_NAME = "artifacts";

function getIndexedDb() {
  if (typeof window !== "undefined" && window.indexedDB) return window.indexedDB;
  if (typeof indexedDB !== "undefined") return indexedDB;
  return null;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
  });
}

async function openLibraryDb() {
  const idb = getIndexedDb();
  if (!idb) {
    throw new Error("Browser storage is unavailable.");
  }

  return new Promise((resolve, reject) => {
    const request = idb.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Failed to open the local Threads library."));
    request.onblocked = () => reject(new Error("The local Threads library is blocked by another tab."));
  });
}

async function withStore(mode, operation) {
  const db = await openLibraryDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, mode);
    const store = transaction.objectStore(STORE_NAME);
    let result;
    let operationError = null;

    Promise.resolve()
      .then(() => operation(store))
      .then((value) => {
        result = value;
      })
      .catch((error) => {
        operationError = error;
        try {
          transaction.abort();
        } catch {
          // The transaction may already have completed; reject below.
        }
      });

    transaction.oncomplete = () => {
      db.close();
      if (operationError) reject(operationError);
      else resolve(result);
    };
    transaction.onabort = () => {
      db.close();
      reject(operationError || transaction.error || new Error("Local library transaction aborted."));
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error || new Error("Local library transaction failed."));
    };
  });
}

// Saves and removals run one at a time, in the order they were asked for. Each save holds the whole map, so
// one that landed after a newer one would drop the newer edit, and one that landed after a removal would
// bring the map back. A read waits for the writes asked for before it: one that slipped in between two saves
// would open the older map, and an edit of that would drop the newer one.
let lastWrite = Promise.resolve();

function writeInOrder(operation) {
  const write = lastWrite.then(() => withStore("readwrite", operation));
  lastWrite = write.catch(() => {});
  return write;
}

function readAfterWrites(operation) {
  return lastWrite.then(() => withStore("readonly", operation));
}

async function readRecord(store, id) {
  const record = await requestToPromise(store.get(id));
  if (!record?.bundle) return null;
  validateThreadsArtifact(record.bundle);
  return record;
}

async function requestPersistentStorage() {
  try {
    if (typeof navigator !== "undefined" && navigator.storage?.persist) {
      await navigator.storage.persist();
    }
  } catch (error) {
    console.warn("[ThreadsLibrary] Browser declined persistent storage:", error);
  }
}

export async function getThreadsLibraryRecord(id) {
  if (!id) return null;
  return readAfterWrites((store) => readRecord(store, id));
}

export async function listThreadsLibraryRecords() {
  const records = await readAfterWrites((store) => requestToPromise(store.getAll()));
  return (records || [])
    .filter((record) => record?.bundle)
    .sort((a, b) => String(b.lastOpenedAt || "").localeCompare(String(a.lastOpenedAt || "")));
}

export async function getThreadsLibraryRecordByDriveFileId(fileId) {
  const normalizedId = String(fileId || "").trim();
  if (!normalizedId) return null;
  const records = await listThreadsLibraryRecords();
  const record = records.find((candidate) => candidate.driveFileId === normalizedId) || null;
  if (!record) return null;
  validateThreadsArtifact(record.bundle);
  return record;
}

const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const readable = (record) => { try { validateThreadsArtifact(record.bundle); return true; } catch { return false; } };

/** Every stored copy of one conversation. */
async function family(store, baseId) {
  const rows = await requestToPromise(store.getAll());
  return (rows || []).filter((row) => row?.bundle && (row.id === baseId || row.baseId === baseId));
}

/** Stores a map as another copy of its conversation, with an id that no other copy ever had. */
async function putBeside(store, validated, baseId, options) {
  const copy = Math.max(1, ...(await family(store, baseId)).map((row) => row.copy || 1)) + 1;
  const next = buildThreadsLibraryRecord(validated, { ...options, recordId: `${baseId}~${newId()}`, baseId, copy, instance: newId() });
  await requestToPromise(store.put(next));
  return next;
}

/**
 * Saves a map that is shown, an edit of it usually. `options` may be a function: it is asked when this save's turn comes,
 * so it knows how the opening and the saves before it ended.
 * - `of`: the copy that is shown. The map is saved as that copy. If another was stored in its place meanwhile (it was
 *   removed or replaced in another tab), the map goes beside that one.
 * - `unopened`: the map was shown without the library's answer, and this is the file it was made from. It is new here, or
 *   it goes beside what is: that may not be what it was made from.
 */
export async function rememberThreadsArtifact(bundle, options = {}) {
  const validated = validateThreadsArtifact(bundle);
  // Read and written in one transaction, so a save in another tab is wholly before this one or wholly after.
  const record = await writeInOrder(async (store) => {
    const { of, unopened, ...given } = typeof options === "function" ? options() : options;
    const id = of?.id || threadsArtifactId(validated);
    const version = unopened && artifactFingerprint(unopened);
    const made = version ? { opened: version, versions: [version] } : {};
    if (unopened && await requestToPromise(store.getKey(id)) !== undefined) return putBeside(store, validated, id, { ...given, ...made });
    const existing = await readRecord(store, id);
    // A copy from before this rule has no instance until something is stored in its place, or it is edited.
    if (of && existing?.instance && existing.instance !== of.instance) {
      return putBeside(store, validated, of.baseId || id, { ...given, opened: of.opened, versions: of.versions });
    }
    const next = buildThreadsLibraryRecord(validated, { ...given, ...made, recordId: id, existing, of });
    next.instance ||= newId();
    await requestToPromise(store.put(next));
    return next;
  });
  void requestPersistentStorage();
  return record;
}

/**
 * Opens a map that is to be remembered here, without ever replacing a copy that is (intent: reopen-keeps-edited-copy.md).
 * Resolves to { outcome, record, edited }:
 * - 'new': it was not here, and is saved now. 'same': it is here as it is.
 * - 'kept': this version opens a copy that is different from it now (changed here, or this version was declined for it).
 * - 'different': another version of it is here. Nothing was written; ask.
 * `edited`: the record was changed since it was opened, or that is not known.
 */
export async function openThreadsArtifact(bundle, options = {}) {
  const validated = validateThreadsArtifact(bundle);
  const version = artifactFingerprint(validated), baseId = threadsArtifactId(validated);
  const result = await writeInOrder(async (store) => {
    const rows = await family(store, baseId), copies = rows.filter(readable);
    // A copy that cannot be read is refused, not overwritten. Others of the same conversation can still be opened.
    if (rows.length && !copies.length) validateThreadsArtifact(rows[0].bundle);
    const prints = new Map(copies.map((row) => [row, artifactFingerprint(row.bundle)]));
    // The copies it opens: those that are this map, and those made from it. The one used last, and a changed one before
    // one that is this map anyway. Else it is another version of whichever is under its id.
    const own = copies.filter((row) => prints.get(row) === version || row.versions?.includes(version))
      .sort((a, b) => (prints.get(a) === version) - (prints.get(b) === version) || String(b.lastOpenedAt).localeCompare(String(a.lastOpenedAt)));
    const record = own[0]
      || copies.find((row) => row.id === baseId) || copies[0];
    if (!record) {
      const next = buildThreadsLibraryRecord(validated, { ...options, versions: [version], opened: version, instance: newId() });
      await requestToPromise(store.put(next));
      return { outcome: "new", record: next, edited: false };
    }
    const same = prints.get(record) === version, edited = record.opened !== prints.get(record);
    if (!same && !record.versions?.includes(version)) return { outcome: "different", record, edited };
    const next = buildThreadsLibraryRecord(record.bundle, { ...options, recordId: record.id, existing: record, versions: same ? [version] : [] });
    await requestToPromise(store.put(next));
    return { outcome: same ? "same" : "kept", record: next, edited };
  });
  void requestPersistentStorage();
  return result;
}

/** The answer "keep my copy": the copy as it is stored now, with this version remembered as declined. */
export async function keepSavedArtifact(recordId, declined) {
  const version = artifactFingerprint(validateThreadsArtifact(declined));
  return writeInOrder(async (store) => {
    const record = await readRecord(store, recordId);
    if (!record) throw new Error("This saved conversation is no longer on this device.");
    const next = buildThreadsLibraryRecord(record.bundle, { recordId, existing: record, versions: [version] });
    await requestToPromise(store.put(next));
    return next;
  });
}

/** The answer "keep both": this version beside the saved copy. From now on it opens the new copy, and no other. */
export async function saveArtifactBeside(bundle, options = {}) {
  const validated = validateThreadsArtifact(bundle), baseId = threadsArtifactId(validated), version = artifactFingerprint(validated);
  return writeInOrder(async (store) => {
    for (const row of await family(store, baseId)) {
      if (row.versions?.includes(version)) await requestToPromise(store.put({ ...row, versions: row.versions.filter((known) => known !== version) }));
    }
    return putBeside(store, validated, baseId, { ...options, versions: [version], opened: version });
  });
}

/**
 * The answer "replace my copy", given explicitly. `asked` is the copy the answer was about. If it has been changed since,
 * nothing is replaced, and the error carries the copy as it is now (`record`).
 */
export async function replaceSavedArtifact(bundle, { asked, ...options }) {
  const validated = validateThreadsArtifact(bundle), version = artifactFingerprint(validated);
  return writeInOrder(async (store) => {
    const existing = await readRecord(store, asked.id);
    if (existing && artifactFingerprint(existing.bundle) !== artifactFingerprint(asked.bundle)) {
      throw Object.assign(new Error("Your copy is not what it was when this question was asked."), { record: existing });
    }
    const was = existing || asked;
    const next = buildThreadsLibraryRecord(validated, { ...options, recordId: was.id, existing: { ...was, versions: [] }, versions: [version], opened: version, instance: newId() });
    await requestToPromise(store.put(next));
    return next;
  });
}

export async function removeThreadsLibraryRecord(id) {
  if (!id) return;
  await writeInOrder((store) => requestToPromise(store.delete(id)));
}
