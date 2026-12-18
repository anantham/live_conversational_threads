// @vitest-environment jsdom
// Test intent:
// - Verifies m5_ollama map generation calls POST <bridgeUrl>/api/v1/llm/chat with Bearer auth and stream: false,
//   strips optional code fences, validates through openRouterGeneration.js, and records $0 cost.
// - Verifies generateOrderedRecordingMap falls back from m5_ollama to cloud routes without ever sending
//   m5_ollama or the M5 Bearer token to /api/cloud/map/generate.
// - Verifies mapConsent keys m5_ollama recipients by bridge origin so changing hosts re-asks consent.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions');
});

import { extractJsonText, generateM5OllamaMap, getM5OllamaStatus } from './m5OllamaClient.js';
import { configuredMapRoutes, extractEpistemicMap, verifyFactualClaim, generateOrderedRecordingMap, getOrderedMapStatus } from './openRouterClient.js';
import { mapRecipientNames, mapRecipients, ownKeysOnly } from './mapConsent.js';
import { MAP_PROVIDERS } from './openRouterClient.js';

const BRIDGE = 'https://adityas-macbook-pro.tail4741ad.ts.net:5449';
const TOKEN = 'm5-ollama-secret-token';

const SAMPLE_SOURCE = {
  recordingId: 'rec-m5-ollama-1',
  startedAt: Date.UTC(2026, 11, 16, 10, 0, 0),
  complete: true,
  finalTokens: [
    { text: 'We should wire the M5 Tailscale bridge for iPad playback.', speaker: 'Speaker 1', startMs: 0, endMs: 3000 },
    { text: '\nAgreed, let us also add Wake Lock and SraVaani Malayalam support.', speaker: 'Speaker 2', startMs: 3100, endMs: 6500 },
  ],
};

const VALID_MAP_JSON = JSON.stringify({
  hierarchy_format: 'tiered-ranges-v3',
  metadata: {
    conversation_title: 'M5 Bridge Plan',
    executive_summary: 'Agreement to connect the M5 Tailscale bridge with Wake Lock and SraVaani.',
  },
  nodes: [
    {
      id: 'c1',
      semantic_level: 1,
      semantic_type: 'chunk',
      node_name: 'Bridge and iPad features',
      summary: 'Speakers agree to wire the M5 bridge, Wake Lock, and Malayalam STT.',
      source_range: { from: 'utterance-0001', to: 'utterance-0002' },
      parent_id: { semantic_level: 3, id: 't1' },
      secondary_parent_ids: [],
      thread_id: null,
    },
    {
      id: 't1',
      semantic_level: 3,
      semantic_type: 'topic',
      node_name: 'M5 Tailscale Bridge',
      summary: 'Wiring the M5 Tailscale bridge for iPad usage.',
      source_range: null,
      parent_id: null,
      secondary_parent_ids: [],
      thread_id: null,
    },
  ],
  edges: [],
  conversation_threads: [],
});

