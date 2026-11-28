const STORAGE_KEY = 'lct.sites.cost-ledger.v1';
const MAX_ENTRIES = 500;

function safeNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function optionalNumber(value) {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function readSitesCostEntries() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return Array.isArray(raw) ? raw.filter(item => item && typeof item === 'object' && typeof item.at === 'number') : [];
  } catch {
    return [];
  }
}

/**
 * Tokens billed by attempts the reply's usage does not cover: rejected replies, attempts before a
 * fallback, every attempt of a failed call. The accepted attempt is skipped only when the reply's usage
 * is present (counting it twice would double it); a call that failed after acceptance (the completion
 * could not be acknowledged) carries no usage, so its accepted attempt is counted here.
 * Each attempt counts its whole prompt: an Anthropic attempt's input_tokens leaves the prompt tokens it read from or
 * wrote to the cache out, so those are added; other backends' input_tokens already include them.
 */
function attemptTokensBeyondUsage(attempts, haveUsage) {
  let input = 0, output = 0;
  for (const attempt of Array.isArray(attempts) ? attempts : []) {
    if (!attempt || (haveUsage && attempt.outcome === 'accepted')) continue;
    input += safeNumber(attempt.input_tokens);
    if (attempt.backend === 'anthropic') input += safeNumber(attempt.cache_read_tokens) + safeNumber(attempt.cache_write_tokens);
    output += safeNumber(attempt.output_tokens);
  }
  return { input, output };
}

/**
 * An entry's input and total tokens with the reply's whole prompt counted, the same basis for every backend:
 * Anthropic's input_tokens leaves the prompt tokens read from or written to its cache out, other backends' prompt
 * counts include them. Stored entries keep each provider's raw counts, so rows written before this rule are
 * corrected the same way; do not also normalise at record time, or Anthropic's cache tokens count twice.
 */
export function entryTokenCounts(entry) {
  const input = safeNumber(entry?.inputTokens);
  const total = safeNumber(entry?.totalTokens);
  if (entry?.provider !== 'anthropic') return { input, total };
  const cached = safeNumber(entry.cacheReadTokens) + safeNumber(entry.cacheWriteTokens);
  return { input: input + cached, total: total + cached };
}

/**
 * A provider transcription that finished: the only kind of entry whose duration and realtime factor describe
 * transcription. A local cache hit's time is hashing the file and reading the browser cache, and a failed attempt
 * transcribed nothing. Checked at record, summary and display time, so rows stored before this rule are covered too.
 */
export function isMeasuredTranscription(entry) {
  return entry?.kind === 'stt' && !entry.cacheHit && entry.outcome !== 'error';
}

export function recordSitesCostEntry({
  provider,
  model,
  usage = null,
  attempts = null,
  kind = 'map',
  conversationId = '',
  requestId = '',
  ttftMs = null,
  durationMs = null,
  outcome = 'ok',
  errorCode = null,
  nodes = null,
  coveragePct = null,
  audioSeconds = null,
  cacheHit = false,
} = {}) {
  try {
    const extra = attemptTokensBeyondUsage(attempts, usage != null);
    const replyInput = safeNumber(usage?.input_tokens);
    const replyOutput = safeNumber(usage?.output_tokens);
    const inputTokens = replyInput + extra.input;
    const outputTokens = replyOutput + extra.output;
    const totalTokens = (safeNumber(usage?.total_tokens) || (replyInput + replyOutput)) + extra.input + extra.output;
    const costUsd = optionalNumber(usage?.cost_usd);
    // The Worker's names for the reply's prompt-cache counts (sites/openRouter.js extractResponseUsage).
    const cacheReadTokens = safeNumber(usage?.cache_read_tokens);
    const cacheWriteTokens = safeNumber(usage?.cache_write_tokens);
    // The reply's whole prompt: Anthropic's input_tokens leaves cached tokens out, other backends' include them.
    const promptTokens = String(provider) === 'anthropic' ? replyInput + cacheReadTokens + cacheWriteTokens : replyInput;
    const cleanDuration = optionalNumber(durationMs);
    const cleanTtft = optionalNumber(ttftMs);
    const cleanAudio = optionalNumber(audioSeconds);
    const genSec = cleanDuration != null ? Math.max(0.05, (cleanDuration - (cleanTtft ?? 0)) / 1000) : null;
    const tokensPerSec = replyOutput > 0 && genSec ? Math.round((replyOutput / genSec) * 10) / 10 : null;
    const measured = isMeasuredTranscription({ kind: String(kind || 'map'), cacheHit, outcome });
    const speedFactor = measured && cleanAudio != null && cleanDuration != null && cleanDuration > 50
      ? Math.round((cleanAudio / (cleanDuration / 1000)) * 10) / 10
      : null;
    const entry = {
      id: requestId || crypto.randomUUID(),
      at: Date.now(),
      provider: String(provider || 'unknown'),
      model: String(model || 'unknown'),
      kind: String(kind || 'map'),
      ...(conversationId ? { conversationId: String(conversationId).slice(0, 120) } : {}),
      outcome: outcome === 'error' ? 'error' : 'ok',
      ...(errorCode ? { errorCode: String(errorCode).slice(0, 60) } : {}),
      inputTokens,
      outputTokens,
      totalTokens,
      ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
      ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
      ...(usage != null ? { promptTokens } : {}),
      costUsd,
      // The provider reports cost only for the accepted reply: it is the whole call's cost only if nothing else was billed.
      ...(costUsd != null && (extra.input || extra.output) ? { costPartial: true } : {}),
      ttftMs: cleanTtft != null ? Math.round(cleanTtft) : null,
      durationMs: cleanDuration != null ? Math.round(cleanDuration) : null,
      tokensPerSec,
      nodes: optionalNumber(nodes),
      coveragePct: optionalNumber(coveragePct),
      ...(cleanAudio != null ? { audioSeconds: Math.round(cleanAudio * 10) / 10 } : {}),
      ...(speedFactor != null ? { speedFactor } : {}),
      ...(cacheHit ? { cacheHit: true } : {}),
    };
    const next = [entry, ...readSitesCostEntries()].slice(0, MAX_ENTRIES);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return entry;
  } catch {
    return null;
  }
}

