// @vitest-environment jsdom
// Test intent (tests/intent/sites-tailnet-default.md):
// - The question goes out from a Worker, as one credential-free GET /health. The page itself never asks.
// - Only a healthy reply that names its engine counts. Anything else, and a browser without Workers, is "no".
// - An answer stands until the next one; a question that was given up on never overwrites a later answer.
// - It asks again on return to the page, on a network change and when the browser's permission is answered,
//   and stops when nothing watches. Start waits briefly and only when the answer is not recent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions'); });
import { FRESH_MS, LIMIT_MS, REVISIT_MS, START_WAIT_MS, askTailnetServer, createTailnetReach, tailnetHealthUrl } from './tailnetReach.js';

const HEALTH = 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/health';
const HEALTHY = { ok: true, body: { status: 'healthy', engine: 'fluidaudio-parakeet' } };
const flush = async () => { for (let n = 0; n < 8; n += 1) await Promise.resolve(); };
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('tailnetHealthUrl', () => {
  it('is the server the M5 would use, and nothing for an address off the tailnet', () => {
    expect(tailnetHealthUrl()).toBe(HEALTH);
    expect(tailnetHealthUrl('https://other.tail4741ad.ts.net:5443/v1/audio/transcriptions')).toBe('https://other.tail4741ad.ts.net:5443/health');
    expect(tailnetHealthUrl('https://example.com/v1/audio/transcriptions')).toBeNull();
  });
});

