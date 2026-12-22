import { createRecordingTranscript } from './recordingTranscript.js';
import { createRecordingThreads } from './recordingThreads.js';
import { validateThreadsArtifact } from '../threadsArtifact.js';
import { recordSitesCostEntry } from './sitesCostStore.js';
import { DEFAULT_TALKMAP_TAILNET_BRIDGE_URL, normalizeTalkMapBridgeUrl } from '../tailnetEndpoint.js';
import { generateM5OllamaMap, getM5OllamaStatus, runM5OllamaTask } from './m5OllamaClient.js';

export const MAP_PROVIDERS = {
  openrouter: { option: 'OpenRouter', name: 'OpenRouter', recipient: 'OpenRouter and the selected model provider' },
  gemini: { option: 'Gemini · Google AI Studio', name: 'Gemini', recipient: 'Google Gemini through Google AI Studio' },
  anthropic: { option: 'Claude · Anthropic', name: 'Anthropic', recipient: 'Anthropic (Claude)' },
  m5_ollama: { option: 'M5 Local Ollama · Tailscale', name: 'M5 Ollama', recipient: 'your M5 Mac (local Ollama over Tailscale)' },
};
const uncertain = 'No new map is available. The attempt may remain counted; check setup and allowance before retrying.';
const generationFailures = {
  provider_refused: 'The AI provider refused this generation request. Your audio and transcript are preserved; the attempt remains counted.',
  invalid_completion: 'The AI provider returned an incomplete or invalid map. Your audio and transcript are preserved; the attempt remains counted.',
  no_model_route: 'No approved AI model currently has a route through the selected provider. Your audio and transcript are preserved; the attempt remains counted.',
  provider_unreachable: 'The AI provider could not be reached. Your audio and transcript are preserved; the attempt remains counted.',
  provider_stream_interrupted: 'The AI provider stopped sending its reply partway through. Your audio and transcript are preserved; the attempt remains counted.',
};
const messages = {
  401: 'Sign in for the current generation test. Public browsing and local downloads remain available.',
  403: 'Confirm permission to send this transcript to the selected inference provider.',
  408: 'The AI provider did not finish within the time limit, so the request was stopped. The attempt remains counted; check the activity log for how long it ran.',
  429: 'The shared generation limit is reached or another attempt is starting. Nothing was sent to an AI provider. Wait and check setup before retrying; only the Site owner can raise a used-up limit.',
  503: 'Generation is unavailable. Check provider setup and spending limits before retrying.',
};
// The Site's shared USD budget refused the request before any attempt was admitted or any provider was called.
// Waiting does not help, so callers must not treat these like an admission refusal (also a 429).
const budgetRefusals = {
  budget_limit: 'The shared budget for this Site has been reached, so nothing was sent to an AI provider and no attempt was counted. Your audio and transcript are preserved.',
  budget_invalid: 'Shared generation is paused because the shared budget for this Site is not set up correctly. Nothing was sent to an AI provider and no attempt was counted. Your audio and transcript are preserved.',
  budget_unavailable: 'Shared generation is paused because the shared budget for this Site is not set up correctly. Nothing was sent to an AI provider and no attempt was counted. Your audio and transcript are preserved.',
};
// The request would fit the shared budget, but other shared requests still in progress are holding part of
// it. Their holds end within about two minutes, so this one is like an admission refusal: wait and ask again.
// It is never "the budget has been reached", and it is deliberately not one of the final refusals above.
const budgetBusy = 'Other shared requests are in progress and are holding part of the shared budget for this Site. Nothing was sent to an AI provider and no attempt was counted. Try again in a minute or two.';
const siteBusy = 'The Site is busy with other AI calls, or one has just started. Nothing was sent to an AI provider. Wait a moment and try again.';
const BUDGET_STATUS = { budget_limit: 429, budget_invalid: 503, budget_unavailable: 503, budget_busy: 429 };
/** True for an error that says the Site's shared budget refused the request for good (nothing was sent or counted). */
export const isSharedBudgetRefusal = error => Object.hasOwn(budgetRefusals, error?.code ?? '');
/** True for an error that says the shared budget is held by requests in progress: nothing was sent or counted, and waiting helps. */
export const isSharedBudgetBusy = error => error?.code === 'budget_busy';
// The model answered in full, and what it answered broke a rule of the map. Not here: refusals, replies cut off or
// too large, and errors in the reply's envelope, which the same request would most likely meet again.
const BADLY_FORMED_STAGES = new Set(['content_json', 'required_shape', 'graph_shape', 'metadata', 'node_shape', 'node_evidence', 'node_excerpt',
  'node_speaker', 'node_provenance', 'memberships', 'hierarchy', 'edges', 'threads', 'bundle_validation', 'bundle_json']);
