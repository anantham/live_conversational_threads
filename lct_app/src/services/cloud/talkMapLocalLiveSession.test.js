import { describe, expect, it, vi } from 'vitest';
import { probeTalkMapBridge, TalkMapLocalLiveSession } from './talkMapLocalLiveSession.js';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe('probeTalkMapBridge', () => {
  it('returns ok=true with capabilities when TalkMap answers /health', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        ok: true,
        service: 'TalkMap',
        version: '0.2.0',
        capabilities: ['mic', 'system_audio_tap', 'on_device_stt'],
        isRecording: false,
      })
    );
    const result = await probeTalkMapBridge({ url: 'http://127.0.0.1:8789', fetchImpl });
    expect(result).toEqual({
      ok: true,
      url: 'http://127.0.0.1:8789',
      version: '0.2.0',
      capabilities: ['mic', 'system_audio_tap', 'on_device_stt'],
      isRecording: false,
    });
  });

  it('fails closed and silently when unreachable or non-TalkMap service responds', async () => {
    const unreachable = await probeTalkMapBridge({
      fetchImpl: vi.fn(async () => { throw new Error('ECONNREFUSED'); }),
    });
    expect(unreachable).toEqual({ ok: false });

    const wrongService = await probeTalkMapBridge({
      fetchImpl: vi.fn(async () => jsonResponse({ ok: true, service: 'SomethingElse' })),
    });
    expect(wrongService).toEqual({ ok: false });
  });
});