describe('askTailnetServer', () => {
  let workers, sources, revoked;
  beforeEach(() => {
    workers = []; sources = []; revoked = [];
    vi.stubGlobal('fetch', vi.fn());
    vi.stubGlobal('URL', class extends URL { static createObjectURL(blob) { sources.push(blob); return 'blob:probe'; } static revokeObjectURL(url) { revoked.push(url); } });
    vi.stubGlobal('Worker', class { constructor() { this.sent = []; this.ended = false; workers.push(this); } postMessage(value) { this.sent.push(value); } terminate() { this.ended = true; } });
  });

  it('asks the server from a Worker, never from the page, and cleans up', async () => {
    const answer = askTailnetServer(HEALTH);
    expect(workers[0].sent).toEqual([HEALTH]);
    workers[0].onmessage({ data: HEALTHY });
    expect(await answer).toBe(true);
    expect(workers[0].ended).toBe(true);
    expect(revoked).toEqual(['blob:probe']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends one GET without a key, cookies or a body, and follows no redirect', async () => {
    void askTailnetServer(HEALTH);
    const source = await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(sources[0]); });
    // Run the Worker's own code with its globals supplied.
    const request = vi.fn(async () => ({ ok: true, json: async () => HEALTHY.body })), posted = [];
    const handler = new Function('fetch', 'postMessage', `let onmessage; ${source}; return onmessage;`)(request, value => posted.push(value));
    await handler({ data: HEALTH });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(HEALTH, { method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store' });
    expect(posted).toEqual([HEALTHY]);
    request.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await handler({ data: HEALTH });
    request.mockResolvedValueOnce({ ok: true, json: async () => { throw new SyntaxError('not JSON'); } });
    await handler({ data: HEALTH });
    request.mockResolvedValueOnce({ ok: false, json: async () => HEALTHY.body });
    await handler({ data: HEALTH });
    expect(posted.slice(1)).toEqual(Array(3).fill({ ok: false, body: null }));
  });

  it.each([
    ['a refusal', { ok: false, body: null }],
    ['another service', { ok: true, body: { hello: 'router' } }],
    ['a server still loading', { ok: true, body: { status: 'loading', engine: 'fluidaudio-parakeet' } }],
    ['a reply without an engine', { ok: true, body: { status: 'healthy' } }],
    ['a list', { ok: true, body: [] }],
    ['nothing', undefined],
  ])('does not count %s', async (_, data) => {
    const answer = askTailnetServer(HEALTH);
    workers[0].onmessage({ data });
    expect(await answer).toBe(false);
  });

  it('is "no" without Workers, when one cannot start, when it breaks, when stopped, and at the limit', async () => {
    // An unhandled Worker error is printed in the console.
    const preventDefault = vi.fn();
    const broken = askTailnetServer(HEALTH); workers[0].onerror({ preventDefault }); expect(await broken).toBe(false);
    expect(preventDefault).toHaveBeenCalled();
    const stop = new AbortController(), stopped = askTailnetServer(HEALTH, { signal: stop.signal });
    stop.abort(); expect(await stopped).toBe(false); expect(workers[1].ended).toBe(true);
    vi.useFakeTimers();
    const slow = askTailnetServer(HEALTH); await vi.advanceTimersByTimeAsync(LIMIT_MS);
    expect(await slow).toBe(false); expect(workers[2].ended).toBe(true);
    vi.stubGlobal('Worker', class { constructor() { throw new Error('refused'); } });
    expect(await askTailnetServer(HEALTH)).toBe(false);
    vi.stubGlobal('Worker', undefined);
    const before = sources.length;
    expect(await askTailnetServer(HEALTH)).toBe(false);
    expect(sources).toHaveLength(before);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('the browser permission', () => {
  it.each([['local-network', 'local-network'], ['local-network-access', 'local-network-access']])('is read under the name %s', async (_, known) => {
    const query = vi.fn(async ({ name }) => { if (name !== known) throw new TypeError('unknown'); return { state: 'denied' }; });
    vi.stubGlobal('navigator', { permissions: { query } });
    const reach = createTailnetReach({ ask: async () => false });
    await reach.check(HEALTH);
    expect(reach.getSnapshot().blocked).toBe(true);
  });
  it('is not needed', async () => {
    vi.stubGlobal('navigator', {});
    const reach = createTailnetReach({ ask: async () => false });
    await reach.check(HEALTH);
    expect(reach.getSnapshot()).toMatchObject({ state: 'unreachable', blocked: false });
  });
});

describe('createTailnetReach', () => {
  let asked, reach, permission, status, clock, stops;
  beforeEach(() => {
    asked = []; clock = 1_000_000; stops = [];
    status = Object.assign(new EventTarget(), { state: 'prompt' });
    permission = vi.fn(async () => status);
    const ask = (url, { signal }) => new Promise(answer => { asked.push({ url, signal, answer }); });
    reach = createTailnetReach({ ask, permission, now: () => clock });
  });
  afterEach(() => { for (const stop of stops) stop(); });
  const state = () => reach.getSnapshot().state;
  const answer = async (value, n = asked.length - 1) => { asked[n].answer(value); await flush(); };
  const watch = url => { const stop = reach.watch(url); stops.push(stop); return stop; };

  it('is unknown until answered, then says which, and tells its subscribers', async () => {
    const told = vi.fn(); reach.subscribe(told);
    const first = reach.check(HEALTH);
    expect(state()).toBe('unknown');
    await answer(true);
    expect(await first).toBe(true);
    expect(state()).toBe('reachable');
    expect(told).toHaveBeenCalled();
    void reach.check(HEALTH);
    expect(state()).toBe('reachable'); // an answer stands while it is asked again
    await answer(false);
    expect(state()).toBe('unreachable');
  });

  it('shares a question already open, and a restarted one ignores the answer it replaced', async () => {
    const first = reach.check(HEALTH), second = reach.check(HEALTH);
    expect(asked).toHaveLength(1);
    const third = reach.check(HEALTH, { restart: true });
    expect(asked).toHaveLength(2);
    expect(asked[0].signal.aborted).toBe(true);
    await answer(false, 0); // the abandoned question ends as "no"
    expect(state()).toBe('unknown');
    await answer(true, 1);
    expect(state()).toBe('reachable');
    expect(await Promise.all([first, second, third])).toEqual([true, true, true]);
  });

  it('forgets the answer when the address changes, and asks nothing without one', async () => {
    void reach.check(HEALTH); await answer(true);
    void reach.check('https://other.tail4741ad.ts.net:5443/health');
    expect(state()).toBe('unknown');
    expect(await reach.check(null)).toBe(false);
    reach.watch(null)();
    await reach.checkForStart(null);
    expect(asked).toHaveLength(2);
  });

  it('says when the browser itself is refusing local network access', async () => {
    status.state = 'denied';
    void reach.check(HEALTH); await answer(false);
    expect(reach.getSnapshot().blocked).toBe(true);
    void reach.check(HEALTH); await answer(true);
    expect(reach.getSnapshot().blocked).toBe(false);
  });

  it('asks on arrival and again on return, a network change and a permission answer, until nothing watches', async () => {
    const stop = watch(HEALTH); await flush();
    expect(asked).toHaveLength(1);
    await answer(false);
    window.dispatchEvent(new Event('focus'));
    expect(asked).toHaveLength(1); // asked a moment ago
    clock += REVISIT_MS;
    window.dispatchEvent(new Event('focus'));
    expect(asked).toHaveLength(2);
    await answer(false);
    clock += REVISIT_MS;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(asked).toHaveLength(3);
    window.dispatchEvent(new Event('online')); // the open question may never be answered now
    expect(asked).toHaveLength(4);
    status.dispatchEvent(new Event('change'));
    expect(asked).toHaveLength(5);
    await answer(true);
    stop();
    clock += REVISIT_MS;
    for (const event of ['focus', 'online']) window.dispatchEvent(new Event(event));
    document.dispatchEvent(new Event('visibilitychange'));
    status.dispatchEvent(new Event('change'));
    expect(asked).toHaveLength(5);
  });

  it('is not driven by estimates of the link speed', async () => {
    const connection = new EventTarget();
    vi.stubGlobal('navigator', { connection });
    watch(HEALTH); await flush(); await answer(false);
    clock += REVISIT_MS * 10;
    for (let n = 0; n < 20; n += 1) connection.dispatchEvent(new Event('change'));
    expect(asked).toHaveLength(1);
  });

  it('gives up an open question when the last page stops watching, and not before', async () => {
    const first = watch(HEALTH), second = watch(HEALTH); await flush();
    const open = reach.check(HEALTH);
    first(); first();
    expect(asked[0].signal.aborted).toBe(false);
    second();
    expect(asked[0].signal.aborted).toBe(true);
    expect(reach.getSnapshot()).toMatchObject({ state: 'unknown', checking: false });
    await answer(false, 0);
    expect(await open).toBe(false);
    expect(state()).toBe('unknown');
    watch(HEALTH);
    expect(asked).toHaveLength(2);
  });

  it('does not listen for a permission answered after it stopped', async () => {
    let give; permission.mockReturnValue(new Promise(resolve => { give = resolve; }));
    const stop = watch(HEALTH); stop();
    give(status); await flush();
    const before = asked.length;
    status.dispatchEvent(new Event('change'));
    expect(asked).toHaveLength(before);
  });

  it('shares an open question only for the same address, and judges a recent answer by its address', async () => {
    const OTHER = 'https://other.tail4741ad.ts.net:5443/health';
    void reach.check(HEALTH); void reach.check(OTHER);
    expect(asked.map(({ url }) => url)).toEqual([HEALTH, OTHER]);
    await answer(true);
    vi.useFakeTimers();
    void reach.checkForStart(HEALTH);
    expect(asked).toHaveLength(3); // the recent answer was about the other server
    await answer(true);
    watch(OTHER);
    expect(asked).toHaveLength(4); // and so is a recent answer when a page arrives
  });

  it('makes Start wait on a question already open, however recent the last answer', async () => {
    void reach.check(HEALTH); await answer(false);
    void reach.check(HEALTH);
    let started = false;
    void reach.checkForStart(HEALTH).then(() => { started = true; });
    await flush();
    expect(started).toBe(false);
    await answer(true); await flush();
    expect(started).toBe(true);
  });

  it('does not ask while the page is hidden', async () => {
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    watch(HEALTH); await flush();
    expect(asked).toHaveLength(0);
    hidden.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(asked).toHaveLength(1);
    hidden.mockRestore();
  });

  it('makes Start wait for an answer it does not have, briefly, and not at all for a recent one', async () => {
    vi.useFakeTimers();
    let started = 0;
    const press = () => void reach.checkForStart(HEALTH).then(() => { started += 1; });
    press(); await vi.advanceTimersByTimeAsync(START_WAIT_MS - 1);
    expect(started).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toBe(1); // no answer in time: the last one stands
    expect(state()).toBe('unknown');
    await answer(false);
    press(); await flush();
    expect(started).toBe(2); expect(asked).toHaveLength(1);
    clock += FRESH_MS;
    press(); await flush();
    expect(started).toBe(2); expect(asked).toHaveLength(2);
    await answer(true);
    expect(started).toBe(3); expect(state()).toBe('reachable');
  });
});
