// Test intent:
// - Routes `m5_ollama` map generation and background tasks directly to the user's validated M5
//   TalkMap bridge (`POST <bridgeUrl>/api/v1/llm/chat`) with Bearer auth, never through the
//   Cloudflare Worker and never sending the M5 bridge token to `/api/cloud/*`.
// - Fails closed on invalid or untrusted bridge URLs.
// - Reuses `buildRecordingGenerationMessages`, `recordingThreadsFromGeneratedText`, and
//   `readGeneratedText` from `openRouterGeneration.js` so map schema validation, source provenance,
//   and reference repair are identical across cloud and M5 local Ollama models.

import { normalizeTalkMapBridgeUrl } from '../tailnetEndpoint.js';
import { buildRecordingGenerationMessages, readGeneratedText, recordingThreadsFromGeneratedText } from './openRouterGeneration.js';
import { recordSitesCostEntry } from './sitesCostStore.js';
import { fetchTalkMapLlmModels, probeTalkMapBridge } from './talkMapLocalLiveSession.js';

const M5_LLM_MAX_TOKENS = 8192;

/**
 * Strips optional markdown code fences that some local Ollama models emit around JSON.
 */
export function extractJsonText(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  return (fenced ? fenced[1] : trimmed).trim();
}

function buildError(message, extra = {}) {
  return Object.assign(new Error(message), extra);
}

/**
 * Checks whether the M5 Bridge is reachable, authenticated, and serving Ollama models.
 */
export async function getM5OllamaStatus(signal, route, { fetchImpl = globalThis.fetch } = {}) {
  const origin = normalizeTalkMapBridgeUrl(route?.bridgeUrl || '');
  const token = typeof route?.key === 'string' ? route.key.trim() : '';
  if (!origin) {
    return { enabled: false, available: false, status: 'invalid_url', defaultModel: '', models: [] };
  }
  const probe = await probeTalkMapBridge({
    url: origin,
    token,
    fetchImpl,
    signal,
    fallbackToLocal: false,
  });
  if (!probe.ok || !probe.authenticated) {
    return {
      enabled: false,
      available: false,
      status: probe.status,
      defaultModel: '',
      models: [],
    };
  }
  const llm = await fetchTalkMapLlmModels({ url: origin, token, fetchImpl, signal });
  if (!llm.ok) {
    return {
      enabled: false,
      available: false,
      status: llm.status === 401 || llm.status === 403 ? 'token_required' : 'offline',
      defaultModel: '',
      models: [],
    };
  }
  const defaultModel = llm.defaultModel || probe.defaultModel || llm.models[0]?.id || '';
  return {
    enabled: true,
    available: true,
    status: 'connected',
    url: origin,
    defaultModel,
    models: llm.models,
  };
}

/**
 * Calls POST <bridgeUrl>/api/v1/llm/chat (OpenAI-compatible proxy to M5 Ollama, stream: false).
 */
