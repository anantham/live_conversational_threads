// Test intent:
// - Enforces an optional shared USD spending cap (LCT_SHARED_BUDGET_USD, e.g. "10") across
//   server-key STT (Soniox) and LLM (OpenRouter/Gemini/Anthropic) calls via an atomic D1
//   reserve-then-reconcile ledger.
// - When LCT_SHARED_BUDGET_USD is unset, stays inactive so existing session/attempt caps work unchanged.
// - Personal user keys never consume the shared USD budget.

const SONIOX_USD_PER_HOUR = 0.12;
const round4 = value => Math.round(value * 10_000) / 10_000;

function positiveUsd(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  const trimmed = String(value).trim();
  if (!/^\d{1,5}(?:\.\d{1,4})?$/.test(trimmed)) return false;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0.01 && n <= 10_000 ? round4(n) : false;
}

function windowHours(value) {
  if (value === undefined || value === null || value === '') return null;
  const trimmed = String(value).trim();
  if (!/^\d{1,4}$/.test(trimmed)) return false;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 1 && n <= 8760 ? n : false;
}

export function sharedBudgetPolicy(env) {
  const limitUsd = positiveUsd(env?.LCT_SHARED_BUDGET_USD);
  const hours = windowHours(env?.LCT_SHARED_BUDGET_WINDOW_HOURS);
  if (limitUsd === false || hours === false) {
    return { enabled: false, valid: false, limitUsd: null, windowHours: null, windowMs: null };
  }
  if (limitUsd == null) {
    return { enabled: false, valid: true, limitUsd: null, windowHours: null, windowMs: null };
  }
  return {
    enabled: Boolean(env?.DB?.prepare),
    valid: true,
    limitUsd,
    windowHours: hours,
    windowMs: hours ? hours * 3_600_000 : null,
  };
}

export function estimateSttReserveUsd(maxSessionSeconds) {
  const secs = Number.isFinite(Number(maxSessionSeconds)) && Number(maxSessionSeconds) > 0
    ? Number(maxSessionSeconds)
    : 300;
  return Math.max(0.001, round4((secs / 3600) * SONIOX_USD_PER_HOUR));
}

export function estimateMapReserveUsd(inputChars = 0, maxOutputTokens = 4096) {
  const inTokens = Math.max(0, Number(inputChars) || 0) / 4;
  const outTokens = Math.max(256, Number(maxOutputTokens) || 4096);
  // Conservative reserve envelope ($5/1M input, $25/1M output); reconciled down to actual_usd on completion.
  return Math.max(0.01, round4((inTokens * 5 + outTokens * 25) / 1_000_000));
}

export async function readSharedBudget(env, now = Date.now()) {
  const policy = sharedBudgetPolicy(env);
  if (!policy.enabled) return null;
  const since = policy.windowMs ? now - policy.windowMs : 0;
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(COALESCE(actual_usd, reserved_usd)), 0) AS spent
     FROM lct_shared_budget_ledger WHERE created_at > ?`,
  ).bind(since).first();
  const spentUsd = round4(Math.max(0, Number(row?.spent) || 0));
  const remainingUsd = round4(Math.max(0, policy.limitUsd - spentUsd));
  return {
    limit_usd: policy.limitUsd,
    spent_usd: spentUsd,
    remaining_usd: remainingUsd,
    window_hours: policy.windowHours,
  };
}

export async function reserveSharedBudget(env, { id, kind, provider, reservedUsd, now = Date.now() }) {
  const policy = sharedBudgetPolicy(env);
  if (!policy.enabled) return { admitted: true, skipped: true };
  const since = policy.windowMs ? now - policy.windowMs : 0;
  const reserve = Math.max(0, round4(Number(reservedUsd) || 0));
  const row = await env.DB.prepare(
    `INSERT INTO lct_shared_budget_ledger (id, kind, provider, created_at, reserved_usd)
     SELECT ?, ?, ?, ?, ?
     WHERE (SELECT COALESCE(SUM(COALESCE(actual_usd, reserved_usd)), 0)
            FROM lct_shared_budget_ledger WHERE created_at > ?) + ? <= ?
     RETURNING id`,
  ).bind(id, kind, String(provider || 'unknown').slice(0, 64), now, reserve, since, reserve, policy.limitUsd).first();
  return { admitted: Boolean(row), limitUsd: policy.limitUsd, reservedUsd: reserve };
}

export async function settleSharedBudget(env, { id, actualUsd, now = Date.now() }) {
  const policy = sharedBudgetPolicy(env);
  if (!policy.enabled) return;
  const clean = Number(actualUsd);
  if (!Number.isFinite(clean) || clean < 0) return;
  try {
    await env.DB.prepare(
      'UPDATE lct_shared_budget_ledger SET actual_usd = ?, settled_at = ? WHERE id = ?',
    ).bind(round4(clean), now, id).run();
  } catch { /* Never break a completed response if budget reconciliation fails. */ }
}

export function budgetLimitMessage(limitUsd) {
  const formatted = Number.isFinite(limitUsd) ? `$${limitUsd.toFixed(2)}` : 'the configured USD cap';
  return `The shared budget (${formatted}) has been reached. Add a personal API key in Settings to continue.`;
}
