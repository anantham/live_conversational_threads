// @vitest-environment node
// Test intent (browser cost ledger for Sites generation; synthetic network and fixtures only):
// - every billed attempt counts toward a call's tokens: rejected and fallen-back attempts too, on success and on failure;
// - the accepted attempt is counted once, through the reply's usage;
// - a provider cost is complete only when it covers every billed attempt;
// - an aborted streamed generation is a cancellation, never a failed call in the ledger;
// - a streamed reply larger than the JSON reply bound is refused;
// - only a finished provider transcription has a transcription duration and realtime factor, not a local cache hit
//   or a failed attempt, including rows stored before that rule;
// - a conversation's call time comes from each call's interval: overlapping calls count once, stages run in start
//   order, and a failed stage keeps its provider and error code;
// - input and total token figures count every backend's whole prompt (Anthropic's cache reads and writes added,
//   other backends' prompt counts as reported), for replies and rejected attempts; stored rows stay raw.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditRecordingMap, extractEpistemicMap, generateOrderedRecordingMap, verifyFactualClaim } from './openRouterClient.js';
import { createRecordingThreads } from './recordingThreads.js';
import { readSitesCostEntries, recordSitesCostEntry, summarizeSitesCosts } from './sitesCostStore.js';

const source = { recordingId: 'fixture-cost', startedAt: 1_790_000_000_000, complete: true,
  finalTokens: [{ text: 'Synthetic words.', speaker: 'fixture-speaker', startMs: 0, endMs: 1200 }] };
const graph = { nodes: [{ id: 'fixture-moment', node_name: 'Synthetic moment', semantic_level: 1, semantic_type: 'chunk',
  source_ref: { utterance_ids: ['utterance-0001'] }, source_excerpt: 'Synthetic words.' }], edges: [] };
const route = { backend: 'anthropic' };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const rejected = { backend: 'anthropic', task: 'map', outcome: 'rejected', stage: 'choice_finish', stop_reason: 'max_tokens',
  input_tokens: 1000, output_tokens: 8192 };
const accepted = { backend: 'anthropic', task: 'map', outcome: 'accepted', input_tokens: 1000, output_tokens: 400 };

function memoryStorage() {
  const items = new Map();
  return { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)),
    removeItem: key => items.delete(key), clear: () => items.clear() };
}
beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('cost ledger entries count every billed attempt', () => {
  it('adds rejected attempts to the accepted reply usage without counting the accepted attempt twice', () => {
    const entry = recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture',
      usage: { input_tokens: 1000, output_tokens: 400, total_tokens: 1400 }, attempts: [rejected, accepted] });
    expect(entry).toMatchObject({ inputTokens: 2000, outputTokens: 8592, totalTokens: 10_592 });
  });

  it('counts attempt tokens when a failed call has no reply usage', () => {
    const entry = recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture', outcome: 'error', attempts: [rejected] });
    expect(entry).toMatchObject({ inputTokens: 1000, outputTokens: 8192, totalTokens: 9192 });
  });

  it('counts the accepted attempt when the call failed after acceptance and carries no reply usage', () => {
    const entry = recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture', outcome: 'error', errorCode: 'completion_unknown',
      attempts: [rejected, accepted] });
    expect(entry).toMatchObject({ inputTokens: 2000, outputTokens: 8592, totalTokens: 10_592 });
  });

  it('marks a provider cost incomplete when an earlier billed attempt has no reported cost', () => {
    recordSitesCostEntry({ provider: 'openrouter', model: 'fixture/a', usage: { input_tokens: 10, output_tokens: 5, cost_usd: 0.01 } });
    recordSitesCostEntry({ provider: 'openrouter', model: 'fixture/a', usage: { input_tokens: 10, output_tokens: 5, cost_usd: 0.02 },
      attempts: [{ ...rejected, backend: 'openrouter' }, { ...accepted, backend: 'openrouter' }] });
    recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture', usage: { input_tokens: 10, output_tokens: 5 } });
    const summary = summarizeSitesCosts(readSitesCostEntries(), 'all');
    expect(summary).toMatchObject({ calls: 3, costReportedCalls: 1, reportedCostUsd: 0.03 });
  });
});

