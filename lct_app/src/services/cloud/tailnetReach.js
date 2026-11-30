// Does the M5 speech server answer this device? That is how the page knows the device is on the tailnet:
// the server's name resolves only there. The answer decides the default speech order and nothing else; a
// recording or an import still runs its own health check before any audio leaves the page.
//
// - It asks from a dedicated Worker, because a lookup that fails there leaves nothing in the visitor's
//   console. The same request made by the page (fetch, prefetch, image, beacon, WebSocket) logs a red error
//   for everyone who is not on the tailnet (measured in Chrome 158, 2026-11-30). A browser that cannot start
//   the Worker is treated as not reachable; the page never asks instead.
// - It sends one GET /health: no key, no cookies, no audio, redirects refused.
// - On the tailnet, Chrome asks once for local network access from a public https page (100.64.0.0/10 counts
//   as a local address). The prompt only comes after the name resolves, so a visitor off the tailnet never
//   sees it. The question stays open while that prompt waits, up to LIMIT_MS.
// - Only a reply that names itself as a healthy speech server counts. A 200 alone does not identify a service.
// - Nothing is stored. The answer lives in this tab, for the address it was asked of.
import { DEFAULT_TAILNET_STT_URL, normalizeTailnetUrl } from '../tailnetEndpoint.js';

export const LIMIT_MS = 60_000;
// Start waits this long for an answer it does not have yet, and an answer this recent is not asked again.
export const START_WAIT_MS = 600;
export const FRESH_MS = 15_000;
// Returning to the tab asks again, at most this often.
export const REVISIT_MS = 5000;

const WORKER = `onmessage = async ({ data }) => {
  try {
    const response = await fetch(data, { method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store' });
    postMessage({ ok: response.ok, body: response.ok ? await response.json() : null });
  } catch { postMessage({ ok: false, body: null }); }
};`;

// The address the M5 would be used at. Null when the build accepts no tailnet address.
export function tailnetHealthUrl(m5TailnetUrl = '') {
  const address = normalizeTailnetUrl(m5TailnetUrl || DEFAULT_TAILNET_STT_URL);
  return address ? new URL('/health', address).href : null;
}

const isSpeechServer = reply => reply?.ok === true && reply.body?.status === 'healthy'
  && typeof reply.body.engine === 'string' && reply.body.engine.length > 0;

// One question. Resolves true or false and never rejects. `signal` gives up on it.
export function askTailnetServer(healthUrl, { signal, limitMs = LIMIT_MS } = {}) {
  return new Promise(resolve => {
    let worker, source, timer;
    const finish = answer => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', giveUp);
      worker?.terminate();
      if (source) URL.revokeObjectURL(source);
      resolve(answer);
    };
    const giveUp = () => finish(false);
    if (signal?.aborted || typeof Worker !== 'function') { resolve(false); return; }
    try {
      source = URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' }));
      worker = new Worker(source);
    } catch { finish(false); return; }
    timer = setTimeout(giveUp, limitMs);
    signal?.addEventListener('abort', giveUp, { once: true });
    worker.onmessage = ({ data }) => finish(isSpeechServer(data));
    worker.onerror = event => { event.preventDefault?.(); finish(false); };
    worker.postMessage(healthUrl);
  });
}

// Chrome's name for the permission a page needs to reach a tailnet address; older versions used the second.
async function localNetworkPermission() {
  for (const name of ['local-network', 'local-network-access']) {
    try { const status = await navigator.permissions.query({ name }); if (status) return status; } catch { /* not this browser */ }
  }
  return null;
}

// state: 'unknown' until the first answer, then 'reachable' or 'unreachable'. An answer stands until the next
// one arrives, so asking again never makes the page flicker.
const initial = url => ({ url, state: 'unknown', checking: false, checkedAt: 0, blocked: false });

export function createTailnetReach({ ask = askTailnetServer, permission = localNetworkPermission, now = Date.now } = {}) {
  let snapshot = initial(null), pending = null, watching = 0;
  const listeners = new Set();
  const publish = patch => { snapshot = { ...snapshot, ...patch }; for (const listener of listeners) listener(); };

  // Asks the server at this address. A question already open for the same address is shared, unless `restart`
  // says the network has changed and the open one may never be answered.
  function check(url, { restart = false } = {}) {
    if (!url) return Promise.resolve(false);
    if (pending?.url === url && !restart) return pending.answer;
    pending?.controller.abort();
    const mine = { url, controller: new AbortController() };
    pending = mine;
    if (snapshot.url !== url) snapshot = initial(url);
    mine.answer = (async () => {
      const answered = await ask(url, { signal: mine.controller.signal });
      const status = answered ? null : await permission();
      // Replaced by a later question: that one's answer is the answer.
      if (pending !== mine) return pending ? pending.answer : snapshot.state === 'reachable';
      pending = null;
      publish({ state: answered ? 'reachable' : 'unreachable', checking: false, checkedAt: now(), blocked: status?.state === 'denied' });
      return answered;
    })();
    publish({ checking: true });
    return mine.answer;
  }

  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => snapshot,
    check,
    // For Start: asks unless the last answer is recent, and waits only briefly. No answer in time means the
    // last one stands.
    checkForStart(url) {
      if (!url) return Promise.resolve();
      const known = snapshot.url === url && snapshot.state !== 'unknown' && !snapshot.checking && now() - snapshot.checkedAt < FRESH_MS;
      if (known) return Promise.resolve();
      let timer;
      return Promise.race([check(url), new Promise(resolve => { timer = setTimeout(resolve, START_WAIT_MS); })]).then(() => clearTimeout(timer));
    },
    // Asks now and again whenever the answer may have changed: back to this tab or window, back online, or the
    // browser's permission answered. Returns a function that stops watching; when the last page stops, an open
    // question is given up. navigator.connection is not used: its "change" also fires for every estimate of the
    // link's speed, so it would ask without end.
    watch(url) {
      if (!url) return () => {};
      const revisit = () => {
        if (document.visibilityState === 'hidden') return;
        if (snapshot.url === url && now() - snapshot.checkedAt < REVISIT_MS) return;
        void check(url);
      };
      const changed = () => void check(url, { restart: true });
      let stopped = false, status = null;
      void permission().then(value => { if (stopped || !value) return; status = value; status.addEventListener?.('change', changed); });
      window.addEventListener('focus', revisit);
      document.addEventListener('visibilitychange', revisit);
      window.addEventListener('online', changed);
      watching += 1;
      revisit();
      return () => {
        if (stopped) return;
        stopped = true; watching -= 1;
        status?.removeEventListener?.('change', changed);
        window.removeEventListener('focus', revisit);
        document.removeEventListener('visibilitychange', revisit);
        window.removeEventListener('online', changed);
        if (!watching && pending) { pending.controller.abort(); pending = null; publish({ checking: false }); }
      };
    },
  };
}

export const tailnetReach = createTailnetReach();