beforeEach(() => { localStorage.clear(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('m5OllamaClient and ordered map routing', () => {
  it('strips optional markdown fences around JSON completions', () => {
    expect(extractJsonText('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(extractJsonText('  {"a":1}  ')).toBe('{"a":1}');
  });

  it('checks M5 Ollama status via /health and /api/v1/llm/models with Bearer auth', async () => {
    const fetchImpl = vi.fn(async (url, init) => {
      expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
      if (url === `${BRIDGE}/health`) {
        return Response.json({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true, defaultModel: 'qwen3:14b' });
      }
      if (url === `${BRIDGE}/api/v1/llm/models`) {
        return Response.json({ ok: true, defaultModel: 'qwen3:14b', models: ['qwen3:14b'] });
      }
      return new Response('not found', { status: 404 });
    });
    const status = await getM5OllamaStatus(undefined, { backend: 'm5_ollama', bridgeUrl: BRIDGE, key: TOKEN }, { fetchImpl });
    expect(status).toMatchObject({ enabled: true, available: true, defaultModel: 'qwen3:14b' });
  });

  it('generates a validated .threads map directly via POST <bridgeUrl>/api/v1/llm/chat', async () => {
    const fetchImpl = vi.fn(async (url, init) => {
      expect(url).toBe(`${BRIDGE}/api/v1/llm/chat`);
      expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
      const body = JSON.parse(init.body);
      expect(body.stream).toBe(false);
      expect(body.model).toBe('qwen3:14b');
      return Response.json({
        model: 'qwen3:14b',
        choices: [{ message: { role: 'assistant', content: `\`\`\`json\n${VALID_MAP_JSON}\n\`\`\`` } }],
        usage: { prompt_tokens: 120, completion_tokens: 240 },
      });
    });

    const res = await generateM5OllamaMap(
      SAMPLE_SOURCE,
      undefined,
      { backend: 'm5_ollama', bridgeUrl: BRIDGE, key: TOKEN, model: 'qwen3:14b' },
      '',
      {},
      { fetchImpl },
    );
    expect(res.backend).toBe('m5_ollama');
    expect(res.model).toBe('qwen3:14b');
    expect(res.bundle.conversation_title).toBe('M5 Bridge Plan');
    expect(res.bundle.graph_data.length).toBeGreaterThanOrEqual(2);
    expect(res.usage.cost_usd).toBe(0);
  });

  it('falls back from m5_ollama to cloud routes without ever leaking m5_ollama or its Bearer token to /api/cloud/map/generate', async () => {
    const cloudBodies = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (url === `${BRIDGE}/api/v1/llm/chat`) {
        return Response.json({ error: 'token refused' }, { status: 401 });
      }
      if (url === '/api/cloud/map/generate') {
        cloudBodies.push(init.body);
        return Response.json({ error: 'fallback failed' }, { status: 503 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));

    const routes = configuredMapRoutes({
      credentialsReady: true,
      preferences: {
        talkMapBridgeUrl: BRIDGE,
        mapChain: [
          { backend: 'm5_ollama', model: 'qwen3:14b' },
          { backend: 'openrouter', model: '' },
        ],
      },
      keys: { talkmap_bridge: TOKEN },
    });

    await expect(generateOrderedRecordingMap(SAMPLE_SOURCE, undefined, routes, '')).rejects.toThrow();
    expect(cloudBodies).toHaveLength(1);
    expect(cloudBodies[0]).not.toContain('m5_ollama');
    expect(cloudBodies[0]).not.toContain(TOKEN);
  });

  it('handles standalone m5_ollama in getOrderedMapStatus without calling /api/cloud/map/status', async () => {
    const urls = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      urls.push(url);
      if (url === `${BRIDGE}/health`) {
        return Response.json({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true });
      }
      if (url === `${BRIDGE}/api/v1/llm/models`) {
        return Response.json({ ok: true, defaultModel: 'qwen3:14b', models: ['qwen3:14b'] });
      }
      throw new Error(`Unexpected URL ${url}`);
    }));
    const status = await getOrderedMapStatus(undefined, [{ backend: 'm5_ollama', bridgeUrl: BRIDGE, key: TOKEN }]);
    expect(status).toMatchObject({ enabled: true, available: true, models: ['M5 Ollama · qwen3:14b'] });
    expect(urls.some(u => String(u).includes('/api/cloud/map/status'))).toBe(false);
  });

  it('keys mapConsent for m5_ollama by bridge origin and marks authenticated m5_ollama as own-key', () => {
    const r1 = [{ backend: 'm5_ollama', bridgeUrl: BRIDGE, key: TOKEN }];
    const r2 = [{ backend: 'm5_ollama', bridgeUrl: 'https://other-mac.tail4741ad.ts.net:5449', key: TOKEN }];
    expect(ownKeysOnly(r1)).toBe(true);
    expect(ownKeysOnly([{ backend: 'm5_ollama', bridgeUrl: BRIDGE }])).toBe(false);
    expect(mapRecipients(r1)).not.toEqual(mapRecipients(r2));
    expect(mapRecipientNames(r1, MAP_PROVIDERS)).toContain('adityas-macbook-pro.tail4741ad.ts.net:5449');
  });
});

describe('uncertain replies stop mixed route orders', () => {
  const m5 = { backend: 'm5_ollama', bridgeUrl: BRIDGE, key: TOKEN };
  const cloud = { backend: 'openrouter' };
  it.each([
    ['map', routes => generateOrderedRecordingMap(SAMPLE_SOURCE, undefined, routes, '')],
    ['epistemic', routes => extractEpistemicMap(SAMPLE_SOURCE, undefined, routes, [])],
    ['claim', routes => verifyFactualClaim('An example claim', undefined, routes)],
  ])('never forwards a %s to another recipient after a lost response', async (_, generate) => {
    for (const routes of [[m5, cloud], [cloud, m5]]) {
      const visited = [];
      vi.stubGlobal('fetch', async url => { visited.push(url); throw new TypeError('lost reply'); });
      await expect(generate(routes)).rejects.toThrow();
      expect(visited).toEqual([routes[0] === m5 ? BRIDGE + '/api/v1/llm/chat' : '/api/cloud/map/generate']);
    }
  });
});

it.each([401, 403, 404, 429, 500, 503])('uses only explicit Worker upstream refusals to switch recipients (%s)', async status => {
  const routes = [{ backend: 'openrouter' }, { backend: 'm5_ollama', bridgeUrl: BRIDGE, key: TOKEN }];
  const urls = [];
  vi.stubGlobal('fetch', async url => {
    urls.push(url);
    return Response.json({ code: 'provider_refused', upstream_status: status }, { status: 502 });
  });
  await expect(generateOrderedRecordingMap(SAMPLE_SOURCE, undefined, routes, '')).rejects.toThrow();
  expect(urls).toEqual(['/api/cloud/map/generate', ...([401, 403, 404, 429].includes(status) ? [BRIDGE + '/api/v1/llm/chat'] : [])]);
});