/** True when the model answered with a badly formed map: it was paid for, and asking again may well work. */
export const isBadlyFormedMap = error => error?.code === 'invalid_completion' && !error.stopReason && BADLY_FORMED_STAGES.has(error.validationStage);
/**
 * Why a checked status cannot be used now: 'budget' (the Site's shared budget is reached or paused),
 * 'capacity' (the attempt limit or a request in progress), or null when it can be used or is not set up.
 */
export const mapUnavailableReason = status => !status?.enabled || status.available ? null
  : status.sharedBudget === false ? 'budget' : 'capacity';
/**
 * A checked status after a request was refused for the shared budget for good. Status tests the smallest
 * request, so it can say yes for a request the budget then refuses (a long transcript reserves more). The
 * page keeps this reading, and so stops inviting the same call, until it checks setup again.
 */
export const afterSharedBudgetRefusal = status => status ? { ...status, available: false, sharedBudget: false } : status;
/**
 * What a page says when the shared budget is the reason. The status routes do not say whether the budget is
 * used up or paused, so the sentence covers both. The personal-key sentence needs the Site's own word that
 * it accepts personal keys (the ordered map status carries it; a provider route's own status does not).
 */
export const sharedBudgetNotice = status => 'The shared budget for this Site has been reached or is paused, so the Site\'s own key cannot make this map.'
  + (status?.personal === true ? ' A personal API key in Settings is not affected by this limit.' : '');
// Fixed copy chosen by the provider's status code; the Worker never forwards provider text.
function refusalDetail(status) {
  if (!Number.isInteger(status) || status < 400 || status > 599) return '';
  if (status === 402) return ' The provider account is out of credits.';
  if (status === 401 || status === 403) return ' The provider refused the API key.';
  if (status === 429) return ' The provider is rate-limiting requests.';
  return status >= 500 ? ` The provider had an internal error (HTTP ${status}).` : ` The provider rejected the request (HTTP ${status}).`;
}
const anthropicRefusals = {
  anthropic_spend_limit: 'Anthropic reported a workspace spend or credit limit.',
  anthropic_schema: 'Anthropic rejected the structured-output schema.',
  anthropic_token_limit: 'Anthropic rejected a token or context limit in the request.',
  anthropic_invalid_request: 'Anthropic rejected the request parameters.',
};
const diagnosticRequestId = value => typeof value === 'string' && /^req_[A-Za-z0-9]{8,100}$/.test(value) ? value : null;

function providerDiagnosticDetail(payload) {
  const reason = Object.hasOwn(anthropicRefusals, payload.upstream_reason) ? anthropicRefusals[payload.upstream_reason] : '';
  const id = diagnosticRequestId(payload.upstream_request_id);
  return (reason ? ' ' + reason : '') + (id ? ' Anthropic request ID ' + id + '.' : '');
}

function unreadable() { return new Error(`Generation returned an unreadable or oversized response. ${uncertain}`); }

async function readJSON(response, signal, limit) {
  if (signal?.aborted) { void response.body?.cancel().catch(() => {}); throw new DOMException('Aborted', 'AbortError'); }
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > limit) { void response.body?.cancel().catch(() => {}); throw unreadable(); }
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    void response.body?.cancel().catch(() => {}); throw unreadable();
  }
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    if (signal?.aborted) stop();
    while (true) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw unreadable();
      chunks.push(value);
    }
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw unreadable();
    return payload;
  } catch { if (signal?.aborted) throw new DOMException('Aborted', 'AbortError'); throw unreadable(); }
  finally { signal?.removeEventListener('abort', stop); stop(); }
}

async function request(path, signal, body, backend) {
  if (!Object.hasOwn(MAP_PROVIDERS, backend)) throw new Error('Select a supported AI provider before generation.');
  const response = await fetch(`/api/cloud/${backend}${path}`,  { method: body ? 'POST' : 'GET',
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
    ...(body ? { headers: { 'Content-Type': 'application/json', [`X-LCT-${MAP_PROVIDERS[backend].name}-Consent`]: 'generate-v1' }, body } : {}),
  });
  const payload = await readJSON(response, signal, body ? 2 * 1024 * 1024 + 1024 : 8192);
  if (!response.ok) throw failure(response.status, payload);
  return payload;
}

