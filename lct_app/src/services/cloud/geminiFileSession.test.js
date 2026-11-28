// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiFileSession, parseGeminiTranscriptPayload } from './geminiFileSession.js';

describe('geminiFileSession', () => {
  afterEach(() => {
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
});
