import { describe, expect, it } from 'vitest';
import {
  budgetLimitMessage,
  estimateMapReserveUsd,
  estimateSttReserveUsd,
  readSharedBudget,
  reserveSharedBudget,
  settleSharedBudget,
  sharedBudgetPolicy,
} from '../../../sites/sharedBudget.js';

function createMemoryBudgetDb() {
  const rows = [];
  return {
    rows,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('SELECT COALESCE(SUM')) {
                if (sql.startsWith('INSERT INTO lct_shared_budget_ledger')) {
                  const [id, kind, provider, created_at, reserved_usd, since, reserve, limit] = args;
                  const spent = rows
                    .filter(r => r.created_at > since)
                    .reduce((sum, r) => sum + (r.actual_usd ?? r.reserved_usd), 0);
                  if (spent + reserve <= limit + 1e-9) {
                    rows.push({ id, kind, provider, created_at, reserved_usd, actual_usd: null, settled_at: null });
                    return { id };
                  }
                  return null;
                }
                const [since] = args;
                const spent = rows
                  .filter(r => r.created_at > since)
                  .reduce((sum, r) => sum + (r.actual_usd ?? r.reserved_usd), 0);
                return { spent };
              }
              return null;
            },
            async run() {
              if (sql.startsWith('UPDATE lct_shared_budget_ledger')) {
                const [actual_usd, settled_at, id] = args;
                const row = rows.find(r => r.id === id);
                if (row) { row.actual_usd = actual_usd; row.settled_at = settled_at; }
              }
              return { success: true };
            },
          };
        },
      };
    },
  };
}

describe('sharedBudget', () => {
  it('stays inactive when LCT_SHARED_BUDGET_USD is unset and validates numeric bounds', () => {
    expect(sharedBudgetPolicy({})).toMatchObject({ enabled: false, valid: true, limitUsd: null });
    expect(sharedBudgetPolicy({ LCT_SHARED_BUDGET_USD: 'abc' })).toMatchObject({ enabled: false, valid: false });
    const db = createMemoryBudgetDb();
    expect(sharedBudgetPolicy({ LCT_SHARED_BUDGET_USD: '10', LCT_SHARED_BUDGET_WINDOW_HOURS: '720', DB: db }))
      .toMatchObject({ enabled: true, valid: true, limitUsd: 10, windowHours: 720 });
  });

  it('reserves atomically up to $10, reconciles actual spend downward, and blocks when exhausted', async () => {
    const db = createMemoryBudgetDb();
    const env = { LCT_SHARED_BUDGET_USD: '10', DB: db };

    // Reserve $6.00 for a large map, then reconcile actual cost to $0.25
    const r1 = await reserveSharedBudget(env, { id: 'm1', kind: 'map', provider: 'openrouter', reservedUsd: 6, now: 1000 });
    expect(r1.admitted).toBe(true);
    await settleSharedBudget(env, { id: 'm1', actualUsd: 0.25, now: 2000 });

    // Remaining should now be $9.75
    const mid = await readSharedBudget(env, 2500);
    expect(mid).toEqual({ limit_usd: 10, spent_usd: 0.25, remaining_usd: 9.75, window_hours: null });

    // Reserve $9.70 for Soniox -> fits ($9.95 <= $10)
    const r2 = await reserveSharedBudget(env, { id: 's1', kind: 'stt', provider: 'soniox', reservedUsd: 9.7, now: 3000 });
    expect(r2.admitted).toBe(true);

    // Reserve $0.10 -> exceeds $10.00 -> denied
    const r3 = await reserveSharedBudget(env, { id: 's2', kind: 'stt', provider: 'soniox', reservedUsd: 0.1, now: 4000 });
    expect(r3.admitted).toBe(false);
    expect(budgetLimitMessage(10)).toContain('$10.00');
  });

  it('estimates conservative reserves for Soniox ($0.12/hr) and map calls', () => {
    expect(estimateSttReserveUsd(300)).toBe(0.01);
    expect(estimateSttReserveUsd(3600)).toBe(0.12);
    expect(estimateMapReserveUsd(20_000, 4096)).toBeGreaterThan(0.1);
  });
});
