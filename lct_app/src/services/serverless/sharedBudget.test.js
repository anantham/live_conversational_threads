// @vitest-environment node
// Test intent (the shared USD budget ledger, on real SQLite with every migration applied; 2026-11-29: this
// file used a hand-written stand-in for the SQL, which admitted an over-limit reservation the real statement
// refuses, so a change to the statement was either invisible to it or broke it for the wrong reason):
// - no amount set means no budget; an amount or window that cannot be read is "invalid", never "off";
// - the documented ranges (0.01 to 10000 dollars, 1 to 8760 hours) are accepted at both ends, and a value just
//   outside them is "invalid" (2026-11-29: a mutation review found that no test held either end);
// - a reservation is admitted while the window's total plus the reservation is within the cap, including one
//   that fills the cap exactly (a decimal amount is never refused because of binary rounding);
// - settling replaces a reservation with the reported cost; a settle that fails is logged and never thrown;
// - the status test is the reservation test: "usable" is true exactly when a reservation of that size would
//   be admitted at that moment;
// - only spending inside the window counts, for the reservation, for the status test and for the figures shown
//   (2026-11-29: only the reservation was tested, so a status that ignored the window went unnoticed);
// - a live-transcription reserve is never below what the longest allowed session costs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
  budgetLimitMessage,
  budgetRefusal,
  estimateMapReserveUsd,
  estimateSttReserveUsd,
  readSharedBudget,
  releaseSharedBudget,
  reserveSharedBudget,
  settleSharedBudget,
  sharedBudgetPolicy,
  sharedBudgetStatus,
} from '../../../sites/sharedBudget.js';

const journal = JSON.parse(readFileSync(new URL('../../../drizzle/meta/_journal.json', import.meta.url), 'utf8'));
let sqlite, DB;

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  for (const entry of journal.entries) sqlite.exec(readFileSync(new URL(`../../../drizzle/${entry.tag}.sql`, import.meta.url), 'utf8'));
  DB = { prepare(sql) { let values = []; return { bind(...args) { values = args; return this; },
    async first() { return sqlite.prepare(sql).get(...values) || null; },
    async run() { sqlite.prepare(sql).run(...values); return { success: true }; } }; } };
});
afterEach(() => { sqlite?.close(); vi.restoreAllMocks(); });

const settings = (usd, extra = {}) => ({ LCT_SHARED_BUDGET_USD: usd, DB, ...extra });
let next = 0;
const reserve = (env, reservedUsd, now = 1000) => reserveSharedBudget(env, { id: `synthetic-${next += 1}`, kind: 'map', provider: 'synthetic', reservedUsd, now });
const rows = () => sqlite.prepare('SELECT id, reserved_usd, actual_usd FROM lct_shared_budget_ledger ORDER BY rowid').all().map(row => ({ ...row }));

describe('shared budget setting', () => {
  it('is off without an amount, on with a readable one, and invalid (never off) when it cannot be read', () => {
    expect(sharedBudgetPolicy({ DB })).toMatchObject({ enabled: false, valid: true, limitUsd: null });
    expect(sharedBudgetPolicy(settings('10', { LCT_SHARED_BUDGET_WINDOW_HOURS: '720' })))
      .toMatchObject({ enabled: true, valid: true, limitUsd: 10, windowHours: 720 });
    for (const env of [settings('abc'), settings('$10'), settings('0'), settings('10', { LCT_SHARED_BUDGET_WINDOW_HOURS: '720h' })]) {
      expect(sharedBudgetPolicy(env)).toMatchObject({ enabled: false, valid: false });
    }
  });

  // README: the amount is 0.01 to 10000 and the window 1 to 8760 hours.
  const withWindow = (usd, hours) => settings(usd, hours ? { LCT_SHARED_BUDGET_WINDOW_HOURS: hours } : {});

  it.each([
    ['an amount of 0.01', '0.01'], ['an amount of 10000', '10000'],
    ['a window of 1 hour', '10', '1'], ['a window of 8760 hours', '10', '8760'],
  ])('accepts the ends of the documented ranges: %s', (_case, usd, hours) => {
    expect(sharedBudgetPolicy(withWindow(usd, hours))).toMatchObject({ enabled: true, valid: true,
      limitUsd: Number(usd), windowHours: hours ? Number(hours) : null });
  });

  it.each([
    ['an amount of 0.009', '0.009'], ['an amount of 10000.01', '10000.01'],
    ['a window of 0 hours', '10', '0'], ['a window of 8761 hours', '10', '8761'],
  ])('calls a setting just outside the documented ranges invalid, never off: %s', (_case, usd, hours) => {
    expect(sharedBudgetPolicy(withWindow(usd, hours))).toMatchObject({ enabled: false, valid: false });
  });
});

