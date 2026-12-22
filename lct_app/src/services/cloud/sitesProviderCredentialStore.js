import { MAP_PROVIDER_IDS, SPEECH_PROVIDERS, TALKMAP_BRIDGE_CREDENTIAL_ID, M5_SPEECH_CREDENTIAL_ID, LCT_BACKEND_CREDENTIAL_ID, validModelId, validPersonalKey } from './sitesProviderPreferences.js';

import { LCT_BACKEND_ORIGIN, TAILNET_POLICY, m5CredentialOrigin, normalizeTalkMapBridgeUrl } from '../tailnetEndpoint.js';

// Keys that may be sent only to the address they were saved for. Each canonicalizes its origin.
const ORIGIN_BOUND = {
  [TALKMAP_BRIDGE_CREDENTIAL_ID]: origin => normalizeTalkMapBridgeUrl(origin),
  [M5_SPEECH_CREDENTIAL_ID]: origin => (origin && TAILNET_POLICY.path && m5CredentialOrigin(`${origin}${TAILNET_POLICY.path}`) === origin ? origin : null),
  [LCT_BACKEND_CREDENTIAL_ID]: origin => (origin && origin === LCT_BACKEND_ORIGIN ? origin : null),
};

const databaseName = 'lct.sites.provider-credentials';
const storeName = 'providers';
const providerIds = new Set([...MAP_PROVIDER_IDS, ...Object.keys(SPEECH_PROVIDERS), TALKMAP_BRIDGE_CREDENTIAL_ID, LCT_BACKEND_CREDENTIAL_ID]);
const encode = new TextEncoder();
const decode = new TextDecoder();
const storageError = () => new Error('Saved provider keys are unavailable in this browser.');

function open() {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) return Promise.reject(storageError());
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    let expired = false;
    const fail = () => { expired = true; clearTimeout(timer); reject(storageError()); };
    const timer = setTimeout(fail, 5000);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'id' });
    request.onsuccess = () => {
      clearTimeout(timer);
      if (expired) request.result.close();
      else resolve(request.result);
    };
    request.onerror = request.onblocked = fail;
  });
}

async function transaction(mode, action) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      tx.onabort = tx.onerror = () => reject(storageError());
      tx.oncomplete = () => resolve(result?.());
      const result = action(tx.objectStore(storeName));
    });
  } finally { db.close(); }
}

// The origin is authenticated as additional data, so an edited binding fails to decrypt.
// `legacy` reads an M5 speech key saved before binding; it is returned without an origin and
// is therefore never sent anywhere until it is saved again for an address.
function encryption(iv, id, origin, { legacy = false } = {}) {
  const bound = ORIGIN_BOUND[id];
  if (bound && !legacy && (!origin || bound(origin) !== origin)) throw storageError();
  const scope = bound && !legacy ? JSON.stringify([id, origin]) : id;
  return { name: 'AES-GCM', iv, additionalData: encode.encode(scope) };
}

function normalizeModels(models) {
  if (!Array.isArray(models)) return [];
  const unique = new Map();
  for (const model of models.slice(0, 100)) {
    if (typeof model?.id !== 'string' || !validModelId(model.id) || model.id !== model.id.trim() || unique.has(model.id)) continue;
    const label = typeof model.label === 'string' ? model.label.trim().slice(0, 120) : '';
    unique.set(model.id, { id: model.id, label: label || model.id });
  }
  return [...unique.values()];
}

export async function readSavedProviderCredentials() {
  const records = await transaction('readonly', records => {
    const request = records.getAll();
    return () => request.result;
  });
  const decoded = await Promise.allSettled(records.filter(record => providerIds.has(record.id)).map(async record => {
    const legacy = record.id === M5_SPEECH_CREDENTIAL_ID && record.origin === undefined;
    const bytes = await crypto.subtle.decrypt(encryption(record.iv, record.id, record.origin, { legacy }), record.wrappingKey, record.ciphertext);
    const key = decode.decode(bytes);
    if (!validPersonalKey(key) || typeof record.revision !== 'string') throw storageError();
    const modelsFetchedAt = Number.isSafeInteger(record.modelsFetchedAt) ? record.modelsFetchedAt : 0;
    return [record.id, { key, ...(ORIGIN_BOUND[record.id] && !legacy ? { origin: record.origin } : {}), revision: record.revision, models: normalizeModels(record.models), modelsFetchedAt }];
  }));
  return { entries: Object.fromEntries(decoded.flatMap(item => item.status === 'fulfilled' ? [item.value] : [])),
    unreadable: decoded.some(item => item.status === 'rejected') };
}

export async function writeSavedProviderKey(id, key, origin) {
  if (!providerIds.has(id) || !validPersonalKey(key)) throw storageError();
  const wrappingKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(encryption(iv, id, origin), wrappingKey, encode.encode(key));
  const revision = crypto.randomUUID();
  await transaction('readwrite', records => { records.put({ id, ...(ORIGIN_BOUND[id] ? { origin } : {}), revision, wrappingKey, iv, ciphertext, models: [] }); });
}

export async function deleteSavedProviderKey(id) {
  await transaction('readwrite', records => { records.delete(id); });
}

export async function writeSavedProviderModels(id, revision, models) {
  return transaction('readwrite', records => {
    const request = records.get(id);
    let updated = false;
    request.onsuccess = () => {
      const record = request.result;
      if (record?.revision !== revision) return;
      records.put({ ...record, models: normalizeModels(models), modelsFetchedAt: Date.now() });
      updated = true;
    };
    return () => updated;
  });
}
