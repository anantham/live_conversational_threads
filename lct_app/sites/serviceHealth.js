import { sonioxPolicy } from './sonioxPolicy.js';
import { openRouterPolicy, geminiPolicy, anthropicPolicy, readOpenRouterAdmission, attemptLimitReached, openRouterJSON } from './openRouterPolicy.js';
import { openRouterWait, readOpenRouterJSON } from './openRouterIO.js';
import { anthropicHeaders } from './anthropic.js';
import { meetingConfig } from './meetingPolicy.js';
import { estimateSttReserveUsd, sharedBudgetStatus } from './sharedBudget.js';
import { smallestMapReserveUsd } from './openRouter.js';

// Fixed slots per Worker, no visitor-controlled cache keys. Never cache identities.
const checks = new Map();
const TTL = 60_000;
const policies = { soniox: sonioxPolicy, openrouter: openRouterPolicy, gemini: geminiPolicy, anthropic: anthropicPolicy };
const finite = value => typeof value === 'number' && Number.isFinite(value);

// Model listing has separate permissions from STT. Never forward provider error text.
async function sonioxModelRefusal(response, signal) {
  let access = 'unknown';
  let detail = response.status === 401 || response.status === 403
    ? 'The model-listing check was refused. Transcription has not been tested.'
    : 'The model-listing check could not finish. Transcription has not been tested.';
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  try {
    if ((response.status === 401 || response.status === 403) && type === 'application/json') {
      const body = await readOpenRouterJSON(response, signal, 8192, true);
      if (body?.status_code === response.status) {
        if (response.status === 401 && body.error_type === 'unauthenticated') {
          access = 'unauthenticated';
          detail = 'The model-listing check could not authenticate this key. Transcription has not been tested.';
        } else if (response.status === 403 && body.error_type === 'permission_denied') {
          access = 'permission_denied';
          detail = 'This key cannot list Soniox models. Transcription permissions have not been checked.';
        }
      }
    }
  } catch { /* An unreadable refusal cannot establish its cause. */ }
  finally { void response.body?.cancel().catch(() => {}); }
  return { probe: 'model_listing', access, detail };
}

// Account totals stay server-side; this public endpoint exposes only coarse state.
async function accountBalance(key, parentSignal) {
  try {
    return await openRouterWait(parentSignal, 2500, async signal => {
      const response = await fetch('https://openrouter.ai/api/v1/credits', {
        method: 'GET', redirect: 'manual', signal, headers: { Authorization: `Bearer ${key}` },
      });
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});
        return response.status === 401 || response.status === 403 ? 'permission_required' : 'unavailable';
      }
      const { data } = await readOpenRouterJSON(response, signal, 8192, true);
      if (!finite(data?.total_credits) || data.total_credits < 0 || !finite(data.total_usage) || data.total_usage < 0) return 'unavailable';
      return data.total_credits > data.total_usage ? 'available' : 'exhausted';
    });
  } catch { return 'unavailable'; }
}

// Counts approved models that still list at least one endpoint on the pinned provider, so a
// retired route shows before transcription spends anything. Tags are `provider` or
// `provider/region`. A delisted model (404) is missing; any other unreadable answer is unknown.
async function modelRoutes(policy, parentSignal) {
  const routed = tag => typeof tag === 'string' && (tag === policy.provider || tag.startsWith(policy.provider + '/'));
  const states = await Promise.all(policy.models.map(async model => {
    try {
      return await openRouterWait(parentSignal, 3000, async signal => {
        const response = await fetch(`https://openrouter.ai/api/v1/models/${model}/endpoints`, {
          method: 'GET', redirect: 'manual', signal, headers: { Authorization: `Bearer ${policy.key}` } });
        if (response.status !== 200) {
          void response.body?.cancel().catch(() => {});
          return response.status === 404 ? 'missing' : 'unknown';
        }
        const { data } = await readOpenRouterJSON(response, signal, 256 * 1024, true);
        if (!Array.isArray(data?.endpoints)) return 'unknown';
        return data.endpoints.some(endpoint => routed(endpoint?.tag)) ? 'available' : 'missing';
      });
    } catch { return 'unknown'; }
  }));
  const count = state => states.filter(value => value === state).length;
  return { approved: states.length, available: count('available'), unknown: count('unknown') };
}

