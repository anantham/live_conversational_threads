/**
 * Test Intent:
 * - Verify `startFlowReducer` enforces valid transitions (`idle -> checking -> ready -> idle`) and ignores duplicate `BEGIN_CHECK` while checking.
 * - Verify `resolveSonioxLimitSeconds` selects personal vs shared session limits accurately.
 * - Verify `createLiveRecordingSession` instantiates M5 vs Cloud adapters behind one contract and calls `onPausedAgain` when a resumed session cancels before recording.
 */
import { describe, expect, it, vi } from 'vitest';
import { INITIAL_START_FLOW_STATE, startFlowReducer } from '../../../hooks/useStartFlowState.js';
import {
  createLiveRecordingSession,
  heardAudioMs,
  resolveSonioxLimitSeconds,
  startLiveRecordingSession,
} from '../liveRecordingSessionFactory.js';

describe('startFlowReducer', () => {
  it('transitions idle -> checking -> ready -> idle and ignores duplicate BEGIN_CHECK', () => {
    const s1 = startFlowReducer(INITIAL_START_FLOW_STATE, { type: 'BEGIN_CHECK', action: 'resume' });
    expect(s1).toEqual({ phase: 'checking', action: 'resume' });

    // Duplicate click during check must not overwrite action or reset phase.
    const sDup = startFlowReducer(s1, { type: 'BEGIN_CHECK', action: 'start' });
    expect(sDup).toBe(s1);

    const s2 = startFlowReducer(s1, { type: 'CHECK_DONE' });
    expect(s2).toEqual({ phase: 'ready', action: 'resume' });

    const s3 = startFlowReducer(s2, { type: 'CONSUMED' });
    expect(s3).toEqual({ phase: 'idle', action: 'resume' });
  });

  it('returns to idle on CHECK_CANCELLED', () => {
    const checking = startFlowReducer(INITIAL_START_FLOW_STATE, { type: 'BEGIN_CHECK', action: 'fill' });
    expect(startFlowReducer(checking, { type: 'CHECK_CANCELLED' })).toEqual({ phase: 'idle', action: 'fill' });
  });
});

describe('liveRecordingSessionFactory', () => {
  it('computes heardAudioMs from final and partial token timings', () => {
    expect(heardAudioMs({ finalTokens: [{ startMs: 100, endMs: 1500 }], partialTokens: [{ startMs: 1800 }] })).toBe(1800);
    expect(heardAudioMs({ finalTokens: [], partialTokens: [] })).toBe(0);
  });

  it('selects personal vs shared Soniox limit seconds', () => {
    const capabilities = { transcription: { max_session_seconds: 900, personal_max_session_seconds: 3600 } };
    expect(resolveSonioxLimitSeconds({ runtime: { keys: { soniox: 'sk-personal' } }, capabilities })).toBe(3600);
    expect(resolveSonioxLimitSeconds({ runtime: { keys: {} }, capabilities })).toBe(900);
  });

  it('routes M5 vs Cloud sessions and restores paused state on early cancel during resume', async () => {
    let capturedM5Opts = null;
    class FakeM5 {
      constructor(opts) { capturedM5Opts = opts; }
      start = vi.fn().mockResolvedValue(undefined);
    }
    class FakeCloud {
      constructor(opts) { this.opts = opts; this.state = 'recording'; }
      start = vi.fn().mockResolvedValue(undefined);
    }

    const onPausedAgain = vi.fn();
    const onKeep = vi.fn();
    const onStageUpdate = vi.fn();
    let current = null;
    const saved = { id: 'rec-1', pending: [] };

    current = createLiveRecordingSession({
      kind: 'm5',
      plan: { transcribe: true, m5Url: 'https://m5.test', m5Token: 'tok' },
      from: saved,
      isMine: s => s === current,
      isShown: s => s === current,
      onStageUpdate,
      onPausedAgain,
      onKeep,
      onAudio: vi.fn(),
      onAudioChunk: vi.fn(),
      onMicStream: vi.fn(),
      onTranscript: vi.fn(),
      onVoiceMetrics: vi.fn(),
      onVoiceHealth: vi.fn(),
      onFailure: vi.fn(),
      voiceStartedRef: { current: Date.now() },
      voiceFirstRef: { current: false },
      SessionClasses: { M5TailnetLiveSession: FakeM5, CloudConversationSession: FakeCloud },
    });

    expect(current).toBeInstanceOf(FakeM5);
    capturedM5Opts.onStage({ stage: 'cancelled' });
    expect(onPausedAgain).toHaveBeenCalledWith(saved);
    expect(onKeep).not.toHaveBeenCalled();

    await startLiveRecordingSession({
      session: current,
      kind: 'm5',
      transcribe: true,
      runtime: { keys: {} },
      capabilities: {},
      requestTranscriptionSession: vi.fn(),
    });
    expect(current.start).toHaveBeenCalledTimes(1);
  });

  it('routes kind=talkmap through TalkMapLocalLiveSession with frozen bridge token and mode', async () => {
    let capturedTalkMapOpts = null;
    class FakeTalkMap {
      constructor(opts) { capturedTalkMapOpts = opts; }
      start = vi.fn().mockResolvedValue(undefined);
    }
    const onVoiceHealth = vi.fn();
    const onStoppedClearRecoverable = vi.fn();
    let current = null;

    current = createLiveRecordingSession({
      kind: 'talkmap',
      plan: {
        transcribe: true,
        talkMapUrl: 'https://adityas-macbook-pro.tail4741ad.ts.net:5449',
        talkMapToken: 'bridge-secret',
        talkMapMode: 'meeting',
        m5Url: 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions',
        m5Token: 'm5-secret',
        includeVoiceSamples: true,
        voiceRecordingId: 'rec-tm-1',
      },
      isMine: s => s === current,
      isShown: s => s === current,
      onStageUpdate: vi.fn(),
      onPausedAgain: vi.fn(),
      onKeep: vi.fn(),
      onAudio: vi.fn(),
      onAudioChunk: vi.fn(),
      onMicStream: vi.fn(),
      onTranscript: vi.fn(),
      onVoiceSamples: vi.fn(),
      onVoiceMetrics: vi.fn(),
      onVoiceHealth,
      onFailure: vi.fn(),
      onStoppedClearRecoverable,
      voiceStartedRef: { current: Date.now() },
      voiceFirstRef: { current: false },
      SessionClasses: { TalkMapLocalLiveSession: FakeTalkMap },
    });

    expect(current).toBeInstanceOf(FakeTalkMap);
    expect(capturedTalkMapOpts).toMatchObject({
      url: 'https://adityas-macbook-pro.tail4741ad.ts.net:5449',
      token: 'bridge-secret',
      mode: 'meeting',
      m5Url: 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions',
      m5Token: 'm5-secret',
    });

    capturedTalkMapOpts.onTranscript({ finalTokens: [{ text: 'hello' }], partialTokens: [] });
    expect(onVoiceHealth).toHaveBeenCalledWith(expect.objectContaining({ service: 'talkmap_mac', ok: true }));
    capturedTalkMapOpts.onStage({ stage: 'stopped' });
    expect(onStoppedClearRecoverable).toHaveBeenCalledTimes(1);

    await startLiveRecordingSession({
      session: current,
      kind: 'talkmap',
      transcribe: true,
      runtime: { keys: {} },
      capabilities: {},
      requestTranscriptionSession: vi.fn(),
    });
    expect(current.start).toHaveBeenCalledTimes(1);
  });
});