export async function callM5OllamaChat({
  bridgeUrl,
  token = '',
  model = '',
  messages,
  maxTokens = M5_LLM_MAX_TOKENS,
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const origin = normalizeTalkMapBridgeUrl(bridgeUrl);
  if (!origin) {
    throw buildError('M5 Bridge URL must use HTTPS on the configured tailnet or http://127.0.0.1:<port>.', {
      code: 'invalid_url',
    });
  }
  const headers = {
    'Content-Type': 'application/json',
    ...(typeof token === 'string' && token.trim() ? { Authorization: `Bearer ${token.trim()}` } : {}),
  };
  const body = {
    ...(typeof model === 'string' && model.trim() ? { model: model.trim() } : {}),
    stream: false,
    max_tokens: maxTokens,
    response_format: { type: 'json_object' },
    messages,
  };
  let response;
  try {
    response = await fetchImpl(`${origin}/api/v1/llm/chat`, {
      method: 'POST',
      headers,
      cache: 'no-store',
      redirect: 'error',
      signal,
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    throw buildError('Could not reach M5 Local Ollama over Tailscale. Check Tailscale and TalkMap on your M5.', {
      code: 'provider_unreachable',
    });
  }
  if (response.status === 401 || response.status === 403) {
    throw buildError('M5 Bridge token is missing or invalid. Update it in Settings → M5 Tailscale Bridge.', {
      status: response.status,
      code: 'provider_refused',
    });
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || typeof payload !== 'object') {
    throw buildError(
      payload?.error?.message || payload?.error || `M5 Local Ollama returned HTTP ${response.status}.`,
      { status: response.status, code: response.status >= 500 ? 'provider_unreachable' : 'provider_refused' },
    );
  }
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw buildError('M5 Local Ollama returned an empty completion.', { code: 'invalid_completion' });
  }
  const usageRaw = payload.usage || {};
  const inputTokens = Number.isFinite(usageRaw.prompt_tokens) ? usageRaw.prompt_tokens : undefined;
  const outputTokens = Number.isFinite(usageRaw.completion_tokens) ? usageRaw.completion_tokens : undefined;
  const usage = (inputTokens !== undefined || outputTokens !== undefined)
    ? {
        ...(inputTokens !== undefined ? { input_tokens: inputTokens } : {}),
        ...(outputTokens !== undefined ? { output_tokens: outputTokens } : {}),
        cost_usd: 0,
      }
    : { cost_usd: 0 };
  return {
    content: extractJsonText(content),
    model: typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : (model || 'ollama'),
    usage,
  };
}

/**
 * Generates a validated `.threads` conversation map using M5 Local Ollama over Tailscale.
 */
export async function generateM5OllamaMap(source, signal, route, guidance = '', context = {}, { fetchImpl = globalThis.fetch } = {}) {
  const startedAt = Date.now();
  const ledgerConversationId = context.conversationId || source?.recordingId || '';
  const messages = buildRecordingGenerationMessages(source, M5_LLM_MAX_TOKENS, guidance || '', context);
  try {
    const reply = await callM5OllamaChat({
      bridgeUrl: route?.bridgeUrl || '',
      token: route?.key || '',
      model: route?.model || '',
      messages,
      maxTokens: M5_LLM_MAX_TOKENS,
      signal,
      fetchImpl,
    });
    let result;
    try {
      result = recordingThreadsFromGeneratedText(source, reply.content, context);
    } catch (err) {
      throw buildError(err?.message || 'M5 Local Ollama returned an invalid map.', {
        code: 'invalid_completion',
        validationStage: err?.validationStage || 'content_json',
      });
    }
    const durationMs = Math.max(0, Date.now() - startedAt);
    const attempts = [{
      backend: 'm5_ollama',
      model: reply.model,
      task: context.task || 'map',
      outcome: 'ok',
      duration_ms: durationMs,
      ...(reply.usage?.input_tokens !== undefined ? { input_tokens: reply.usage.input_tokens } : {}),
      ...(reply.usage?.output_tokens !== undefined ? { output_tokens: reply.usage.output_tokens } : {}),
    }];
    const cov = result.bundle.coverage;
    const coveragePct = cov?.total_turns ? Math.round((cov.covered_turns / cov.total_turns) * 100) : null;
    recordSitesCostEntry({
      provider: 'm5_ollama',
      model: reply.model,
      usage: reply.usage,
      attempts,
      kind: context.task || 'map',
      conversationId: ledgerConversationId,
      durationMs,
      outcome: 'ok',
      nodes: result.bundle.graph_data?.length ?? null,
      coveragePct,
    });
    return {
      ...result,
      backend: 'm5_ollama',
      model: reply.model,
      usage: reply.usage,
      attempts,
    };
  } catch (err) {
    if (err?.name !== 'AbortError') {
      recordSitesCostEntry({
        provider: 'm5_ollama',
        model: route?.model || 'ollama',
        kind: context.task || 'map',
        conversationId: ledgerConversationId,
        durationMs: Math.max(0, Date.now() - startedAt),
        outcome: 'error',
        errorCode: err?.code || String(err?.status || 'failed'),
      });
    }
    throw err;
  }
}

/**
 * Runs a non-map task (audit, epistemic, fact_check) against M5 Local Ollama over Tailscale.
 */
export async function runM5OllamaTask(source, signal, route, context = {}, { fetchImpl = globalThis.fetch } = {}) {
  const startedAt = Date.now();
  const ledgerConversationId = context.conversationId || source?.recordingId || '';
  const messages = buildRecordingGenerationMessages(source, M5_LLM_MAX_TOKENS, '', context);
  const reply = await callM5OllamaChat({
    bridgeUrl: route?.bridgeUrl || '',
    token: route?.key || '',
    model: route?.model || '',
    messages,
    maxTokens: M5_LLM_MAX_TOKENS,
    signal,
    fetchImpl,
  });
  const parsed = readGeneratedText(source, reply.content, context);
  const durationMs = Math.max(0, Date.now() - startedAt);
  const attempts = [{
    backend: 'm5_ollama',
    model: reply.model,
    task: context.task,
    outcome: 'ok',
    duration_ms: durationMs,
  }];
  recordSitesCostEntry({
    provider: 'm5_ollama',
    model: reply.model,
    usage: reply.usage,
    attempts,
    kind: context.task,
    conversationId: ledgerConversationId,
    durationMs,
    outcome: 'ok',
  });
  return {
    ...parsed,
    backend: 'm5_ollama',
    model: reply.model,
    usage: reply.usage,
    attempts,
  };
}
