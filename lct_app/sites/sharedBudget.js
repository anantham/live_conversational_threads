// Test intent:
// - Enforces an optional shared USD spending cap (LCT_SHARED_BUDGET_USD, e.g. "10") across
//   server-key STT (Soniox) and LLM (OpenRouter/Gemini/Anthropic) calls via an atomic D1
//   reserve-then-reconcile ledger.
// - When LCT_SHARED_BUDGET_USD is unset, stays inactive so existing session/attempt caps work unchanged.
// - A budget that is set but cannot be applied (an amount or window that does not parse, or a missing
//   ledger table) refuses shared calls and reports them unavailable. It never switches the cap off.
// - A request is reserved before its attempt or session is admitted, and a request refused before any
//   provider call gives its reservation back.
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
  // No amount means no budget was asked for, whatever the window says: that is "off", not "invalid".
  if (limitUsd == null) {
    return { enabled: false, valid: true, limitUsd: null, windowHours: null, windowMs: null };
  }
  const hours = windowHours(env?.LCT_SHARED_BUDGET_WINDOW_HOURS);
  if (limitUsd === false || hours === false) {
    return { enabled: false, valid: false, limitUsd: null, windowHours: null, windowMs: null };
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

const missingLedger = error => /no such table/i.test(String(error?.message));

export async function reserveSharedBudget(env, { id, kind, provider, reservedUsd, now = Date.now() }) {
  const policy = sharedBudgetPolicy(env);
  // A setting that does not parse is not "no budget": the owner asked for a cap, so nothing is admitted.
  if (!policy.valid) return { admitted: false, invalid: true };
  if (!policy.enabled) return { admitted: true, skipped: true };
  const since = policy.windowMs ? now - policy.windowMs : 0;
  const reserve = Math.max(0, round4(Number(reservedUsd) || 0));
  let row;
  try {
    row = await env.DB.prepare(
      `INSERT INTO lct_shared_budget_ledger (id, kind, provider, created_at, reserved_usd)
       SELECT ?, ?, ?, ?, ?
       WHERE (SELECT COALESCE(SUM(COALESCE(actual_usd, reserved_usd)), 0)
              FROM lct_shared_budget_ledger WHERE created_at > ?) + ? <= ?
       RETURNING id`,
    ).bind(id, kind, String(provider || 'unknown').slice(0, 64), now, reserve, since, reserve, policy.limitUsd).first();
  } catch (error) {
    if (missingLedger(error)) return { admitted: false, unavailable: true };
    throw error;
  }
  return { admitted: Boolean(row), limitUsd: policy.limitUsd, reservedUsd: reserve };
}

/** Why a reservation was not admitted, as an HTTP status, code and message; null when it was admitted. */
export function budgetRefusal(check) {
  if (check.admitted) return null;
  if (check.invalid) {
    return { status: 503, code: 'budget_invalid', message: 'The shared budget setting is not valid (LCT_SHARED_BUDGET_USD, LCT_SHARED_BUDGET_WINDOW_HOURS), so shared calls are refused until it is corrected. No provider request was made.' };
  }
  if (check.unavailable) {
    return { status: 503, code: 'budget_unavailable', message: 'The shared budget is switched on but its storage does not exist yet (apply migration 0021). No provider request was made.' };
  }
  return { status: 429, code: 'budget_limit', message: budgetLimitMessage(check.limitUsd) };
}

/**
 * For the status routes: whether a shared call could pass the budget now, the figures to show, and a
 * sentence saying why not. `usable` is false exactly when a reservation would be refused whatever its size.
 */
export async function sharedBudgetStatus(env, now = Date.now()) {
  const policy = sharedBudgetPolicy(env);
  if (!policy.valid) return { usable: false, budget: null, message: 'Shared calls are paused: the shared budget setting is not valid.' };
  if (!policy.enabled) return { usable: true, budget: null, message: '' };
  try {
    const budget = await readSharedBudget(env, now);
    return budget.remaining_usd > 0 ? { usable: true, budget, message: '' }
      : { usable: false, budget, message: budgetLimitMessage(budget.limit_usd) };
  } catch {
    return { usable: false, budget: null, message: 'Shared calls are paused: the shared budget is switched on but its storage does not exist yet.' };
  }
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

/**
 * Removes the reservation of a request that was refused before any provider call, so it no longer counts
 * toward the cap. If the removal fails the reservation stays (the cap errs toward spending less) and the
 * failure is logged; it never changes the refusal the caller is about to return.
 */
export async function releaseSharedBudget(env, { id }) {
  if (!sharedBudgetPolicy(env).enabled) return;
  try {
    await env.DB.prepare('DELETE FROM lct_shared_budget_ledger WHERE id = ? AND actual_usd IS NULL').bind(id).run();
  } catch (error) {
    try { console.error('[shared-budget] a refused request kept its reservation', { name: error?.name }); } catch { /* Logging never changes the result. */ }
  }
}

export function budgetLimitMessage(limitUsd) {
  const formatted = Number.isFinite(limitUsd) ? `$${limitUsd.toFixed(2)}` : 'the configured USD cap';
  return `The shared budget (${formatted}) has been reached. Add a personal API key in Settings to continue.`;
}
