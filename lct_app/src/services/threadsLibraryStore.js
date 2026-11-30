import { buildThreadsLibraryRecord, validateThreadsArtifact } from "./threadsArtifact";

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

/** `options` may be a function: it is asked when this save's turn comes, so it knows how the saves before it ended. */
export async function rememberThreadsArtifact(bundle, options = {}) {
  const validated = validateThreadsArtifact(bundle);
  const { id } = buildThreadsLibraryRecord(validated);
  // Read and written in one transaction, so a save in another tab is wholly before this one or wholly after.
  const record = await writeInOrder(async (store) => {
    const existing = await readRecord(store, id);
    const given = typeof options === "function" ? options() : options;
    const next = buildThreadsLibraryRecord(validated, { ...given, existing });
    await requestToPromise(store.put(next));
    return next;
  });
  void requestPersistentStorage();
  return record;
}

export async function removeThreadsLibraryRecord(id) {
  if (!id) return;
  await writeInOrder((store) => requestToPromise(store.delete(id)));
}
