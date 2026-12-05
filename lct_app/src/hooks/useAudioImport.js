import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { importAudioSeconds, importFileType } from '../services/cloud/audioImportFile.js';
import { coverageNote, importEngineOrder, noOtherEngine, plausibleSeconds, planImport, refusalText } from '../services/cloud/importEngines.js';
import { audioCacheKey, hashAudioFile, isAudioCacheAvailable } from '../services/cloud/audioTranscriptCache.js';
import { recordSitesCostEntry } from '../services/cloud/sitesCostStore.js';
import { OpenAIFileSession } from '../services/cloud/openAiFileSession.js';
import { GeminiFileSession } from '../services/cloud/geminiFileSession.js';
import { OpenRouterFileSession } from '../services/cloud/openRouterFileSession.js';
import { DEFAULT_M5_TAILNET_URL, M5TailnetFileSession } from '../services/cloud/m5TailnetFileSession.js';
import { SPEECH_PROVIDERS } from '../services/cloud/sitesProviderPreferences.js';
import { readEdgeConfig } from '../components/audio/edgeConfig.js';
import { useSitesRuntime } from '../contexts/SitesRuntimeContext';
import { getRecordingMapStatus, generateRecordingMap, configuredMapRoutes, getOrderedMapStatus, generateOrderedRecordingMap } from '../services/cloud/openRouterClient.js';
import { readCachedAudioTranscript, readLocalConversation } from '../services/cloud/localConversationStore.js';
import { useConversationArchive } from './useConversationArchive.js';
import { useCloudTask } from './useCloudTask.js';
import { useTailnetDefault } from './useTailnetDefault.js';
import { useVoiceIdentity } from './useVoiceIdentity.js';
import { renameArtifactSpeaker } from '../services/youtubeMedia.js';

// Seconds of audio a transcript covers, from its last token; null when unknown.
function transcriptAudioSeconds(transcript) {
  const last = transcript?.finalTokens?.at(-1);
  const ms = last?.endMs ?? last?.startMs;
  return Number.isFinite(ms) && ms > 0 ? Math.round((ms / 1000) * 10) / 10 : null;
}
// M5 failures that come before any audio is sent: its health check did not pass.
const NOT_REACHED = ['unreachable', 'health_timeout', 'health_bad_reply', 'health_http', 'invalid_url'];
const empty = () => ({ finalText: '', partialText: '', finalTokens: [], partialTokens: [] });
const BUSY_STAGES = ['preparing', 'authorizing', 'connecting', 'transcribing', 'finalizing', 'mapping'];

