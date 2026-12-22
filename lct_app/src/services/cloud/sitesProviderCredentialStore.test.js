// Test intent:
// - A saved personal key round-trips through real AES-GCM (Web Crypto) and the browser database, and the
//   stored record never holds the key as text.
// - A record whose ciphertext is moved to another provider's slot does not decrypt (the provider id is
//   bound as additional data); it is reported as unreadable and the other keys still load.
// - A model list written for an older key revision is ignored, so a replaced key never inherits it.
// - Deleting a key removes it.
// The database is a small in-memory stand-in for IndexedDB; the crypto is the real Web Crypto API.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions');
});
import { deleteSavedProviderKey, readSavedProviderCredentials, writeSavedProviderKey, writeSavedProviderModels } from './sitesProviderCredentialStore.js';

function memoryIndexedDB() {
  const rows = new Map();
  const later = fn => queueMicrotask(fn);
  const store = () => ({
    getAll() { const request = {}; later(() => { request.result = [...rows.values()]; request.onsuccess?.(); }); return request; },
    get(id) { const request = {}; later(() => { request.result = rows.get(id); request.onsuccess?.(); }); return request; },
    put(record) { rows.set(record.id, record); },
    delete(id) { rows.delete(id); },
  });
  const db = {
    createObjectStore() {},
    close() {},
    transaction() {
      const tx = { objectStore: store };
      // Completes after queued request callbacks have run, as a real transaction does.
      later(() => later(() => later(() => tx.oncomplete?.())));
      return tx;
    },
  };
  return {
    rows,
    open() {
      const request = { result: db };
      later(() => { request.onupgradeneeded?.(); request.onsuccess?.(); });
      return request;
    },
  };
}

const KEY_A = 'sk-or-v1-' + 'a'.repeat(64);
const KEY_B = 'sk-ant-api03-' + 'b'.repeat(90);
let fakeDb, original;

beforeEach(() => { original = globalThis.indexedDB; fakeDb = memoryIndexedDB(); globalThis.indexedDB = fakeDb; });
afterEach(() => { globalThis.indexedDB = original; });

describe('saved provider keys', () => {
  it('round-trips a key through real encryption without storing it as text', async () => {
    await writeSavedProviderKey('openrouter', KEY_A);
    const stored = fakeDb.rows.get('openrouter');
    expect(new TextDecoder().decode(stored.ciphertext)).not.toContain(KEY_A);
    expect(stored.wrappingKey.extractable).toBe(false);
    const { entries, unreadable } = await readSavedProviderCredentials();
    expect(unreadable).toBe(false);
    expect(entries.openrouter).toMatchObject({ key: KEY_A, models: [], modelsFetchedAt: 0 });
  });

  it('refuses a ciphertext moved to another provider slot and still loads the rest', async () => {
    await writeSavedProviderKey('openrouter', KEY_A);
    await writeSavedProviderKey('anthropic', KEY_B);
    fakeDb.rows.set('gemini', { ...fakeDb.rows.get('openrouter'), id: 'gemini' });
    const { entries, unreadable } = await readSavedProviderCredentials();
    expect(unreadable).toBe(true);
    expect(Object.keys(entries).sort()).toEqual(['anthropic', 'openrouter']);
  });

  it('ignores a model list written for a replaced key, and deletes keys', async () => {
    await writeSavedProviderKey('openrouter', KEY_A);
    const { revision: old } = (await readSavedProviderCredentials()).entries.openrouter;
    await writeSavedProviderKey('openrouter', KEY_A);
    expect(await writeSavedProviderModels('openrouter', old, [{ id: 'vendor/model-x', label: 'X' }])).toBe(false);
    const { revision } = (await readSavedProviderCredentials()).entries.openrouter;
    expect(await writeSavedProviderModels('openrouter', revision, [{ id: 'vendor/model-x', label: 'X' }])).toBe(true);
    expect((await readSavedProviderCredentials()).entries.openrouter.models).toEqual([{ id: 'vendor/model-x', label: 'X' }]);
    await deleteSavedProviderKey('openrouter');
    expect((await readSavedProviderCredentials()).entries).toEqual({});
  });
});

it('authenticates the saved bridge origin and refuses a missing or edited binding', async () => {
  const origin = 'http://127.0.0.1:8789';
  await writeSavedProviderKey('talkmap_bridge', KEY_A, origin);
  expect((await readSavedProviderCredentials()).entries.talkmap_bridge).toMatchObject({ key: KEY_A, origin });
  const entry = fakeDb.rows.get('talkmap_bridge');
  for (const changed of [undefined, 'http://127.0.0.1:8790']) {
    fakeDb.rows.set('talkmap_bridge', { ...entry, origin: changed });
    expect(await readSavedProviderCredentials()).toEqual({ entries: {}, unreadable: true });
  }
});

// Test intent: an M5 speech key is bound to the address it was saved for, like the bridge token.
// An edited binding does not decrypt; a key saved before binding loads without an origin, so the
// runtime never sends it until it is saved again for an address.
it('binds an M5 speech key to its origin and loads a legacy key unbound', async () => {
  const origin = 'https://adityas-macbook-pro.tail4741ad.ts.net:5443';
  await expect(writeSavedProviderKey('m5_tailnet', KEY_A)).rejects.toThrow();
  await expect(writeSavedProviderKey('m5_tailnet', KEY_A, `${origin}/v1/audio/transcriptions`)).rejects.toThrow();
  await writeSavedProviderKey('m5_tailnet', KEY_A, origin);
  expect((await readSavedProviderCredentials()).entries.m5_tailnet).toMatchObject({ key: KEY_A, origin });
  const entry = fakeDb.rows.get('m5_tailnet');
  fakeDb.rows.set('m5_tailnet', { ...entry, origin: 'https://other-mac.tail4741ad.ts.net:5443' });
  const moved = await readSavedProviderCredentials();
  expect(moved.entries.m5_tailnet).toBeUndefined();
  expect(moved.unreadable).toBe(true);

  // A key written before binding existed: encrypted with the id alone and stored without an origin.
  const wrappingKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('m5_tailnet') }, wrappingKey, new TextEncoder().encode(KEY_B));
  fakeDb.rows.set('m5_tailnet', { id: 'm5_tailnet', revision: 'r1', wrappingKey, iv, ciphertext, models: [] });
  const legacy = (await readSavedProviderCredentials()).entries.m5_tailnet;
  expect(legacy.key).toBe(KEY_B);
  expect(legacy.origin).toBeUndefined();
});

// Test intent (ADR-013 amendment 2026-12-22): the owner's backend token is bound to the one fixed
// backend origin; it cannot be saved for, or moved to, any other address.
it('binds the owner backend token to the fixed backend origin only', async () => {
  const origin = 'https://asus-strix-scar.tail4741ad.ts.net';
  for (const other of [undefined, '', 'https://other.tail4741ad.ts.net', `${origin}/api`]) {
    await expect(writeSavedProviderKey('lct_backend', KEY_A, other)).rejects.toThrow();
  }
  await writeSavedProviderKey('lct_backend', KEY_A, origin);
  expect((await readSavedProviderCredentials()).entries.lct_backend).toMatchObject({ key: KEY_A, origin });
  fakeDb.rows.set('lct_backend', { ...fakeDb.rows.get('lct_backend'), origin: 'https://other.tail4741ad.ts.net' });
  expect(await readSavedProviderCredentials()).toEqual({ entries: {}, unreadable: true });
});
