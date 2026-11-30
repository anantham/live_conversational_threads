// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

// Pin the build default so these tests do not depend on a developer's VITE_STT_EDGE_URL.
vi.hoisted(() => { vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions'); });
import {
  DEFAULT_M5_TAILNET_URL,
  isAllowedTailnetUrl,
  M5TailnetFileSession,
  joinPassages,
  MAX_SEPARATE_PASSAGES,
  m5TranscriptionLimitMs,
  parseM5Segments,
  diarizationIntervals,
  probeM5TailnetEndpoint,
} from './m5TailnetFileSession.js';
import { UNATTRIBUTED_SPEAKER } from '../speakerDisplay.js';
import { createRecordingTranscript } from './recordingTranscript.js';

describe('m5TailnetFileSession', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('allows only HTTPS credential-free *.ts.net URLs', () => {
    expect(isAllowedTailnetUrl(DEFAULT_M5_TAILNET_URL)).toBe(true);
    expect(isAllowedTailnetUrl('http://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions')).toBe(false);
    expect(isAllowedTailnetUrl('https://evil.example.com/v1/audio/transcriptions')).toBe(false);
    expect(isAllowedTailnetUrl('https://user:pass@adityas-macbook-pro.tail4741ad.ts.net/v1')).toBe(false);
    expect(isAllowedTailnetUrl('https://attacker-box.tailEVIL.ts.net/v1/audio/transcriptions')).toBe(false);
  });

  it('parses diarized M5 segments into timed finalTokens', () => {
    const tokens = parseM5Segments({
      segments: [
        { start: 0.5, end: 3.2, speaker: 'SPEAKER_00', text: 'First turn.' },
        { start: 3.5, end: 6.0, speaker: 'SPEAKER_01', text: 'Second turn.' },
      ],
    });
    expect(tokens).toEqual([
      { text: 'First turn.', speaker: 'SPEAKER_00', startMs: 500, endMs: 3200 },
      { text: '\nSecond turn.', speaker: 'SPEAKER_01', startMs: 3500, endMs: 6000 },
    ]);
  });

  // 2026-11-29 review: FluidAudio's own speaker ids are "1", "2", ..., and it leaves out `speaker` on a
  // passage no diarization interval covers. Such a passage was labelled 'Speaker 1', a third speaker
  // beside "1" and "2" that the transcript panel shows as speaker 1.
  describe('passages a diarized reply leaves without a speaker', () => {
    const speakers = tokens => tokens.map(token => token.speaker);

    // 2026-11-29 (fifth review): an interval that names no speaker is dropped from the diarization, so it cannot
    // make a reply count as diarized either.
    it('keeps Speaker 1 when the only diarization intervals name no speaker', () => {
      const tokens = parseM5Segments({ segments: [{ start: 0, end: 5, text: 'Hello.' }], diarization: [{ start: 0, end: 5 }, { speaker: '  ', start: 5, end: 6 }] });
      expect(speakers(tokens)).toEqual(['Speaker 1']);
    });

    // 2026-11-29 (sixth review): the same rule decides both, so they cannot disagree about an interval.
    it('keeps Speaker 1 when the only interval naming a speaker has no usable times, as the session drops it too', () => {
      const payload = { segments: [{ start: 0, end: 5, text: 'Hello.' }], diarization: [{ speaker: '1', start: null, end: null }, { speaker: '2', start: 4, end: 4 }] };
      expect(diarizationIntervals(payload)).toEqual([]);
      expect(speakers(parseM5Segments(payload))).toEqual(['Speaker 1']);
    });

    // 2026-11-29 (#283 final review): Number(null) and Number('') are 0, so a missing start became "from the beginning"
    // and credited a speaker with time nobody said was theirs. The case above passed only because 0 > 0 is false.
    it.each([
      ['a missing start', { end: 5 }], ['a null start', { start: null, end: 5 }], ['an empty start', { start: '', end: 5 }],
      ['a blank start', { start: '  ', end: 5 }], ['a boolean start', { start: false, end: 5 }], ['a list start', { start: [], end: 5 }],
      ['a null end', { start: 0, end: null }], ['a boolean end', { start: 0, end: true }], ['an unreadable end', { start: 0, end: 'later' }],
      ['an endless interval', { start: 0, end: Infinity }], ['an interval wholly before the recording', { start: -5, end: -1 }],
      ['an interval that ends at the start', { start: -5, end: 0 }], ['a sentinel start', { start: -1, end: 5 }],
      ['a start far before the recording', { start: -60, end: 5 }], ['a start with no limit', { start: -Infinity, end: 5 }],
      ['a start just past the allowance', { start: -0.51, end: 5 }],
    ])('does not trust an interval with %s', (_label, times) => {
      expect(diarizationIntervals({ diarization: [{ speaker: '1', ...times }] })).toEqual([]);
    });

    it('keeps real times: numbers, numeric text, and an early start held at zero', () => {
      expect(diarizationIntervals({ diarization: [
        { speaker: '1', start: 0, end: 2.5 }, { speaker: '2', start: '3', end: ' 4.5 ' }, { speaker: '1', start: -0.02, end: 1 },
      ] })).toEqual([{ speaker: '1', start: 0, end: 2.5 }, { speaker: '2', start: 3, end: 4.5 }, { speaker: '1', start: 0, end: 1 }]);
    });

    it('does not credit Speaker 1 with a text-only reply that was diarized', () => {
      const payload = { text: 'Hello there.', diarization: [{ speaker: '1', start: 0, end: 2 }, { speaker: '2', start: 2, end: 4 }] };
      expect(parseM5Segments(payload)).toEqual([{ text: 'Hello there.', speaker: UNATTRIBUTED_SPEAKER, startMs: 0, endMs: 0 }]);
      expect(speakers(parseM5Segments({ text: 'Hello.', segments: [{ start: 0, end: 1, speaker: '1', text: ' ' }] }))).toEqual([UNATTRIBUTED_SPEAKER]);
    });

    // Reviewed and kept: a speaker label on a blank passage still shows the reply was diarized, so the unlabelled
    // passage beside it has no known speaker. Calling it Speaker 1 would be a guess.
    it('counts a label on a blank passage as diarization', () => {
      const tokens = parseM5Segments({ segments: [{ start: 0, end: 1, speaker: '1', text: ' ' }, { start: 1, end: 5, text: 'Hello.' }] });
      expect(speakers(tokens)).toEqual([UNATTRIBUTED_SPEAKER]);
    });

    it('marks them as not identified instead of inventing Speaker 1', () => {
      const tokens = parseM5Segments({
        segments: [
          { start: 0, end: 8, speaker: '1', text: 'Did the synthetic budget pass?' },
          { start: 11, end: 11.6, text: 'Yes.' },
          { start: 12, end: 18, speaker: '2', text: 'Good, then the next item.' },
        ],
        diarization: [{ speaker: '1', start: 0, end: 8 }, { speaker: '2', start: 11.9, end: 18 }],
      });
      expect(speakers(tokens)).toEqual(['1', UNATTRIBUTED_SPEAKER, '2']);
    });

    it('marks every passage when only the diarization carries speakers', () => {
      const tokens = parseM5Segments({
        segments: [{ start: 0, end: 2, text: 'First.' }, { start: 3, end: 5, text: 'Second.' }],
        diarization: [{ speaker: '1', start: 0, end: 2 }],
      });
      expect(speakers(tokens)).toEqual([UNATTRIBUTED_SPEAKER, UNATTRIBUTED_SPEAKER]);
    });

    it('marks a null speaker when other passages are labelled, even with no diarization list', () => {
      const tokens = parseM5Segments({
        segments: [
          { start: 0, end: 2, speaker: 'SPEAKER_00', text: 'First.' },
          { start: 3, end: 5, speaker: null, text: 'Second.' },
        ],
        diarization: { num_speakers: 2 },
      });
      expect(speakers(tokens)).toEqual(['SPEAKER_00', UNATTRIBUTED_SPEAKER]);
    });

    it('keeps Speaker 1 for a reply with no speaker labels at all', () => {
      const tokens = parseM5Segments({ segments: [{ start: 0, end: 2, text: 'Alone.' }, { start: 3, end: 5, text: 'Still alone.' }] });
      expect(speakers(tokens)).toEqual(['Speaker 1', 'Speaker 1']);
      expect(speakers(parseM5Segments({ text: 'Plain text only.' }))).toEqual(['Speaker 1']);
    });

    // 2026-11-29 (seventh review): a live slice is one part of a longer recording whose speakers are tracked
    // across slices. When its caller asked for speakers, a reply that names nobody has identified nobody:
    // 'Speaker 1' there is shown exactly like the tracked speaker "1".
    describe('when the caller asked for speakers', () => {
      const asked = { diarizationRequested: true };

      it('marks every passage of a reply that names nobody', () => {
        const tokens = parseM5Segments({ segments: [{ start: 0, end: 2, text: 'Alone.' }, { start: 3, end: 5, text: 'Still alone.' }] }, asked);
        expect(speakers(tokens)).toEqual([UNATTRIBUTED_SPEAKER, UNATTRIBUTED_SPEAKER]);
      });

      it('marks a reply that is text alone', () => {
        expect(speakers(parseM5Segments({ text: 'Plain text only.' }, asked))).toEqual([UNATTRIBUTED_SPEAKER]);
      });

      it('keeps the speakers a reply does name', () => {
        const tokens = parseM5Segments({ segments: [{ start: 0, end: 2, speaker: '1', text: 'Named.' }, { start: 3, end: 5, text: 'Not named.' }] }, asked);
        expect(speakers(tokens)).toEqual(['1', UNATTRIBUTED_SPEAKER]);
      });
    });

    // Held so the rule for a live slice cannot change a file import: text alone, from a reply that names nobody
    // anywhere, stays 'Speaker 1'. (When the reply was diarized, that text has no known speaker for a file
    // import either: the case 'does not credit Speaker 1 with a text-only reply that was diarized' above.)
    it('keeps Speaker 1 for an imported reply that is text alone and names nobody', () => {
      expect(speakers(parseM5Segments({ text: 'Plain text only.', segments: [] }))).toEqual(['Speaker 1']);
      expect(speakers(parseM5Segments({ text: 'Plain text only.', segments: [], diarization: [] }))).toEqual(['Speaker 1']);
    });

    // A file import is unchanged by that rule: it does not pass the option, whatever the reply says about itself.
    it('keeps Speaker 1 for an imported file whose reply names nobody, even when the server says it ran its diarizer', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(Response.json({ status: 'healthy' }))
        .mockResolvedValueOnce(Response.json({
          text: 'Alone.', segments: [{ id: 0, start: 0, end: 2, text: 'Alone.' }], speakers: null, diarization: null,
          _diarized: true, _session_tracked: false, _session_tracking_epoch: null,
        })));
      const transcript = await new M5TailnetFileSession({ readSeconds: async () => 2 })
        .start({ file: new File([new Uint8Array([1])], 'a.wav', { type: 'audio/wav' }) });
      expect(speakers(transcript.finalTokens)).toEqual(['Speaker 1']);
    });

    it('keeps a numeric speaker 0 as "0"', () => {
      const tokens = parseM5Segments({
        segments: [{ start: 0, end: 2, speaker: 0, text: 'Zero.' }, { start: 3, end: 5, speaker: 1, text: 'One.' }],
      });
      expect(speakers(tokens)).toEqual(['0', '1']);
    });

    it('keeps diarization speaker 0 apart from 1 and drops intervals with no speaker', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(Response.json({ status: 'healthy' }))
        .mockResolvedValueOnce(Response.json({
          segments: [{ start: 0, end: 6, speaker: 0, text: 'Zero speaks.' }, { start: 5, end: 10, speaker: 1, text: 'One speaks.' }],
          diarization: [
            { speaker: 0, start: 0, end: 6 },
            { speaker: 1, start: 5, end: 10 },
            { speaker: '', start: 10, end: 11 },
            { start: 11, end: 12 },
            { speaker: null, start: 12, end: 13 },
            { speaker: '   ', start: 13, end: 14 },
          ],
        })));
      const transcript = await new M5TailnetFileSession({ readSeconds: async () => 14 })
        .start({ file: new File([new Uint8Array([1])], 'a.wav', { type: 'audio/wav' }) });
      expect(transcript.diarization).toEqual([{ speaker: '0', start: 0, end: 6 }, { speaker: '1', start: 5, end: 10 }]);
      expect(speakers(transcript.finalTokens)).toEqual(['0', '1']);
    });
  });

  it('marks unreachable M5 tailnet errors with canTryNext=true so an import moves on to the next engine', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')));
    const stages = [];
    const session = new M5TailnetFileSession({
      onStage: s => stages.push(s.stage),
      onAudio: vi.fn(),
      onTranscript: vi.fn(),
    });
    const file = new File([new Uint8Array([1, 2, 3])], 'sample.wav', { type: 'audio/wav' });
    let caught;
    try {
      await session.start({ file });
    } catch (err) {
      caught = err;
    }
    expect(caught?.canTryNext).toBe(true);
    expect(caught?.message).toContain('Tailscale');
    expect(stages).toContain('error');
  });

  it('probes /health on the tailnet origin and reports engine, model, and CORS/network errors', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({
        engine: 'fluidaudio-parakeet',
        model: 'parakeet-tdt-0.6b-v3',
        diarization: 'ready',
        status: 'healthy',
      }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);

    const ok = await probeM5TailnetEndpoint(DEFAULT_M5_TAILNET_URL);
    expect(ok.ok).toBe(true);
    expect(ok.message).toContain('fluidaudio-parakeet');
    expect(ok.message).toContain('diarization: ready');
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://adityas-macbook-pro.tail4741ad.ts.net:5443/health',
      expect.objectContaining({ method: 'GET' }),
    );

    const err = await probeM5TailnetEndpoint(DEFAULT_M5_TAILNET_URL);
    expect(err.ok).toBe(false);
    expect(err.status).toBe('unreachable');
    expect(err.message).toContain('CORS');

    const bad = await probeM5TailnetEndpoint('https://evil.example.com/v1/audio/transcriptions');
    expect(bad.ok).toBe(false);
    expect(bad.status).toBe('invalid');
  });

  it('allows a wait scaled to the audio length, between one and fifteen minutes', () => {
    expect(m5TranscriptionLimitMs(null)).toBe(180_000);
    expect(m5TranscriptionLimitMs(30)).toBe(63_000);
    expect(m5TranscriptionLimitMs(300)).toBe(90_000);
    expect(m5TranscriptionLimitMs(3600)).toBe(420_000);
    expect(m5TranscriptionLimitMs(14_400)).toBe(1_500_000);
    expect(m5TranscriptionLimitMs(36_000)).toBe(1_500_000);
  });

  it('adds the upload of a large file, and judges an unknown length by the size', () => {
    const MIB = 1024 * 1024;
    expect(m5TranscriptionLimitMs(14_400, 512 * MIB)).toBe(2_524_000);
    expect(m5TranscriptionLimitMs(null, 512 * MIB)).toBe(2_524_000); // at least as long as the longest file takes
    expect(m5TranscriptionLimitMs(null, 60 * MIB)).toBe(1_620_000);
    // 4 hours at 8 kbit/s, length unreadable: at 30x real time the server needs 480 s.
    expect(m5TranscriptionLimitMs(null, 14_400_000)).toBeGreaterThan(3 * 480_000);
    expect(m5TranscriptionLimitMs(null, 1 * MIB)).toBe(180_000);
    expect(m5TranscriptionLimitMs(60, NaN)).toBe(66_000);
  });

  it.each([
    [{ error: 'too long', max_audio_seconds: 14_400 }, 'it takes up to 4 h of audio and this file is longer'],
    [{ error: 'too large', max_upload_bytes: 512 * 1024 * 1024 }, 'it takes files up to 512 MiB and this one is larger'],
    ['not JSON', 'it is larger or longer than the server takes'],
  ])('says the limit the server refused a file for: %j', async (reply, words) => {
    vi.stubGlobal('fetch', vi.fn(async url => String(url).endsWith('/health')
      ? new Response('{"status":"healthy"}') : new Response(typeof reply === 'string' ? reply : JSON.stringify(reply), { status: 413 })));
    const session = new M5TailnetFileSession({ readSeconds: async () => 60 });
    await expect(session.start({ file: new File(['synthetic'], 'long.wav') })).rejects.toMatchObject({ message: `M5 Tailnet STT refused this file: ${words}. Your original audio is preserved.`, canTryNext: true });
  });

  it('can still be skipped while the server is saying why it refused the file', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url, options) => String(url).endsWith('/health') ? new Response('{"status":"healthy"}')
      : { ok: false, status: 413, json: () => new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))) }));
    const session = new M5TailnetFileSession({ readSeconds: async () => 60 });
    const outcome = session.start({ file: new File(['synthetic'], 'long.wav') }).then(() => null, error => error);
    await new Promise(resolve => setTimeout(resolve, 10));
    session.skip();
    expect(await outcome).toMatchObject({ reason: 'skipped', canTryNext: true });
  });

  describe('joinPassages', () => {
    const talk = (count, speakerOf = n => String(1 + Math.floor(n / 40) % 2)) => Array.from({ length: count }, (_, n) => ({ text: (n ? '\n' : '') + `Sentence number ${n} here.`, speaker: speakerOf(n), startMs: n * 1600, endMs: n * 1600 + 1500 }));
    it('keeps every sentence of a recording that is not long', () => {
      const tokens = talk(MAX_SEPARATE_PASSAGES);
      expect(joinPassages(tokens)).toBe(tokens);
    });
    it('fits a fast four-hour conversation into a transcript file and a map request, losing no word, speaker change or end', () => {
      const tokens = talk(9000), joined = joinPassages(tokens);
      expect(joined.length).toBeLessThan(1000);
      const words = list => list.map(token => token.text).join(' ').split(/\s+/).filter(Boolean);
      expect(words(joined)).toEqual(words(tokens));
      expect(joined.at(-1).endMs).toBe(tokens.at(-1).endMs);
      expect(Math.max(...joined.map(token => token.endMs - token.startMs))).toBeLessThanOrEqual(30_000);
      const changes = list => list.filter((token, n) => n && token.speaker !== list[n - 1].speaker).map(token => token.startMs);
      expect(changes(joined)).toEqual(changes(tokens));
      const source = { recordingId: 'synthetic', startedAt: 1, finalTokens: joined, complete: true };
      expect(() => createRecordingTranscript(source)).not.toThrow();
      expect(JSON.stringify({ source }).length).toBeLessThan(512 * 1024);
      expect(() => createRecordingTranscript({ ...source, finalTokens: tokens })).toThrow(); // why it is done
    });
    it('is applied to an import, and leaves the reply untouched', async () => {
      const segments = talk(2000, () => '1').map(token => ({ start: token.startMs / 1000, end: token.endMs / 1000, speaker: '1', text: token.text.trim() }));
      vi.stubGlobal('fetch', vi.fn(async url => String(url).endsWith('/health') ? new Response('{"status":"healthy"}') : new Response(JSON.stringify({ segments }))));
      const transcript = await new M5TailnetFileSession({ readSeconds: async () => 3200 }).start({ file: new File(['synthetic'], 'long.wav') });
      expect(transcript.finalTokens.length).toBeLessThan(200);
      expect(transcript.finalText).toContain('Sentence number 1999 here.');
    });
  });

  it('never reads or decodes a large file in the tab: the file itself is uploaded, with the wait its size needs', async () => {
    const file = new File(['synthetic'], 'long.wav', { type: 'audio/wav' });
    Object.defineProperty(file, 'size', { value: 300 * 1024 * 1024 });
    for (const method of ['arrayBuffer', 'text', 'stream', 'slice', 'bytes']) file[method] = () => { throw new Error(`read with ${method}`); };
    let sent; const stages = [];
    vi.stubGlobal('fetch', vi.fn(async (url, options) => { if (String(url).endsWith('/health')) return new Response('{"status":"healthy"}'); sent = options.body; return new Response(JSON.stringify({ segments: [{ start: 0, end: 1, speaker: '1', text: 'Synthetic.' }] })); }));
    class Form { entries = {}; append(key, value) { this.entries[key] = value; } }
    vi.stubGlobal('FormData', Form);
    await new M5TailnetFileSession({ readSeconds: async () => 9000, onStage: stage => stages.push(stage) }).start({ file });
    expect(sent.entries.file).toBe(file);
    const wait = stages.find(stage => stage.deadlineAt);
    expect(wait.deadlineAt - wait.startedAt).toBe((60 + 900 + 600) * 1000);
  });

  it('sends no audio when the health check fails', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('loading', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const session = new M5TailnetFileSession({ readSeconds: async () => 60 });
    const failure = await session.start({ file: new File([new Uint8Array([1])], 'a.wav', { type: 'audio/wav' }) }).catch(e => e);
    expect(failure.reason).toBe('health_http');
    expect(failure.canTryNext).toBe(true);
    expect(failure.message).toContain('still loading');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://adityas-macbook-pro.tail4741ad.ts.net:5443/health');
  });

  it('publishes its deadline, stops the upload when it passes, and reports a timeout', async () => {
    vi.useFakeTimers();
    try {
      let uploadSignal;
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(Response.json({ status: 'healthy' }))
        .mockImplementationOnce((url, options) => new Promise((resolve, reject) => {
          uploadSignal = options.signal;
          options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        })));
      const stages = [];
      const session = new M5TailnetFileSession({ onStage: stage => stages.push(stage), readSeconds: async () => 300 });
      const outcome = session.start({ file: new File([new Uint8Array([1])], 'a.wav', { type: 'audio/wav' }) }).catch(e => e);
      await vi.advanceTimersByTimeAsync(89_000);
      expect(uploadSignal.aborted).toBe(false);
      const working = stages.find(stage => stage.stage === 'transcribing');
      expect(working.deadlineAt - working.startedAt).toBe(90_000);
      await vi.advanceTimersByTimeAsync(1_000);
      const failure = await outcome;
      expect(uploadSignal.aborted).toBe(true);
      expect(failure.reason).toBe('timeout');
      expect(failure.canTryNext).toBe(true);
      expect(failure.message).toContain('did not finish within 90 s');
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells a dropped or blocked reply apart from a timeout', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ status: 'healthy' }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch')));
    const session = new M5TailnetFileSession({ readSeconds: async () => 60 });
    const failure = await session.start({ file: new File([new Uint8Array([1])], 'a.wav', { type: 'audio/wav' }) }).catch(e => e);
    expect(failure.reason).toBe('dropped');
    expect(failure.message).toContain('blocked its reply');
  });

  // Review fixes, 2026-11-27: fail closed on the address and on what answers at it.
  const wav = () => new File([new Uint8Array([1])], 'a.wav', { type: 'audio/wav' });
  const healthy = () => Response.json({ engine: 'fluidaudio-parakeet', status: 'healthy' });

  it('requires a node on the configured tailnet and the transcription path', () => {
    expect(isAllowedTailnetUrl(DEFAULT_M5_TAILNET_URL)).toBe(true);
    expect(isAllowedTailnetUrl('https://node.tailnet.ts.net:5443/v1/audio/transcriptions')).toBe(false);
    expect(isAllowedTailnetUrl(new URL('/health', DEFAULT_M5_TAILNET_URL).href)).toBe(false);
    expect(isAllowedTailnetUrl('https://.ts.net/v1')).toBe(false);
    expect(isAllowedTailnetUrl('https://ts.net/v1')).toBe(false);
    expect(isAllowedTailnetUrl('https://tailnet.ts.net/v1')).toBe(false);
    expect(isAllowedTailnetUrl('https://node.tailnet.ts.net.attacker.example/v1')).toBe(false);
  });

  it('does not take an HTTP 200 page for the speech server, and sends it no audio', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('<!doctype html><title>Sign in</title>', { status: 200, headers: { 'content-type': 'text/html' } }));
    vi.stubGlobal('fetch', fetchMock);
    const probe = await probeM5TailnetEndpoint(DEFAULT_M5_TAILNET_URL);
    expect(probe).toMatchObject({ ok: false, status: 'bad_reply' });
    const failure = await new M5TailnetFileSession({ readSeconds: async () => 60 }).start({ file: wav() }).catch(e => e);
    expect(failure.reason).toBe('health_bad_reply');
    expect(failure.canTryNext).toBe(true);
    expect(failure.message).toContain('Your audio was not sent');
    expect(fetchMock.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
  });

  it('reports a health reply that runs out of time while its body arrives as a timeout, not as ready', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', vi.fn((url, init) => Promise.resolve({ ok: true, status: 200,
        json: () => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))) })));
      const pending = probeM5TailnetEndpoint(DEFAULT_M5_TAILNET_URL, { timeoutMs: 8000 });
      await vi.advanceTimersByTimeAsync(8001);
      expect(await pending).toMatchObject({ ok: false, status: 'timeout' });
    } finally { vi.useRealTimers(); }
  });

  it('refuses redirects on the health check and on the upload', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(healthy())
      .mockResolvedValueOnce(Response.json({ segments: [{ start: 0, end: 1, speaker: 'SPEAKER_00', text: 'Hello.' }] }));
    vi.stubGlobal('fetch', fetchMock);
    await new M5TailnetFileSession({ readSeconds: async () => 60 }).start({ file: wav() });
    expect(fetchMock.mock.calls.map(([, init]) => init.redirect)).toEqual(['error', 'error']);
  });

  it('refuses a filled-in address that is not allowed instead of quietly using the default host', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const session = new M5TailnetFileSession({ url: 'http://node.tailnet.ts.net:5443/v1/audio/transcriptions', token: 'synthetic-token', readSeconds: async () => 60 });
    const failure = await session.start({ file: wav() }).catch(e => e);
    expect(failure.reason).toBe('invalid_url');
    expect(failure.canTryNext).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    // An empty address still means the default.
    expect(new M5TailnetFileSession({ url: '  ' }).url).toBe(DEFAULT_M5_TAILNET_URL);
  });

  it('treats a skip that lands while the audio length is being read as a skip, so the next provider runs', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(healthy());
    vi.stubGlobal('fetch', fetchMock);
    let session;
    const stages = [];
    session = new M5TailnetFileSession({ onStage: stage => stages.push(stage.stage),
      readSeconds: (file, { signal }) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        queueMicrotask(() => session.skip());
      }) });
    const failure = await session.start({ file: wav() }).catch(e => e);
    expect(failure.reason).toBe('skipped');
    expect(failure.canTryNext).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(stages).not.toContain('error');
  });

  it('lets the next provider try after "too large", "unsupported" and "busy" refusals, but not after a malformed request', async () => {
    for (const [status, canTryNext] of [[413, true], [415, true], [429, true], [408, true], [400, undefined]]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(healthy()).mockResolvedValueOnce(new Response('no', { status })));
      const failure = await new M5TailnetFileSession({ readSeconds: async () => 60 }).start({ file: wav() }).catch(e => e);
      expect([status, failure.reason, failure.canTryNext]).toEqual([status, 'http', canTryNext]);
    }
  });
});
