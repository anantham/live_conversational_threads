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

export async function rememberThreadsArtifact(bundle, options = {}) {
  const validated = validateThreadsArtifact(bundle);
  const provisional = buildThreadsLibraryRecord(validated, options);
  // Read and written in one transaction, so a save in another tab is wholly before this one or wholly after.
  const record = await writeInOrder(async (store) => {
    const existing = await readRecord(store, provisional.id);
    const next = buildThreadsLibraryRecord(validated, { ...options, existing });
    await requestToPromise(store.put(next));
    return next;
  });
  void requestPersistentStorage();
  return record;
}

const sameMap = (record, version) => artifactFingerprint(record.bundle) === version;

async function family(store, baseId) {
  const rows = await requestToPromise(store.getAll());
  return (rows || []).filter((row) => row?.bundle && (row.id === baseId || row.baseId === baseId));
}

/**
 * Opens a map that is to be remembered here, without ever replacing a copy that is (intent: reopen-keeps-edited-copy.md).
 * Resolves to { outcome, record, edited }:
 * - 'new': it was not here, and is saved now. 'same': it is here as it is.
 * - 'kept': the record is a changed copy of this very version, or this version was declined before. Show the record.
 * - 'different': another version of it is here. Nothing was written; ask.
 * `edited`: the record was changed since it was opened, as far as that is known.
 */
export async function openThreadsArtifact(bundle, options = {}) {
  const validated = validateThreadsArtifact(bundle);
  const version = artifactFingerprint(validated), baseId = threadsArtifactId(validated);
  const result = await writeInOrder(async (store) => {
    const rows = await family(store, baseId);
    // Its own copy first: one that is this map, then one made from it, then whichever is under its id.
    const record = rows.find((row) => sameMap(row, version)) || rows.find((row) => row.versions?.includes(version))
      || rows.find((row) => row.id === baseId) || rows[0];
    if (!record) {
      const next = buildThreadsLibraryRecord(validated, { ...options, versions: [version] });
      await requestToPromise(store.put(next));
      return { outcome: "new", record: next, edited: false };
    }
    validateThreadsArtifact(record.bundle);
    const same = sameMap(record, version), edited = !record.versions?.some((known) => sameMap(record, known));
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

/** The answer "keep both": this version beside the saved copy, as a record of its own. */
export async function saveArtifactBeside(bundle, options = {}) {
  const validated = validateThreadsArtifact(bundle), baseId = threadsArtifactId(validated);
  return writeInOrder(async (store) => {
    const taken = new Set(await requestToPromise(store.getAllKeys()));
    let copy = 2;
    while (taken.has(`${baseId}~${copy}`)) copy += 1;
    const next = buildThreadsLibraryRecord(validated, { ...options, recordId: `${baseId}~${copy}`, baseId, copy, versions: [artifactFingerprint(validated)] });
    await requestToPromise(store.put(next));
    return next;
  });
}

/**
 * The first save of a map that was shown without the library's answer (it could not be read then). It is new here, or it
 * goes beside what is: what it was made from may not be what is stored.
 */
export async function saveUnopenedArtifact(bundle, options = {}) {
  const validated = validateThreadsArtifact(bundle), baseId = threadsArtifactId(validated);
  return writeInOrder(async (store) => {
    const taken = new Set(await requestToPromise(store.getAllKeys()));
    const beside = taken.has(baseId);
    let copy = 2;
    while (beside && taken.has(`${baseId}~${copy}`)) copy += 1;
    const next = buildThreadsLibraryRecord(validated, beside ? { ...options, recordId: `${baseId}~${copy}`, baseId, copy } : options);
    await requestToPromise(store.put(next));
    return next;
  });
}

/** The answer "replace my copy", given explicitly. */
export async function replaceSavedArtifact(bundle, { recordId, ...options }) {
  const validated = validateThreadsArtifact(bundle);
  return writeInOrder(async (store) => {
    const existing = await readRecord(store, recordId);
    const next = buildThreadsLibraryRecord(validated, { ...options, recordId, existing, versions: [artifactFingerprint(validated)] });
    await requestToPromise(store.put(next));
    return next;
  });
}

export async function removeThreadsLibraryRecord(id) {
  if (!id) return;
  await writeInOrder((store) => requestToPromise(store.delete(id)));
}
