import { CloudConversationSession } from './cloudConversationSession.js';
import { M5TailnetLiveSession } from './m5TailnetLiveSession.js';
import { TalkMapLocalLiveSession } from './talkMapLocalLiveSession.js';
import { savedPart } from './playableAudio.js';
import { AUDIO_ONLY_SECONDS } from './recordingLimits.js';

/**
 * How far into the audio the transcript reaches. Token times are audio time, so pauses are not counted.
 */
export function heardAudioMs(value) {
  return Math.max(
    0,
    ...[value?.finalTokens?.at(-1), value?.partialTokens?.at(-1)]
      .map(token => token?.endMs ?? token?.startMs)
      .filter(Number.isFinite),
  );
}

/**
 * Resolves the effective Soniox session duration limit in seconds based on whether the user
 * supplied a personal API key.
 */
export function resolveSonioxLimitSeconds({ runtime, capabilities }) {
  return runtime?.keys?.soniox
    ? (capabilities?.transcription?.personal_max_session_seconds ?? capabilities?.transcription?.max_session_seconds)
    : capabilities?.transcription?.max_session_seconds;
}

/**
 * Uniform factory creating either an M5TailnetLiveSession or CloudConversationSession
 * with shared lifecycle, archive, audio-chunk, metrics, and voice-health wiring.
 */