describe('shared budget ledger', () => {
  it('reserves up to the cap, counts a settled call at its reported cost, and refuses what no longer fits', async () => {
    const env = settings('10');
    expect(await reserveSharedBudget(env, { id: 'm1', kind: 'map', provider: 'openrouter', reservedUsd: 6, now: 1000 })).toMatchObject({ admitted: true });
    await settleSharedBudget(env, { id: 'm1', actualUsd: 0.25, now: 2000 });
    expect(await readSharedBudget(env, 2500)).toEqual({ limit_usd: 10, spent_usd: 0.25, remaining_usd: 9.75, window_hours: null });
    // A transcription session: its reserve is its cost, so 9.95 of 10 is now spent.
    expect(await reserveSharedBudget(env, { id: 's1', kind: 'stt', provider: 'soniox', reservedUsd: 9.7, now: 3000 })).toMatchObject({ admitted: true });
    const refused = await reserve(env, 0.1, 4000);
    expect(refused.admitted).toBe(false);
    expect(budgetRefusal(refused)).toMatchObject({ status: 429, code: 'budget_limit' });
    expect(rows().map(row => row.id)).toEqual(['m1', 's1']); // a refused reservation leaves no row
  });

  // 0.1 + 0.2 is 0.30000000000000004 in binary floating point: the cap is in dollars and cents, so that fits 0.30.
  it('admits a reservation that fills the cap exactly, then nothing more', async () => {
    const env = settings('0.3');
    expect(await reserve(env, 0.1)).toMatchObject({ admitted: true });
    expect(await reserve(env, 0.2)).toMatchObject({ admitted: true });
    expect(await readSharedBudget(env, 2000)).toMatchObject({ spent_usd: 0.3, remaining_usd: 0 });
    expect((await reserve(env, 0.0001)).admitted).toBe(false);
  });

  // A reservation is usually many times the real cost and is replaced when the call settles. A request refused
  // only because of such holds is told "busy", and a hold that can no longer be running counts as spent.
  it('tells a budget held by map calls in progress apart from a budget that is used up', async () => {
    const env = settings('1');
    expect(await reserve(env, 0.9, 1000)).toMatchObject({ admitted: true });
    expect(await reserve(env, 0.2, 2000)).toMatchObject({ admitted: false, busy: true });
    expect(budgetRefusal(await reserve(env, 0.2, 2000))).toMatchObject({ status: 429, code: 'budget_busy' });
    // Five minutes on the first call cannot still be running: unsettled, it is counted as spent.
    const late = await reserve(env, 0.2, 1000 + 300_001);
    expect(late.admitted).toBe(false);
    expect(late.busy).toBeUndefined();
    expect(budgetRefusal(late)).toMatchObject({ status: 429, code: 'budget_limit' });
  });

  it('never calls a settled call or a transcription session a hold', async () => {
    const env = settings('1');
    await reserveSharedBudget(env, { id: 'paid', kind: 'map', provider: 'synthetic', reservedUsd: 0.95, now: 1000 });
    await settleSharedBudget(env, { id: 'paid', actualUsd: 0.9, now: 1500 });
    expect((await reserve(env, 0.2, 2000)).busy).toBeUndefined(); // 0.9 was really spent
    sqlite.exec('DELETE FROM lct_shared_budget_ledger');
    await reserveSharedBudget(env, { id: 'session', kind: 'stt', provider: 'soniox', reservedUsd: 0.9, now: 1000 });
    expect((await reserve(env, 0.2, 2000)).busy).toBeUndefined(); // a session is never settled: its reserve is its cost
    sqlite.exec('DELETE FROM lct_shared_budget_ledger');
    await reserveSharedBudget(env, { id: 'running', kind: 'map', provider: 'synthetic', reservedUsd: 0.5, now: 1000 });
    await reserveSharedBudget(env, { id: 'paid', kind: 'map', provider: 'synthetic', reservedUsd: 0.45, now: 1000 });
    await settleSharedBudget(env, { id: 'paid', actualUsd: 0.45, now: 1500 });
    // 0.45 spent and 0.5 held: 0.6 does not fit even without the hold, so this is the cap, not a hold.
    expect((await reserve(env, 0.6, 2000)).busy).toBeUndefined();
    expect((await reserve(env, 0.5, 2000)).busy).toBe(true);
  });

  it('never settles a call below the cost the provider reported', async () => {
    const env = settings('1');
    await reserveSharedBudget(env, { id: 'tiny', kind: 'map', provider: 'synthetic', reservedUsd: 0.05, now: 1000 });
    await settleSharedBudget(env, { id: 'tiny', actualUsd: 0.00004, now: 1500 });
    expect(rows()).toEqual([{ id: 'tiny', reserved_usd: 0.05, actual_usd: 0.0001 }]);
  });

  it('counts only spending inside the window', async () => {
    const env = settings('1', { LCT_SHARED_BUDGET_WINDOW_HOURS: '1' });
    const hour = 3_600_000;
    expect(await reserve(env, 0.9, 10 * hour)).toMatchObject({ admitted: true });
    expect((await reserve(env, 0.9, 10 * hour + 60_000)).admitted).toBe(false); // the first one is a minute old
    expect(await reserve(env, 0.9, 11 * hour + 1)).toMatchObject({ admitted: true }); // and now outside the hour
  });

  // What a page is shown must use the same window as the reservation, or it reports a budget "reached" for good.
  it('reports only spending inside the window, in the status test and in the figures', async () => {
    const env = settings('1', { LCT_SHARED_BUDGET_WINDOW_HOURS: '1' });
    const hour = 3_600_000;
    expect(await reserve(env, 0.9, 10 * hour)).toMatchObject({ admitted: true });
    await settleSharedBudget(env, { id: `synthetic-${next}`, actualUsd: 0.9, now: 10 * hour + 1000 }); // really spent, not held
    const inside = 10 * hour + 60_000, outside = 11 * hour + 1;
    expect(await sharedBudgetStatus(env, 0.9, inside)).toMatchObject({ usable: false, state: 'reached', budget: { spent_usd: 0.9, window_hours: 1 } });
    expect(await readSharedBudget(env, inside)).toEqual({ limit_usd: 1, spent_usd: 0.9, remaining_usd: 0.1, window_hours: 1 });
    expect(await sharedBudgetStatus(env, 0.9, outside)).toMatchObject({ usable: true, state: 'ok', budget: { spent_usd: 0, remaining_usd: 1 } });
    expect(await readSharedBudget(env, outside)).toEqual({ limit_usd: 1, spent_usd: 0, remaining_usd: 1, window_hours: 1 });
    expect(await reserve(env, 0.9, outside)).toMatchObject({ admitted: true }); // the reservation agrees
  });

  it('gives a released reservation back, and never removes a call that was already settled', async () => {
    const env = settings('1');
    await reserveSharedBudget(env, { id: 'refused-before-any-call', kind: 'map', provider: 'synthetic', reservedUsd: 0.4, now: 1000 });
    await reserveSharedBudget(env, { id: 'paid', kind: 'map', provider: 'synthetic', reservedUsd: 0.4, now: 1000 });
    await settleSharedBudget(env, { id: 'paid', actualUsd: 0.05, now: 1500 });
    await releaseSharedBudget(env, { id: 'refused-before-any-call' });
    await releaseSharedBudget(env, { id: 'paid' });
    expect(rows()).toEqual([{ id: 'paid', reserved_usd: 0.4, actual_usd: 0.05 }]);
  });

  it('logs a settle that fails, without content, and does not throw', async () => {
    const env = settings('1');
    await reserveSharedBudget(env, { id: 'm1', kind: 'map', provider: 'synthetic', reservedUsd: 0.4, now: 1000 });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    sqlite.exec('DROP TABLE lct_shared_budget_ledger');
    await expect(settleSharedBudget(env, { id: 'm1', actualUsd: 0.05, now: 1500 })).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logged.mock.calls[0])).not.toMatch(/m1|0\.05/);
  });
});

