// Intent: local-conversation-retention.md. Public store API, synthetic IndexedDB event boundary.
import { afterEach, expect, it, vi } from 'vitest';
import { readLocalConversation, saveLocalConversation } from './localConversationStore.js';
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
it('waits for a committed transaction acknowledgement when a deadline cannot abort it', async () => {
  vi.useFakeTimers(); let tx, saved;
  const records = { get() { const request = { result: undefined }; Promise.resolve().then(() => request.onsuccess()); return request; }, put(record) { saved = record; } };
  const db = { close: vi.fn(), transaction() { tx = { objectStore: () => records, abort() { throw new DOMException('Already committed', 'InvalidStateError'); } }; return tx; } };
  vi.stubGlobal('indexedDB', { open() { const request = { result: db }; Promise.resolve().then(() => request.onsuccess()); return request; } });
  let outcome = 'pending';
  const pending = saveLocalConversation({ id: 'synthetic', recording: { id: 'synthetic' } }).then(value => { outcome = 'saved'; return value; }, error => { outcome = 'failed'; throw error; });
  await vi.advanceTimersByTimeAsync(5001); expect(outcome).toBe('pending'); expect(saved.revision).toBeTypeOf('string');
  tx.oncomplete(); expect(await pending).toBe(saved.revision); expect(outcome).toBe('saved');
});

// 2026-11-30: an imported original can be half a gigabyte (docs/adr/2026-11-30-file-imports-without-soniox.md).
function store() {
  const held = {};
  const records = { get() { const request = { result: undefined }; Promise.resolve().then(() => request.onsuccess()); return request; }, put() {} };
  const audio = { put(chunk) { held.chunk = chunk; } };
  vi.stubGlobal('indexedDB', { open() { const request = { result: { close() {}, transaction() {
    held.tx = { objectStore: name => (name === 'chunks' ? audio : records), abort: vi.fn() }; return held.tx; } } };
  Promise.resolve().then(() => request.onsuccess()); return request; } });
  return held;
}
const savedWith = size => {
  const blob = new Blob(['synthetic']); Object.defineProperty(blob, 'size', { value: size });
  const pending = saveLocalConversation({ id: 'synthetic', recording: { id: 'synthetic' } }, [{ recordingId: 'synthetic', segment: 1, index: 0, blob }]);
  return pending.then(() => ({ saved: true }), error => ({ code: error.code, message: error.message }));
};
it('gives a large original time to be written, and reports a write that ran out of it', async () => {
  vi.useFakeTimers(); const held = store();
  let outcome; void savedWith(512 * 1024 * 1024).then(value => { outcome = value; });
  await vi.advanceTimersByTimeAsync(68_000); expect(outcome).toBeUndefined();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(outcome).toMatchObject({ code: 'archive_timeout' }); expect(held.tx.abort).toHaveBeenCalled();
});
it('keeps the five-second limit for small writes', async () => {
  vi.useFakeTimers(); store();
  let outcome; void savedWith(0.5).then(value => { outcome = value; });
  await vi.advanceTimersByTimeAsync(6001);
  expect(outcome).toMatchObject({ code: 'archive_timeout' });
});
it.each([['the transaction', tx => { tx.error = { name: 'QuotaExceededError' }; tx.onabort({}); }], ['the request', tx => tx.onerror({ target: { error: { name: 'QuotaExceededError' } } })]])('says the browser is full when %s does', async (_, fail) => {
  const held = store(); const pending = savedWith(10); await new Promise(resolve => setTimeout(resolve, 5));
  fail(held.tx);
  expect(await pending).toMatchObject({ code: 'archive_quota' });
});
it('does not call any other failure a full browser', async () => {
  const held = store(); const pending = savedWith(10); await new Promise(resolve => setTimeout(resolve, 5));
  held.tx.error = { name: 'UnknownError' }; held.tx.onabort({});
  expect((await pending).code).toBeUndefined();
});

