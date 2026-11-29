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
// - Amounts are dollars to four decimals. The reservation and the status routes apply one test, rounded to
//   that grid, so a reservation that fills the cap exactly is admitted and the two never disagree.
// - A map reservation is usually many times the real cost and is replaced when the call settles. A request
//   refused only because of reservations of map calls that may still be running is "busy" (try again), not
//   "reached". A reservation older than a Worker can run (STALE_ATTEMPT_MS) counts as spent.
// - A settled cost is never recorded below what the provider reported.

import { STALE_ATTEMPT_MS } from '../src/services/cloud/generationDeadlines.js';

const SONIOX_USD_PER_HOUR = 0.12;
const round4 = value => Math.round(value * 10_000) / 10_000;
// Up to the next ten-thousandth of a dollar; the small term keeps binary noise from adding a step to exact values.
const ceil4 = value => Math.ceil(value * 10_000 - 1e-6) / 10_000;
const logBudget = (event, error) => {
  try { console.error('[shared-budget] ' + event, { name: error?.name }); } catch { /* Logging never changes the result. */ }
};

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
  // Rounded up: the reserve is never below what the full session costs.
  return Math.max(0.001, ceil4((secs / 3600) * SONIOX_USD_PER_HOUR));
}

export function estimateMapReserveUsd(inputChars = 0, maxOutputTokens = 4096) {
  const inTokens = Math.max(0, Number(inputChars) || 0) / 4;
  const outTokens = Math.max(256, Number(maxOutputTokens) || 4096);
  // A fixed estimate ($5 per 1M input tokens, $25 per 1M output), replaced by the reported cost when a provider
  // reports one. It is not a worst case: a site model priced above it can cost more than is reserved.
  return Math.max(0.01, round4((inTokens * 5 + outTokens * 25) / 1_000_000));
}

/**
 * What counts toward the cap in the window, and how much of it is held by map calls that may still be running:
 * reserved, not settled, and younger than a Worker can run. A transcription session is never settled, so its
 * reserve is its cost and is never a hold.
 */
async function readLedger(env, policy, now) {
  const since = policy.windowMs ? now - policy.windowMs : 0;
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(COALESCE(actual_usd, reserved_usd)), 0) AS spent,
            COALESCE(SUM(CASE WHEN kind = 'map' AND actual_usd IS NULL AND created_at > ? THEN reserved_usd ELSE 0 END), 0) AS held
     FROM lct_shared_budget_ledger WHERE created_at > ?`,
  ).bind(now - STALE_ATTEMPT_MS, since).first();
  const spentUsd = round4(Math.max(0, Number(row?.spent) || 0));
  return { spentUsd, heldUsd: Math.min(spentUsd, round4(Math.max(0, Number(row?.held) || 0))) };
}

// Refused now, but it would fit without the map calls still in progress: the budget is held, not used up.
const heldOnly = (ledger, reserve, limitUsd) => ledger.heldUsd > 0 && round4(ledger.spentUsd - ledger.heldUsd + reserve) <= limitUsd;

export async function readSharedBudget(env, now = Date.now()) {
  const policy = sharedBudgetPolicy(env);
  if (!policy.enabled) return null;
  const { spentUsd } = await readLedger(env, policy, now);
  return {
    limit_usd: policy.limitUsd,
    spent_usd: spentUsd,
    remaining_usd: round4(Math.max(0, policy.limitUsd - spentUsd)),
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
       WHERE ROUND((SELECT COALESCE(SUM(COALESCE(actual_usd, reserved_usd)), 0)
              FROM lct_shared_budget_ledger WHERE created_at > ?) + ?, 4) <= ?
       RETURNING id`,
    ).bind(id, kind, String(provider || 'unknown').slice(0, 64), now, reserve, since, reserve, policy.limitUsd).first();
  } catch (error) {
    // Any storage fault refuses the call: an error never switches the cap off, and never reaches the caller as
    // an unexplained failure. A missing table is the expected one (migration 0021 not applied yet).
    if (!missingLedger(error)) logBudget('a reservation could not be written, so the shared call is refused', error);
    return { admitted: false, unavailable: true };
  }
  if (row) return { admitted: true, limitUsd: policy.limitUsd, reservedUsd: reserve };
  // Only the wording and the caller's retry depend on this second read; the refusal above already stands,
  // also when the read fails.
  let busy = false;
  try { busy = heldOnly(await readLedger(env, policy, now), reserve, policy.limitUsd); } catch (error) {
    logBudget('a refusal could not be told apart as busy or reached, and is reported as reached', error);
  }
  return { admitted: false, limitUsd: policy.limitUsd, reservedUsd: reserve, ...(busy ? { busy: true } : {}) };
}

