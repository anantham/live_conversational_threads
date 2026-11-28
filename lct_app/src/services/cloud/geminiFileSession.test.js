// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiFileSession, parseGeminiTranscriptPayload } from './geminiFileSession.js';

const MiB = 1024 * 1024;
const transcriptReply = (extra = {}) => Response.json({
  candidates: [{
    ...extra,
    content: {
      parts: [{
        text: JSON.stringify({ segments: [{ start: 0, end: 1.5, speaker: 'Speaker 1', text: 'Complete passage.' }] }),
      }],
    },
  }],
});
const failureOf = async (session, file) => session.start({ file }).then(() => null, err => err);
const clip = () => new File([new Uint8Array([1, 2, 3])], 'clip.wav', { type: 'audio/wav' });

describe('geminiFileSession', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('parses structured Gemini JSON segments into timed finalTokens', () => {
    const tokens = parseGeminiTranscriptPayload({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              segments: [
                { start: 0.4, end: 2.8, speaker: 'Speaker 1', text: 'Opening thought.' },
                { start: 3.0, end: 5.5, speaker: 'Speaker 2', text: 'Follow up question.' },
              ],
            }),
          }],
        },
      }],
    });
    expect(tokens).toEqual([
      { text: 'Opening thought.', speaker: 'Speaker 1', startMs: 400, endMs: 2800 },
      { text: '\nFollow up question.', speaker: 'Speaker 2', startMs: 3000, endMs: 5500 },
    ]);
  });

  it('sends inline audio with x-goog-api-key header (never in URL) and returns canonical transcript', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              segments: [{ start: 0, end: 2.1, speaker: 'Speaker 1', text: 'Hello via Gemini STT.' }],
            }),
          }],
        },
      }],
    }));
    vi.stubGlobal('fetch', fetchMock);

    const onTranscript = vi.fn();
    const session = new GeminiFileSession({
      key: 'synthetic-gemini-key',
      onAudio: vi.fn(),
      onStage: vi.fn(),
      onTranscript,
    });
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'clip.wav', { type: 'audio/wav' });
    const result = await session.start({ file });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(url).not.toContain('synthetic-gemini-key');
    expect(init.headers['x-goog-api-key']).toBe('synthetic-gemini-key');
    expect(result.finalText).toBe('Hello via Gemini STT.');
    expect(onTranscript).toHaveBeenCalledWith(result);
  });

  it('marks HTTP 429 and network errors with canTryNext=true so Sites falls back', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('{}', { status: 429 })));
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key' });
    const file = new File([new Uint8Array([1, 2, 3])], 'clip.wav', { type: 'audio/wav' });
    let caught;
    try { await session.start({ file }); } catch (err) { caught = err; }
    expect(caught?.canTryNext).toBe(true);
    expect(caught?.message).toContain('HTTP 429');
  });

  // Base64 adds a third, so a 15 MiB file becomes a ~20 MB request, over Gemini's inline limit.
  it('refuses a file too large for an inline request without reading or sending it, so the next provider is tried', async () => {
    const fetchMock = vi.fn().mockResolvedValue(transcriptReply({ finishReason: 'STOP' }));
    vi.stubGlobal('fetch', fetchMock);
    const onStage = vi.fn();
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key', onStage });
    const file = new File([new Uint8Array(15 * MiB)], 'long.mp3', { type: 'audio/mpeg' });
    // jsdom's File has no arrayBuffer(); browsers do, and the session reads through it when present.
    const read = vi.fn(() => Promise.resolve(new ArrayBuffer(8)));
    Object.defineProperty(file, 'arrayBuffer', { value: read });

    const caught = await failureOf(session, file);

    expect(caught?.canTryNext).toBe(true);
    expect(caught?.message).toContain('too large for Gemini inline transcription');
    expect(caught?.message).toContain('next provider');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(onStage).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'error', message: caught.message }));
  });

  it('still sends a file exactly at the 14 MiB inline budget', async () => {
    const fetchMock = vi.fn().mockResolvedValue(transcriptReply({ finishReason: 'STOP' }));
    vi.stubGlobal('fetch', fetchMock);
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key' });
    const file = new File([new Uint8Array(14 * MiB)], 'edge.mp3', { type: 'audio/mpeg' });

    const result = await session.start({ file });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].body.length).toBeLessThan(20_000_000);
    expect(result.finalText).toBe('Complete passage.');
  });

  it.each([400, 413])('marks HTTP %i (a request Gemini refuses, e.g. too large) with canTryNext=true', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('{}', { status })));
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key' });

    const caught = await failureOf(session, clip());

    expect(caught?.canTryNext).toBe(true);
    expect(caught?.message).toContain(`HTTP ${status}`);
    expect(caught?.message).toContain('next provider');
  });

  it.each([
    ['MAX_TOKENS', { content: { parts: [{ text: '{"segments":[{"start":0,"end":1,"speaker":"Speaker 1","text":"cut of' }] } }],
    ['SAFETY', {}],
    ['RECITATION', { content: { parts: [{ text: '{"segments":[' }] } }],
  ])('raises a canTryNext error naming finishReason %s instead of an empty transcript', async (finishReason, candidate) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ candidates: [{ ...candidate, finishReason }] })));
    const onTranscript = vi.fn();
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key', onTranscript });

    const caught = await failureOf(session, clip());

    expect(caught?.canTryNext).toBe(true);
    expect(caught?.message).toContain(finishReason);
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it('raises a canTryNext error naming the block reason when Gemini blocks the request outright', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } })));
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key' });

    const caught = await failureOf(session, clip());

    expect(caught?.canTryNext).toBe(true);
    expect(caught?.message).toContain('PROHIBITED_CONTENT');
  });

  it('accepts a complete transcript whose finishReason is STOP', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(transcriptReply({ finishReason: 'STOP' })));
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key' });

    const result = await session.start({ file: clip() });

    expect(result.finalText).toBe('Complete passage.');
  });

  it('marks a reply body that is not valid JSON with canTryNext=true', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('{"candidates": [', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })));
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key' });

    const caught = await failureOf(session, clip());

    expect(caught?.canTryNext).toBe(true);
    expect(caught?.message).toContain('Gemini');
    expect(caught?.message).toContain('next provider');
  });

  // Review fix, 2026-11-29: a reply that cannot be read hands over, whether it is the outer body or the transcript inside it.
  it.each([
    ['not JSON, finishReason STOP', { finishReason: 'STOP', content: { parts: [{ text: 'Here is your transcript: Speaker 1 said hello.' }] } }],
    ['not JSON, finishReason absent', { content: { parts: [{ text: '{"segments":[{"start":0,"end":1,' }] } }],
    ['empty, finishReason STOP', { finishReason: 'STOP', content: { parts: [] } }],
    ['JSON without a list of passages', { finishReason: 'STOP', content: { parts: [{ text: '{"transcript":"hello"}' }] } }],
    ['passages none of which has text', { finishReason: 'STOP', content: { parts: [{ text: '{"segments":[{"start":0,"end":1,"speaker":"Speaker 1","transcript":"hello"}]}' }] } }],
  ])('hands an unreadable transcript (%s) to the next provider', async (_case, candidate) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ candidates: [candidate] })));
    const onTranscript = vi.fn();
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key', onTranscript });

    const caught = await failureOf(session, clip());

    expect(caught).toMatchObject({ canTryNext: true, reason: 'bad_reply' });
    expect(caught.message).toContain('next provider');
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it('hands a reply with no candidates and no block reason to the next provider', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ candidates: [] })));
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key' });

    const caught = await failureOf(session, clip());

    expect(caught).toMatchObject({ canTryNext: true, reason: 'bad_reply' });
    expect(caught.message).toContain('gave no reason'); // not mistaken for a blocked request or an empty transcript
    expect(caught.message).toContain('next provider');
  });

  it('keeps a well-formed transcript with no passages as a result for this provider, not a hand-over', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"segments":[]}' }] } }],
    })));
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key' });

    const caught = await failureOf(session, clip());

    expect(caught?.message).toContain('no usable speaker passages');
    expect(caught?.canTryNext).toBeUndefined();
    expect(caught?.reason).toBeUndefined();
  });

  it('times out a reply body that never finishes arriving and marks it canTryNext=true', async () => {
    vi.useFakeTimers();
    const json = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, status: 200, json }));
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key' });

    const outcome = failureOf(session, clip());
    await vi.waitFor(() => expect(json).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(60_000);
    const caught = await Promise.race([outcome, Promise.resolve('still waiting for the reply body')]);

    expect(caught?.canTryNext).toBe(true);
    expect(caught?.message).toContain('next provider');
  });

  it('reports a stop during the reply read as a stop, not as a reason to try the next provider', async () => {
    const json = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, status: 200, json }));
    const session = new GeminiFileSession({ key: 'synthetic-gemini-key' });

    const outcome = failureOf(session, clip());
    await vi.waitFor(() => expect(json).toHaveBeenCalled());
    session.cancel();
    const caught = await Promise.race([outcome, new Promise(resolve => setTimeout(() => resolve('still waiting after stop'), 200))]);

    expect(caught?.name).toBe('AbortError');
    expect(caught?.canTryNext).toBeUndefined();
  });
});