function routeDetail(routes, provider) {
  if (!routes.available && !routes.unknown) return `No approved model currently has a route on ${provider}. Map generation would fail; transcription is unaffected.`;
  if (routes.available === routes.approved) return routes.approved === 1
    ? 'API key accepted. The approved model has a route. This check does not run model generation.'
    : `API key accepted. All ${routes.approved} approved models have a route. This check does not run model generation.`;
  return `API key accepted. ${routes.available} of ${routes.approved} approved models currently have a route${routes.unknown ? ` (${routes.unknown} could not be checked)` : ''}. This check does not run model generation.`;
}

async function providerCheck(service, policy, env) {
  const key = service === 'soniox' ? env.SONIOX_API_KEY.trim() : policy.key;
  // Route counts depend on the provider as well as the model list.
  const models = `${policy.provider ?? ''}|${policy.models?.join(',') ?? policy.model}${service === 'anthropic' ? '|' + policy.longMaxTokens : ''}`;
  const previous = checks.get(service);
  if (previous?.key === key && previous.models === models && Date.now() - previous.at < TTL) return previous.promise;
  const entry = { key, models, at: Date.now() };
  entry.promise = (async () => {
    const start = Date.now();
    try {
      return await openRouterWait(new AbortController().signal, 6000, async signal => {
        const balance = service === 'openrouter' ? accountBalance(key, signal) : null;
        const routing = service === 'openrouter' ? modelRoutes(policy, signal) : null;
        const url = service === 'soniox' ? 'https://api.soniox.com/v1/models'
          : service === 'openrouter' ? 'https://openrouter.ai/api/v1/key'
            : service === 'anthropic' ? `https://api.anthropic.com/v1/models/${encodeURIComponent(policy.model)}`
              : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(policy.model)}`;
        const headers = service === 'anthropic' ? anthropicHeaders(key)
          : service === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` };
        const response = await fetch(url, { method: 'GET', redirect: 'manual', signal, headers });
        if (response.status !== 200) {
          const refusal = service === 'soniox' ? await sonioxModelRefusal(response, signal)
            : { detail: response.status === 401 || response.status === 403 ? 'Provider access was refused.' : 'Provider check could not finish.' };
          if (service !== 'soniox') void response.body?.cancel().catch(() => {});
          return { reachable: false, allowance: response.status === 402 ? 'exhausted' : 'unknown',
            ...refusal, latency_ms: Date.now() - start };
        }
        const body = await readOpenRouterJSON(response, signal, 256 * 1024, true);
        if (service === 'soniox' && (!Array.isArray(body.models) || !body.models.length)) throw new Error('Unusable models');
        if (service === 'gemini' && body.name !== `models/${policy.model}`) throw new Error('Unusable model');
        if (service === 'anthropic') {
          if (body?.type !== 'model' || typeof body.id !== 'string' || !body.id.startsWith('claude-')) throw new Error('Unusable model');
          if (body.capabilities?.structured_outputs?.supported !== true || !finite(body.max_tokens) || body.max_tokens < policy.longMaxTokens) {
            return { reachable: false, allowance: 'unknown', latency_ms: Date.now() - start,
              detail: 'The configured Claude model must support structured outputs and the shared output token cap.' };
          }
        }
        if (service === 'openrouter' && (!body.data || !('limit_remaining' in body.data))) throw new Error('Unusable key status');
        const data = body.data;
        const limits = service === 'openrouter' ? [data.limit_remaining, data.effective_budget?.remaining_usd,
          ...(Array.isArray(data.budgets) ? data.budgets.map(b => b.remaining_usd) : [])].filter(finite) : [];
        const account = balance ? await balance : null;
        const routes = routing ? await routing : null;
        const allowance = account === 'exhausted' || limits.some(n => n <= 0) ? 'exhausted' : limits.length ? 'key_available' : 'unknown';
        const unrouted = routes && !routes.available && !routes.unknown;
        return { reachable: !unrouted, allowance, ...(account ? { account_balance: account } : {}), latency_ms: Date.now() - start,
          ...(routes ? { model_routes: routes } : {}),
          ...(service === 'soniox' ? { probe: 'model_listing', access: 'accepted' } : {}),
          detail: allowance === 'exhausted' ? 'The provider reports an exhausted allowance.'
            : service === 'openrouter' ? routeDetail(routes, policy.provider)
              : service === 'soniox' ? 'Model listing responded. Transcription and credit balance have not been tested.'
              : 'Provider API responded. Billing balance and live processing are not tested by this check.' };
      });
    } catch { return { reachable: false, allowance: 'unknown',
      ...(service === 'soniox' ? { probe: 'model_listing', access: 'unknown' } : {}),
      detail: service === 'soniox' ? 'The model-listing check timed out or returned an unreadable response. Transcription has not been tested.'
        : 'Provider check timed out or returned an unreadable response.', latency_ms: Date.now() - start }; }
  })().then(result => ({ ...result, checked_at: Date.now() }));
  checks.set(service, entry);
  return entry.promise;
}