export function clearSitesCostEntries() {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore storage errors */ }
}

const RANGE_MS = {
  '1d': 24 * 3600 * 1000,
  '7d': 7 * 24 * 3600 * 1000,
  '30d': 30 * 24 * 3600 * 1000,
  all: null,
};

function avg(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/**
 * A conversation's call time from each call's [startAt, at] interval: spanMs from the first call's start to the
 * last call's end, and busyMs with at least one call running, so calls that overlapped count once. A call with no
 * duration is a point at its end. Both cover only the stages in the selected range.
 */
function callTiming(stages) {
  const intervals = stages.map(stage => [stage.startAt, stage.at]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let busyMs = 0;
  let open = null;
  for (const [start, end] of intervals) {
    if (open && start <= open[1]) {
      open[1] = Math.max(open[1], end);
    } else {
      if (open) busyMs += open[1] - open[0];
      open = [start, end];
    }
  }
  if (open) busyMs += open[1] - open[0];
  const spanMs = intervals.length ? Math.max(...intervals.map(([, end]) => end)) - intervals[0][0] : 0;
  return { spanMs, busyMs };
}

export function summarizeSitesCosts(entries, timeRange = '7d', now = Date.now()) {
  const windowMs = RANGE_MS[timeRange] ?? null;
  const filtered = windowMs == null ? entries : entries.filter(e => now - e.at <= windowMs);
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let promptTokens = 0;
  let reportedCostUsd = 0;
  let hasReportedCost = false;
  let costReportedCalls = 0;
  let okCount = 0;
  let errorCount = 0;
  let sttCalls = 0;
  let sttCacheHits = 0;
  const durations = [];
  const ttfts = [];
  const speeds = [];
  const coverages = [];
  const sttDurations = [];
  const sttSpeeds = [];
  const byModel = new Map();
  const byConversation = new Map();

  for (const entry of filtered) {
    const isError = entry.outcome === 'error';
    if (isError) errorCount += 1; else okCount += 1;
    const tokens = entryTokenCounts(entry);
    inputTokens += tokens.input;
    outputTokens += safeNumber(entry.outputTokens);
    totalTokens += tokens.total;
    cacheReadTokens += safeNumber(entry.cacheReadTokens);
    cacheWriteTokens += safeNumber(entry.cacheWriteTokens);
    promptTokens += safeNumber(entry.promptTokens);
    if (entry.costUsd != null) { reportedCostUsd += entry.costUsd; hasReportedCost = true; }
    if (entry.costUsd != null && !entry.costPartial) costReportedCalls += 1;
    if (entry.durationMs != null) durations.push(entry.durationMs);
    if (entry.ttftMs != null) ttfts.push(entry.ttftMs);
    if (entry.tokensPerSec != null) speeds.push(entry.tokensPerSec);
    if (entry.coveragePct != null) coverages.push(entry.coveragePct);
    if (entry.kind === 'stt') {
      sttCalls += 1;
      if (entry.cacheHit) sttCacheHits += 1;
      if (isMeasuredTranscription(entry)) {
        if (entry.durationMs != null) sttDurations.push(entry.durationMs);
        if (entry.speedFactor != null) sttSpeeds.push(entry.speedFactor);
      }
    }
    if (entry.conversationId) {
      const wf = byConversation.get(entry.conversationId) || {
        conversationId: entry.conversationId,
        lastAt: entry.at,
        totalCostUsd: 0,
        hasCost: false,
        stages: [],
      };
      wf.lastAt = Math.max(wf.lastAt, entry.at);
      if (entry.costUsd != null) { wf.totalCostUsd += entry.costUsd; wf.hasCost = true; }
      wf.stages.push({
        kind: entry.kind,
        provider: entry.provider,
        model: entry.model,
        durationMs: entry.durationMs,
        outcome: entry.outcome,
        errorCode: entry.errorCode ?? null,
        cacheHit: Boolean(entry.cacheHit),
        speedFactor: isMeasuredTranscription(entry) ? entry.speedFactor ?? null : null,
        // Every caller records a call when it ends, with durationMs = end - start, so it ran over [startAt, at].
        startAt: entry.at - safeNumber(entry.durationMs),
        at: entry.at,
      });
      byConversation.set(entry.conversationId, wf);
    }

    const key = `${entry.provider}::${entry.model}`;
    const bucket = byModel.get(key) || {
      provider: entry.provider,
      model: entry.model,
      calls: 0,
      okCalls: 0,
      errorCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      hasCost: false,
      durations: [],
      ttfts: [],
      speeds: [],
    };
    bucket.calls += 1;
    if (isError) bucket.errorCalls += 1; else bucket.okCalls += 1;
    bucket.inputTokens += tokens.input;
    bucket.outputTokens += safeNumber(entry.outputTokens);
    bucket.totalTokens += tokens.total;
    if (entry.costUsd != null) { bucket.costUsd += entry.costUsd; bucket.hasCost = true; }
    if (entry.durationMs != null) bucket.durations.push(entry.durationMs);
    if (entry.ttftMs != null) bucket.ttfts.push(entry.ttftMs);
    if (entry.tokensPerSec != null) bucket.speeds.push(entry.tokensPerSec);
    byModel.set(key, bucket);
  }

  const models = [...byModel.values()]
    .map(b => ({
      provider: b.provider,
      model: b.model,
      calls: b.calls,
      okCalls: b.okCalls,
      errorCalls: b.errorCalls,
      inputTokens: b.inputTokens,
      outputTokens: b.outputTokens,
      totalTokens: b.totalTokens,
      costUsd: b.costUsd,
      hasCost: b.hasCost,
      avgDurationMs: avg(b.durations),
      avgTtftMs: avg(b.ttfts),
      avgTokensPerSec: avg(b.speeds),
    }))
    .sort((a, b) => b.calls - a.calls || b.totalTokens - a.totalTokens);

  const waterfalls = [...byConversation.values()]
    .map(wf => ({ ...wf, ...callTiming(wf.stages), stages: wf.stages.sort((a, b) => a.startAt - b.startAt || a.at - b.at) }))
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, 10);

  return {
    calls: filtered.length,
    okCount,
    errorCount,
    successRatePct: filtered.length ? Math.round((okCount / filtered.length) * 100) : null,
    inputTokens,
    outputTokens,
    totalTokens,
    cacheReadTokens,
    cacheWriteTokens,
    // Share of the prompt tokens of calls that reported usage that were read from the provider's cache.
    cacheHitRatePct: promptTokens > 0 && cacheReadTokens > 0 ? Math.round((cacheReadTokens / promptTokens) * 100) : null,
    sttCalls,
    sttCacheHits,
    avgSttDurationMs: avg(sttDurations),
    avgSttSpeedFactor: avg(sttSpeeds),
    reportedCostUsd,
    hasReportedCost,
    // Calls whose whole cost the provider reported; reportedCostUsd is a lower bound when this is below calls.
    costReportedCalls,
    avgDurationMs: avg(durations),
    avgTtftMs: avg(ttfts),
    avgTokensPerSec: avg(speeds),
    avgCoveragePct: avg(coverages),
    models,
    waterfalls,
    recent: filtered.slice(0, 50),
  };
}