describe('Sites generation calls record billed tokens on success and failure', () => {
  const failure = { code: 'invalid_completion', error: 'synthetic', stop_reason: 'max_tokens', attempts: [rejected] };

  it('records rejected-then-accepted map attempts', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ request_id: '00000000-0000-4000-8000-000000000001', backend: 'anthropic',
      model: 'claude-fixture', artifact: createRecordingThreads({ ...source, graph }).bundle,
      usage: { input_tokens: 1000, output_tokens: 400, total_tokens: 1400 }, attempts: [rejected, accepted] })));
    await generateOrderedRecordingMap(source, new AbortController().signal, [route], undefined);
    expect(readSitesCostEntries()).toMatchObject([{ kind: 'map', outcome: 'ok', inputTokens: 2000, outputTokens: 8592 }]);
  });

  it('records the billed tokens of a failed map call', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(failure, 502)));
    await expect(generateOrderedRecordingMap(source, new AbortController().signal, [route], undefined)).rejects.toMatchObject({ code: 'invalid_completion' });
    expect(readSitesCostEntries()).toMatchObject([{ kind: 'map', outcome: 'error', inputTokens: 1000, outputTokens: 8192 }]);
  });

  it.each([
    ['audit', signal => auditRecordingMap(source, signal, route, [])],
    ['epistemic', signal => extractEpistemicMap(source, signal, [route], [])],
    ['fact_check', signal => verifyFactualClaim('Synthetic claim.', signal, [route])],
  ])('records the billed tokens of a failed %s call', async (kind, call) => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ...failure, attempts: [{ ...rejected, task: kind }] }, 502)));
    await expect(call(new AbortController().signal)).rejects.toMatchObject({ code: 'invalid_completion' });
    expect(readSitesCostEntries()).toMatchObject([{ kind, outcome: 'error', inputTokens: 1000, outputTokens: 8192 }]);
  });

  it('records the rejected attempt that preceded an accepted audit', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ request_id: 'fixture-audit', task: 'audit', backend: 'anthropic', model: 'claude-fixture',
      findings: [], usage: { input_tokens: 1000, output_tokens: 400, total_tokens: 1400 }, attempts: [rejected, accepted] })));
    await auditRecordingMap(source, new AbortController().signal, route, []);
    expect(readSitesCostEntries()).toMatchObject([{ kind: 'audit', outcome: 'ok', inputTokens: 2000, outputTokens: 8592 }]);
  });
});