// Whether Meet is open to join, for the Home page. It reads configuration only: no session,
// no provider call, no database write, and never the window's end time or owner.
function meetingsHealth(env) {
  const config = meetingConfig(env);
  return openRouterJSON(200, { service: 'meetings', enabled: config.enabled, available: config.canJoin, checked_at: Date.now() });
}

export async function handleServiceHealth(request, env) {
  const path = new URL(request.url).pathname;
  if (path === '/api/cloud/health/meetings') {
    return request.method === 'GET' ? meetingsHealth(env) : openRouterJSON(405, { error: 'Use GET to check service availability.' });
  }
  const match = /^\/api\/cloud\/health\/(soniox|openrouter|gemini|anthropic)$/.exec(path);
  if (!match) return null;
  if (request.method !== 'GET') return openRouterJSON(405, { error: 'Use GET to check service availability.' });
  const service = match[1], policy = policies[service](env);
  const base = { service, enabled: policy.enabled, available: false, reachable: false, allowance: 'unknown', checked_at: Date.now() };
  if (!policy.enabled) return openRouterJSON(200, { ...base, detail: 'This service is switched off or not configured.' });
  try {
    let available, exhausted;
    if (service === 'soniox') {
      const row = await env.DB.prepare(`SELECT COUNT(*) AS attempts, MAX(created_at) AS latest,
        COALESCE(SUM(CASE WHEN lease_until IS NULL OR lease_until > ? THEN 1 ELSE 0 END), 0) AS active FROM lct_soniox_sessions`).bind(Date.now()).first();
      if (!row || !Number.isSafeInteger(row.attempts) || !Number.isSafeInteger(row.active)) throw new Error('Unavailable ledger');
      exhausted = row.attempts >= policy.maxSessions;
      available = row.attempts < policy.maxSessions && row.active < policy.maxConcurrent && (row.latest == null || row.latest <= Date.now() - policy.mintIntervalMs);
    } else {
      const row = await readOpenRouterAdmission(env, policy);
      exhausted = attemptLimitReached(policy, row.attempts);
      available = !exhausted && row.unresolved < policy.maxConcurrent && (row.latest == null || row.latest <= Date.now() - policy.admissionIntervalMs);
    }
    if (exhausted) return openRouterJSON(200, { ...base, capacity: 'exhausted', detail: service !== 'soniox' && policy.windowMs ? `The shared attempt limit for the last ${policy.windowMs / 3_600_000} hours has been reached.` : 'The shared attempt limit has been reached.' });
    // The same test the status routes and the reservation apply, before any provider is asked: a budget that
    // cannot cover one call is a limit reached, one held by calls in progress is busy, and one that cannot be
    // read pauses shared calls ("paused" is not "unreachable": the check itself worked).
    const budget = await sharedBudgetStatus(env, service === 'soniox' ? estimateSttReserveUsd(policy.maxSessionSeconds) : smallestMapReserveUsd(policy));
    if (budget.state === 'reached') return openRouterJSON(200, { ...base, capacity: 'exhausted', detail: budget.message });
    if (budget.state === 'busy') return openRouterJSON(200, { ...base, capacity: 'busy', detail: budget.message });
    if (!budget.usable) return openRouterJSON(200, { ...base, capacity: 'paused', detail: budget.message });
    if (!available) return openRouterJSON(200, { ...base, capacity: 'busy', detail: 'A request is active or the short admission interval has not elapsed.' });
    // Each request owns a deadline even when an originating request disappears.
    const check = await openRouterWait(new AbortController().signal, 6500, () => providerCheck(service, policy, env));
    return openRouterJSON(200, { ...base, ...check, available });
  } catch { return openRouterJSON(200, { ...base, detail: 'Service capacity could not be checked.' }); }
}