const STAGE_LABELS = /^[a-z_]{1,40}$/;
const tokenCount = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString('en-US') : null;

// Fixed copy from the Worker's allow-listed labels and integers; never model text.
export function invalidCompletionDetail(payload) {
  const outputTokens = tokenCount(payload.output_tokens), cap = tokenCount(payload.max_output_tokens);
  if (payload.stop_reason === 'max_tokens') {
    return ` The response was cut off at the output limit${outputTokens && cap ? ` (${outputTokens} of ${cap} tokens)` : ''}, so the map JSON was incomplete.`;
  }
  if (payload.stop_reason === 'refusal') return ' The model declined to answer.';
  const stage = typeof payload.validation_stage === 'string' && STAGE_LABELS.test(payload.validation_stage) ? payload.validation_stage : null;
  if (!stage) return '';
  const rule = ['hierarchy', 'edges'].includes(stage) && typeof payload.validation_rule === 'string' && STAGE_LABELS.test(payload.validation_rule)
    ? `/${payload.validation_rule}` : '';
  const stop = typeof payload.stop_reason === 'string' && STAGE_LABELS.test(payload.stop_reason) && payload.stop_reason !== 'end_turn'
    ? `, stop reason ${payload.stop_reason}` : '';
  return ` Validation failed at ${stage}${rule}${stop}${outputTokens ? ` after ${outputTokens} output tokens` : ''}.`;
}

// cache_read_tokens / cache_write_tokens: Anthropic attempts only (its input_tokens leaves cached prompt tokens out).
const ATTEMPT_FIELDS = { backend: 'string', model: 'string', task: 'string', outcome: 'string', stage: 'string', rule: 'string',
  reason: 'string', stop_reason: 'string', request_id: 'string', error_name: 'string', error_cause: 'string',
  duration_ms: 'number', input_tokens: 'number', output_tokens: 'number', cache_read_tokens: 'number', cache_write_tokens: 'number',
  max_output_tokens: 'number', upstream_status: 'number' };

/** The Worker's content-free attempt records, keeping only known fields of the expected type. */
export function publicAttempts(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).filter(a => a && typeof a === 'object').map(a => Object.fromEntries(Object.entries(ATTEMPT_FIELDS)
    .filter(([key, type]) => typeof a[key] === type && (type !== 'string' || a[key].length <= 120)).map(([key]) => [key, a[key]])));
}

function failure(status, payload) {
  if (BUDGET_STATUS[payload.code] === status) {
    if (payload.code === 'budget_busy') return Object.assign(new Error(budgetBusy), { status, code: payload.code });
    const personal = payload.code === 'budget_limit' && payload.personal_keys === true
      ? ' A personal API key in Settings is not affected by this limit.' : '';
    return Object.assign(new Error(budgetRefusals[payload.code] + personal), { status, code: payload.code });
  }
  const code = status === 502 && Object.hasOwn(generationFailures, payload.code) ? payload.code : null;
  const failedAttempt = publicAttempts(payload.attempts).at(-1);
  const detail = code === 'provider_refused' ? refusalDetail(payload.upstream_status)
    : code === 'invalid_completion' ? invalidCompletionDetail(payload)
      : ['provider_unreachable', 'provider_stream_interrupted'].includes(code) && failedAttempt?.error_name ? ` (${failedAttempt.error_name}${failedAttempt.error_cause ? ' ' + failedAttempt.error_cause : ''}).` : '';
  // Without an attempt limit only the pacing or the concurrency guard can refuse, so do not mention a limit.
  if (status === 429 && payload.code === 'attempt_limit' && payload.attempt_limit_enabled === false) return Object.assign(new Error(siteBusy), { status, code: payload.code });
  const error = new Error(code ? generationFailures[code] + detail + providerDiagnosticDetail(payload) : messages[status] || uncertain);
  error.status = status;
  if (code) error.code = code;
  if (code === 'provider_refused') error.upstreamStatus = payload.upstream_status;
  // The Worker's own word that the call was not admitted, so no provider was asked (see isAdmissionRefusal).
  if (status === 429 && payload.code === 'attempt_limit') error.code = payload.code;
  // Lets the windowed pipeline split a window whose map was cut off at the output cap.
  if (code === 'invalid_completion' && payload.stop_reason === 'max_tokens') error.stopReason = 'max_tokens';
  const attempts = publicAttempts(payload.attempts);
  if (attempts.length) error.attempts = attempts;
  if (code === 'invalid_completion' && typeof payload.validation_stage === 'string' && STAGE_LABELS.test(payload.validation_stage)) {
    error.validationStage = payload.validation_stage;
    if (typeof payload.validation_rule === 'string' && STAGE_LABELS.test(payload.validation_rule)) error.validationRule = payload.validation_rule;
  }
  return error;
}