describe('shared budget status', () => {
  // The status routes and the reservation must never disagree, or a page invites a call that is refused.
  it('says usable exactly when a reservation of that size would be admitted', async () => {
    for (const spent of [0, 0.5, 0.9, 0.95, 0.99, 0.995, 0.9999, 1]) {
      for (const size of [0.001, 0.005, 0.01, 0.05, 0.0512, 0.1]) {
        sqlite.exec('DELETE FROM lct_shared_budget_ledger');
        const env = settings('1');
        if (spent) expect(await reserve(env, spent)).toMatchObject({ admitted: true });
        if (spent) await settleSharedBudget(env, { id: `synthetic-${next}`, actualUsd: spent, now: 1500 }); // really spent, not held
        const status = await sharedBudgetStatus(env, size, 2000);
        const admitted = (await reserve(env, size, 2000)).admitted;
        expect({ spent, size, usable: status.usable }).toEqual({ spent, size, usable: admitted });
        expect(status.state).toBe(admitted ? 'ok' : 'reached');
      }
    }
  });

  it('says busy, with the same test as the reservation, while map calls in progress hold the difference', async () => {
    const env = settings('1');
    await reserveSharedBudget(env, { id: 'running', kind: 'map', provider: 'synthetic', reservedUsd: 0.9, now: 1000 });
    expect(await sharedBudgetStatus(env, 0.2, 2000)).toMatchObject({ usable: false, state: 'busy' });
    expect(await sharedBudgetStatus(env, 0.05, 2000)).toMatchObject({ usable: true, state: 'ok' });
    expect(await sharedBudgetStatus(env, 0.2, 1000 + 300_001)).toMatchObject({ usable: false, state: 'reached' });
  });

  it('names why shared calls cannot pass: no budget, not valid, or storage missing', async () => {
    expect(await sharedBudgetStatus({ DB }, 0.01)).toMatchObject({ usable: true, state: 'off', budget: null });
    expect(await sharedBudgetStatus(settings('$10'), 0.01)).toMatchObject({ usable: false, state: 'invalid', budget: null });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sqlite.exec('DROP TABLE lct_shared_budget_ledger');
    const missing = await sharedBudgetStatus(settings('10'), 0.01);
    expect(missing).toMatchObject({ usable: false, state: 'unavailable', budget: null });
    expect(missing.message).toMatch(/storage/);
  });
});