/**
 * Why a reservation was not admitted, as an HTTP status, code and message; null when it was admitted.
 * `personalKeys` says whether this Site accepts a visitor's own provider key, which the message may point to.
 */
export function budgetRefusal(check, { personalKeys = false } = {}) {
  if (check.admitted) return null;
  if (check.invalid) {
    return { status: 503, code: 'budget_invalid', message: 'The shared budget setting is not valid (LCT_SHARED_BUDGET_USD, LCT_SHARED_BUDGET_WINDOW_HOURS), so shared calls are refused until it is corrected. No provider request was made.' };
  }
  if (check.unavailable) {
    return { status: 503, code: 'budget_unavailable', message: 'The shared budget is switched on but its storage could not be used (if migration 0021 has not been applied, apply it). No provider request was made.' };
  }
  if (check.busy) return { status: 429, code: 'budget_busy', message: BUDGET_BUSY_MESSAGE + ' No provider request was made. Try again in a minute or two.' };
  return { status: 429, code: 'budget_limit', message: budgetLimitMessage(check.limitUsd, personalKeys) };
}

const BUDGET_BUSY_MESSAGE = 'Other shared requests in progress are holding part of the shared budget.';

/**
 * For the status and health routes: whether a shared call that reserves `reserveUsd` would pass the budget
 * now. It applies the reservation's own test, so a route never reports "available" for a call it would refuse.
 * `state` is 'off' (no budget), 'ok', 'busy' (it would fit but for map calls still in progress), 'reached',
 * 'invalid' (the setting cannot be read) or 'unavailable' (the ledger cannot be read).
 * `usable`: such a call would be admitted now. `open`: it would be, now or once the calls in progress settle;
 * false only for a budget that is used up or paused. `budget` holds the figures to show; `message` says why not.
 */
export async function sharedBudgetStatus(env, reserveUsd, now = Date.now()) {
  const policy = sharedBudgetPolicy(env);
  if (!policy.valid) return { usable: false, open: false, state: 'invalid', budget: null, message: 'Shared calls are paused: the shared budget setting is not valid.' };
  if (!policy.enabled) return { usable: true, open: true, state: 'off', budget: null, message: '' };
  let ledger;
  try { ledger = await readLedger(env, policy, now); } catch (error) {
    logBudget('the ledger could not be read for a status check', error);
    return { usable: false, open: false, state: 'unavailable', budget: null, message: 'Shared calls are paused: the shared budget is switched on but its storage could not be read (apply migration 0021).' };
  }
  const budget = { limit_usd: policy.limitUsd, spent_usd: ledger.spentUsd,
    remaining_usd: round4(Math.max(0, policy.limitUsd - ledger.spentUsd)), window_hours: policy.windowHours };
  const reserve = Math.max(0, round4(Number(reserveUsd) || 0));
  if (round4(ledger.spentUsd + reserve) <= policy.limitUsd) return { usable: true, open: true, state: 'ok', budget, message: '' };
  if (heldOnly(ledger, reserve, policy.limitUsd)) return { usable: false, open: true, state: 'busy', budget, message: BUDGET_BUSY_MESSAGE };
  return { usable: false, open: false, state: 'reached', budget, message: `The shared budget (${formatLimit(policy.limitUsd)}) has been reached.` };
}

export async function settleSharedBudget(env, { id, actualUsd, now = Date.now() }) {
  const policy = sharedBudgetPolicy(env);
  if (!policy.enabled) return;
  const clean = Number(actualUsd);
  if (!Number.isFinite(clean) || clean < 0) return;
  try {
    // Rounded up to the grid: the ledger never records less than the provider reported.
    await env.DB.prepare(
      'UPDATE lct_shared_budget_ledger SET actual_usd = ?, settled_at = ? WHERE id = ?',
    ).bind(ceil4(clean), now, id).run();
  } catch (error) {
    // The reservation then stays at its full amount. That is usually more than the cost, but a reported cost
    // above the estimate is lost here. A finished response is never broken by this, and the failure is logged.
    logBudget('a call could not be settled and keeps its full reservation', error);
  }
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
  } catch (error) { logBudget('a refused request kept its reservation', error); }
}

const formatLimit = limitUsd => Number.isFinite(limitUsd) ? `$${limitUsd.toFixed(2)}` : 'the configured USD cap';

export function budgetLimitMessage(limitUsd, personalKeys = false) {
  return `The shared budget (${formatLimit(limitUsd)}) has been reached. No provider request was made.`
    + (personalKeys ? ' Add a personal API key in Settings to continue.' : '');
}