export async function getRecordingMapStatus(signal, backend = 'openrouter') {
  const status = await request('/status', signal, undefined, backend);
  if (status.backend !== backend || ['enabled', 'available', 'configured', 'schema_ready'].some(key => typeof status[key] !== 'boolean')
    || ![null, 'public', 'authenticated'].includes(status.audience)
    || ['model', 'provider'].some(key => status[key] != null && (typeof status[key] !== 'string' || status[key].length > 160))) throw unreadable();
  // Older Site deployments omit the list; that means no fallback, not an unknown one.
  const fallbacks = status.fallback_models ?? [];
  if (!Array.isArray(fallbacks) || fallbacks.length > 3
    || fallbacks.some(model => typeof model !== 'string' || !model || model.length > 160)) throw unreadable();
  // Every call on a provider route uses the site key, so a "no" here is the reason it is unavailable. A Site
  // without a shared budget, or one deployed before the flag existed, does not send it: that is a yes.
  if (!['undefined', 'boolean'].includes(typeof status.shared_budget_available)) throw unreadable();
  return { ...status, fallback_models: fallbacks, sharedBudget: status.shared_budget_available !== false };
}

/** The consent-time description of every model that may receive the transcript. */
export function describeModelRoute(status) {
  if (!status?.model) return null;
  const fallbacks = status.fallback_models || [];
  const models = fallbacks.length ? `${status.model}, or ${fallbacks.join(', then ')} if it is unavailable` : status.model;
  return `Model: ${models} · Provider: ${status.provider}`;
}

export async function generateRecordingMap(source, signal, backend = 'openrouter') {
  createRecordingTranscript(source);
  const body = JSON.stringify({ source });
  if (new TextEncoder().encode(body).byteLength > 512 * 1024) throw new Error('This finalized transcript is too large for generation. Keep its local download.');
  const payload = await request('/generate', signal, body, backend);
  return recordingMapResult(source, payload);
}

function recordingMapResult(source, payload) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.request_id)) throw unreadable();
  const artifact = payload.artifact;
  let result;
  try {
    validateThreadsArtifact(artifact);
    result = createRecordingThreads({ ...source, graph: { nodes: artifact?.graph_data, edges: artifact?.edges,
      metadata: { conversation_title: artifact?.conversation_title, executive_summary: artifact?.executive_summary },
      conversation_threads: artifact?.conversation_threads } });
    for (const key of ['conversation_id', 'recorded_at', 'transcription_complete', 'source_tokens', 'utterances', 'full_transcript']) {
      if (JSON.stringify(result.bundle[key]) !== JSON.stringify(artifact[key])) throw unreadable();
    }
  } catch { throw unreadable(); }
  // Validator signals (items dropped server-side) travel with the map; re-validation alone cannot see them.
  if (Array.isArray(artifact.audit_signals)) {
    const signals = artifact.audit_signals.slice(0, 500).filter(item => item && typeof item === 'object' && !Array.isArray(item))
      .map(item => Object.fromEntries(Object.entries(item).filter(([, v]) => ['string', 'number'].includes(typeof v))));
    result.bundle.audit_signals = [...(result.bundle.audit_signals || []), ...signals];
  }
  return result;
}


export function configuredMapRoutes(runtime) {
  if (runtime.credentialsReady === false) return [];
  const { preferences, keys } = runtime;
  const chain = Array.isArray(preferences.mapChain) && preferences.mapChain.length
    ? preferences.mapChain
    : (preferences.map || ['openrouter']).map(backend => ({
        backend,
        model: preferences.models?.[backend] || '',
        ...(backend === 'openrouter' && preferences.openrouterProvider ? { provider: preferences.openrouterProvider } : {}),
      }));
  // A personal key is used only with the model its own row names. A row on "Site default" uses the site's
  // configuration for that step, as the Settings row says; it never borrows another row's model.
  return chain.map(({ backend, model, provider }) => {
    if (backend === 'm5_ollama') {
      const bridgeUrl = normalizeTalkMapBridgeUrl(preferences.talkMapBridgeUrl || DEFAULT_TALKMAP_TAILNET_BRIDGE_URL) || '';
      const token = keys.talkmap_bridge || '';
      return {
        backend: 'm5_ollama',
        ...(token ? { key: token } : {}),
        ...(model ? { model } : {}),
        ...(bridgeUrl ? { bridgeUrl } : {}),
      };
    }
    return keys[backend] && model
      ? { backend, key: keys[backend], model,
        ...(backend === 'openrouter' && provider ? { provider } : {}) }
      : { backend };
  });
}

