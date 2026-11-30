// One tab at a time may continue or change a saved recording. Test intent: tests/intent/pause-and-resume.md
// The lock is the browser's (Web Locks), so it goes when the tab closes or crashes. A browser without it, or one that
// refuses, gets no lock: the store's revision check still refuses the second writer (archive_conflict).

// Recordings this page is still letting go of: a page that was left saves its last audio before the lock is free.
const releasing = new Map();
// Longer than the slowest goodbye: the recorder's last data, the other engine's last words and the last save. After
// that the lock itself decides, so a save that never ends cannot keep the recording from being opened.
const LONGEST_GOODBYE_MS = 20_000;
const goodbye = id => releasing.has(id)
  ? new Promise(resolve => { const timer = setTimeout(resolve, LONGEST_GOODBYE_MS); void releasing.get(id).then(() => { clearTimeout(timer); resolve(); }); })
  : Promise.resolve();

/**
 * Returns { ready, freed, release }.
 * - ready: 'mine', or 'elsewhere' when another tab has it.
 * - freed: for 'elsewhere', resolves once this claim holds the lock after all. Never resolves otherwise.
 * - release(after): lets go when `after` has settled; a claim made meanwhile in this page waits for it.
 */
export function claimRecording(id, locks = globalThis.navigator?.locks) {
  const name = `lct-recording:${id}`;
  const waiting = new AbortController();
  let letGo, request = Promise.resolve(), over = false;
  const held = new Promise(resolve => { letGo = resolve; });
  const hold = options => new Promise(resolve => {
    request = Promise.resolve().then(() => locks.request(name, options, lock => {
      resolve(lock ? 'mine' : 'elsewhere');
      return lock ? held : undefined;
    })).catch(() => { resolve(over ? 'elsewhere' : 'mine'); });
  });
  const ready = goodbye(id).then(() => (locks?.request && !over ? hold({ ifAvailable: true }) : 'mine'));
  const freed = ready.then(state => (state === 'elsewhere' && !over ? hold({ signal: waiting.signal }) : 'elsewhere'))
    .then(state => (state === 'mine' && !over ? undefined : new Promise(() => {})));
  function release(after) {
    if (over) return;
    over = true;
    const done = Promise.resolve(after).catch(() => {}).then(async () => { waiting.abort(); letGo(); await ready; await request; });
    releasing.set(id, done);
    void done.then(() => { if (releasing.get(id) === done) releasing.delete(id); });
  }
  return { ready, freed, release };
}