describe('TalkMapLocalLiveSession', () => {
  it('starts capture, streams dual-channel Me/Remote tokens, and stops cleanly', async () => {
    const stages = [];
    const transcripts = [];
    const metrics = [];

    const fetchImpl = vi.fn(async (url, opts) => {
      if (url.endsWith('/api/v1/session/start')) {
        expect(opts.method).toBe('POST');
        return jsonResponse({
          isRecording: true,
          elapsedMs: 100,
          finalTokens: [],
          partialTokens: [{ text: 'hello', speaker: 'Me', startMs: 100, endMs: 100 }],
        });
      }
      if (url.endsWith('/api/v1/session/stop')) {
        return jsonResponse({
          isRecording: false,
          elapsedMs: 3200,
          finalTokens: [
            { text: 'Hello from mic', speaker: 'Me', startMs: 100, endMs: 1200 },
            { text: '\n', speaker: null, startMs: null, endMs: null },
            { text: 'Hi from Zoom', speaker: 'Remote', startMs: 1500, endMs: 3000 },
          ],
          partialTokens: [],
        });
      }
      return jsonResponse({ isRecording: true, elapsedMs: 500, finalTokens: [], partialTokens: [] });
    });

    const session = new TalkMapLocalLiveSession({
      pollMs: 60_000,
      fetchImpl,
      onStage: s => stages.push(s.stage),
      onTranscript: t => transcripts.push(t),
      onMetrics: m => metrics.push(m),
    });

    await session.start();
    expect(stages).toEqual(['connecting', 'recording']);
    expect(transcripts.at(-1).partialText).toBe('hello');

    await session.stop();
    expect(stages).toEqual(['connecting', 'recording', 'finalizing', 'stopped']);
    const final = transcripts.at(-1);
    expect(final.finalText).toBe('Hello from mic\nHi from Zoom');
    expect(final.finalTokens[0].speaker).toBe('Me');
    expect(final.finalTokens[2].speaker).toBe('Remote');
    expect(metrics.at(-1).provider).toBe('talkmap_mac');
    expect(metrics.at(-1).costUsd).toBe(0);
  });

  it('preserves prior finalized tokens across pause and resume', async () => {
    let call = 0;
    const transcripts = [];
    const fetchImpl = vi.fn(async url => {
      if (url.endsWith('/api/v1/session/start')) {
        call += 1;
        return jsonResponse({ isRecording: true, elapsedMs: 0, finalTokens: [], partialTokens: [] });
      }
      if (url.endsWith('/api/v1/session/stop')) {
        if (call === 1) {
          return jsonResponse({
            isRecording: false,
            elapsedMs: 2000,
            finalTokens: [{ text: 'First part', speaker: 'Me', startMs: 0, endMs: 2000 }],
            partialTokens: [],
          });
        }
        return jsonResponse({
          isRecording: false,
          elapsedMs: 1500,
          finalTokens: [{ text: 'Second part', speaker: 'Remote', startMs: 100, endMs: 1500 }],
          partialTokens: [],
        });
      }
      return jsonResponse({ isRecording: true, elapsedMs: 0, finalTokens: [], partialTokens: [] });
    });

    const session = new TalkMapLocalLiveSession({
      pollMs: 60_000,
      fetchImpl,
      onTranscript: t => transcripts.push(t),
    });

    await session.start();
    await session.pause();
    await session.resume();
    await session.stop();

    const final = transcripts.at(-1);
    expect(final.finalText).toBe('First part\nSecond part');
    expect(final.finalTokens[2].startMs).toBeGreaterThanOrEqual(2100);
  });

  it('emits error stage and failure callback when TalkMap fails to start', async () => {
    const stages = [];
    const failures = [];
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: false, error: 'Mic denied' }, 500));

    const session = new TalkMapLocalLiveSession({
      fetchImpl,
      onStage: s => stages.push(s.stage),
      onFailure: f => failures.push(f),
    });

    await expect(session.start()).rejects.toThrow('Mic denied');
    expect(stages).toEqual(['connecting', 'error']);
    expect(failures[0].message).toBe('Mic denied');
  });

  it('diarizes Remote WAV slices via M5 FluidAudio and exports mixed WAV audio to LCT archive', async () => {
    const transcripts = [];
    const audioUpdates = [];
    const audioChunks = [];
    const fakeWav = new Blob([new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0])], { type: 'audio/wav' });

    const fetchImpl = vi.fn(async (url, opts) => {
      if (url.endsWith('/api/v1/session/start')) {
        return jsonResponse({ isRecording: true, elapsedMs: 0, finalTokens: [], partialTokens: [], remoteSliceCount: 0, hasAudio: false });
      }
      if (url.endsWith('/api/v1/session/stop')) {
        return jsonResponse({
          isRecording: false,
          elapsedMs: 6500,
          finalTokens: [
            { text: 'Welcome everyone', speaker: 'Me', startMs: 200, endMs: 1200 },
            { text: '\n', speaker: null, startMs: null, endMs: null },
            { text: 'Fallback remote text', speaker: 'Remote', startMs: 1500, endMs: 5000 },
          ],
          partialTokens: [],
          remoteSliceCount: 1,
          hasAudio: true,
        });
      }
      if (url.endsWith('/api/v1/session/remote-slices/0')) {
        return { ok: true, status: 200, blob: async () => fakeWav };
      }
      if (url === 'https://m5.tailnet.ts.net/v1/audio/transcriptions') {
        expect(opts.method).toBe('POST');
        expect(opts.headers.Authorization).toBe('Bearer secret-m5');
        return jsonResponse({
          segments: [
            { start: 1.5, end: 3.0, text: 'Hi from Alice', speaker: 'SPEAKER_00' },
            { start: 3.5, end: 5.0, text: 'And Bob here', speaker: 'SPEAKER_01' },
          ],
        });
      }
      if (url.endsWith('/api/v1/session/audio')) {
        return { ok: true, status: 200, blob: async () => fakeWav };
      }
      return jsonResponse({ ok: true });
    });

    const session = new TalkMapLocalLiveSession({
      m5Url: 'https://m5.tailnet.ts.net/v1/audio/transcriptions',
      m5Token: 'secret-m5',
      pollMs: 60_000,
      fetchImpl,
      onTranscript: t => transcripts.push(t),
      onAudio: a => audioUpdates.push(a),
      onAudioChunk: c => audioChunks.push(c),
    });

    await session.start();
    await session.stop();

    const final = transcripts.at(-1);
    expect(final.finalText).toBe('Welcome everyone\nHi from Alice\nAnd Bob here');
    expect(final.finalTokens.filter(t => t.speaker).map(t => t.speaker)).toEqual([
      'Me',
      'Remote: SPEAKER_00',
      'Remote: SPEAKER_01',
    ]);
    expect(audioChunks).toHaveLength(1);
    expect(audioChunks[0].mimeType).toBe('audio/wav');
    expect(audioUpdates).toHaveLength(1);
    expect(audioUpdates[0].complete).toBe(true);
    expect(audioUpdates[0].segments[0].blob.size).toBe(8);
  });
});
