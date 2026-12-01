// @vitest-environment node
// Intent: tests/intent/live-map-retry.md. Synthetic words and keys only; the provider is a stub.
// Which failures the page may ask for again, decided by the real Worker and the real client together.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../../../sites/worker.js';
import { generateOrderedRecordingMap, isBadlyFormedMap } from '../cloud/openRouterClient.js';
import { isNotAdmitted } from '../cloud/liveChecksAdmission.js';

const SITE = 'https://synthetic-retry.example';
const source = { recordingId: 'synthetic', startedAt: Date.UTC(2026, 10, 5), complete: true,
  finalTokens: [{ text: 'An exact synthetic turn.', speaker: 'S1', startMs: 0, endMs: 1000 }] };
const openrouter = [{ backend: 'openrouter', key: 'sk-or-synthetic-personal-key-0000000000', model: 'vendor/own-model' }];
const anthropic = [{ backend: 'anthropic', key: 'sk-ant-synthetic-personal-key-000000000', model: 'claude-synthetic' }];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const graph = (change = {}, parent = 'turn') => JSON.stringify({ hierarchy_format: 'tiered-parent-links-v2', edges: [], conversation_threads: [],
  metadata: { conversation_title: 'Synthetic map', executive_summary: 'One turn.' },
  nodes: [[1, 'moment', { semantic_level: 2, id: parent }], [2, 'turn', null]].map(([level, id, parent_id]) => ({ id, semantic_level: level,
    semantic_type: ['chunk', 'idea'][level - 1], node_name: id, summary: 'Synthetic.', source_excerpt: '',
    source_ref: { utterance_ids: level === 1 ? ['utterance-0001'] : [] }, parent_id, secondary_parent_ids: [], thread_id: null })), ...change });
const viaOpenRouter = (content, choice = {}, message = {}) => () => json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content, ...message }, ...choice }] });
const viaClaude = (text, stop_reason = 'end_turn') => () => json({ id: 'msg_synthetic', type: 'message', role: 'assistant', model: 'claude-synthetic', stop_reason,
  content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 10 } });

let sqlite, env, reply;
beforeEach(() => {
  for (const method of ['warn', 'error', 'log']) vi.spyOn(console, method).mockImplementation(() => {});
  sqlite = new DatabaseSync(':memory:');
  const drizzle = new URL('../../../drizzle/', import.meta.url);
  for (const entry of JSON.parse(readFileSync(new URL('meta/_journal.json', drizzle), 'utf8')).entries) sqlite.exec(readFileSync(new URL(`${entry.tag}.sql`, drizzle), 'utf8'));
  env = { LCT_PERSONAL_PROVIDERS_ENABLED: 'true', LCT_OPENROUTER_AUDIENCE: 'public', LCT_OPENROUTER_MAX_REQUESTS: '30', LCT_OPENROUTER_MAX_OUTPUT_TOKENS: '2048',
    DB: { prepare(sql) { let values = []; return { bind(...args) { values = args; return this; }, async first() { return sqlite.prepare(sql).get(...values) || null; } }; } } };
  vi.stubGlobal('fetch', vi.fn(async (url, options) => String(url).startsWith('/')
    ? worker.fetch(new Request(SITE + url, { method: options.method, body: options.body, headers: { ...options.headers, origin: SITE } }), env) : reply()));
});
afterEach(() => { sqlite.close(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const failure = (routes = openrouter) => generateOrderedRecordingMap(source, new AbortController().signal, routes, '').then(() => null, error => error);

it('a well formed map is no failure, so the cases below fail for their own reason', async () => {
  reply = viaOpenRouter(graph());
  expect(await failure()).toBeNull();
  sqlite.exec('DELETE FROM lct_openrouter_attempts');
  reply = viaClaude(graph());
  expect(await failure(anthropic)).toBeNull();
});

it.each([
  ['a parent that does not exist', viaOpenRouter(graph({}, 'nowhere')), openrouter],
  ['a parent that does not exist, from Claude', viaClaude(graph({}, 'nowhere')), anthropic],
  ['text that is not JSON', viaOpenRouter('Here is your map:'), openrouter],
  ['missing fields', viaOpenRouter(graph({ metadata: undefined })), openrouter],
  ['nodes of the wrong shape', viaOpenRouter(graph({ nodes: [{ id: 'x' }] })), openrouter],
])('asks again for %s', async (_name, answer, routes) => {
  reply = answer;
  const error = await failure(routes);
  expect(error).toMatchObject({ code: 'invalid_completion' });
  expect(isBadlyFormedMap(error)).toBe(true);
});

it.each([
  ['a reply cut off', viaOpenRouter(graph().slice(0, 60), { finish_reason: 'length' }), openrouter],
  ['a reply cut off, from Claude', viaClaude(graph().slice(0, 60), 'max_tokens'), anthropic],
  ['a refusal', viaOpenRouter(null, {}, { refusal: 'no' }), openrouter],
  ['a refusal, from Claude', viaClaude('I cannot help with that.', 'refusal'), anthropic],
  ['a full context window, from Claude', viaClaude(graph().slice(0, 60), 'model_context_window_exceeded'), anthropic],
  ['an error inside the reply', () => json({ error: { message: 'x' } }), openrouter],
  ['an empty answer', viaOpenRouter(''), openrouter],
  ['a refused key', () => json({ error: { message: 'x' } }, 401), openrouter],
])('does not ask again for %s', async (_name, answer, routes) => {
  reply = answer;
  const error = await failure(routes);
  expect(error).toMatchObject({ status: 502 });
  expect(isBadlyFormedMap(error) || isNotAdmitted(error)).toBe(false);
});

it('asks again when the Site did not admit it, with no provider asked', async () => {
  sqlite.prepare('INSERT INTO lct_openrouter_attempts (id, created_at, max_output_tokens) VALUES (?, ?, 2048)').run('just-now', Date.now());
  reply = vi.fn();
  expect(isNotAdmitted(await failure())).toBe(true);
  expect(reply).not.toHaveBeenCalled();
});

it('three in a row fit beside two live checks within the visitor\'s own pacing', async () => {
  const put = sqlite.prepare('INSERT INTO lct_openrouter_attempts (id, created_at, max_output_tokens) VALUES (?, ?, 2048)');
  for (const id of ['check-1', 'check-2']) put.run(id, Date.now() - 2_000);
  reply = viaOpenRouter(graph({}, 'nowhere'));
  for (let i = 0; i < 3; i++) {
    expect(isBadlyFormedMap(await failure())).toBe(true);
    sqlite.exec('UPDATE lct_openrouter_attempts SET created_at = created_at - 3000');
  }
});