// 2026-11-29 merge of codex/anthropic-sites: the browser read cache counts under names the Worker never
// sends (it sends cache_read_tokens / cache_write_tokens), and rated hits as read / (input + read), which
// is right only for Anthropic: its input_tokens leaves cached prompt tokens out, other backends' include them.
describe('cache use, speed and conversation timing in the cost ledger', () => {
  it('reads the cache counts the Worker sends and rates hits over each backend\'s whole prompt', () => {
    const anthropicHit = recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture',
      usage: { input_tokens: 200, output_tokens: 50, total_tokens: 250, cache_read_tokens: 600, cache_write_tokens: 200 } });
    expect(anthropicHit).toMatchObject({ cacheReadTokens: 600, cacheWriteTokens: 200, promptTokens: 1000 });
    recordSitesCostEntry({ provider: 'openrouter', model: 'fixture/a',
      usage: { input_tokens: 1000, output_tokens: 50, total_tokens: 1050, cache_read_tokens: 400 } });
    recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture', usage: { input_tokens: 1000, output_tokens: 50 } });
    const summary = summarizeSitesCosts(readSitesCostEntries(), 'all');
    // 1000 of 3000 prompt tokens came from the cache: (200 + 600 + 200) + 1000 + 1000.
    expect(summary).toMatchObject({ cacheReadTokens: 1000, cacheWriteTokens: 200, cacheHitRatePct: 33 });
  });

  // Review finding F6 (2026-11-29): raw sums mixed Anthropic's cache-exclusive prompt counts with other backends'
  // whole-prompt counts, so "in" and the totals matched neither. Every figure now counts each backend's whole prompt.
  it('counts every backend\'s whole prompt in the input and total token figures, keeping stored rows raw', () => {
    recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture',
      usage: { input_tokens: 200, output_tokens: 50, total_tokens: 250, cache_read_tokens: 800 } });
    recordSitesCostEntry({ provider: 'openrouter', model: 'fixture/a',
      usage: { input_tokens: 1000, output_tokens: 50, total_tokens: 1050, cache_read_tokens: 200 } });
    recordSitesCostEntry({ provider: 'anthropic', model: 'claude-write',
      usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150, cache_write_tokens: 900 } });
    // The ledger keeps each provider's own counts, so rows stored before this rule are corrected the same way on read.
    expect(readSitesCostEntries().find(entry => entry.model === 'claude-fixture')).toMatchObject({ inputTokens: 200, totalTokens: 250 });
    const summary = summarizeSitesCosts(readSitesCostEntries(), 'all');
    // Three 1,000-token prompts and 150 output tokens.
    expect(summary).toMatchObject({ inputTokens: 3000, outputTokens: 150, totalTokens: 3150, cacheReadTokens: 1000, cacheHitRatePct: 33 });
    for (const model of ['claude-fixture', 'fixture/a', 'claude-write']) {
      expect(summary.models.find(item => item.model === model)).toMatchObject({ inputTokens: 1000, totalTokens: 1050 });
    }
  });

  it('counts a rejected Anthropic attempt\'s cached prompt tokens too, and adds none for another backend', () => {
    recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture',
      usage: { input_tokens: 200, output_tokens: 50, total_tokens: 250, cache_read_tokens: 800 },
      attempts: [{ backend: 'anthropic', outcome: 'rejected', input_tokens: 100, output_tokens: 8192, cache_read_tokens: 600, cache_write_tokens: 300 },
        { backend: 'anthropic', outcome: 'accepted', input_tokens: 200, output_tokens: 50, cache_read_tokens: 800 }] });
    recordSitesCostEntry({ provider: 'openrouter', model: 'fixture/a',
      usage: { input_tokens: 1000, output_tokens: 50, total_tokens: 1050 },
      attempts: [{ backend: 'openrouter', outcome: 'rejected', input_tokens: 1000, output_tokens: 8192, cache_read_tokens: 200 },
        { backend: 'openrouter', outcome: 'accepted', input_tokens: 1000, output_tokens: 50 }] });
    const summary = summarizeSitesCosts(readSitesCostEntries(), 'all');
    // Each call billed two 1,000-token prompts: the rejected attempt's and the accepted reply's.
    for (const model of ['claude-fixture', 'fixture/a']) {
      expect(summary.models.find(item => item.model === model)).toMatchObject({ inputTokens: 2000, outputTokens: 8242, totalTokens: 10_242 });
    }
  });

  it('records a map call\'s cache reads and its conversation from the Worker reply', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ request_id: '00000000-0000-4000-8000-000000000002', backend: 'anthropic',
      model: 'claude-fixture', artifact: createRecordingThreads({ ...source, graph }).bundle,
      usage: { input_tokens: 100, output_tokens: 40, total_tokens: 140, cache_read_tokens: 900 } })));
    await generateOrderedRecordingMap(source, new AbortController().signal, [route], undefined);
    expect(readSitesCostEntries()).toMatchObject([{ kind: 'map', conversationId: 'fixture-cost', cacheReadTokens: 900, promptTokens: 1000 }]);
  });

  it('groups a conversation\'s stages in time order with transcription speed', () => {
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_790_000_000_000);
    recordSitesCostEntry({ provider: 'm5_tailnet', model: 'm5_tailnet', kind: 'stt', conversationId: 'fixture-c1', durationMs: 10_000, audioSeconds: 120 });
    now.mockReturnValue(1_790_000_005_000);
    recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture', kind: 'map', conversationId: 'fixture-c1', durationMs: 4000,
      usage: { input_tokens: 10, output_tokens: 5, cost_usd: 0.01 } });
    recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture', kind: 'map', durationMs: 1000 });
    const summary = summarizeSitesCosts(readSitesCostEntries(), 'all', 1_790_000_010_000);
    expect(summary.waterfalls).toHaveLength(1);
    // The transcription ran over [-10 s, 0 s] and the map over [1 s, 5 s].
    expect(summary.waterfalls[0]).toMatchObject({ conversationId: 'fixture-c1', spanMs: 15_000, busyMs: 14_000, totalCostUsd: 0.01, hasCost: true });
    expect(summary.waterfalls[0]).not.toHaveProperty('totalDurationMs');
    expect(summary.waterfalls[0].stages.map(stage => [stage.kind, stage.speedFactor])).toEqual([['stt', 12], ['map', null]]);
    expect(summary).toMatchObject({ sttCalls: 1, avgSttSpeedFactor: 12 });
  });

  // Review finding F2 (2026-11-29): a conversation's calls overlap (a live map runs during transcription), so
  // their durations cannot be summed. Every caller records a call when it ends: it ran over [at - durationMs, at].
  it('measures a conversation\'s calls from their intervals, counting overlapping time once, in start order', () => {
    const T0 = 1_790_000_000_000;
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(T0 + 32_000); // a live map over [20 s, 32 s], inside the transcription
    recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture', kind: 'map', conversationId: 'fixture-ov', durationMs: 12_000 });
    now.mockReturnValue(T0 + 60_000); // the transcription over [0 s, 60 s]
    recordSitesCostEntry({ provider: 'm5_tailnet', model: 'm5_tailnet', kind: 'stt', conversationId: 'fixture-ov', durationMs: 60_000, audioSeconds: 600 });
    now.mockReturnValue(T0 + 80_000); // the final map over [66 s, 80 s]
    recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture', kind: 'map', conversationId: 'fixture-ov', durationMs: 14_000 });
    const wf = summarizeSitesCosts(readSitesCostEntries(), 'all', T0 + 90_000).waterfalls[0];
    // A sum of durations would say 86 s.
    expect(wf).toMatchObject({ conversationId: 'fixture-ov', spanMs: 80_000, busyMs: 74_000 });
    expect(wf.stages.map(stage => stage.kind)).toEqual(['stt', 'map', 'map']);
  });

  it('keeps a failed call\'s provider and error code on its stage, and a call with no duration adds no running time', () => {
    const T0 = 1_790_000_000_000;
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(T0 + 5000);
    recordSitesCostEntry({ provider: 'fixture-stt-a', model: 'fixture-stt-a', kind: 'stt', conversationId: 'fixture-err', durationMs: 5000,
      outcome: 'error', errorCode: 'stt_failed' });
    now.mockReturnValue(T0 + 65_000);
    recordSitesCostEntry({ provider: 'fixture-stt-b', model: 'fixture-stt-b', kind: 'stt', conversationId: 'fixture-err', durationMs: 60_000 });
    now.mockReturnValue(T0 + 70_000);
    recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture', kind: 'map', conversationId: 'fixture-err' });
    const wf = summarizeSitesCosts(readSitesCostEntries(), 'all', T0 + 90_000).waterfalls[0];
    expect(wf.stages).toMatchObject([
      { kind: 'stt', provider: 'fixture-stt-a', outcome: 'error', errorCode: 'stt_failed' },
      { kind: 'stt', provider: 'fixture-stt-b', outcome: 'ok', errorCode: null },
      { kind: 'map', durationMs: null },
    ]);
    expect(wf).toMatchObject({ spanMs: 70_000, busyMs: 65_000 });
  });

  // Review finding F1 (2026-11-29): a cache hit's time is hashing the file and reading the browser cache, and a
  // failed attempt transcribed nothing, so neither is a transcription duration or a realtime factor.
  it('gives a local cache hit and a failed attempt no transcription speed and leaves them out of the STT averages', () => {
    recordSitesCostEntry({ provider: 'm5_tailnet', model: 'm5_tailnet', kind: 'stt', conversationId: 'fixture-c1', durationMs: 60_000, audioSeconds: 600 });
    const hit = recordSitesCostEntry({ provider: 'm5_tailnet', model: 'audio-cache', kind: 'stt', conversationId: 'fixture-c2', durationMs: 200,
      audioSeconds: 600, cacheHit: true });
    recordSitesCostEntry({ provider: 'openai', model: 'openai', kind: 'stt', conversationId: 'fixture-c3', durationMs: 30_000,
      outcome: 'error', errorCode: 'timeout' });
    expect(hit).toMatchObject({ audioSeconds: 600, durationMs: 200, cacheHit: true });
    expect(hit.speedFactor).toBeUndefined();
    // A realtime factor describes transcription only, even if some other call is given the audio length.
    const map = recordSitesCostEntry({ provider: 'anthropic', model: 'claude-fixture', kind: 'map', durationMs: 4000, audioSeconds: 600 });
    expect(map.speedFactor).toBeUndefined();
    const summary = summarizeSitesCosts(readSitesCostEntries(), 'all');
    // Calls still count every attempt and hit; only the speed and duration averages are limited to real transcriptions.
    expect(summary).toMatchObject({ sttCalls: 3, sttCacheHits: 1, avgSttDurationMs: 60_000, avgSttSpeedFactor: 10 });
    expect(summary.waterfalls.find(wf => wf.conversationId === 'fixture-c2').stages[0]).toMatchObject({ cacheHit: true, speedFactor: null });
  });

  it('ignores the transcription speed stored on a cache-hit row written before the fix', () => {
    localStorage.setItem('lct.sites.cost-ledger.v1', JSON.stringify([
      { id: 'fixture-hit', at: 2, provider: 'm5_tailnet', model: 'audio-cache', kind: 'stt', conversationId: 'fixture-c2', outcome: 'ok',
        durationMs: 200, audioSeconds: 600, speedFactor: 3000, cacheHit: true },
      { id: 'fixture-real', at: 1, provider: 'm5_tailnet', model: 'm5_tailnet', kind: 'stt', conversationId: 'fixture-c1', outcome: 'ok',
        durationMs: 60_000, audioSeconds: 600, speedFactor: 10 },
    ]));
    const summary = summarizeSitesCosts(readSitesCostEntries(), 'all');
    expect(summary).toMatchObject({ sttCalls: 2, sttCacheHits: 1, avgSttDurationMs: 60_000, avgSttSpeedFactor: 10 });
    expect(summary.waterfalls.find(wf => wf.conversationId === 'fixture-c2').stages[0].speedFactor).toBeNull();
    expect(summary.waterfalls.find(wf => wf.conversationId === 'fixture-c1').stages[0].speedFactor).toBe(10);
  });
});