export function createLiveRecordingSession({
  kind,
  plan,
  from = null,
  isMine,
  isShown,
  onStageUpdate,
  onPausedAgain,
  onKeep,
  onAudio,
  onAudioChunk,
  onMicStream,
  onTranscript,
  onVoiceSamples,
  onVoiceMetrics,
  onVoiceHealth,
  onFailure,
  onStoppedClearRecoverable,
  voiceStartedRef,
  voiceFirstRef,
  SessionClasses = { M5TailnetLiveSession, CloudConversationSession, TalkMapLocalLiveSession },
}) {
  const {
    transcribe = false,
    m5Url = '',
    m5Token = '',
    sttLanguage = '',
    includeVoiceSamples = false,
    voiceRecordingId = null,
  } = plan || {};

  let made = null;
  let recorded = !from;

  const mine = () => isMine(made);
  const shown = () => isShown(made);
  const keep = patch => {
    if (mine()) {
      onKeep({ ...patch, ...(made?.resumeInfo ? { resume: made.resumeInfo() } : {}) });
    }
  };

  const handleStage = value => {
    // Stopped before it recorded anything, perhaps with the microphone prompt still open: paused as before.
    if (from && !recorded && value.stage === 'cancelled') {
      if (shown()) onPausedAgain(from);
      return;
    }
    if (shown()) onStageUpdate(value);
    recorded ||= ['recording', 'stopped'].includes(value.stage);
    if (recorded) keep({ stage: value.stage });
  };

  const handleAudio = value => {
    if (shown()) onAudio(value);
    keep({ segments: value.segments.map(savedPart) });
  };

  const handleAudioChunk = chunk => {
    if (mine()) {
      keep({});
      onAudioChunk(chunk);
    }
  };

  const handleMicStream = value => {
    if (shown()) onMicStream(value);
  };

  // Note: TalkMap pause/resume is instance-only (requestSaved never builds a new 'talkmap' session from `from`).
  if (kind === 'talkmap') {
    made = new SessionClasses.TalkMapLocalLiveSession({
      url: plan.talkMapUrl,
      token: plan.talkMapToken || '',
      mode: plan.talkMapMode,
      m5Url,
      m5Token,
      onStage: value => {
        handleStage(value);
        if (shown() && value.stage === 'stopped') onStoppedClearRecoverable?.();
      },
      onAudio: handleAudio,
      onAudioChunk: handleAudioChunk,
      onVoiceSamples: includeVoiceSamples && voiceRecordingId
        ? values => { if (shown()) onVoiceSamples?.(voiceRecordingId, values); }
        : undefined,
      onTranscript: value => {
        keep({ transcript: value });
        if (!shown()) return;
        onTranscript(value);
        if (value.finalTokens.length || value.partialTokens.length) {
          voiceFirstRef.current = true;
          onVoiceHealth({
            service: 'talkmap_mac',
            ok: true,
            at: Date.now(),
            detail: 'Receiving on-device transcript from TalkMap bridge.',
          });
        }
      },
      onMetrics: metrics => {
        if (shown()) onVoiceMetrics(prev => ({ ...metrics, lastWordAt: metrics.lastWordAt ?? prev?.lastWordAt ?? null }));
      },
      onFailure: failure => {
        if (shown()) {
          onFailure({ failure, service: 'talkmap_mac', reportHealth: true });
        }
      },
    });
    return made;
  }

  if (kind === 'm5') {
    made = new SessionClasses.M5TailnetLiveSession({
      url: m5Url,
      token: m5Token,
      ...(sttLanguage ? { language: sttLanguage } : {}),
      ...(from ? { resumeFrom: from } : {}),
      onStage: value => {
        handleStage(value);
        if (shown() && value.stage === 'stopped') onStoppedClearRecoverable?.();
      },
      onAudio: handleAudio,
      onAudioChunk: handleAudioChunk,
      onMicStream: handleMicStream,
      onVoiceSamples: includeVoiceSamples && voiceRecordingId
        ? values => { if (shown()) onVoiceSamples?.(voiceRecordingId, values); }
        : undefined,
      onTranscript: value => {
        keep({ transcript: value });
        if (!shown()) return;
        onTranscript(value);
        if (value.finalTokens.length || value.partialTokens.length) {
          const now = Date.now();
          onVoiceMetrics(prev => ({ ...prev, lastWordAt: now }));
          const firstWords = !voiceFirstRef.current;
          voiceFirstRef.current = true;
          const ttftMs = Math.max(0, now - voiceStartedRef.current);
          onVoiceHealth({
            service: 'm5_tailnet',
            ok: true,
            at: now,
            detail: firstWords
              ? `First words received in ${(ttftMs / 1000).toFixed(1)} s via M5 Tailnet.`
              : 'Receiving diarized chunks from M5 Tailnet.',
          });
        }
      },
      onMetrics: metrics => {
        if (shown()) onVoiceMetrics(prev => ({ ...metrics, lastWordAt: prev?.lastWordAt ?? null }));
      },
      onFailure: failure => {
        if (shown()) {
          onFailure({ failure, service: 'm5_tailnet', reportHealth: true });
        }
      },
    });
    return made;
  }

  made = new SessionClasses.CloudConversationSession({
    ...(from ? { resumeFrom: from } : {}),
    onStage: handleStage,
    onAudio: handleAudio,
    onAudioChunk: handleAudioChunk,
    onMicStream: handleMicStream,
    onTranscript: value => {
      keep({ transcript: value });
      if (!shown()) return;
      onTranscript(value);
      if (recorded && made.state !== 'idle' && (value.finalTokens.length || value.partialTokens.length)) {
        const firstWords = !voiceFirstRef.current;
        voiceFirstRef.current = true;
        const now = Date.now();
        const elapsedMs = Math.max(0, now - voiceStartedRef.current);
        const heardMs = heardAudioMs(value);
        onVoiceMetrics(prev => ({
          provider: 'soniox',
          ttftMs: prev?.ttftMs ?? elapsedMs,
          lastLatencyMs: null,
          lastWordAt: now,
          audioSeconds: heardMs ? Math.round(heardMs / 1000) : prev?.audioSeconds ?? null,
          costUsd: heardMs ? (heardMs / 60_000) * 0.002 : prev?.costUsd ?? null,
        }));
        onVoiceHealth({
          service: 'soniox',
          ok: true,
          at: now,
          detail: firstWords
            ? `First words received after ${Math.round(elapsedMs / 1000)} s, including setup and waiting for speech.`
            : 'Transcript is receiving words from Soniox.',
        });
      }
    },
    onFailure: failure => {
      if (shown()) {
        onFailure({ failure, service: 'soniox', reportHealth: Boolean(transcribe) });
      }
    },
  });
  return made;
}

/**
 * Starts either an M5 or Cloud/Soniox session with the appropriate provider options.
 */
export function startLiveRecordingSession({
  session,
  kind,
  transcribe,
  runtime,
  capabilities,
  requestTranscriptionSession,
}) {
  if (kind === 'm5' || kind === 'talkmap') {
    return session.start();
  }
  const key = runtime?.keys?.soniox;
  const limitSeconds = resolveSonioxLimitSeconds({ runtime, capabilities });
  return session.start({
    transcribe,
    maxSessionSeconds: transcribe ? limitSeconds : AUDIO_ONLY_SECONDS,
    ...(key ? { requestSession: ({ signal }) => requestTranscriptionSession({ signal, key }) } : {}),
  });
}