// tests/intent/pause-and-resume.md: a resumed recording never writes over a stored chunk.
function addOnlyStore(existing) {
  const log = { added: [], put: [], aborted: 0 };
  const fails = request => Promise.resolve().then(() => request.onerror({ target: { error: new DOMException('exists', 'ConstraintError') } }));
  const records = { get() { const request = { result: { updatedAt: 1, revision: 'r' } }; Promise.resolve().then(() => request.onsuccess()); return request; }, put: record => log.put.push(record) };
  const chunks = { put() { throw new Error('put must not be used'); }, add(chunk) { const request = {}; if (existing.includes(`${chunk.segment}/${chunk.index}`)) fails(request); else log.added.push(chunk); return request; } };
  vi.stubGlobal('indexedDB', { open() { const request = { result: { close() {}, transaction() {
    const tx = { objectStore: name => (name === 'chunks' ? chunks : records), abort() { log.aborted += 1; tx.aborted = true; Promise.resolve().then(() => tx.onabort({ target: { error: null } })); } };
    setTimeout(() => { if (!tx.aborted) tx.oncomplete(); }, 5); return tx; } } };
  Promise.resolve().then(() => request.onsuccess()); return request; } });
  return log;
}
const chunk = (segment, index) => ({ recordingId: 'synthetic', segment, index, blob: new Blob(['x']) });
it('adds new chunks, and refuses the whole save when one is already stored', async () => {
  const free = addOnlyStore([]);
  await saveLocalConversation({ id: 'synthetic', recording: { id: 'synthetic' } }, [chunk(2, 0), chunk(2, 1)], 'r', { addOnly: true });
  expect(free.added.map(c => [c.segment, c.index])).toEqual([[2, 0], [2, 1]]);
  const taken = addOnlyStore(['1/0']);
  await expect(saveLocalConversation({ id: 'synthetic', recording: { id: 'synthetic' } }, [chunk(1, 0)], 'r', { addOnly: true }))
    .rejects.toMatchObject({ code: 'archive_chunk_exists', message: expect.stringContaining('Nothing was written over it') });
  expect(taken.aborted).toBe(1);
});
it('a store that refuses at once fails the save instead of breaking the page', async () => {
  const log = addOnlyStore([]);
  const full = { recordingId: 'synthetic', segment: 1, index: 0, get blob() { return new Blob(['x']); } };
  vi.stubGlobal('indexedDB', { open: ((open) => () => { const request = open(); const make = request.result.transaction; request.result.transaction = (...args) => { const tx = make(...args), pick = tx.objectStore; tx.objectStore = name => (name === 'chunks' ? { add() { throw new DOMException('full', 'QuotaExceededError'); } } : pick(name)); return tx; }; return request; })(indexedDB.open) });
  await expect(saveLocalConversation({ id: 'synthetic', recording: { id: 'synthetic' } }, [full], 'r', { addOnly: true })).rejects.toThrow('Browser saving is unavailable');
  expect(log.aborted).toBe(1);
});

it('gives back where each stored part starts, when that was stored, the very start included', async () => {
  const empty = { finalTokens: [], partialTokens: [], finalText: '', partialText: '' };
  const meta = (number, offsetMs) => ({ number, mimeType: 'audio/webm', complete: true, bytes: 3, ...(offsetMs === undefined ? {} : { offsetMs }) });
  const record = { id: 'synthetic', version: 1, recording: { id: 'synthetic', startedAt: 1 }, transcript: empty, map: null, segments: [meta(1, 0), meta(2, 6020), meta(3), meta(4, '6020')] };
  const chunks = [1, 2, 3, 4].map(segment => ({ recordingId: 'synthetic', segment, index: 0, mimeType: 'audio/webm', blob: new Blob(['abc']) }));
  vi.stubGlobal('indexedDB', { open() { const request = { result: { close() {}, transaction() {
    const tx = { objectStore: name => (name === 'chunks' ? { index: () => ({ getAll: () => ({ result: chunks }) }) } : { get: () => ({ result: record }) }) };
    Promise.resolve().then(() => tx.oncomplete()); return tx; } } };
  Promise.resolve().then(() => request.onsuccess()); return request; } });
  const { audio } = await readLocalConversation('synthetic');
  expect(audio.segments.map(part => [part.number, part.offsetMs])).toEqual([[1, 0], [2, 6020], [3, undefined], [4, undefined]]);
  expect(audio.segments[2]).not.toHaveProperty('offsetMs');
});
