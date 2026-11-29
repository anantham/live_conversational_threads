import { describe, expect, it, vi } from 'vitest';
import {
  audioFormatFromMime,
  DEFAULT_OPENROUTER_STT_MODEL,
  OPENROUTER_TRANSCRIBE_PROMPT,
  OpenRouterFileSession,
  parseOpenRouterTranscriptPayload,
} from './openRouterFileSession.js';
import { createRecordingTranscript } from './recordingTranscript.js';
import { OPENROUTER_SPEECH_MODEL, SPEECH_PROVIDERS } from './sitesProviderPreferences.js';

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
      expect(caught?.reason).toBe('no_speech');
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
      // Who receives the audio after OpenRouter follows from this model: Google runs it.
      expect(body.model).toBe('google/gemini-2.5-flash');
      // The prompt Settings shows is the prompt that is sent.
      expect(body.messages[0].content[0]).toEqual({ type: 'text', text: OPENROUTER_TRANSCRIBE_PROMPT });
      expect(OPENROUTER_TRANSCRIBE_PROMPT).toContain('Transcribe this audio verbatim');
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

  const clip = () => new File([new Uint8Array([1, 2, 3, 4])], 'sample.m4a', { type: 'audio/mp4' });
  const failureOf = session => session.start({ file: clip() }).then(() => null, error => error);

  // 2026-11-29 review (ORA-9): no OpenRouter failure said why it failed, so the cost ledger recorded a bad key, a
  // rate limit and a timeout alike as 'stt_failed'. Every failure now carries a reason.
  it.each([401, 402, 403, 408, 413, 422, 429, 500, 502, 503])('names HTTP %i as the reason and lets the next provider run', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status }));
    try {
      const caught = await failureOf(new OpenRouterFileSession({ key: 'or-synthetic-key' }));
      expect(caught).toMatchObject({ reason: 'http', canTryNext: true });
      expect(caught.message).toContain(`OpenRouter audio transcription returned HTTP ${status}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Whether these two hand over is an open owner decision (review item ORA-5), so only the reason is checked.
  it.each([400, 404])('names HTTP %i as the reason', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status }));
    try {
      const caught = await failureOf(new OpenRouterFileSession({ key: 'or-synthetic-key' }));
      expect(caught?.reason).toBe('http');
      expect(caught.message).toContain(`OpenRouter audio transcription returned HTTP ${status}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends nothing without a key, and says a key is what is missing', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      const caught = await failureOf(new OpenRouterFileSession({ key: '   ' }));
      expect(caught).toMatchObject({ reason: 'no_key', canTryNext: true });
      expect(caught.message).toContain('No OpenRouter API key');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // The 180 s wait was reported as "could not reach OpenRouter": it was reached, and it may still bill the request.
  it('says OpenRouter did not answer when 180 seconds pass without a reply, stops the request and hands over', async () => {
    vi.useFakeTimers();
    let requestSignal;
    vi.stubGlobal('fetch', vi.fn((_url, init) => { requestSignal = init.signal; return new Promise(() => {}); }));
    try {
      const stages = [];
      let caught;
      void failureOf(new OpenRouterFileSession({ key: 'or-synthetic-key', onStage: value => stages.push(value.stage) }))
        .then(error => { caught = error; });
      await vi.advanceTimersByTimeAsync(179_000);
      expect(caught).toBeUndefined();
      expect(requestSignal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(caught).toMatchObject({ reason: 'timeout', canTryNext: true });
      expect(caught.message).toContain('OpenRouter did not answer within 180 seconds');
      expect(caught.message).toContain('may still bill');
      expect(caught.message).not.toContain('Could not reach');
      expect(requestSignal.aborted).toBe(true);
      expect(stages).toEqual(['transcribing', 'error']);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  // The reply body had its own 60 s limit. A transcription that needs longer than that after the reply has
  // started was thrown away as "bad reply" and sent to the next provider, although OpenRouter had done the
  // work and may bill it. One deadline now covers the request and its reply.
  it('reads a reply that takes more than a minute to arrive, within the same 180 seconds', async () => {
    vi.useFakeTimers();
    const body = { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ segments: [{ start: 0, end: 2, speaker: 'A', text: 'A slow synthetic reply.' }] }) } }] };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200,
      json: () => new Promise(resolve => setTimeout(() => resolve(body), 150_000)) })));
    try {
      let result, caught;
      void new OpenRouterFileSession({ key: 'or-synthetic-key' }).start({ file: new File([new Uint8Array([1, 2, 3])], 'synthetic.wav', { type: 'audio/wav' }) })
        .then(value => { result = value; }, error => { caught = error; });
      await vi.advanceTimersByTimeAsync(149_000);
      expect(caught).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(caught).toBeUndefined();
      expect(result.finalText).toBe('A slow synthetic reply.');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('calls a reply that has not finished arriving after 180 seconds a timeout, and hands over', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) })));
    try {
      let caught;
      void failureOf(new OpenRouterFileSession({ key: 'or-synthetic-key' })).then(error => { caught = error; });
      await vi.advanceTimersByTimeAsync(179_000);
      expect(caught).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(caught).toMatchObject({ reason: 'timeout', canTryNext: true });
      expect(caught.message).toContain('within 180 seconds');
      expect(caught.message).toContain('may still bill');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('hands over when OpenRouter cannot be reached, and when its reply body is not JSON', async () => {
    try {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
      const unreachable = await new OpenRouterFileSession({ key: 'or-synthetic-key' }).start({ file: clip() }).then(() => null, error => error);
      expect(unreachable).toMatchObject({ canTryNext: true, reason: 'network' });
      expect(unreachable.message).toContain('Could not reach OpenRouter');

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } }));
      const notJson = await new OpenRouterFileSession({ key: 'or-synthetic-key' }).start({ file: clip() }).then(() => null, error => error);
      expect(notJson).toMatchObject({ canTryNext: true, reason: 'bad_reply' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // 2026-11-29 review: a time the parser could not read as a number became 0, so a reply with clock strings was
  // saved as a finished transcript with every passage at 0:00 and nothing said so. A time that is given but is not
  // a plain number of seconds makes the reply unreadable; it is not guessed at.
  const passages = segments => reply(typeof segments === 'string' ? segments : JSON.stringify({ segments }));
  const timesOrFailure = async payload => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => payload }));
    try {
      const onTranscript = vi.fn();
      const outcome = await new OpenRouterFileSession({ key: 'or-synthetic-key', onTranscript }).start({ file: clip() })
        .then(transcript => transcript.finalTokens.map(token => [token.startMs, token.endMs]), error => error);
      return { outcome, saved: onTranscript.mock.calls.length };
    } finally {
      vi.unstubAllGlobals();
    }
  };
  it.each([
    ['clock strings', passages([
      { start: '00:04', end: '00:09', speaker: 'Speaker 1', text: 'Synthetic first line.' },
      { start: '01:30', end: '01:42', speaker: 'Speaker 2', text: 'Synthetic second line.' }])],
    ['seconds with a unit', passages([{ start: '4.2s', end: '9.8s', speaker: 'Speaker 1', text: 'Synthetic line.' }])],
    ['an end that is words', passages([{ start: 1, end: 'later', speaker: 'Speaker 1', text: 'Synthetic line.' }])],
    ['an empty string', passages([{ start: '', end: 2, speaker: 'Speaker 1', text: 'Synthetic line.' }])],
    ['a negative start', passages([{ start: -3, end: 2, speaker: 'Speaker 1', text: 'Synthetic line.' }])],
    ['true', passages([{ start: true, end: 2, speaker: 'Speaker 1', text: 'Synthetic line.' }])],
    ['a list holding a number', passages([{ start: [5], end: 9, speaker: 'Speaker 1', text: 'Synthetic line.' }])],
    ['a number too large to be a time', passages('{"segments":[{"start":1e999,"end":2,"speaker":"Speaker 1","text":"Synthetic line."}]}')],
    ['unreadable in a later passage only', passages([
      { start: 0, end: 4, speaker: 'Speaker 1', text: 'Synthetic first line.' },
      { start: 4, end: '0:09', speaker: 'Speaker 2', text: 'Synthetic second line.' }])],
  ])('hands over a reply whose timestamp is %s instead of saving it as zero', async (_case, payload) => {
    const { outcome, saved } = await timesOrFailure(payload);
    expect(outcome).toMatchObject({ reason: 'bad_reply', canTryNext: true });
    expect(outcome.message).toContain('timestamp that is not a plain number of seconds');
    expect(outcome.message).toContain('next provider');
    expect(saved).toBe(0);
  });

  it('still reads seconds written as number strings, and keeps the defaults for a missing or backwards end', async () => {
    const { outcome } = await timesOrFailure(passages([
      { start: '1.5', end: ' 2.5 ', speaker: 'Speaker 1', text: 'Synthetic one.' },
      { start: 3, end: 2, speaker: 'Speaker 1', text: 'Synthetic two.' },
      { start: 4, speaker: 'Speaker 1', text: 'Synthetic three.' },
      { start: 5, end: null, speaker: 'Speaker 1', text: 'Synthetic four.' },
      // No times at all: the passage keeps its words and is placed at the start, as before (the agreed scope of
      // this fix is a time that is given but unreadable).
      { speaker: 'Speaker 1', text: 'Synthetic five.' },
    ]));
    expect(outcome).toEqual([[1500, 2500], [3000, 3000], [4000, 4000], [5000, 5000], [0, 0]]);
  });

  // 2026-11-29 review: a label longer than the transcript file allows (128 characters) made the session report
  // success and the page then fail with "Invalid recording transcript" and no file to download.
  it('shortens a speaker label the transcript file would refuse, and says so in the console', async () => {
    const long = 'Speaker 1 ' + 'x'.repeat(190);
    const atLimit = 'y'.repeat(128);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => passages([
      { start: 0, end: 2, speaker: long, text: 'Synthetic first line.' },
      { start: 2, end: 3, speaker: atLimit, text: 'Synthetic second line.' },
      { start: 3, end: 4, speaker: 'Speaker 2', text: 'Synthetic third line.' }]) }));
    try {
      const transcript = await new OpenRouterFileSession({ key: 'or-synthetic-key' }).start({ file: clip() });
      expect(transcript.finalTokens.map(token => token.speaker)).toEqual([long.slice(0, 128), atLimit, 'Speaker 2']);
      // The check the import page runs on these tokens before it offers the transcript file.
      expect(() => createRecordingTranscript({ recordingId: 'synthetic-recording', startedAt: 1000,
        finalTokens: transcript.finalTokens, complete: true })).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('longer than 128 characters were shortened to fit the transcript file: 1 of 3 passages');
    } finally {
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('says nothing in the console when no speaker label had to be shortened', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { outcome } = await timesOrFailure(passages([{ start: 0, end: 2, speaker: 'z'.repeat(128), text: 'Synthetic line.' }]));
      expect(outcome).toEqual([[0, 2000]]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  // 2026-11-29 review (ORA-2): Settings described this provider only as "reuses your OpenRouter key". OpenRouter
  // passes the recording on to whoever runs the model, and the row must say who that is.
  it('describes OpenRouter Audio in Settings by where the recording goes', () => {
    expect(SPEECH_PROVIDERS.openrouter.detail).toContain('OpenRouter passes the audio to Google to run Gemini 2.5 Flash');
    expect(SPEECH_PROVIDERS.openrouter.name).toBe('OpenRouter Audio');
  });

  // The consent, Settings and Privacy wording is written from OPENROUTER_SPEECH_MODEL, and the request sends its id.
  // This holds the three values to each other, so the model cannot change while the words still name the old host:
  // OpenRouter ids read "<maker>/<model>", and Google runs its own Gemini models. A model served by hosts other
  // than its maker would need the real list of hosts here instead.
  it('keeps the model it sends, that model\'s name and its host true to each other', () => {
    const [maker, model] = OPENROUTER_SPEECH_MODEL.id.split('/');
    expect(DEFAULT_OPENROUTER_STT_MODEL).toBe(OPENROUTER_SPEECH_MODEL.id);
    expect(OPENROUTER_SPEECH_MODEL.host.toLowerCase()).toBe(maker);
    expect(OPENROUTER_SPEECH_MODEL.name.toLowerCase().replaceAll(' ', '-')).toBe(model);
  });

  it('leaves no timer running once OpenRouter has answered', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429 }));
    try {
      let caught;
      void failureOf(new OpenRouterFileSession({ key: 'or-synthetic-key' })).then(error => { caught = error; });
      // One second: time for the file to be read, and far short of every wait in the module.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(caught?.reason).toBe('http');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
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