describe('shared budget reserves', () => {
  it('never reserves less for a live session than its full length costs at $0.12 an hour', () => {
    expect(estimateSttReserveUsd(300)).toBe(0.01);
    expect(estimateSttReserveUsd(900)).toBe(0.03);
    expect(estimateSttReserveUsd(3600)).toBe(0.12);
    const short = [];
    for (let seconds = 15; seconds <= 1260; seconds += 1) {
      if (estimateSttReserveUsd(seconds) < seconds * 0.12 / 3600 - 1e-12) short.push(seconds);
    }
    expect(short).toEqual([]);
  });

  it('reserves a map call from its input size and output cap, never less than a cent', () => {
    expect(estimateMapReserveUsd(0, 2048)).toBe(0.0512); // 2,048 output tokens at $25 per million
    expect(estimateMapReserveUsd(20_000, 4096)).toBe(0.1274); // plus 5,000 input tokens at $5 per million
    expect(estimateMapReserveUsd(0, 0)).toBeGreaterThanOrEqual(0.01);
  });
});

describe('the refusal a visitor reads', () => {
  it('points to a personal key only where this Site allows them', () => {
    expect(budgetLimitMessage(10, true)).toMatch(/\$10\.00/);
    expect(budgetLimitMessage(10, true)).toMatch(/personal API key/);
    expect(budgetLimitMessage(10, false)).toMatch(/\$10\.00/);
    expect(budgetLimitMessage(10, false)).not.toMatch(/personal/i);
    expect(budgetRefusal({ admitted: false, limitUsd: 10 }, { personalKeys: false }).message).not.toMatch(/personal/i);
  });
});
