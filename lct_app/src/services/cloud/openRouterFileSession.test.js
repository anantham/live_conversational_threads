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

  it('parses fenced JSON diarized segments', () => {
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
  });

  // 2026-11-29 review: a reply that was not the requested JSON was saved as the transcript itself, so a reply cut off
  // at the output limit became one passage of raw JSON and a refusal became something "Speaker 1" said. As with the
  // Gemini provider, an unreadable reply is no transcript: it hands over to the next provider.
  const reply = (content, finish_reason = 'stop') => ({ choices: [{ finish_reason, message: { content } }] });
  const twoPassages = '{"segments":[{"start":0,"end":4.2,"speaker":"Speaker 1","text":"Synthetic first line."},{"start":4.2,"end":9,"speaker":"Speaker 2","text":"Synthetic sec';
  it.each([
    ['cut off at the output limit', reply(twoPassages, 'length')],
    ['cut off without saying so', reply(twoPassages)],
    ['complete JSON but stopped at the output limit', reply('{"segments":[{"start":0,"end":1,"speaker":"Speaker 1","text":"Synthetic line."}]}', 'length')],
    ['a refusal in prose', reply("I'm sorry, but I can't process audio files.")],
    ['passages none of which has text', reply('{"segments":[{"start":0,"end":1,"speaker":"Speaker 1","transcript":"hello"}]}')],
    ['JSON without a list of passages', reply('{"transcript":"hello"}')],
    ['an error object and no choices', { error: { message: 'synthetic provider error', code: 502 } }],
    ['empty content', reply('')],
  ])('hands an unreadable reply (%s) to the next provider and saves no transcript', async (_case, payload) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => payload }));
    try {
      const onTranscript = vi.fn();
      const session = new OpenRouterFileSession({ key: 'or-synthetic-key', onTranscript });
      const file = new File([new Uint8Array([1, 2, 3, 4])], 'sample.m4a', { type: 'audio/mp4' });
      const caught = await session.start({ file }).then(() => null, error => error);
      expect(caught).toMatchObject({ canTryNext: true, reason: 'bad_reply' });
      expect(caught.message).toContain('next provider');
      expect(onTranscript).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a well-formed reply with no passages as a result for this provider, not a hand-over', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => reply('{"segments":[]}') }));
    try {
      const session = new OpenRouterFileSession({ key: 'or-synthetic-key' });
      const file = new File([new Uint8Array([1, 2, 3, 4])], 'sample.m4a', { type: 'audio/mp4' });
      const caught = await session.start({ file }).then(() => null, error => error);
      expect(caught?.message).toContain('no usable speech passages');
      expect(caught?.canTryNext).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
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
      // The same privacy setting a personal OpenRouter key gets on the text path: only providers that do not
      // keep or train on the data.
      expect(body.provider).toEqual({ data_collection: 'deny' });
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

  const clip = () => new File([new Uint8Array([1, 2, 3, 4])], 'sample.m4a', { type: 'audio/mp4' });

  it('hands over when OpenRouter cannot be reached, and when its reply body is not JSON', async () => {
    try {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
      const unreachable = await new OpenRouterFileSession({ key: 'or-synthetic-key' }).start({ file: clip() }).then(() => null, error => error);
      expect(unreachable).toMatchObject({ canTryNext: true });
      expect(unreachable.message).toContain('Could not reach OpenRouter');

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } }));
      const notJson = await new OpenRouterFileSession({ key: 'or-synthetic-key' }).start({ file: clip() }).then(() => null, error => error);
      expect(notJson).toMatchObject({ canTryNext: true, reason: 'bad_reply' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // 2026-11-29 review (ORA-10): every TypeError inside start() was classed as "could not reach OpenRouter" and handed
  // the file to the next paid provider, including one raised by the caller after OpenRouter had answered and billed.
  // Only a failure of the request itself is a network failure.
  it('does not hand the file to another provider when the caller fails after a good reply', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => reply('{"segments":[{"start":0,"end":1,"speaker":"Speaker 1","text":"Synthetic line."}]}') }));
    try {
      const bug = new TypeError('synthetic bug in the caller');
      const onStage = vi.fn();
      const session = new OpenRouterFileSession({ key: 'or-synthetic-key', onStage, onTranscript: () => { throw bug; } });
      const caught = await session.start({ file: clip() }).then(() => null, error => error);
      expect(caught).toBe(bug);
      expect(caught.canTryNext).toBeUndefined();
      // Reported to the page, not swallowed.
      expect(onStage.mock.calls.map(([stage]) => [stage.stage, stage.message]).at(-1)).toEqual(['error', 'synthetic bug in the caller']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reports a cancelled import as a cancellation, never as a provider to hand over from', async () => {
    vi.stubGlobal('fetch', vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    })));
    try {
      const onStage = vi.fn();
      const session = new OpenRouterFileSession({ key: 'or-synthetic-key', onStage });
      const pending = session.start({ file: clip() }).then(() => null, error => error);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
      session.cancel();
      const caught = await pending;
      expect(caught?.name).toBe('AbortError');
      expect(caught?.canTryNext).toBeUndefined();
      expect(onStage.mock.calls.map(([stage]) => stage.stage)).not.toContain('error');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
