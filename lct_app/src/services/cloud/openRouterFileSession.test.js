import { describe, expect, it, vi } from 'vitest';
import {
  audioFormatFromMime,
  OpenRouterFileSession,
  parseOpenRouterTranscriptPayload,
} from './openRouterFileSession.js';

describe('openRouterFileSession', () => {
  it('maps audio MIME types and extensions to OpenRouter input_audio formats', () => {
    expect(audioFormatFromMime('audio/mp4', 'call.m4a')).toBe('m4a');
    expect(audioFormatFromMime('audio/mpeg', 'clip.mp3')).toBe('mp3');
    expect(audioFormatFromMime('audio/wav', 'clip.wav')).toBe('wav');
    expect(audioFormatFromMime('', 'notes.ogg')).toBe('ogg');
  });

  it('parses fenced JSON diarized segments and falls back to plain prose', () => {
    const fenced = {
      choices: [{
        message: {
          content: '```json\n{"segments":[{"start":0.5,"end":3.2,"speaker":"Speaker 1","text":"Hello there."},{"start":3.5,"end":6.0,"speaker":"Speaker 2","text":"Hi back."}]}\n```',
        },
      }],
    };
    expect(parseOpenRouterTranscriptPayload(fenced)).toEqual([
      { text: 'Hello there.', speaker: 'Speaker 1', startMs: 500, endMs: 3200 },
      { text: '\nHi back.', speaker: 'Speaker 2', startMs: 3500, endMs: 6000 },
    ]);

    const prose = { choices: [{ message: { content: 'Plain fallback transcript.' } }] };
    expect(parseOpenRouterTranscriptPayload(prose)).toEqual([
      { text: 'Plain fallback transcript.', speaker: 'Speaker 1', startMs: 0, endMs: 0 },
    ]);
  });

  it('sends input_audio to OpenRouter with Bearer key and emits canonical tokens', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              segments: [{ start: 1.0, end: 4.5, speaker: 'Speaker 1', text: 'Testing OpenRouter audio.' }],
            }),
          },
        }],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const onTranscript = vi.fn();
      const session = new OpenRouterFileSession({ key: 'or-synthetic-key', onTranscript });
      const file = new File([new Uint8Array([1, 2, 3, 4])], 'sample.m4a', { type: 'audio/mp4' });
      const res = await session.start({ file });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
      expect(init.headers.Authorization).toBe('Bearer or-synthetic-key');
      const body = JSON.parse(init.body);
      expect(body.messages[0].content[1]).toMatchObject({
        type: 'input_audio',
        input_audio: { format: 'm4a' },
      });
      expect(res.finalTokens).toEqual([
        { text: 'Testing OpenRouter audio.', speaker: 'Speaker 1', startMs: 1000, endMs: 4500 },
      ]);
      expect(onTranscript).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('marks HTTP 429/502 errors with canTryNext=true so fallback providers run', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429 }));
    try {
      const session = new OpenRouterFileSession({ key: 'or-synthetic-key' });
      const file = new File([new Uint8Array([1, 2])], 'sample.wav', { type: 'audio/wav' });
      await expect(session.start({ file })).rejects.toMatchObject({ canTryNext: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