async function getCloudOrderedMapStatus(signal, routes) {
  const response = await fetch('/api/cloud/map/status', { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal });
  if (!response.ok) throw unreadable();
  const value = await readJSON(response, signal, 8192);
  if (typeof value.available !== 'boolean' || typeof value.personal !== 'boolean' || !value.providers) throw unreadable();
  // A Site without a shared budget, or one deployed before the flag existed, does not send it: that is a yes.
  if (['shared_budget_available', 'personal_available', 'attempt_limit_reached'].some(key => !['undefined', 'boolean'].includes(typeof value[key]))) throw unreadable();
  const ready = routes.filter(({ backend, key, model }) => key
    ? value.personal && model
    : value.providers[backend]?.enabled);
  const capacity = ready.every(({ key }) => key) ? value.personal_available ?? value.available : value.available;
  const usable = ready.filter(({ key }) => key || value.shared_budget_available !== false);
  const models = routes.flatMap(({ backend, key, model, provider }) => {
    if (key && model) return [`${MAP_PROVIDERS[backend].name} · ${model}${provider ? ' · ' + provider : ''}`];
    const info = value.providers[backend];
    return info?.model ? [describeModelRoute(info)] : [];
  });
  const sharedBudget = !(value.shared_budget_available === false && ready.length > 0 && usable.length === 0);
  return { enabled: Boolean(ready.length), available: Boolean(usable.length && capacity), audience: value.audience, models,
    sharedBudget, personal: value.personal, limitReached: value.attempt_limit_reached, _providers: value.providers };
}

export async function getOrderedMapStatus(signal, routes) {
  const list = Array.isArray(routes) ? routes : [];
  const m5Routes = list.filter(route => route.backend === 'm5_ollama');
  const cloudRoutes = list.filter(route => route.backend !== 'm5_ollama');
  if (!m5Routes.length) {
    const cloud = await getCloudOrderedMapStatus(signal, list);
    delete cloud._providers;
    return cloud;
  }
  const [m5Status, cloudStatus] = await Promise.all([
    getM5OllamaStatus(signal, m5Routes[0]),
    cloudRoutes.length ? getCloudOrderedMapStatus(signal, cloudRoutes).catch(() => null) : Promise.resolve(null),
  ]);
  const models = list.flatMap(route => {
    if (route.backend === 'm5_ollama') {
      if (!m5Status.available) return [];
      const chosen = route.model || m5Status.defaultModel || 'M5 default';
      return [`${MAP_PROVIDERS.m5_ollama.name} · ${chosen}`];
    }
    if (!cloudStatus) return [];
    if (route.key && route.model) return [`${MAP_PROVIDERS[route.backend].name} · ${route.model}${route.provider ? ' · ' + route.provider : ''}`];
    const info = cloudStatus._providers?.[route.backend];
    return info?.model ? [describeModelRoute(info)] : [];
  });
  return {
    enabled: Boolean(m5Status.enabled || cloudStatus?.enabled),
    available: Boolean(m5Status.available || cloudStatus?.available),
    audience: cloudStatus?.audience ?? null,
    models,
    sharedBudget: m5Status.available ? true : (cloudStatus?.sharedBudget ?? true),
    personal: cloudStatus?.personal ?? true,
    limitReached: m5Status.available ? false : cloudStatus?.limitReached,
  };
}

// Bounds one SSE event (in UTF-16 units, about its byte size for JSON) like a JSON reply body: the
// final event carries the whole result, the progress events are small.
const MAX_EVENT_CHARS = 2 * 1024 * 1024 + 1024;

