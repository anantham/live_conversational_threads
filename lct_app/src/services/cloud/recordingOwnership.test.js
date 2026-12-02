// Test intent: tests/intent/pause-and-resume.md. A stand-in with the rules of the browser's Web Locks.
import { expect, it, vi } from 'vitest';
import { claimRecording } from './recordingOwnership.js';

function webLocks() {
  const held = new Map(), waiting = [];
  const grant = (name, callback) => {
    const done = Promise.resolve().then(() => callback({ name })); held.set(name, done);
    return done.finally(() => { held.delete(name); const next = waiting.findIndex(w => w.name === name); if (next >= 0) waiting.splice(next, 1)[0].go(); });
  };
  return { held, waiting, request(name, options, callback) {
    if (!held.has(name)) return grant(name, callback);
    if (options.ifAvailable) return Promise.resolve(callback(null));
    return new Promise((resolve, reject) => {
      const entry = { name, go: () => resolve(grant(name, callback)) }; waiting.push(entry);
      options.signal?.addEventListener('abort', () => { const at = waiting.indexOf(entry); if (at >= 0) { waiting.splice(at, 1); reject(new DOMException('x', 'AbortError')); } });
    });
  } };
}
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
let n = 0; const fresh = () => `recording-${++n}`;

it('the first claim has it, a second does not, and other recordings are not affected', async () => {
  const locks = webLocks(), id = fresh();
  expect(await claimRecording(id, locks).ready).toBe('mine');
  expect(await claimRecording(id, locks).ready).toBe('elsewhere');
  expect(await claimRecording(fresh(), locks).ready).toBe('mine');
});
it('tells the second when the first lets go, and it then holds the lock', async () => {
  const locks = webLocks(), id = fresh(), first = claimRecording(id, locks), second = claimRecording(id, locks);
  await first.ready; await second.ready; const freed = vi.fn(); void second.freed.then(freed);
  await settle(); expect(freed).not.toHaveBeenCalled();
  first.release(); await settle(); expect(freed).toHaveBeenCalledTimes(1);
  expect(await claimRecording(id, locks).ready).toBe('elsewhere');
});
it('lets go only when what the page still saves has been saved, also when that fails', async () => {
  for (const fails of [false, true]) {
    const locks = webLocks(), id = fresh(), first = claimRecording(id, locks); await first.ready;
    let done; first.release(new Promise((resolve, reject) => { done = fails ? () => reject(new Error('quota')) : resolve; }));
    await settle(); expect(locks.held.size).toBe(1);
    done(); await settle(); expect(locks.held.size).toBe(0);
  }
});
it('coming back in the same page waits for that save instead of finding it open elsewhere', async () => {
  const locks = webLocks(), id = fresh(), first = claimRecording(id, locks); await first.ready;
  let saved; first.release(new Promise(resolve => { saved = resolve; }));
  const again = claimRecording(id, locks), ready = vi.fn(); void again.ready.then(ready);
  await settle(); expect(ready).not.toHaveBeenCalled();
  saved(); await settle(); expect(ready).toHaveBeenCalledWith('mine');
});
it('does not wait for ever: a save that never ends leaves the decision to the lock', async () => {
  vi.useFakeTimers();
  try {
    const locks = webLocks(), id = fresh(), first = claimRecording(id, locks); await first.ready;
    first.release(new Promise(() => {}));
    const again = claimRecording(id, locks), ready = vi.fn(); void again.ready.then(ready);
    await vi.advanceTimersByTimeAsync(19_999); expect(ready).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(ready).toHaveBeenCalledWith('elsewhere');
  } finally { vi.useRealTimers(); }
});
it('a claim given up before it was answered does not keep the lock', async () => {
  const locks = webLocks(), id = fresh();
  claimRecording(id, locks).release(); await settle();
  expect(locks.held.size).toBe(0); expect(await claimRecording(id, locks).ready).toBe('mine');
});
it('a second that gives up leaves the queue and never takes over', async () => {
  const locks = webLocks(), id = fresh(), first = claimRecording(id, locks), second = claimRecording(id, locks);
  await first.ready; await second.ready; await settle(); const freed = vi.fn(); void second.freed.then(freed);
  second.release(); await settle(); expect(locks.waiting).toHaveLength(0);
  first.release(); await settle(); expect(freed).not.toHaveBeenCalled(); expect(locks.held.size).toBe(0);
});
it('releasing twice is harmless, and "mine" never reports freed', async () => {
  const locks = webLocks(), id = fresh(), first = claimRecording(id, locks); await first.ready;
  const freed = vi.fn(); void first.freed.then(freed);
  first.release(); first.release(); await settle();
  expect(freed).not.toHaveBeenCalled(); expect(await claimRecording(id, locks).ready).toBe('mine');
});
it.each([['without Web Locks', undefined], ['where they are refused', { request() { throw new DOMException('no', 'SecurityError'); } }], ['where they fail', { request: () => Promise.reject(new Error('no')) }]])('%s it goes on, and the store\'s revision check decides', async (_, locks) => {
  const claim = claimRecording(fresh(), locks ?? null); expect(await claim.ready).toBe('mine'); claim.release(); await settle();
});