describe('streamed generation in the browser', () => {
  const sseResponse = (start) => new Response(new ReadableStream({ start }), { headers: { 'content-type': 'text/event-stream' } });
  const block = (event, data) => new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  it('rejects as aborted, and records no failed call, when the user cancels mid-stream', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(controller => controller.enqueue(block('stage', { stage: 'admitted' })))));
    const aborter = new AbortController();
    const pending = generateOrderedRecordingMap(source, aborter.signal, [route], undefined,
      { onEvent: () => queueMicrotask(() => aborter.abort()) });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(readSitesCostEntries()).toEqual([]);
  });

  it('refuses a streamed event larger than the JSON reply bound', async () => {
    const huge = 'x'.repeat(2 * 1024 * 1024 + 4096);
    const valid = { request_id: '00000000-0000-4000-8000-000000000001', backend: 'anthropic', model: 'claude-fixture',
      artifact: createRecordingThreads({ ...source, graph }).bundle };
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(controller => {
      controller.enqueue(block('complete', { ...valid, unused: huge })); controller.close();
    })));
    await expect(generateOrderedRecordingMap(source, new AbortController().signal, [route], undefined, { onEvent: () => {} }))
      .rejects.toThrow(/unreadable or oversized/);
  });

  it('names a dropped connection mid-stream instead of surfacing a bare network error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(controller => {
      controller.enqueue(block('stage', { stage: 'admitted' })); controller.error(new TypeError('network error'));
    })));
    await expect(generateOrderedRecordingMap(source, new AbortController().signal, [route], undefined, { onEvent: () => {} }))
      .rejects.toMatchObject({ code: 'stream_interrupted' });
  });
});