async function readClientEventStream(response, signal, onEvent) {
  if (!response.body) throw unreadable();
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent = 'message';
  let completedPayload = null;
  let streamError = null;
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', stop, { once: true });

  const dispatch = (eventName, rawData) => {
    let data;
    try { data = JSON.parse(rawData); } catch { return; }
    if (eventName === 'complete') completedPayload = data;
    else if (eventName === 'error') streamError = data;
    else onEvent?.({ type: eventName, ...data });
  };

  try {
    while (true) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      let part;
      try { part = await reader.read(); } catch {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        throw Object.assign(new Error(`The connection to the generation service dropped while the reply was streaming. ${uncertain}`), { code: 'stream_interrupted' });
      }
      // An abort cancels the reader, which ends the read as "done": that is a cancellation, not a short reply.
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const { value, done } = part;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_EVENT_CHARS && buffer.indexOf('\n\n') === -1) throw unreadable();
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        if (idx > MAX_EVENT_CHARS) throw unreadable();
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        let ev = currentEvent;
        const dataLines = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) ev = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length) dispatch(ev, dataLines.join('\n'));
      }
    }
  } finally {
    signal?.removeEventListener('abort', stop);
    stop();
  }
  if (streamError) throw failure(streamError.status || 502, streamError);
  if (!completedPayload || typeof completedPayload !== 'object') throw unreadable();
  return completedPayload;
}

// Same provider-switch rule as the Worker. A dropped response is not a refusal.
function canAdvanceRecipient(error, signal) {
  if (signal?.aborted || error?.code !== 'provider_refused') return false;
  const status = error.status === 502 ? error.upstreamStatus : error.status;
  return [401, 403, 404, 429].includes(status);
}

/**
 * context.conversationId files this call in the local cost ledger under its conversation when the source is
 * only part of one (a detail segment carries its own id). It is never sent: the body copies only task,
 * topics and glossary from context.
 */
export async function generateOrderedRecordingMap(source, signal, routes, guidance, context = {}) {
  const list = Array.isArray(routes) ? routes : [];
  if (!list.some(route => route.backend === 'm5_ollama')) {
    return generateCloudOrderedRecordingMap(source, signal, list, guidance, context);
  }
  const segments = [];
  for (const route of list) {
    if (route.backend === 'm5_ollama') {
      segments.push({ type: 'm5', route });
    } else {
      const prev = segments.at(-1);
      if (prev?.type === 'cloud') prev.routes.push(route);
      else segments.push({ type: 'cloud', routes: [route] });
    }
  }
  let lastError = null;
  for (const segment of segments) {
    try {
      if (segment.type === 'm5') {
        return await generateM5OllamaMap(source, signal, segment.route, guidance, context);
      }
      return await generateCloudOrderedRecordingMap(source, signal, segment.routes, guidance, context);
    } catch (err) {
      if (!canAdvanceRecipient(err, signal)) throw err;
      lastError = err;
    }
  }
  throw lastError || new Error('No configured AI provider could generate the map.');
}

async function generateCloudOrderedRecordingMap(source, signal, routes, guidance, context = {}) {
  createRecordingTranscript(source);
  const ledgerConversationId = context.conversationId || source?.recordingId || '';
  const body = JSON.stringify({ source, routes, guidance, ...(context.task ? { task: context.task } : {}),
    ...(context.topics ? { topics: context.topics } : {}), ...(context.glossary ? { glossary: context.glossary } : {}) });
  if (new TextEncoder().encode(body).byteLength > 512 * 1024) throw new Error('This finalized transcript is too large for generation. Keep its local download.');
  const startedAt = Date.now();
  let ttftMs = null;
  const wantsStream = typeof context.onEvent === 'function';
  const wrappedOnEvent = wantsStream ? (ev) => {
    if (ev?.type === 'stage' && ev.stage === 'connected' && typeof ev.ttftMs === 'number') ttftMs = ev.ttftMs;
    context.onEvent(ev);
  } : null;
  try {
    const response = await fetch('/api/cloud/map/generate', { method: 'POST',
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', 'X-LCT-Map-Consent': 'generate-v1',
        ...(wantsStream ? { Accept: 'text/event-stream' } : {}) }, body });
    const isEventStream = wantsStream && response.ok && response.headers.get('content-type')?.toLowerCase().includes('text/event-stream');
    const payload = isEventStream
      ? await readClientEventStream(response, signal, wrappedOnEvent)
      : await readJSON(response, signal, 2 * 1024 * 1024 + 1024);
    if (!response.ok) throw failure(response.status, payload);
    if (!routes.some(route => route.backend === payload.backend)) throw unreadable();
    const notes = Array.isArray(payload.boundary_notes) ? payload.boundary_notes : null;
    const result = recordingMapResult(source, payload);
    const cov = result.bundle.coverage;
    const coveragePct = cov?.total_turns ? Math.round((cov.covered_turns / cov.total_turns) * 100) : null;
    recordSitesCostEntry({
      provider: payload.backend, model: payload.model, usage: payload.usage, attempts: publicAttempts(payload.attempts), kind: context.task || 'map',
      conversationId: ledgerConversationId,
      requestId: payload.request_id, ttftMs, durationMs: Date.now() - startedAt, outcome: 'ok',
      nodes: result.bundle.graph_data?.length ?? null, coveragePct,
    });
    return { ...result, backend: payload.backend, model: payload.model,
      ...(payload.usage ? { usage: payload.usage } : {}),
      ...(notes ? { boundaryNotes: notes, stubTopicIds: Array.isArray(payload.stub_topic_ids) ? payload.stub_topic_ids : [] } : {}),
      ...(Array.isArray(payload.glossary) ? { glossary: payload.glossary } : {}), attempts: publicAttempts(payload.attempts) };
  } catch (err) {
    recordFailedCall(err, routes, context.task || 'map', startedAt, ttftMs, ledgerConversationId);
    throw err;
  }
}