export function useAudioImport() {
  const archive = useConversationArchive(), location = useLocation(), navigate = useNavigate();
  const runtime = useSitesRuntime();
  useTailnetDefault();
  const [file, setFile] = useState(null), [consentSelection, setConsentSelection] = useState(null), [backend, setBackend] = useState('openrouter');
  const [recording, setRecording] = useState(null), [audio, setAudio] = useState(null), [transcript, setTranscript] = useState(empty);
  const [map, setMap] = useState(null), [activity, setActivity] = useState(null), [error, setError] = useState('');
  const [speakerNames, setSpeakerNames] = useState({}), namesRef = useRef({});
  const voiceIdentity = useVoiceIdentity(recording?.id);
  const { reset: resetVoiceIdentity } = voiceIdentity;
  // Says which provider failed and which one received the audio instead, and stays up after the run.
  const [fallbackNotice, setFallbackNotice] = useState('');
  const [nextSpeech, setNextSpeech] = useState(null);
  const [bypassCache, setBypassCache] = useState(false);
  // What this device could read about the chosen file: nothing has been sent. seconds is null when the length is not known.
  const [fileCheck, setFileCheck] = useState(null), [elapsed, setElapsed] = useState(0);
  const task = useCloudTask('recording-map');
  const [mapStopSignal, setMapStopSignal] = useState(null);
  const mapStop = useRef(null), liveMapClaimed = useRef(false), fileRead = useRef(null);
  const claimLiveMap = useCallback(() => { liveMapClaimed.current = true; }, []);
  const running = useRef(false), current = useRef(null), alive = useRef(true), epoch = useRef(0);
  const localId = new URLSearchParams(location.search).get('local');
  const busy = BUSY_STAGES.includes(activity?.stage);
  const edgeConfig = readEdgeConfig(location.search);
  const loading = runtime?.credentialsReady === false;
  const configuredSpeech = importEngineOrder(runtime?.preferences.speech, runtime?.keys);
  const engineOrder = loading
    ? []
    : edgeConfig.enabled && !configuredSpeech.includes('m5_tailnet')
      ? ['m5_tailnet', ...configuredSpeech]
      : configuredSpeech;
  // The engines this file may go to. What the page names, what is agreed to and what is tried are this one list.
  const plan = fileCheck?.ready ? planImport(engineOrder, fileCheck) : { engines: engineOrder, refused: [] };
  const speechProviders = plan.engines;
  const refusedNote = refusalText(plan);
  const speechSelection = speechProviders.join(',');
  const consent = consentSelection?.routes === (runtime || backend) && consentSelection.speech === speechSelection;
  const setConsent = value => setConsentSelection(value ? { routes: runtime || backend, speech: speechSelection } : null);
  const mapRoutes = runtime ? configuredMapRoutes(runtime) : null;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; fileRead.current?.abort(); epoch.current++; current.current?.cancel(); mapStop.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!localId || recording) return;
    let cancelled = false;
    readLocalConversation(localId).then(value => {
      if (cancelled || !alive.current) return;
      if (!value) throw new Error('This import is not saved in this browser.');
      // A notice about an earlier run does not describe a reopened conversation.
      setFallbackNotice('');
      resetVoiceIdentity();
      setRecording(value.recording); setAudio(value.audio); setTranscript(value.transcript); setMap(value.map);
      namesRef.current = value.speakerNames || {};
      setSpeakerNames(namesRef.current);
      if (value.mapUnreadable) {
        const temporary = { ...value.recording, retention: 'ephemeral' };
        setRecording(temporary); archive.begin(temporary, 'ephemeral');
        setError('The saved map could not be read. Its stored copy is unchanged; this tab will not overwrite it. Download available files before leaving.');
      } else archive.restored(value);
      if (value.recording.audioLeftOut) setFallbackNotice('The original audio could not be saved in this browser when it was imported. Your own file is the only copy.');
      setActivity({ stage: value.stage === 'stopped' ? 'complete' : 'cancelled',
        message: value.stage === 'stopped' ? 'Opened from this device.' : 'Previous import interrupted. Your saved audio and confirmed words are available.' });
    }).catch(error => { if (!cancelled && alive.current) setError(error.message); });
    return () => { cancelled = true; };
  }, [localId, recording, archive.restored, resetVoiceIdentity]);
  useEffect(() => {
    if (!busy) return;
    const started = Date.now(); setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const mapReady = useCallback(bundle => {
    const named = bundle && Object.entries(namesRef.current).reduce(
      (next, [speaker, name]) => renameArtifactSpeaker(next, speaker, name), bundle,
    );
    setMap(named); archive.update({ map: named });
  }, [archive.update]);
  function renameSpeaker(speaker, name) {
    namesRef.current = { ...namesRef.current, [speaker]: name };
    setSpeakerNames(namesRef.current); archive.update({ speakerNames: namesRef.current });
    if (map) mapReady(map);
  }
  async function start() {
    if (running.current || !file || !consent || busy || loading || !fileCheck?.ready || !speechProviders.length) return;
    running.current = true;
    const id = globalThis.crypto?.randomUUID?.();
    if (!id) { running.current = false; setError('This browser cannot create a conversation identifier. No file was sent.'); return; }
    const generation = ++epoch.current;
    const includeVoiceSamples = voiceIdentity.enabled && speechProviders.includes('m5_tailnet');
    resetVoiceIdentity();
    namesRef.current = {}; setSpeakerNames({});
    mapStop.current?.abort(); mapStop.current = new AbortController();
    setMapStopSignal(mapStop.current.signal); liveMapClaimed.current = false;
    const next = { id, startedAt: Date.now(), transcribe: true, retention: archive.preference,
      source: 'audio-import', originalOnDevice: true, originalFilename: file.name.slice(0, 240) };
    setRecording(next); setAudio(null); setMap(null); setTranscript(empty()); setError(''); setFallbackNotice(refusedNote);
    archive.begin(next, next.retention);
    navigate(next.retention === 'local' ? '/import-audio?local=' + id : '/import-audio', { replace: true });
    const valid = () => alive.current && epoch.current === generation;
    let audioKept = false;
    const callbacks = {
      onStage: value => { if (valid()) { setActivity(value); archive.update({ stage: value.stage }); } },
      onAudio: value => { if (valid() && !audioKept) {
        audioKept = true;
        setAudio(value); archive.append({ segment: 1, index: 0, mimeType: value.mimeType, blob: value.blob });
        archive.update({ segments: [{ number: 1, mimeType: value.mimeType, complete: true, bytes: value.blob.size }] });
      } },
      onTranscript: value => { if (valid()) { setTranscript(value); archive.update({ transcript: value }); } },
    };
    try {
      let words;
      // Every provider that failed before the one that worked, said out loud in order.
      const failures = [];
      const providerName = id => SPEECH_PROVIDERS[id]?.name || id;
      const failureText = () => [...(refusedNote ? [refusedNote] : []), ...failures.map(({ name, message }) => `${name} could not transcribe this file (${message}).`)].join(' ');
      const allowLocalCache = next.retention === 'local' && isAudioCacheAvailable();
      const cacheStart = Date.now();
      const audioSha = allowLocalCache ? await hashAudioFile(file) : null;
      if (audioSha && !bypassCache && !includeVoiceSamples) {
        // A transcript Soniox made earlier is reused: that sends nothing anywhere.
        for (const provider of [...speechProviders, 'soniox']) {
          const cached = await readCachedAudioTranscript(audioCacheKey({ sha256: audioSha, provider, diarize: true }));
          if (!valid() || mapStop.current?.signal.aborted) return;
          if (cached?.finalTokens?.length) {
            const mimeType = importFileType(file);
            const upload = file.type === mimeType ? file : new File([file], file.name, { type: mimeType });
            callbacks.onAudio({ blob: upload, mimeType, complete: true, segments: [{ number: 1, blob: upload, mimeType, complete: true }] });
            callbacks.onTranscript(cached);
            archive.update({ audioCacheKey: audioCacheKey({ sha256: audioSha, provider }), audioCacheTime: Date.now() });
            setFallbackNotice(`Loaded cached ${SPEECH_PROVIDERS[provider]?.name || provider} transcript (skipped re-transcription).`);
            recordSitesCostEntry({
              provider, model: 'audio-cache', kind: 'stt', conversationId: id,
              durationMs: Date.now() - cacheStart, outcome: 'ok',
              audioSeconds: transcriptAudioSeconds(cached), cacheHit: true,
            });
            words = cached;
            break;
          }
        }
      }
      if (!valid() || mapStop.current?.signal.aborted) return;
      if (!words) for (const [index, provider] of speechProviders.entries()) {
        const key = runtime?.keys[provider];
        const session = provider === 'm5_tailnet'
          ? new M5TailnetFileSession({
              ...callbacks,
              // Settings is the one place this address is chosen, and it shows the build default when
              // empty, so the address used is the one on screen. An `edge_url` stored by an old link
              // (for live recording) never redirects file imports.
              url: runtime?.preferences?.m5TailnetUrl || DEFAULT_M5_TAILNET_URL,
              token: key || edgeConfig.token,
              diarize: true,
              onVoiceSamples: includeVoiceSamples ? values => { if (valid()) voiceIdentity.collect(id, values); } : undefined,
              readSeconds: async () => fileCheck.seconds,
            })
          : provider === 'openai'
            ? new OpenAIFileSession({ ...callbacks, key })
            : provider === 'gemini'
              ? new GeminiFileSession({ ...callbacks, key })
              : new OpenRouterFileSession({ ...callbacks, key });
        current.current = session;
        // OpenRouter is a router, so its ledger row names the model that received the audio. The other speech
        // providers' rows keep the provider's own name.
        const sttModel = provider === 'openrouter' ? session.model : provider;
        setNextSpeech(speechProviders[index + 1] || null);
        const sttStart = Date.now();
        try {
          words = await session.start({ file });
          recordSitesCostEntry({
            provider, model: sttModel, kind: 'stt', conversationId: id,
            durationMs: Date.now() - sttStart, outcome: 'ok',
            audioSeconds: transcriptAudioSeconds(words),
          });
          if (failures.length && valid()) setFallbackNotice(`${failureText()} It was transcribed by ${providerName(provider)} instead, the next provider in the order you agreed to.`);
          const ended = coverageNote(words, fileCheck.seconds);
          if (ended && valid()) setFallbackNotice(current => [current, ended].filter(Boolean).join(' '));
          // A transcript that may have stopped early is not offered again for this file.
          if (valid() && audioSha && !ended && words?.finalTokens?.length) {
            archive.update({ transcript: words, audioCacheKey: audioCacheKey({ sha256: audioSha, provider }), audioCacheTime: Date.now() });
          }
          break;
        } catch (error) {
          if (error?.name !== 'AbortError') {
            recordSitesCostEntry({
              provider, model: sttModel, kind: 'stt', conversationId: id,
              durationMs: Date.now() - sttStart, outcome: 'error', errorCode: error?.reason || 'stt_failed',
            });
          }
          if (!valid() || mapStop.current?.signal.aborted || !error.canTryNext || index === speechProviders.length - 1) {
            // The run ends here: replace "Trying X next" with what happened to X (its error shows below).
            if (failures.length && valid()) {
              // Only the user's Stop aborts mapStop; a provider's own timeout abort is a failure, not a stop.
              const stopped = Boolean(mapStop.current?.signal.aborted);
              setFallbackNotice(stopped
                ? `${failureText()} The import was stopped before ${providerName(provider)} finished, so it may have received part or all of the audio.`
                : `${failureText()} ${providerName(provider)} was tried next and could not transcribe it either.`);
            }
            throw error;
          }
          console.warn(`[useAudioImport] ${provider} failed; trying ${speechProviders[index + 1]}:`, error);
          failures.push({ name: providerName(provider), message: String(error.message || error).replace(/\.$/, '') });
          setFallbackNotice(`${failureText()} Trying ${providerName(speechProviders[index + 1])} next, the next provider in the order you agreed to.`);
        }
      }
      if (!valid()) return;
      archive.update({ stage: 'stopped' });
      // One owner: an explicit live attempt must never gain an implicit final retry.
      if (liveMapClaimed.current) {
        setActivity({ stage: 'complete', message: 'Audio and transcript are ready. Check AI map for live thread updates.' });
        return;
      }
      const source = { recordingId: id, startedAt: next.startedAt, finalTokens: words.finalTokens, complete: true };
      setActivity({ stage: 'mapping', message: 'Creating threads from your transcript.' });
      const response = await task.run('generate', async signal => {
        const status = mapRoutes ? await getOrderedMapStatus(signal, mapRoutes) : await getRecordingMapStatus(signal, backend);
        if (!status.enabled || !status.available) throw new Error('Your transcript is ready. Threads are unavailable within the current shared limits; no generation request was sent.');
        return mapRoutes ? generateOrderedRecordingMap(source, signal, mapRoutes, runtime.preferences.guidance)
          : generateRecordingMap(source, signal, backend);
      });
      if (!valid()) return;
      if (response.data) {
        const enrichedBundle = words?.diarization?.length
          ? { ...response.data.bundle, diarization: words.diarization }
          : response.data.bundle;
        mapReady(enrichedBundle);
      }
      else setError(['cancelled', 'timeout'].includes(response.outcome)
        ? 'Stopped waiting for threads. The request may still be running or counted. Your audio and transcript are preserved.'
        : response.error.message);
      setActivity({ stage: 'complete', message: response.data ? 'Audio, transcript and threads are ready.' : 'Audio and transcript are ready.' });
    } catch (failure) {
      mapStop.current?.abort();
      if (valid()) {
        const stoppedByUser = failure.name === 'AbortError';
        // The M5 was the only engine this browser has, and it could not be reached: say what would make one available.
        const noneLeft = NOT_REACHED.includes(failure.reason) && engineOrder.length === 1;
        if (!stoppedByUser) setError(noneLeft ? `${failure.message} ${noOtherEngine(runtime?.keys)}` : failure.message);
        // A provider that fails without reporting a final stage must not leave the page waiting forever.
        setActivity(current => BUSY_STAGES.includes(current?.stage)
          ? { stage: stoppedByUser ? 'cancelled' : 'error', message: stoppedByUser ? 'Import stopped. Your original audio is preserved.' : failure.message, startedAt: Date.now() }
          : current);
      }
    } finally { running.current = false; }
  }
  function cancel() { current.current?.cancel(); mapStop.current?.abort(); task.cancel(); resetVoiceIdentity(); }
  function skip() { current.current?.skip?.(); }
  const wait = busy && Number.isFinite(activity?.deadlineAt) ? {
    secondsLeft: Math.max(0, Math.ceil((activity.deadlineAt - Date.now()) / 1000)),
    next: activity.skippable && nextSpeech ? SPEECH_PROVIDERS[nextSpeech]?.name : null,
  } : null;
  // A notice about an earlier run does not describe a newly chosen file.
  const chooseFile = useCallback(value => {
    setFallbackNotice(''); setFile(value);
    fileRead.current?.abort();
    if (!value) { setFileCheck(null); return; }
    const controller = new AbortController(); fileRead.current = controller;
    try { importFileType(value); } catch (failure) { setFileCheck({ error: failure.message }); return; }
    setFileCheck({ ready: false });
    // Only the file's metadata is read, on this device.
    importAudioSeconds(value, { signal: controller.signal }).then(
      seconds => setFileCheck({ ready: true, bytes: value.size, seconds: plausibleSeconds(seconds, value.size) }),
      () => { /* Stopped: another file was chosen, or the page was left. */ },
    );
  }, []);
  return { archive, file, setFile: chooseFile, fileCheck, refusedNote, consent, setConsent, bypassCache, setBypassCache, backend, setBackend, recording, audio, transcript, map, fallbackNotice,
    voiceIdentity, speakerNames, renameSpeaker,
    mapReady, claimLiveMap, mapStopSignal, activity, busy, loading, elapsed, wait, skip,
    credentialError: runtime?.credentialError || '', error, speechProviders, mapRoutes, start, cancel };
}
