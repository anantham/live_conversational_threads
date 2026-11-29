import { describe, expect, it, vi } from 'vitest';
import { createNodeScanner, readProviderStream } from '../../../sites/streamParser.js';

function sseResponse(lines) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line + '\n'));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('streamParser', () => {
  it('reassembles Anthropic SSE stream and emits discovered nodes incrementally', async () => {
    const discovered = [];
    const onFirstToken = vi.fn();
    const json1 = '{"nodes":[{"id":"a1","semantic_type":"arc","node_name":"Community Spaces"},';
    const json2 = '{"id":"t1","node_name":"Japan Akiya","semantic_type":"topic"}]}';
    const response = sseResponse([
      'event: message_start',
      `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 1500 } } })}`,
      'event: content_block_delta',
      `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: json1 } })}`,
      'event: content_block_delta',
      `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: json2 } })}`,
      'event: message_delta',
      `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 420 } })}`,
    ]);

    const completion = await readProviderStream(response, {
      anthropic: true,
      onFirstToken,
      onNodeDiscovered: node => discovered.push(node),
    });

    expect(onFirstToken).toHaveBeenCalledTimes(1);
    expect(completion.type).toBe('message');
    expect(completion.stop_reason).toBe('end_turn');
    expect(completion.content[0].text).toBe(json1 + json2);
    expect(completion.usage).toEqual({ input_tokens: 1500, output_tokens: 420 });
    expect(discovered).toEqual([
      { semantic_type: 'arc', node_name: 'Community Spaces' },
      { semantic_type: 'topic', node_name: 'Japan Akiya' },
    ]);
  });

  it('reassembles OpenRouter/OpenAI SSE stream with usage and deduplicates scanned nodes', async () => {
    const discovered = [];
    const response = sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: '{"nodes":[{"semantic_type":"chunk","node_name":"Intro"}]}' } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 120, cost: 0.01 } })}`,
      'data: [DONE]',
    ]);
    const completion = await readProviderStream(response, {
      anthropic: false,
      onNodeDiscovered: node => discovered.push(node),
    });
    expect(completion.choices[0].finish_reason).toBe('stop');
    expect(completion.usage).toEqual({ prompt_tokens: 900, completion_tokens: 120, cost: 0.01 });
    expect(discovered).toEqual([{ semantic_type: 'chunk', node_name: 'Intro' }]);
  });

  // 2026-11-29 review (F6): the reassembled usage kept only input and output tokens, so a streamed map call
  // that read most of its prompt from the cache reached the cost ledger as a small prompt with no cache use.
  it('keeps the prompt-cache counts of an Anthropic stream', async () => {
    const response = sseResponse([
      `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 200, cache_read_input_tokens: 800,
        cache_creation_input_tokens: 100, output_tokens: 1 } } })}`,
      `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: '{}' } })}`,
      `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 50 } })}`,
    ]);
    const completion = await readProviderStream(response, { anthropic: true });
    expect(completion.usage).toEqual({ input_tokens: 200, output_tokens: 50, cache_read_input_tokens: 800, cache_creation_input_tokens: 100 });
  });

  it('takes the running totals a later Anthropic message_delta reports over the message_start counts', async () => {
    const response = sseResponse([
      `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } })}`,
      `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: '{}' } })}`,
      `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' },
        usage: { input_tokens: 210, cache_read_input_tokens: 800, cache_creation_input_tokens: 100, output_tokens: 50 } })}`,
    ]);
    const completion = await readProviderStream(response, { anthropic: true });
    expect(completion.usage).toEqual({ input_tokens: 210, output_tokens: 50, cache_read_input_tokens: 800, cache_creation_input_tokens: 100 });
  });

  it('takes the output count only from message_delta, never message_start\'s count from before any output', async () => {
    const response = sseResponse([
      `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 200, output_tokens: 1 } } })}`,
      `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: '{}' } })}`,
    ]);
    const completion = await readProviderStream(response, { anthropic: true });
    expect(completion.usage).toEqual({ input_tokens: 200 });
  });

  it('keeps the cached prompt tokens of an OpenAI-format stream', async () => {
    const response = sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: '{}' } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, prompt_tokens_details: { cached_tokens: 200 } } })}`,
      'data: [DONE]',
    ]);
    const completion = await readProviderStream(response, { anthropic: false });
    expect(completion.usage).toEqual({ prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, prompt_tokens_details: { cached_tokens: 200 } });
  });

  it('scans nodes split across chunk boundaries without duplicates', () => {
    const found = [];
    const scan = createNodeScanner(node => found.push(node));
    const full = '{"semantic_type":"theme","node_name":"Embodied Presence"}';
    scan(full.slice(0, 28));
    scan(full);
    scan(full);
    expect(found).toEqual([{ semantic_type: 'theme', node_name: 'Embodied Presence' }]);
  });

  it('finds ideas and chunks in nested detail replies, which carry no semantic_type', () => {
    const found = [];
    const scan = createNodeScanner(node => found.push(node));
    const reply = JSON.stringify({ hierarchy_format: 'detail-nested-v2', ideas: [{ id: 'water', node_name: 'Watering plan', summary: 'When to water.',
      topic_id: 'garden', chunks: [{ id: 'c', node_name: 'Morning slot', summary: 'Before breakfast.', source_range: { from: 'utterance-0001', to: 'utterance-0002' } }] }],
      boundary_notes: [] });
    for (let i = 20; i <= reply.length; i += 20) scan(reply.slice(0, i));
    scan(reply);
    expect(found).toEqual([{ semantic_type: 'idea', node_name: 'Watering plan' }, { semantic_type: 'chunk', node_name: 'Morning slot' }]);
    const plain = [];
    createNodeScanner(node => plain.push(node))(JSON.stringify({ hierarchy_format: 'skeleton-ranges-v1', nodes: [{ id: 't', node_name: 'Topic', summary: '', topic_id: 'x' }] }));
    expect(plain).toEqual([]);
  });
});

