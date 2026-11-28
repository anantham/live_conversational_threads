// @vitest-environment node
// Test intent (which conversation a Sites call is filed under in the browser cost ledger; synthetic network and fixtures only):
// - an audit or a fact-check filed with a conversation id records that id, on success and on failure, so it joins that
//   conversation's waterfall (2026-11-29 review, N3: both recorded no id, so they appeared in no waterfall);
// - a map call files under an explicit conversation id when one is given, even though its source carries a segment's
//   id (detail calls do), and under its source's id when none is given;
// - the conversation id is local to the ledger: it never enters a request body or header, and the bodies keep exactly
//   their keys (a fact-check sends only the claim and a placeholder source).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditRecordingMap, generateOrderedRecordingMap, verifyFactualClaim } from './openRouterClient.js';
import { createRecordingThreads } from './recordingThreads.js';
import { readSitesCostEntries, recordSitesCostEntry, summarizeSitesCosts } from './sitesCostStore.js';

const segment = { recordingId: 'fixture-c1-s1', startedAt: 1_790_000_000_000, complete: true,
  finalTokens: [{ text: 'Synthetic words.', speaker: 'turn-1', startMs: 0, endMs: 1200 }] };
const graph = { nodes: [{ id: 'fixture-moment', node_name: 'Synthetic moment', semantic_level: 1, semantic_type: 'chunk',
  source_ref: { utterance_ids: ['utterance-0001'] }, source_excerpt: 'Synthetic words.' }], edges: [] };
const route = { backend: 'anthropic' };
const usage = { input_tokens: 100, output_tokens: 40, total_tokens: 140 };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const failure = { code: 'invalid_completion', error: 'synthetic',
  attempts: [{ backend: 'anthropic', outcome: 'rejected', stage: 'content_json', input_tokens: 100, output_tokens: 40 }] };
const replies = {
  map: () => ({ request_id: '00000000-0000-4000-8000-000000000003', backend: 'anthropic', model: 'claude-fixture',
    artifact: createRecordingThreads({ ...segment, graph }).bundle, usage }),
  audit: () => ({ request_id: 'fixture-audit', task: 'audit', backend: 'anthropic', model: 'claude-fixture', findings: [], usage }),
  fact_check: () => ({ request_id: 'fixture-fact-check', task: 'fact_check', backend: 'anthropic', model: 'claude-fixture',
    fact_check: { status: 'supported', note: 'Synthetic note.', sources: [] }, usage }),
};
const calls = {
  map: (signal, options) => generateOrderedRecordingMap(segment, signal, [route], 'Synthetic guidance.',
    { task: 'detail', topics: [{ id: 't1', node_name: 'Synthetic topic', summary: '' }], ...options }),
  audit: (signal, options) => auditRecordingMap(segment, signal, route, [], options),
  fact_check: (signal, options) => verifyFactualClaim('Synthetic claim.', signal, [route], options),
};

function memoryStorage() {
  const items = new Map();
  return { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)),
    removeItem: key => items.delete(key), clear: () => items.clear() };
}
beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the conversation a call is filed under in the cost ledger', () => {
  it.each([
    ['audit', 'ok'], ['audit', 'error'], ['fact_check', 'ok'], ['fact_check', 'error'], ['map', 'ok'], ['map', 'error'],
  ])('files a %s call (%s) under the conversation id it is given', async (kind, outcome) => {
    vi.stubGlobal('fetch', vi.fn(async () => (outcome === 'ok' ? json(replies[kind]()) : json(failure, 502))));
    const pending = calls[kind](new AbortController().signal, { conversationId: 'fixture-c1' });
    if (outcome === 'ok') await pending; else await expect(pending).rejects.toMatchObject({ code: 'invalid_completion' });
    expect(readSitesCostEntries()).toMatchObject([{ kind: kind === 'map' ? 'detail' : kind, outcome, conversationId: 'fixture-c1' }]);
  });

  it('files a map call under its source\'s id when it is given no conversation id', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(replies.map())));
    await calls.map(new AbortController().signal, {});
    expect(readSitesCostEntries()).toMatchObject([{ kind: 'detail', conversationId: 'fixture-c1-s1' }]);
  });

  it('puts transcription, audit and fact-check of one conversation in one waterfall', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => json(replies[JSON.parse(init.body).task]())));
    recordSitesCostEntry({ provider: 'm5_tailnet', model: 'm5_tailnet', kind: 'stt', conversationId: 'fixture-c1', durationMs: 1000 });
    await calls.audit(new AbortController().signal, { conversationId: 'fixture-c1' });
    await calls.fact_check(new AbortController().signal, { conversationId: 'fixture-c1' });
    const { waterfalls } = summarizeSitesCosts(readSitesCostEntries(), 'all');
    expect(waterfalls).toHaveLength(1);
    expect(waterfalls[0].conversationId).toBe('fixture-c1');
    expect(waterfalls[0].stages.map(stage => stage.kind).sort()).toEqual(['audit', 'fact_check', 'stt']);
  });
});

describe('the ledger conversation id stays in the browser', () => {
  // Distinct from the segment id, so finding it anywhere in a request can only mean the ledger id leaked.
  const ledgerId = 'ledger-only-7f3a9c';
  const expectedBody = {
    map: ['source', 'routes', 'guidance', 'task', 'topics'],
    audit: ['source', 'routes', 'task', 'nodes'],
    fact_check: ['source', 'routes', 'task', 'claim'],
  };

  it.each(['map', 'audit', 'fact_check'])('sends a %s request with exactly its keys and without the conversation id', async kind => {
    const fetch = vi.fn(async () => json(replies[kind]()));
    vi.stubGlobal('fetch', fetch);
    await calls[kind](new AbortController().signal, { conversationId: ledgerId });
    // The id was used locally: the call is filed under it.
    expect(readSitesCostEntries()[0].conversationId).toBe(ledgerId);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/cloud/map/generate');
    expect(init.body).not.toContain(ledgerId);
    expect(JSON.stringify(init.headers)).not.toContain(ledgerId);
    expect(Object.keys(init.headers)).toEqual(['Content-Type', 'X-LCT-Map-Consent']);
    const body = JSON.parse(init.body);
    expect(Object.keys(body)).toEqual(expectedBody[kind]);
    if (kind === 'fact_check') {
      expect(Object.keys(body.source)).toEqual(['recordingId', 'startedAt', 'complete', 'finalTokens']);
      expect(body.source.recordingId).toBe('claim-check');
      expect(body.claim).toBe('Synthetic claim.');
    } else {
      expect(body.source).toEqual(segment);
    }
  });

  it('keeps the conversation id out of a streamed map request too', async () => {
    const fetch = vi.fn(async () => json(replies.map()));
    vi.stubGlobal('fetch', fetch);
    await calls.map(new AbortController().signal, { conversationId: ledgerId, onEvent: () => {} });
    expect(readSitesCostEntries()[0].conversationId).toBe(ledgerId);
    const [, init] = fetch.mock.calls[0];
    expect(init.headers).toMatchObject({ Accept: 'text/event-stream' });
    expect(Object.keys(init.headers).sort()).toEqual(['Accept', 'Content-Type', 'X-LCT-Map-Consent']);
    expect(JSON.stringify(init.headers)).not.toContain(ledgerId);
    expect(init.body).not.toContain(ledgerId);
    expect(Object.keys(JSON.parse(init.body))).toEqual(expectedBody.map);
  });
});