/** A failed call still bills every attempt that reached a model; aborts are cancellations, not failures. */
function recordFailedCall(err, routes, kind, startedAt, ttftMs = null, conversationId = '') {
  if (err?.name === 'AbortError') return;
  const first = routes[0];
  recordSitesCostEntry({
    provider: first?.backend || 'unknown', model: first?.model || 'site-default', kind, attempts: err?.attempts,
    conversationId: conversationId || '',
    ttftMs, durationMs: Date.now() - startedAt, outcome: 'error', errorCode: err?.code || String(err?.status || 'failed'),
  });
}

/** One non-streamed task request on the ordered map route; a non-OK reply throws the Worker's failure. */
async function postTask(body, signal, limit) {
  const response = await fetch('/api/cloud/map/generate', { method: 'POST',
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', 'X-LCT-Map-Consent': 'generate-v1' }, body });
  const payload = await readJSON(response, signal, limit);
  if (!response.ok) throw failure(response.status, payload);
  return payload;
}

/**
 * Ask one provider route to audit transcript spans against map nodes. Findings come back in the
 * segment's local utterance IDs; the caller maps them to the full transcript. conversationId (the audited
 * conversation, not the span) only files the call in the local cost ledger; it is never sent.
 */
export async function auditRecordingMap(source, signal, route, nodes, { conversationId = '' } = {}) {
  if (route?.backend === 'm5_ollama') {
    const res = await runM5OllamaTask(source, signal, route, { task: 'audit', nodes, conversationId });
    return { findings: res.audit?.findings || [], backend: res.backend, model: res.model, ...(res.usage ? { usage: res.usage } : {}), droppedRanges: 0, unknownNodes: 0, malformed: 0, attempts: res.attempts };
  }
  createRecordingTranscript(source);
  const body = JSON.stringify({ source, routes: [route], task: 'audit', nodes });
  if (new TextEncoder().encode(body).byteLength > 512 * 1024) throw new Error('This audit request is too large. Audit fewer spans.');
  const startedAt = Date.now();
  let payload;
  try {
    payload = await postTask(body, signal, 2 * 1024 * 1024 + 1024);
    if (payload.task !== 'audit' || !Array.isArray(payload.findings) || payload.backend !== route.backend) throw unreadable();
  } catch (err) { recordFailedCall(err, [route], 'audit', startedAt, null, conversationId); throw err; }
  recordSitesCostEntry({ provider: payload.backend, model: payload.model, usage: payload.usage, attempts: publicAttempts(payload.attempts),
    kind: 'audit', conversationId, requestId: payload.request_id, durationMs: Date.now() - startedAt, outcome: 'ok' });
  return { findings: payload.findings, backend: payload.backend, model: payload.model,
    ...(payload.usage ? { usage: payload.usage } : {}),
    droppedRanges: payload.dropped_ranges || 0, unknownNodes: payload.unknown_nodes || 0, malformed: payload.malformed || 0,
    attempts: publicAttempts(payload.attempts) };
}

/**
 * Quiet background epistemic extraction (cruxes, factual claims, normative assumptions) anchored
 * to canonical utterance IDs and known map node IDs.
 */
export async function extractEpistemicMap(source, signal, routes, nodes) {
  if (Array.isArray(routes) && routes.some(r => r.backend === 'm5_ollama')) {
    let lastErr = null;
    for (const r of routes) {
      try {
        if (r.backend === 'm5_ollama') {
          const res = await runM5OllamaTask(source, signal, r, { task: 'epistemic', nodes, conversationId: source?.recordingId || '' });
          return { epistemic: res.epistemic, backend: res.backend, model: res.model, ...(res.usage ? { usage: res.usage } : {}), droppedRanges: 0, unknownNodes: 0, malformed: 0, attempts: res.attempts };
        }
        return await extractEpistemicMap(source, signal, [r], nodes);
      } catch (err) { if (!canAdvanceRecipient(err, signal)) throw err; lastErr = err; }
    }
    throw lastErr || new Error('Epistemic analysis failed.');
  }
  createRecordingTranscript(source);
  const body = JSON.stringify({ source, routes, task: 'epistemic', nodes });
  if (new TextEncoder().encode(body).byteLength > 512 * 1024) throw new Error('This epistemic analysis request is too large.');
  const startedAt = Date.now();
  let payload;
  try {
    payload = await postTask(body, signal, 2 * 1024 * 1024 + 1024);
    if (payload.task !== 'epistemic' || !payload.epistemic || !routes.some(route => route.backend === payload.backend)) throw unreadable();
  } catch (err) { recordFailedCall(err, routes, 'epistemic', startedAt, null, source?.recordingId); throw err; }
  recordSitesCostEntry({ provider: payload.backend, model: payload.model, usage: payload.usage, attempts: publicAttempts(payload.attempts),
    kind: 'epistemic', conversationId: source?.recordingId || '', requestId: payload.request_id, durationMs: Date.now() - startedAt, outcome: 'ok' });
  return { epistemic: payload.epistemic, backend: payload.backend, model: payload.model,
    ...(payload.usage ? { usage: payload.usage } : {}),
    droppedRanges: payload.dropped_ranges || 0, unknownNodes: payload.unknown_nodes || 0, malformed: payload.malformed || 0,
    attempts: publicAttempts(payload.attempts) };
}

/**
 * External verification of ONE explicitly-confirmed factual claim.
 * Sends ONLY the claim text (a minimal empty placeholder source satisfies request shape without
 * transmitting any transcript turns or speaker names). conversationId only files the call in the local
 * cost ledger under the conversation the claim came from; it is never sent.
 */
export async function verifyFactualClaim(claim, signal, routes, { conversationId = '' } = {}) {
  if (Array.isArray(routes) && routes.some(r => r.backend === 'm5_ollama')) {
    const placeholderSource = { recordingId: 'claim-check', startedAt: Date.now(), complete: true, finalTokens: [{ text: 'claim', speaker: 's' }] };
    let lastErr = null;
    for (const r of routes) {
      try {
        if (r.backend === 'm5_ollama') {
          const res = await runM5OllamaTask(placeholderSource, signal, r, { task: 'fact_check', claim, conversationId });
          return { factCheck: res.factCheck, backend: res.backend, model: res.model, ...(res.usage ? { usage: res.usage } : {}), attempts: res.attempts };
        }
        return await verifyFactualClaim(claim, signal, [r], { conversationId });
      } catch (err) { if (!canAdvanceRecipient(err, signal)) throw err; lastErr = err; }
    }
    throw lastErr || new Error('Fact check failed.');
  }
  const placeholderSource = { recordingId: 'claim-check', startedAt: Date.now(), complete: true, finalTokens: [{ text: 'claim', speaker: 's' }] };
  const body = JSON.stringify({ source: placeholderSource, routes, task: 'fact_check', claim });
  const startedAt = Date.now();
  let payload;
  try {
    payload = await postTask(body, signal, 256 * 1024);
    if (payload.task !== 'fact_check' || !payload.fact_check || !routes.some(route => route.backend === payload.backend)) throw unreadable();
  } catch (err) { recordFailedCall(err, routes, 'fact_check', startedAt, null, conversationId); throw err; }
  recordSitesCostEntry({ provider: payload.backend, model: payload.model, usage: payload.usage, attempts: publicAttempts(payload.attempts),
    kind: 'fact_check', conversationId, requestId: payload.request_id, durationMs: Date.now() - startedAt, outcome: 'ok' });
  return { factCheck: payload.fact_check, backend: payload.backend, model: payload.model,
    ...(payload.usage ? { usage: payload.usage } : {}),
    attempts: publicAttempts(payload.attempts) };
}
