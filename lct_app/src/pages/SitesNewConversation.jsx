import { useSitesRuntime } from '../contexts/SitesRuntimeContext';
import { requestTranscriptionSession } from '../services/cloud/sonioxSessionClient';
import { savedPart } from '../services/cloud/playableAudio.js';
import { configuredMapRoutes, MAP_PROVIDERS } from '../services/cloud/openRouterClient.js';
import { decideLiveChecks, nextLiveChecksFailure, shouldStopLiveChecksRun, standingLiveChecksFailure, runParallelLiveChecks } from '../services/cloud/liveChecksRunner.js';
import { withCarriedFindings, withEpistemic } from '../services/cloud/bundleFieldMerge.js';
import { countLiveCheckCategories } from '../components/recording/transcriptAnnotations.js';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useConversationArchive } from '../hooks/useConversationArchive.js';
import { useTailnetDefault } from '../hooks/useTailnetDefault.js';
import { useConfirmHistoryLeave } from '../hooks/useConfirmHistoryLeave.js';
import { readLocalConversation } from '../services/cloud/localConversationStore.js';
import { claimRecording } from '../services/cloud/recordingOwnership.js';
import { partsWithoutWords, savedRecording } from '../services/cloud/recordingResume.js';
import SavedRecordingNotice from '../components/recording/SavedRecordingNotice.jsx';
import { ConversationStorageSettings, ConversationStorageStatus } from '../components/recording/ConversationStorage.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CloudConversationSession } from '../services/cloud/cloudConversationSession.js';
import { M5TailnetLiveSession } from '../services/cloud/m5TailnetLiveSession.js';
import { probeTalkMapBridge, TalkMapLocalLiveSession } from '../services/cloud/talkMapLocalLiveSession.js';
import { privateRequest } from '../services/privateFiles.js';
import { liveSpeechPlan } from '../services/cloud/sitesProviderPreferences.js';
import { hasRecordingConsent, m5ServerOrigin, recordingRecipients, rememberRecordingConsent } from '../services/cloud/recordingConsent.js';
import { mapRecipientNames, mapRecipients, ownKeysOnly, readMapConsent, rememberMapConsent } from '../services/cloud/mapConsent.js';
import { recordRecordingTiming } from '../services/cloud/recordingTiming.js';
import { AUDIO_ONLY_SECONDS, durationText } from '../services/cloud/recordingLimits.js';
import { readSitesCostEntries, summarizeSitesCosts } from '../services/cloud/sitesCostStore.js';
import RecordingTranscriptFiles from '../components/recording/RecordingTranscriptFiles.jsx';
import RecordingAudioFiles from '../components/recording/RecordingAudioFiles.jsx';
import ConversationTranscriptPanel from '../components/recording/ConversationTranscriptPanel.jsx';
import VoiceIdentityPanel, { VoiceSampleConsent } from '../components/recording/VoiceIdentityPanel.jsx';
import { useVoiceIdentity } from '../hooks/useVoiceIdentity.js';
import LiveConversationGraph from '../components/recording/LiveConversationGraph.jsx';
import RecordingConversationMap from '../components/recording/RecordingConversationMap.jsx';
import { createRecordingTranscript } from '../services/cloud/recordingTranscript.js';
import RecordingConsentDialog from '../components/recording/RecordingConsentDialog.jsx';
import ConversationTranscriptionSetting from '../components/recording/ConversationTranscriptionSetting.jsx';
import RecordingTimeLeft from '../components/recording/RecordingTimeLeft.jsx';
import CloudRecordingToolbar from '../components/recording/CloudRecordingToolbar.jsx';
import ConversationNavigation, { CloseConversationTools } from '../components/recording/ConversationNavigation.jsx';
import ConversationServiceStatus from '../components/recording/ConversationServiceStatus.jsx';
import LiveMapHeartbeat from '../components/recording/LiveMapHeartbeat.jsx';
import LiveChecksBar from '../components/recording/LiveChecksBar.jsx';
import { stageGeneratedMap } from '../services/cloud/generatedMapHandoff.js';
import { renameArtifactSpeaker } from '../services/youtubeMedia';
import { buildSpeakerDisplayNames } from '../services/speakerDisplay';
import { Compass } from 'lucide-react';

const ACTIVE = new Set(['microphone', 'authorizing', 'connecting', 'recording', 'finalizing']);
const emptyTranscript = { finalText: '', partialText: '', finalTokens: [], partialTokens: [] };
// How far into the audio the transcript reaches. Token times are audio time, so pauses are not counted.
const heardAudioMs = value => Math.max(0, ...[value.finalTokens.at(-1), value.partialTokens.at(-1)].map(token => token?.endMs ?? token?.startMs).filter(Number.isFinite));
const LEAVE_WARNING = 'Leave this conversation? Download or save your audio, transcript and map first. Unsaved copies will be lost.';
// While it records into this browser's storage, leaving loses nothing; it does turn the microphone off.
const PAUSE_WARNING = 'Leave this recording? It pauses, your microphone turns off, and what was recorded is saved in this browser. Come back to this address to resume it.';
// Names typed on this page label the map's own speaker fields; the source transcript keeps its original ids.
// Stored data is read back as untrusted: plain short strings only.
const savedSpeakerNames = value => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).filter(([id, name]) => id.length <= 128 && typeof name === 'string' && name.trim() && name.length <= 80).slice(0, 64))
  : {};
const withSpeakerNames = (bundle, names) => Object.entries(names).reduce((named, [id, name]) => renameArtifactSpeaker(named, id, name), bundle);

async function abortable(signal, work) {
  let abort;
  const interrupted = new Promise((_, reject) => {
    abort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try { return await Promise.race([work(), interrupted]); }
  finally { signal.removeEventListener('abort', abort); }
}

export default function SitesNewConversation() {
  const archive = useConversationArchive(), location = useLocation(), navigate = useNavigate();
  const [restoring, setRestoring] = useState(false);
  const localId = new URLSearchParams(location.search).get('local');
  const [capabilities, setCapabilities] = useState(null), [setup, setSetup] = useState({ startedAt: Date.now() });
  const [activity, setActivity] = useState(null), [elapsed, setElapsed] = useState(0), [pendingRecording, setPendingRecording] = useState(null);
  const [audio, setAudio] = useState(null), [transcript, setTranscript] = useState(emptyTranscript);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [saving, setSaving] = useState(false);
  const [saveStartedAt, setSaveStartedAt] = useState(null);
  const [recording, setRecording] = useState(null), [saveSubject, setSaveSubject] = useState('Audio');
  const [generating, setGenerating] = useState(false);
  const runtime = useSitesRuntime();
  const speechDefault = useTailnetDefault();
  const [chosenBackend, setBackend] = useState('openrouter'), [voiceHealth, setVoiceHealth] = useState(null), [inferenceHealth, setInferenceHealth] = useState(null);
  const [voiceState, setVoiceState] = useState(null);
  const [voiceMetrics, setVoiceMetrics] = useState(null), [mapMetrics, setMapMetrics] = useState(null);
  // The provider transcribing the current recording (or the last one), which differs from the first choice
  // after a fallback. It describes that recording only: once it has ended, the status indicator and the next
  // Start follow liveVoiceProvider again (see shownVoiceProvider).
  const [activeVoiceProvider, setActiveVoiceProvider] = useState(null);
  const backend = inferenceHealth?.ok && runtime?.preferences.map.includes(inferenceHealth.service)
    ? inferenceHealth.service : runtime?.preferences.map[0] || chosenBackend;
  const voiceStarted = useRef(null), voiceFirst = useRef(false), recoverableError = useRef('');

  const handleInferenceHealth = useCallback(event => {
    setInferenceHealth(event);
    if (event?.ok) {
      setMapMetrics(prev => {
        const usage = event.usage || {};
        const inTok = Number(usage.input_tokens) || 0;
        const outTok = Number(usage.output_tokens) || 0;
        const callCost = Number.isFinite(Number(usage.cost_usd)) ? Number(usage.cost_usd) : null;
        const lastLatencyMs = event.latencyMs ?? prev?.lastLatencyMs ?? null;
        const tokensPerSec = outTok > 0 && lastLatencyMs > 50 ? Math.round((outTok / (lastLatencyMs / 1000)) * 10) / 10 : prev?.tokensPerSec ?? null;
        const sevenDay = summarizeSitesCosts(readSitesCostEntries(), '7d');
        return {
          provider: event.service || prev?.provider || '',
          model: event.model || prev?.model || '',
          lastLatencyMs,
          tokensPerSec,
          runs: (prev?.runs || 0) + 1,
          inputTokens: (prev?.inputTokens || 0) + inTok,
          outputTokens: (prev?.outputTokens || 0) + outTok,
          costUsd: callCost != null ? (prev?.costUsd || 0) + callCost : (prev?.costUsd ?? null),
          sevenDayCostUsd: sevenDay.hasReportedCost ? sevenDay.reportedCostUsd : null,
        };
      });
    }
  }, []);

  const [map, setMap] = useState(null), [panel, setPanel] = useState(null), [mapError, setMapError] = useState('');
  const [transcriptMinimized, setTranscriptMinimized] = useState(false), [transcriptFullscreen, setTranscriptFullscreen] = useState(false);
  const [speakerNames, setSpeakerNames] = useState({}), speakerNamesNow = useRef(speakerNames), mapNow = useRef(map);
  const voiceIdentity = useVoiceIdentity(recording?.id);
  const { reset: resetVoiceIdentity } = voiceIdentity;
  mapNow.current = map;
  const [mapSchedule, setMapSchedule] = useState(null), [mapNowRequest, setMapNowRequest] = useState(0);
  const [micStream, setMicStream] = useState(null), [micSilent, setMicSilent] = useState(false);
  const [liveContradictions, setLiveContradictions] = useState(false), [liveAssumptions, setLiveAssumptions] = useState(false), [liveFactCheck, setLiveFactCheck] = useState(false);
  const [liveChecksStatus, setLiveChecksStatus] = useState({ epistemicRunning: false, factCheckRunning: false, error: '' });
  const [thoughtPins, setThoughtPins] = useState([]);
  const liveChecksController = useRef(null), checkedClaims = useRef(new Set()), verifiedClaims = useRef(new Map()), lastCheckedTranscriptLen = useRef(-1);
  // The live-checks run in flight (its controller, transcript length and what it checks), the length whose
  // analysis last failed, and the latest map, which a run's results are merged onto.
  const liveChecksRun = useRef(null), failedLiveCheck = useRef(null), latestMap = useRef(null);
  // Counts settled runs, so the effect decides again once nothing is in flight; and the checks wanted now.
  const [liveChecksSettled, setLiveChecksSettled] = useState(0), liveWantsNow = useRef(null);
  // The whole provider order. The map indicator follows one provider; with the visitor's own key elsewhere in
  // the order, a shared limit on the Site's key does not by itself stop a map, so the indicator is given the order.
  const mapRoutes = useMemo(() => (runtime ? configuredMapRoutes(runtime) : []), [runtime]);
  const personalMapRoutes = useMemo(() => mapRoutes.filter(route => Boolean(route.key)), [mapRoutes]);
  const liveCheckCounts = useMemo(() => countLiveCheckCategories(map), [map]);
  const liveAnnotationFlags = useMemo(() => ({
    showContradictions: liveContradictions,
    showAssumptions: liveAssumptions,
    showFactChecks: liveFactCheck,
  }), [liveContradictions, liveAssumptions, liveFactCheck]);
  const mapReady = useCallback(bundle => { const named = withCarriedFindings(latestMap.current, withSpeakerNames(bundle, speakerNamesNow.current)); latestMap.current = named; setMap(named); archive.update({ map: named }); setNotice(''); }, [archive.update]);
  const keepAttempts = useCallback(used => { if (used === mapAttempts.current) return; mapAttempts.current = used; archive.update({ mapAttempts: used }); }, [archive.update]);
  const renameSpeaker = useCallback((speakerId, name) => {
    speakerNamesNow.current = { ...speakerNamesNow.current, [speakerId]: name };
    setSpeakerNames(speakerNamesNow.current);
    // Kept with the conversation, which is written to this device only when the user chose to save it here.
    archive.update({ speakerNames: speakerNamesNow.current });
    // An existing map takes the name at once; later maps take it as they arrive.
    if (!mapNow.current) return;
    const named = renameArtifactSpeaker(mapNow.current, speakerId, name);
    setMap(named); archive.update({ map: named });
  }, [archive.update]);
  // The person's own choice of mode, and the mode Start found. They are kept apart: a mode nobody chose must not
  // stop Start from asking whether the M5 answers, or outlast the dialog and recording it was found for.
  const [transcriptionChoice, setTranscriptionChoice] = useState(null), [startMode, setStartMode] = useState(null);
  const [talkMapBridge, setTalkMapBridge] = useState(null), [useTalkMapMac, setUseTalkMapMac] = useState(false), [talkMapMode, setTalkMapMode] = useState('meeting');
  const session = useRef(null), setupRequest = useRef(null), saveRequest = useRef(null), alive = useRef(true), starting = useRef(false), stopControl = useRef(null), resumeControl = useRef(null);
  // While a saved recording is being read, panels open from the top bar only. Opening one, even to close it
  // again, is the person's choice, and reading keeps it.
  const panelChosen = useRef(false);
  const choosePanel = useCallback(next => { panelChosen.current = true; setPanel(next); }, []);

  // A recording opened from this browser: what it has, and whether this tab may change it (recordingOwnership.js).
  const [savedPause, setSavedPause] = useState(null), [elsewhere, setElsewhere] = useState(false), [filling, setFilling] = useState(false);
  const claim = useRef(null), keeps = useRef(false), mapAttempts = useRef(0);
  // One thing at a time may be done with a recording opened from this browser, from the press until a session has it.
  const taking = useRef(null), savedWork = useRef(null);
  // Counts how often this page was hidden for leaving. What was waiting then does not go on when the page comes back.
  const visit = useRef(0);
  const { restored: openArchive, readOnly: openReadOnly } = archive;
  const present = useCallback((value, owner) => {
    resetVoiceIdentity();
    setRecording(value.recording); setTranscript(value.transcript); setMap(value.map);
    const gaps = value.stage === 'stopped' ? partsWithoutWords(value) : 0;
    setAudio(value.audio && gaps ? { ...value.audio, transcriptGaps: gaps } : value.audio);
    speakerNamesNow.current = { ...Object.fromEntries(buildSpeakerDisplayNames(value.map)), ...savedSpeakerNames(value.speakerNames) }; setSpeakerNames(speakerNamesNow.current);
    const saved = owner ? savedRecording(value) : null;
    mapAttempts.current = saved?.mapAttempts || 0;
    setSavedPause(saved); setElsewhere(!owner);
    setActivity({ stage: value.stage === 'stopped' ? 'stopped' : saved ? 'paused' : 'recovered', startedAt: value.updatedAt, message: 'Opened from this device. Your microphone is off.', quiet: true });
    // Announced, not drawn (owner, 2026-11-30). Start shows that nothing records.
    // Audio only, or cut off before its first word: the canvas would look like a new page, so open what there is.
    if (owner && value.audio && !value.map && !value.transcript.finalTokens.length && !value.transcript.partialText && !panelChosen.current) setPanel('files');
    keeps.current = owner;
    if (owner) openArchive(value, { addOnly: !value.recording.source }); else openReadOnly('Open in another tab · not changed here');
    if (value.mapUnreadable) setNotice('Your audio and transcript are available. This saved map could not be read; its stored copy has not been changed. You can generate another map.');
  }, [openArchive, openReadOnly, resetVoiceIdentity]);
  useEffect(() => {
    // Route updates during Start must not reload the prior saved recording over a new session.
    if (!localId || recording) { setRestoring(false); return; }
    let cancelled = false; setRestoring(true); setError('');
    const own = claimRecording(localId);
    own.ready.then(async state => {
      const value = await readLocalConversation(localId);
      if (cancelled) return;
      if (!value) throw new Error('This conversation is not saved in this browser.');
      claim.current = own;
      present(value, state === 'mine');
    }).catch(failure => { if (!cancelled) setError(failure.message); }).finally(() => { if (!cancelled) setRestoring(false); });
    // The other tab was closed. What it saved last is what goes on here.
    void own.freed.then(() => readLocalConversation(localId)).then(value => {
      if (value && alive.current && claim.current === own) present(value, true);
    }).catch(failure => { if (alive.current && claim.current === own) setError(failure.message); });
    return () => { cancelled = true; if (claim.current !== own) own.release(); };
  }, [localId, recording?.id, present]);

  const checkCapabilities = useCallback(async () => {
    setupRequest.current?.abort();
    const controller = new AbortController(); setupRequest.current = controller;
    setSetup({ startedAt: Date.now() }); setError('');
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 15_000);
    const started = Date.now(); let outcome = 'error';
    try {
      const [transcription, storage] = await Promise.allSettled(
        ['/api/cloud/soniox/status', '/api/cloud/files/status'].map(path => abortable(controller.signal, async () => {
          const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
          if (!response.ok) throw new Error('Recording setup is unavailable. Local audio recording is still available; retry setup for cloud features.');
          const value = await response.json();
          if (!value || typeof value.enabled !== 'boolean') throw new Error('Recording setup returned an unreadable response. Retry setup for cloud features.');
          return value;
        })),
      );
      const failed = [transcription, storage].find(result => result.status === 'rejected');
      outcome = controller.signal.aborted ? timedOut ? 'timeout' : 'cancelled' : failed ? 'error' : 'success';
      if (alive.current && setupRequest.current === controller) {
        if (outcome !== 'cancelled') {
          setCapabilities({
            transcription: transcription.status === 'fulfilled' ? transcription.value : null,
            storage: storage.status === 'fulfilled' ? storage.value : null,
          });
        }
        if (failed) setError(controller.signal.aborted ? 'Setup stopped or timed out. Local recording is still available; retry setup for transcription and private saving.' : failed.reason.message);
      }
    } finally {
      window.clearTimeout(timeout);
      recordRecordingTiming('setup', 'setup', started, outcome);
      if (setupRequest.current === controller) { setupRequest.current = null; if (alive.current) setSetup(null); }
    }
  }, []);

  const checkTalkMap = useCallback(async () => {
    const status = await probeTalkMapBridge();
    if (!alive.current) return;
    setTalkMapBridge(status.ok ? status : null);
    if (!status.ok) setUseTalkMapMac(false);
  }, []);
  const checkSpeechDefault = speechDefault?.check;
  const refreshServices = useCallback(() => { void checkCapabilities(); void checkSpeechDefault?.(); void checkTalkMap(); }, [checkCapabilities, checkSpeechDefault, checkTalkMap]);

  useEffect(() => {
    alive.current = true; void checkCapabilities(); void checkTalkMap();
    return () => { alive.current = false; setupRequest.current?.abort(); saveRequest.current?.abort(); liveChecksController.current?.abort();
      // Leaving pauses: the microphone is off at once, and what the recorder still hands over is saved. The lock goes last.
      const going = session.current, kept = claim.current; claim.current = null;
      const closed = keeps.current && going?.leave ? going.leave() : going?.cancel();
      const saved = Promise.allSettled([closed, savedWork.current]).then(() => flushArchive.current());
      kept?.release(saved);
    };
  }, [checkCapabilities, checkTalkMap]);
  const flushArchive = useRef(archive.flush);
  flushArchive.current = archive.flush;
  useEffect(() => {
    // A reload or a closed tab: whatever the browser still lets happen. What the recorder handed over is on its way already.
    const hide = () => { visit.current += 1; if (keeps.current) { void session.current?.leave?.(); void flushArchive.current(); } };
    const hidden = () => { if (document.visibilityState === 'hidden') void flushArchive.current(); };
    window.addEventListener('pagehide', hide); document.addEventListener('visibilitychange', hidden);
    return () => { window.removeEventListener('pagehide', hide); document.removeEventListener('visibilitychange', hidden); };
  }, []);
  useEffect(() => {
    const started = saveStartedAt || (ACTIVE.has(activity?.stage) ? activity.startedAt : setup?.startedAt || activity?.startedAt);
    const offset = activity?.stage === 'recording' ? activity.elapsedOffsetMs || 0 : 0;
    setElapsed(started ? Math.max(0, Math.floor((Date.now() - started + offset) / 1000)) : 0);
    if (!started || (!saveStartedAt && !setup && activity && !ACTIVE.has(activity.stage))) return;
    const timer = window.setInterval(() => setElapsed(Math.max(0, Math.floor((Date.now() - started + offset) / 1000))), 1000);
    return () => window.clearInterval(timer);
  }, [activity, setup, saveStartedAt]);

  // While the speech order is the default one, Start asks once more whether the M5 answers, so turning
  // Tailscale on needs no reload. It asks unless the person chose audio only: with Soniox closed the page is on
  // audio only by itself, and the M5 may be what makes transcription possible. The wait is short and bounded.
  // The request then runs from an effect, in a render that has the answer: whether this is transcribed, what
  // the dialog names and what is recorded are all decided there, from what is true then.
  const [startAsked, setStartAsked] = useState(false), [askingStart, setAskingStart] = useState(false);
  const startPressed = useRef(false), wanted = useRef('start');
  // 'start', or what is wanted of a recording opened from this browser: 'resume', 'fill' or 'finish'.
  async function pressStart(action = 'start') {
    if (startPressed.current) return;
    wanted.current = action;
    const audioOnly = action === 'start' ? transcriptionChoice === false : !recording?.transcribe;
    if (audioOnly || !speechDefault?.automatic) { requestNow.current(); return; }
    const here = visit.current;
    startPressed.current = true; setAskingStart(true);
    try { await speechDefault.checkForStart(); } finally { startPressed.current = false; }
    if (alive.current) { setAskingStart(false); if (here === visit.current) setStartAsked(true); }
  }
  const requestNow = useRef(null);
  requestNow.current = () => (wanted.current === 'start' ? requestRecording(transcribe) : requestSaved(wanted.current));
  useEffect(() => {
    if (!startAsked) return;
    setStartAsked(false);
    requestNow.current();
  }, [startAsked]);

  function requestRecording(transcribe) {
    if (restoring || !supported || ACTIVE.has(activity?.stage) || saving || generating || (transcribe && !live)) return;
    if ((audio || transcript.finalTokens.length) && !['saved', 'readonly'].includes(archive.status.state) && !window.confirm('Start another recording? Download or save the current audio and transcript first. Starting again replaces them in this tab.')) return;
    setStartMode(transcribe);
    // What was agreed to is what may happen: the Soniox fallback is used only if it was named. The
    // provider is frozen too, so one that becomes available while the dialog is open cannot receive
    // audio the dialog never named.
    // The M5 address is frozen with the rest: Settings saved in another tab reach this page while the
    // dialog is open, and the recording must go to the server that was named, not a newer address.
    const voiceProvider = transcribe ? liveVoiceProvider : null;
    const sonioxFallback = transcribe && livePlan.sonioxFallback;
    const viaTalkMap = Boolean(transcribe && useTalkMapMac && talkMapBridge?.ok);
    const viaM5 = voiceProvider === 'm5_tailnet';
    const m5Url = (viaM5 || viaTalkMap) ? runtime?.preferences.m5TailnetUrl || '' : '';
    // The server's token travels with its address, so a token saved for another server cannot be sent here.
    const plan = { transcribe, voiceProvider, sonioxFallback, m5Url,
      m5Token: (viaM5 || viaTalkMap) ? runtime?.keys.m5_tailnet || '' : '',
      includeVoiceSamples: Boolean((viaM5 || (viaTalkMap && m5Url)) && voiceIdentity.enabled) };
    const recipients = recordingRecipients(plan);
    // Asked once per destination in this browser (recordingConsent.js). Already agreed: start now.
    const agreed = hasRecordingConsent(recipients);
    // Whoever is named, or was answered for, now is who this recording may send words to, also when the order changes
    // before its first words.
    plan.mapOrder = { recipients: mapRecipients(mapRoutes), ownKeys: transcribe && ownKeysOnly(mapRoutes) };
    // The same for who may receive the words for maps, when the order is all the visitor's own keys (mapConsent.js).
    const words = plan.mapOrder.ownKeys ? plan.mapOrder.recipients : [];
    const mapQuestion = words.length && readMapConsent(words) === null
      ? { words, names: mapRecipientNames(mapRoutes, MAP_PROVIDERS) } : null;
    if (agreed && !mapQuestion) { void start(plan); return; }
    setPendingRecording({ ...plan, recipients, agreed, mapQuestion, m5Server: voiceProvider === 'm5_tailnet' ? m5ServerOrigin(m5Url) : '' });
  }

  // Resume, Finish and Transcribe for a recording opened from this browser. They go where this recording was agreed
  // to go. Another provider, or the M5 at another address, is asked about, even if this browser agreed to it before.
  function requestSaved(action) {
    if (!savedPause || restoring || saving || generating || filling || taking.current || session.current) return;
    const sends = recording.transcribe && (action === 'resume' || savedPause.pending.length > 0);
    if (!sends) { void take(() => (action === 'finish' ? finishSaved(null) : start({ transcribe: false }, savedPause))); return; }
    const before = savedPause.provider;
    const provider = action !== 'resume' ? (m5Live ? 'm5_tailnet' : null)
      : before === 'm5_tailnet' && m5Live ? before : before === 'soniox' && sonioxLive ? before : livePlan.provider;
    if (!provider || (action === 'resume' && !live)) {
      if (action !== 'finish') { setError('Transcription is not available now, so nothing was started. Your recording is kept. Try again later, or finish it as it is.'); return; }
      if (window.confirm(`Finish without words for ${savedPause.pending.length === 1 ? 'one part' : `${savedPause.pending.length} parts`}? The speech server is not available now. The audio is kept.`)) void take(() => finishSaved(null));
      return;
    }
    const viaM5 = provider === 'm5_tailnet', m5Url = viaM5 ? runtime?.preferences.m5TailnetUrl || '' : '';
    const plan = { transcribe: true, voiceProvider: provider, m5Url, m5Token: viaM5 ? runtime?.keys.m5_tailnet || '' : '', sonioxFallback: false, action };
    const agreed = savedPause.recipients || [];
    const covered = candidate => recordingRecipients(candidate).every(recipient => agreed.includes(recipient) || (recipient === 'soniox:fallback' && agreed.includes('soniox')));
    const withFallback = { ...plan, sonioxFallback: action === 'resume' && viaM5 && livePlan.sonioxFallback };
    const chosen = [withFallback, plan].find(covered);
    if (chosen) { void carryOut(chosen); return; }
    if (action === 'resume') setNotice('');
    setPendingRecording({ ...withFallback, recipients: recordingRecipients(withFallback), m5Server: viaM5 ? m5ServerOrigin(m5Url) : '' });
  }
  function carryOut(plan) {
    if (!plan.action) return start(plan);
    return take(() => (plan.action === 'resume' ? start(plan, savedPause) : plan.action === 'fill' ? fillSaved(plan) : finishSaved(plan)));
  }
  async function take(action) {
    if (taking.current || session.current) return;
    // Its own mark: an action that ends late must not unlock what another one is doing by then.
    const mark = {};
    taking.current = mark; setFilling(true);
    try { await action(); } finally { if (taking.current === mark) { taking.current = null; if (alive.current) setFilling(false); } }
  }
  // Stop makes parts without words final, so it asks when there are some; "no" pauses instead.
  function stopSession() {
    // Before it records, Stop only goes back to the paused recording, and there is nothing to ask.
    const waiting = ['recording', 'paused', 'finalizing'].includes(activity?.stage) ? session.current?.waitingParts?.() || 0 : 0;
    if (!waiting || withoutWords(waiting)) void session.current?.stop(); else if (activity?.stage === 'recording') void session.current?.pause();
  }
  /** Back to the saved recording: nothing was recorded or ended, and everything can be tried again. */
  function pausedAgain(saved) {
    session.current = null; setSavedPause(saved); setActivity({ stage: 'paused', startedAt: Date.now(), message: 'Your microphone is off.' });
  }
  const withoutWords = left => window.confirm(`Finish without words for ${left === 1 ? 'one part' : `${left} parts`}? They have not been transcribed. The audio is kept.`);
  /** The saved recording as it is stored now, in this tab's name; or null, with the reason said. */
  async function readSaved() {
    const here = visit.current;
    // Nothing is recorded or sent on top of a save that failed: it is tried again first.
    if (!await archive.flush({ retry: true })) { if (alive.current) setError('What is in this tab could not be saved in this browser, so nothing was started. Free some space, or download your files, and try again.'); return null; }
    const value = await readLocalConversation(recording.id);
    if (!alive.current || here !== visit.current) return null;
    const saved = value && claim.current && !elsewhere ? savedRecording(value) : null;
    if (saved && value.revision === archive.revision()) return saved;
    setError('This conversation changed in another tab, so nothing was done here. Reload this page to see what is saved.');
    return null;
  }
  // A part that failed and then succeeded leaves no error behind.
  function clearRecoverable() {
    if (!recoverableError.current) return;
    const cleared = recoverableError.current; recoverableError.current = '';
    setError(current => current === cleared ? '' : current); setVoiceHealth(current => current?.ok === false && current.detail === cleared ? null : current);
  }
  async function fillSaved(plan) {
    setError('');
    try {
      const saved = await readSaved();
      if (!saved || session.current) return;
      voiceStarted.current = Date.now();
      const m5 = makeSession('m5', plan, saved);
      session.current = m5;
      savedWork.current = m5.fillSaved().finally(() => {
        archive.update({ resume: m5.resumeInfo() });
        if (session.current === m5) session.current = null;
      });
      try { await savedWork.current; } finally { savedWork.current = null; }
      const left = alive.current ? await readSaved() : null;
      if (left) setSavedPause(left);
      if (left && !left.pending.length) clearRecoverable();
    } catch (failure) { if (alive.current) setError(failure.message); }
  }
  async function finishSaved(plan) {
    setError('');
    try {
      const saved = await readSaved();
      if (!saved || session.current) return;
      voiceStarted.current = Date.now();
      const done = makeSession(plan || saved.provider === 'm5_tailnet' ? 'm5' : 'cloud', plan || { transcribe: recording.transcribe }, saved);
      session.current = done; setSavedPause(null);
      // Without a plan the person was asked already. A page that is going is not asked: the recording stays paused.
      const accept = left => !plan || (alive.current && withoutWords(left));
      savedWork.current = done.finishSaved({ transcribe: Boolean(plan) || Boolean(recording.transcribe && saved.provider !== 'm5_tailnet'), accept });
      let ended;
      try { ended = await savedWork.current; } finally { savedWork.current = null; if (session.current === done) session.current = null; }
      if (!ended && alive.current) pausedAgain((await readSaved()) || saved);
    } catch (failure) { if (alive.current) { setError(failure.message); pausedAgain(savedPause); } }
  }

  // Start can begin a recording without the dialog, so two quick presses must not start two sessions.
  // The flag covers only the moment before the first stage arrives; after that the stage itself blocks a
  // second start. It is cleared there as well as here, so a start that never settles (a microphone
  // prompt left unanswered, then Stop) cannot block every later recording.
  async function start(plan, from = null) {
    if (starting.current) return;
    const mark = {};
    starting.current = mark;
    try { await begin(plan, from); } finally { if (starting.current === mark) starting.current = null; }
  }

  // `from`: the saved recording this session goes on from. Until it records, nothing about it is stored, so a resume
  // that fails leaves the recording as it was.
  function makeSession(kind, { transcribe, m5Url = '', m5Token = '', includeVoiceSamples = false, voiceRecordingId }, from = null) {
    let made, recorded = !from;
    const mine = () => session.current === made, shown = () => alive.current && mine();
    // The archive outlives this page: a page that was left still stores what the recorder hands over last.
    const keep = patch => { if (mine()) archive.update({ ...patch, ...(made.resumeInfo ? { resume: made.resumeInfo() } : {}) }); };
    const onStage = value => {
      // Stopped before it recorded anything, perhaps with the microphone prompt still open: paused as before.
      if (from && !recorded && value.stage === 'cancelled') { if (shown()) pausedAgain(from); return; }
      if (shown()) setActivity(value);
      recorded ||= ['recording', 'stopped'].includes(value.stage);
      if (recorded) keep({ stage: value.stage });
    };
    const onAudio = value => { if (shown()) setAudio(value); keep({ segments: value.segments.map(savedPart) }); };
    const onAudioChunk = chunk => { if (mine()) { keep({}); archive.append(chunk); } };
    const onMicStream = value => { if (shown()) setMicStream(value); };
    if (kind === 'talkmap') {
      made = new TalkMapLocalLiveSession({
        url: talkMapBridge.url,
        mode: talkMapMode,
        m5Url,
        m5Token,
        onStage,
        onAudio,
        onAudioChunk,
        onVoiceSamples: includeVoiceSamples && voiceRecordingId
          ? values => { if (shown()) voiceIdentity.collect(voiceRecordingId, values); } : undefined,
        onTranscript: value => { keep({ transcript: value }); if (!shown()) return; setTranscript(value); if (value.finalTokens.length || value.partialTokens.length) { const firstWords = !voiceFirst.current; voiceFirst.current = true; const ttftMs = Math.max(0, Date.now() - voiceStarted.current); setVoiceHealth({ service: 'talkmap_mac', ok: true, at: Date.now(), detail: firstWords ? `First words received in ${(ttftMs / 1000).toFixed(1)} s via TalkMap Mac helper.` : 'Receiving on-device Mic + System Audio transcript from TalkMap.' }); } },
        onMetrics: metrics => { if (shown()) setVoiceMetrics(prev => ({ ...metrics, lastWordAt: metrics.lastWordAt ?? prev?.lastWordAt ?? null })); },
        onFailure: failure => { if (shown()) { setError(failure.message); setVoiceHealth({ service: 'talkmap_mac', ok: false, at: Date.now(), detail: failure.message }); } },
      });
      return made;
    }
    if (kind === 'm5') {
      made = new M5TailnetLiveSession({
        url: m5Url,
        token: m5Token,
        ...(from ? { resumeFrom: from } : {}),
        onStage: value => { onStage(value); if (shown() && value.stage === 'stopped') clearRecoverable(); },
        onAudio, onAudioChunk, onMicStream,
        onVoiceSamples: includeVoiceSamples && voiceRecordingId
          ? values => { if (shown()) voiceIdentity.collect(voiceRecordingId, values); } : undefined,
        onTranscript: value => { keep({ transcript: value }); if (!shown()) return; setTranscript(value); if (value.finalTokens.length || value.partialTokens.length) { setVoiceMetrics(prev => ({ ...prev, lastWordAt: Date.now() })); const firstWords = !voiceFirst.current; voiceFirst.current = true; const ttftMs = Math.max(0, Date.now() - voiceStarted.current); setVoiceHealth({ service: 'm5_tailnet', ok: true, at: Date.now(), detail: firstWords ? `First words received in ${(ttftMs / 1000).toFixed(1)} s via M5 Tailnet.` : 'Receiving diarized chunks from M5 Tailnet.' }); } },
        onMetrics: metrics => { if (shown()) setVoiceMetrics(prev => ({ ...metrics, lastWordAt: prev?.lastWordAt ?? null })); },
        onFailure: failure => { if (shown()) { recoverableError.current = failure.recoverable ? failure.message : ''; setError(failure.message); setVoiceHealth({ service: 'm5_tailnet', ok: false, at: Date.now(), detail: failure.message }); } },
      });
      return made;
    }
    made = new CloudConversationSession({
      ...(from ? { resumeFrom: from } : {}),
      onStage, onAudio, onAudioChunk, onMicStream,
      onTranscript: value => { keep({ transcript: value }); if (!shown()) return; setTranscript(value); if (recorded && made.state !== 'idle' && (value.finalTokens.length || value.partialTokens.length)) { const firstWords = !voiceFirst.current; voiceFirst.current = true; const now = Date.now(); const elapsedMs = Math.max(0, now - voiceStarted.current); const heardMs = heardAudioMs(value); setVoiceMetrics(prev => ({ provider: 'soniox', ttftMs: prev?.ttftMs ?? elapsedMs, lastLatencyMs: null, lastWordAt: now, audioSeconds: heardMs ? Math.round(heardMs / 1000) : prev?.audioSeconds ?? null, costUsd: heardMs ? (heardMs / 60_000) * 0.002 : prev?.costUsd ?? null })); setVoiceHealth({ service: 'soniox', ok: true, at: now, detail: firstWords ? `First words received after ${Math.round(elapsedMs / 1000)} s, including setup and waiting for speech.` : 'Transcript is receiving words from Soniox.' }); } },
      onFailure: failure => { if (shown()) { setError(failure.message); if (transcribe) setVoiceHealth({ service: 'soniox', ok: false, at: Date.now(), detail: failure.message }); } },
    });
    return made;
  }

  async function begin(plan, resuming) {
    const { transcribe, voiceProvider: consentedProvider = null, sonioxFallback = false, mapOrder = null } = plan;
    if (restoring || !supported || ACTIVE.has(activity?.stage) || saving || generating || (transcribe && !live)) return;
    setPendingRecording(null);
    let from = null;
    let voiceRecordingId = recording?.id;
    if (resuming) {
      from = await readSaved();
      // Never two sessions: whatever was started meanwhile has the recording, and a second microphone would belong to nobody.
      if (!from || session.current) return;
      setError(''); setNotice(''); setPanel(null);
      // Who this recording may be sent to is kept with it: what was agreed to before, and what was just agreed to.
      const recipients = [...new Set([...(from.recipients || []), ...recordingRecipients(plan)])];
      const continued = { ...recording, recipients };
      setRecording(continued); archive.update({ recording: continued });
    } else {
      const id = globalThis.crypto?.randomUUID?.();
      if (!id) { setError('This browser could not create a recording identifier. Retry in a supported browser.'); return; }
      voiceRecordingId = id;
      session.current?.cancel(); setAudio(null); setMap(null); setMapError(''); setPanel(null); setTranscript(emptyTranscript); setError(''); setNotice('');
      speakerNamesNow.current = {}; setSpeakerNames({}); setMicStream(null); setMicSilent(false);
      resetVoiceIdentity();
      liveChecksController.current?.abort(); liveChecksRun.current = null; checkedClaims.current.clear(); verifiedClaims.current.clear(); lastCheckedTranscriptLen.current = -1; failedLiveCheck.current = null;
      setLiveChecksStatus({ epistemicRunning: false, factCheckRunning: false, error: '' });
      setThoughtPins([]); setLocate(null); setSavedPause(null); setElsewhere(false); mapAttempts.current = 0;
      const nextRecording = { id, startedAt: Date.now(), transcribe, retention: archive.preference, recipients: recordingRecipients(plan),
        ...(mapOrder ? { mapAnswer: { recipientSet: JSON.stringify(mapOrder.recipients), yes: mapOrder.ownKeys && readMapConsent(mapOrder.recipients) === true } } : {}) };
      claim.current?.release(archive.flush());
      keeps.current = archive.preference === 'local';
      claim.current = keeps.current ? claimRecording(id) : null;
      setRecording(nextRecording); archive.begin(nextRecording, archive.preference, { addOnly: true });
      navigate(archive.preference === 'local' ? `/new?local=${id}` : '/new', { replace: true });
    }
    setVoiceHealth(null); setInferenceHealth(null); setVoiceMetrics(null); setMapMetrics(null); voiceStarted.current = Date.now(); voiceFirst.current = false;
    // Only the provider the dialog named: never whichever is preferred by the time the user confirms.
    const useTalkMapLive = Boolean(transcribe && useTalkMapMac && talkMapBridge?.ok);
    const useM5Live = !useTalkMapLive && transcribe && consentedProvider === 'm5_tailnet';
    const startCloud = cloud => {
      const key = runtime?.keys.soniox;
      const limitSeconds = key
        ? (capabilities?.transcription?.personal_max_session_seconds ?? capabilities?.transcription?.max_session_seconds)
        : capabilities?.transcription?.max_session_seconds;
      return cloud.start({ transcribe, maxSessionSeconds: transcribe ? limitSeconds : AUDIO_ONLY_SECONDS,
        ...(key ? { requestSession: ({ signal }) => requestTranscriptionSession({ signal, key }) } : {}) });
    };
    const next = makeSession(useTalkMapLive ? 'talkmap' : (useM5Live ? 'm5' : 'cloud'), { ...plan, voiceRecordingId }, from);
    setActiveVoiceProvider(transcribe ? (useTalkMapLive ? 'talkmap_mac' : (useM5Live ? 'm5_tailnet' : 'soniox')) : null);
    session.current = next;
    // From here the session has it: Stop works, and a microphone prompt left open does not hold anything else up.
    taking.current = null; setFilling(false);
    // A resume that recorded nothing, because it failed or was stopped first: paused as before, and can be tried again.
    const backToPaused = made => { if (from && alive.current && session.current === made) pausedAgain(from); };
    const settledStart = made => {
      if (from && alive.current && session.current === made) setSavedPause(null);
    };
    try {
      if (useTalkMapLive || useM5Live) await next.start(); else await startCloud(next);
      settledStart(next);
    } catch (failure) {
      if (!alive.current || session.current !== next) return;
      // The M5 server could not be reached before anything was recorded. Settings lists the speech
      // providers in order, so carry on with Soniox when it is set up (the consent dialog named it).
      if (useM5Live && failure?.canTryNext && sonioxFallback && sonioxLive) {
        const waiting = from?.pending.length || 0;
        const fallbackLimit = runtime?.keys.soniox
          ? (capabilities?.transcription?.personal_max_session_seconds ?? capabilities?.transcription?.max_session_seconds)
          : capabilities?.transcription?.max_session_seconds;
        setError(''); setNotice(`${failure.message} Using Soniox instead. It stops by itself after ${durationText(fallbackLimit)} at most.${waiting ? ` ${waiting === 1 ? 'One earlier part has' : `${waiting} earlier parts have`} no words yet. Pause and reload this page to transcribe ${waiting === 1 ? 'it' : 'them'} when the M5 answers again.` : ''}`);
        // Nothing from the M5 attempt may describe the Soniox session.
        setVoiceHealth(null); setVoiceMetrics(null); voiceStarted.current = Date.now(); voiceFirst.current = false;
        const cloud = makeSession('cloud', plan, from);
        session.current = cloud; setActiveVoiceProvider('soniox');
        try { await startCloud(cloud); settledStart(cloud); } catch (again) { if (alive.current && session.current === cloud) { setError(again.message); backToPaused(cloud); } }
        return;
      }
      setError(failure.message); backToPaused(next);
    }
  }

  async function savePrivate(file, subject) {
    if (!privateSaving || !file?.size || saving || generating || ACTIVE.has(activity?.stage)) return;
    const controller = new AbortController(); saveRequest.current = controller;
    const started = Date.now(); let outcome = 'error';
    setSaving(true); setSaveStartedAt(started); setSaveSubject(subject); setError(''); setNotice('');
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 30_000);
    try {
      await abortable(controller.signal, () => privateRequest('/api/cloud/files', { method: 'POST', file, signal: controller.signal }));
      outcome = 'success';
      if (alive.current && !controller.signal.aborted) setNotice(`${subject} saved to your private cloud files.`);
    } catch (failure) {
      outcome = controller.signal.aborted ? timedOut ? 'timeout' : 'cancelled' : 'error';
      if (alive.current) setError(controller.signal.aborted ? 'Saving stopped or timed out. Keep this file here and check your private files before retrying; the upload outcome may be uncertain.' : failure.message);
    } finally {
      window.clearTimeout(timeout); if (saveRequest.current === controller) saveRequest.current = null;
      recordRecordingTiming('saving', 'private-save', started, outcome);
      if (alive.current) { setSaving(false); setSaveStartedAt(null); }
    }
  }

  const active = ACTIVE.has(activity?.stage);
  // While recording the screen stays clean; the status is still announced to assistive technology.
  const recordingNow = (active && activity?.stage !== 'finalizing') || activity?.stage === 'paused';
  // At the shared limit, transcription is closed for now: say so, and start audio-only (a personal key has its own limit).
  // The same holds while the Site has paused shared calls (its shared budget cannot be read), but no limit
  // was reached then, so the page says paused.
  const voicePaused = !runtime?.keys.soniox && voiceState === 'paused';
  const voiceLimited = voicePaused || (!runtime?.keys.soniox && voiceState === 'limited');
  const speechOrder = runtime?.preferences.speech || ['soniox'];
  const sonioxAvailable = !voiceLimited && Boolean(runtime?.keys.soniox
    ? capabilities?.transcription?.personal_enabled : capabilities?.transcription?.enabled);
  const sonioxLive = sonioxAvailable && speechOrder.includes('soniox');
  const m5Live = speechOrder.includes('m5_tailnet');
  // The same rule Settings describes: the first enabled provider that can transcribe live.
  const livePlan = liveSpeechPlan(speechOrder, { sonioxAvailable });
  const liveVoiceProvider = livePlan.provider || 'soniox';
  const live = (useTalkMapMac && Boolean(talkMapBridge?.ok)) || (runtime?.credentialsReady !== false && (sonioxLive || m5Live));
  // A fast check stays silent; only one that runs past two seconds says so.
  const slowSetup = Boolean(setup && elapsed >= 2);
  // At the shared limit the page records audio only; the visitor's own choice returns when it lifts.
  // A mode found by an earlier Start: transcription stays wanted if it closes since (the page then says so rather than
  // recording audio only), while audio only lasts just as long as its dialog or recording.
  const inUse = Boolean(pendingRecording) || active || activity?.stage === 'paused';
  const transcribe = voiceLimited && !m5Live ? false : transcriptionChoice ?? (startMode === true || (startMode === false && inUse) ? startMode : Boolean(live));
  // If transcription closes while its consent dialog is open, Confirm would do nothing; close the
  // dialog so the page can say why and offer audio only.
  // The same goes for a dialog that named Soniox when Soniox has closed since, even though the M5 keeps
  // transcription available: confirming would replace the current recording and start a session that is
  // known to be refused. Pressing Start again asks about the provider that is available now.
  useEffect(() => {
    if (pendingRecording?.transcribe && (!live || (pendingRecording.voiceProvider === 'soniox' && !sonioxLive))) setPendingRecording(null);
  }, [pendingRecording, live, sonioxLive]);
  useEffect(() => { starting.current = null; }, [activity]);
  useEffect(() => { if (active) stopControl.current?.focus(); }, [active]);
  useEffect(() => { if (activity?.stage === 'paused') resumeControl.current?.focus(); }, [activity?.stage]);
  const privateSaving = capabilities?.storage?.enabled && capabilities?.storage?.configured && !capabilities?.storage?.synthetic_only;
  const supported = Boolean(navigator.mediaDevices?.getUserMedia && globalThis.MediaRecorder);
  const complete = Boolean(audio?.complete && !audio?.transcriptGaps && activity?.stage === 'stopped');
  const ready = Boolean(recording?.transcribe && transcript.finalTokens.length);
  const recordingArtifact = useMemo(() => {
    if (!ready) return null;
    const source = { recordingId: recording.id, startedAt: recording.startedAt, finalTokens: transcript.finalTokens, complete };
    try { return { ...createRecordingTranscript(source), source }; }
    catch { return { error: 'The transcript file could not be prepared within its size or data limits. Your final text is still available to copy on this page.' }; }
  }, [ready, recording, transcript.finalTokens, complete]);
  const liveVoiceMetrics = useMemo(() => {
    const finalText = transcript.finalText || '';
    const words = finalText.trim() ? finalText.trim().split(/\s+/).length : 0;
    const speakers = new Set((transcript.finalTokens || []).map(t => t.speaker).filter(Boolean)).size;
    const audioBytes = audio?.segments?.length ? audio.segments.reduce((sum, s) => sum + (s.blob?.size || s.bytes || 0), 0) : audio?.blob?.size || 0;
    // While recording, the page clock is the audio length; it excludes pauses. Afterwards, the last heard position.
    const secs = (activity?.stage === 'recording' ? elapsed : 0) || voiceMetrics?.audioSeconds || 0;
    const wpm = words >= 5 && secs >= 5 ? Math.round((words / secs) * 60) : null;
    if (!voiceMetrics && !words && !audioBytes) return null;
    return {
      provider: voiceMetrics?.provider || activeVoiceProvider || liveVoiceProvider,
      ttftMs: voiceMetrics?.ttftMs ?? null,
      lastLatencyMs: voiceMetrics?.lastLatencyMs ?? null,
      words,
      speakers: (voiceMetrics?.provider || activeVoiceProvider) === 'm5_tailnet' ? 0 : speakers || (words ? 1 : 0),
      wpm,
      lastWordAt: voiceMetrics?.lastWordAt ?? null,
      audioSeconds: secs || null,
      audioBytes: audioBytes || null,
      costUsd: voiceMetrics?.costUsd ?? null,
    };
  }, [voiceMetrics, transcript.finalText, transcript.finalTokens, audio, activity?.stage, elapsed, activeVoiceProvider, liveVoiceProvider]);

  const liveMapMetrics = useMemo(() => {
    const finalText = transcript.finalText || '';
    const wordsReady = finalText.trim() ? finalText.trim().split(/\s+/).length : 0;
    const configuredModel = runtime?.preferences?.mapChain?.[0]?.model || '';
    const sevenDay = summarizeSitesCosts(readSitesCostEntries(), '7d');
    if (!mapMetrics && !configuredModel && !wordsReady && !sevenDay.hasReportedCost) return null;
    return {
      provider: mapMetrics?.provider || backend,
      model: mapMetrics?.model || configuredModel || '',
      wordsReady,
      lastLatencyMs: mapMetrics?.lastLatencyMs ?? null,
      tokensPerSec: mapMetrics?.tokensPerSec ?? null,
      runs: mapMetrics?.runs || 0,
      inputTokens: mapMetrics?.inputTokens || 0,
      outputTokens: mapMetrics?.outputTokens || 0,
      costUsd: mapMetrics?.costUsd ?? null,
      sevenDayCostUsd: mapMetrics?.sevenDayCostUsd ?? (sevenDay.hasReportedCost ? sevenDay.reportedCostUsd : null),
    };
  }, [mapMetrics, transcript.finalText, runtime?.preferences?.mapChain, backend]);

  const showTranscript = Boolean(recording?.transcribe);
  const pinCurrentThought = useCallback(() => {
    const tokens = transcript.finalTokens || [];
    let lineId = 0;
    let currentSpeaker = null, displaySpeaker;
    let currentText = '';
    let startMs = null;
    for (const token of tokens) {
      if (!currentText || (token.speaker && token.speaker !== currentSpeaker) || (currentText.length > 240 && /[.!?]\s*$/.test(currentText))) {
        if (currentText) lineId += 1;
        currentSpeaker = token.speaker || currentSpeaker;
        displaySpeaker = token.displaySpeaker;
        currentText = '';
        startMs = token.startMs ?? null;
      }
      currentText += token.text || '';
    }
    const provisional = transcript.partialTokens.at(-1);
    const anchor = provisional || tokens.at(-1);
    const excerpt = (provisional?.text?.trim() || currentText.trim() || transcript.partialText?.trim() || 'Pinned moment').slice(0, 140);
    const audioMs = Number.isFinite(anchor?.startMs)
      ? Math.round((anchor.startMs + (anchor.endMs ?? anchor.startMs)) / 2)
      : activity?.stage === 'recording' ? Math.max(0, Date.now() - activity.startedAt + (activity.elapsedOffsetMs || 0)) : null;
    const speaker = anchor?.speaker || currentSpeaker || '';
    const shownSpeaker = anchor?.displaySpeaker || displaySpeaker;
    setThoughtPins(prev => [
      ...prev,
      { id: `pin-${Date.now()}-${prev.length}`, lineId, startMs, audioMs, speaker, displaySpeaker: shownSpeaker, excerpt, status: 'open', at: Date.now() },
    ]);
  }, [transcript.finalTokens, transcript.partialTokens, transcript.partialText, activity]);
  // A passage of a note, found in the transcript. `key`: the same passage can be asked for again.
  const [locate, setLocate] = useState(null);
  const showInTranscript = useCallback(passage => { setTranscriptMinimized(false); setLocate({ ...passage, key: Date.now() }); }, []);
  const removePin = useCallback(pinId => setThoughtPins(prev => prev.filter(p => p.id !== pinId)), []);
  const setPinStatus = useCallback((pinId, status) => {
    setThoughtPins(prev => prev.map(p => (p.id === pinId ? { ...p, status } : p)));
  }, []);
  useEffect(() => {
    if (!showTranscript) return undefined;
    const onKeyDown = event => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 'p') return;
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable) return;
      event.preventDefault();
      pinCurrentThought();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showTranscript, pinCurrentThought]);
  const wantEpistemicChecks = liveContradictions || liveAssumptions;
  useEffect(() => {
    latestMap.current = map;
    liveWantsNow.current = { wantEpistemic: wantEpistemicChecks, wantFacts: liveFactCheck };
    const standing = standingLiveChecksFailure(failedLiveCheck.current, liveWantsNow.current);
    if (failedLiveCheck.current && !standing) {
      // The checks changed after a failure: it no longer applies, and neither does its message.
      failedLiveCheck.current = null;
      setLiveChecksStatus(status => ({ ...status, error: '' }));
    }
    if (!wantEpistemicChecks && !liveFactCheck) {
      // Turning every live check off stops a run in flight: it must not keep spending or editing the map.
      failedLiveCheck.current = null;
      if (liveChecksRun.current) {
        liveChecksRun.current.controller.abort();
        liveChecksRun.current = null;
        setLiveChecksStatus({ epistemicRunning: false, factCheckRunning: false, error: '' });
      }
      return;
    }
    // A run still doing a kind of check the user has just turned off stops; the decision below may start
    // one for what remains.
    const inFlight = liveChecksRun.current;
    if (shouldStopLiveChecksRun(inFlight, { wantEpistemic: wantEpistemicChecks, wantFacts: liveFactCheck })) {
      inFlight.controller.abort();
      liveChecksRun.current = null;
      setLiveChecksStatus({ epistemicRunning: false, factCheckRunning: false, error: '' });
    }
    if (!map || !recordingArtifact?.source || !personalMapRoutes.length) return;
    // This effect re-runs on every map change, including the run's own results, so the decision must
    // not start the paid analysis again for a transcript it already analysed (decideLiveChecks).
    const decision = decideLiveChecks({
      wantEpistemic: wantEpistemicChecks,
      wantFacts: liveFactCheck,
      bundle: map,
      lastCheckedLength: lastCheckedTranscriptLen.current,
      failed: failedLiveCheck.current,
      inFlightLength: liveChecksRun.current?.length ?? null,
      checkedClaims: checkedClaims.current,
    });
    if (!decision.run) return;
    liveChecksRun.current?.controller.abort();
    const controller = new AbortController();
    const run = { controller, length: decision.length, checkFacts: decision.checkFacts, checkFallacies: decision.checkFallacies, analysisFor: decision.analysisFor };
    liveChecksRun.current = run;
    liveChecksController.current = controller;
    // A facts-only run after a failed analysis of this transcript keeps that failure visible.
    const carried = !decision.checkFallacies && failedLiveCheck.current?.length === decision.length ? failedLiveCheck.current : null;
    // Read when a status arrives: the failure may have been dropped while this run was working.
    const carriedError = () => (carried && failedLiveCheck.current === carried ? carried.message || '' : '');
    void runParallelLiveChecks({
      source: recordingArtifact.source,
      bundle: map,
      routes: personalMapRoutes,
      checkFallacies: decision.checkFallacies,
      checkFacts: decision.checkFacts,
      checkedClaims: checkedClaims.current,
      verifications: verifiedClaims.current,
      signal: controller.signal,
      onBundle: enriched => {
        if (!alive.current || controller.signal.aborted) return;
        // The run owns only the epistemic field: merge it onto the latest map, so a newer map of the same
        // transcript (completion, regeneration) is not replaced by the snapshot this run started from.
        const named = withSpeakerNames(withEpistemic(latestMap.current || enriched, enriched.epistemic), speakerNamesNow.current);
        latestMap.current = named;
        setMap(named);
        archive.update({ map: named });
      },
      onEpistemicDone: () => {
        if (controller.signal.aborted) return;
        lastCheckedTranscriptLen.current = decision.length;
        failedLiveCheck.current = null;
      },
      onStatus: status => {
        if (alive.current && !controller.signal.aborted) setLiveChecksStatus({ ...status, error: status.error || carriedError() });
      },
    }).then(result => {
      const current = liveChecksRun.current === run;
      if (current) liveChecksRun.current = null;
      // Recorded against the checks wanted now, not when the run started (nextLiveChecksFailure).
      if (!controller.signal.aborted) {
        failedLiveCheck.current = nextLiveChecksFailure(failedLiveCheck.current, { decision, result, wants: liveWantsNow.current });
      }
      // Checks turned on while this run was in flight may still have work (decideLiveChecks waits for it). So may a run
      // the user stopped: it gives its unfinished claims back only now, after the page decided without them.
      if (alive.current && !liveChecksRun.current) setLiveChecksSettled(n => n + 1);
    });
  }, [wantEpistemicChecks, liveFactCheck, map, recordingArtifact?.source, personalMapRoutes, archive.update, liveChecksSettled]);
  const hasContent = Boolean(audio || map || transcript.finalTokens.length || transcript.partialTokens.length);
  const warnBeforeLeaving = active || (hasContent && !['saved', 'readonly'].includes(archive.status.state));
  const leaveWarning = activity?.stage === 'recording' && keeps.current && archive.status.state !== 'error' ? PAUSE_WARNING : LEAVE_WARNING;
  useEffect(() => {
    if (!warnBeforeLeaving) return;
    const protect = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [warnBeforeLeaving]);
  function guardNavigation(event) {
    const link = event.target.closest?.('a[href]');
    if (!warnBeforeLeaving || !link || link.hasAttribute('download') || link.target === '_blank') return;
    if (!window.confirm(leaveWarning)) event.preventDefault();
  }
  // Browser Back and Forward stay inside the app, so neither the link guard nor beforeunload sees them.
  useConfirmHistoryLeave(warnBeforeLeaving, leaveWarning);
  // Opening the map leaves this page, so it gets the same warning as any other way out.
  function exploreMap() {
    if (!map || (warnBeforeLeaving && !window.confirm(leaveWarning))) return;
    navigate('/view', { state: { generatedMapId: stageGeneratedMap(map, { audio: recording?.source !== 'youtube-import' }), remember: false } });
  }
  // A recording opened from this browser is safe where it is, so its map can be explored while it is paused.
  const settled = !active && (activity?.stage !== 'paused' || Boolean(savedPause));
  // What was answered about making maps when this recording began. It is kept with the recording, so a resume in another
  // visit is bound by it too; one that has no answer, from before this was asked, needs a tick.
  const mapAnswer = useMemo(() => recording && { id: recording.id, ...(recording.mapAnswer || { recipientSet: '', yes: false }) }, [recording]);
  const audioOnly = `You can still record audio. Audio only stops by itself after ${durationText(AUDIO_ONLY_SECONDS)} at most.`;
  // Null on the M5, which has no limit. Read with each tick of the clock.
  const leftMs = !activity?.limit && (activity?.stage === 'recording' || activity?.stage === 'paused') ? session.current?.remainingMs?.() ?? null : null;
  // While a recording runs or is paused, the indicator describes the provider transcribing it. Once it has
  // ended or failed to start, the indicator describes the provider the next Start would use, so a failed
  // Soniox start cannot leave it on Soniox after the M5 has become the live provider.
  const shownVoiceProvider = !settled && activeVoiceProvider ? activeVoiceProvider : liveVoiceProvider;
  return <main onClickCapture={guardNavigation} className="grid h-[100dvh] w-full grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden bg-[#fdfdfb] font-sans text-slate-800">
    <ConversationNavigation panel={panel} onPanelChange={choosePanel} mapUpdating={generating} mapError={mapError}>
      {showTranscript && panel !== 'map' && <LiveMapHeartbeat schedule={mapSchedule} finalText={transcript.finalText} onMapNow={() => setMapNowRequest(count => count + 1)} onOpenMap={() => setPanel('map')} />}
    </ConversationNavigation>
    <section aria-label="Conversation canvas" tabIndex={0} className="relative flex min-h-0 flex-col overflow-hidden focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-slate-400">
      <div className="mx-auto w-full max-w-3xl shrink-0 px-5 py-2 text-xs leading-5 text-slate-600">
        {archive.status.state === 'error' && <ConversationStorageStatus status={archive.status} preference={archive.preference} onRetry={archive.retry} />}
        {restoring && <p role="status">Opening saved conversation…</p>}
        {!active && <SavedRecordingNotice saved={savedPause} elsewhere={elsewhere} busy={filling || askingStart} onTranscribe={() => void pressStart('fill')} />}
        {!supported && <p className="text-rose-800">This browser needs HTTPS, microphone access and audio-recording support.</p>}
        {(slowSetup || (activity && !savedPause && !elsewhere) || saving) && <><p role="status" className={(recordingNow || ((activity?.quiet || (activity?.limit && settled)) && !slowSetup)) && !saving ? 'sr-only' : undefined}>{saving ? `Saving ${saveSubject.toLowerCase()} to your private files` : active ? activity.message : slowSetup ? 'Checking connections' : activity.message}</p>{(slowSetup || saving || activity?.stage === 'finalizing') && <p className="tabular-nums">{elapsed} s elapsed · Time remaining unknown</p>}{slowSetup && <button className="min-h-8 underline underline-offset-2" onClick={() => setupRequest.current?.abort()}>Cancel connection check</button>}{saving && <button className="min-h-8 underline underline-offset-2" onClick={() => saveRequest.current?.abort()}>Cancel private save</button>}</>}
        {!setup && !active && activity?.stage !== 'paused' && !pendingRecording && !live && <p>{voicePaused ? `Live transcription is closed for now. Shared transcription is paused on this Site. ${audioOnly}` : voiceLimited ? `Live transcription is closed for now. It has reached its shared limit. ${audioOnly}` : transcribe ? <>Live transcription is unavailable. Turn it off in <button className="underline underline-offset-2" onClick={() => setPanel('settings')}>Settings</button> to record audio only. Audio only stops by itself after {durationText(AUDIO_ONLY_SECONDS)} at most.</> : `Live transcription is not available yet. Local recording uses no transcription credits. It stops by itself after ${durationText(AUDIO_ONLY_SECONDS)} at most.`}</p>}
        {active && micSilent && <p role="status" className="text-amber-800">No sound is reaching the microphone. Check which input your browser is using.</p>}
      </div>
      {error && <p role="alert" className="shrink-0 bg-rose-50 px-5 py-2 text-xs text-rose-900">{error}</p>}
      {notice && <p role="status" className="shrink-0 px-5 py-2 text-xs">{notice}</p>}
      <LiveConversationGraph bundle={map} transcriptVisible={showTranscript && !transcriptMinimized} onConfigure={() => setPanel('map')} recording={Boolean(recording)} quiet
        audio={audio} playbackBlocked={active ? 'Pause or stop to listen: playing now would be recorded.' : ''} onShowInTranscript={showTranscript ? showInTranscript : null} />
      {showTranscript && <ConversationTranscriptPanel transcript={transcript} speakerNames={speakerNames} onRenameSpeaker={renameSpeaker} annotationBundle={map} annotationFlags={liveAnnotationFlags} thoughtPins={thoughtPins} locate={locate} status={activity?.stage === 'paused' ? 'Paused' : active ? 'Live' : 'Finished'} minimized={transcriptMinimized}
        tools={<LiveChecksBar
          available={personalMapRoutes.length > 0}
          contradictionsOn={liveContradictions}
          assumptionsOn={liveAssumptions}
          factCheckOn={liveFactCheck}
          onToggleContradictions={() => setLiveContradictions(v => !v)}
          onToggleAssumptions={() => setLiveAssumptions(v => !v)}
          onToggleFactCheck={() => setLiveFactCheck(v => !v)}
          epistemicRunning={liveChecksStatus.epistemicRunning}
          factCheckRunning={liveChecksStatus.factCheckRunning}
          contradictionCount={liveCheckCounts.contradictions}
          assumptionCount={liveCheckCounts.assumptions}
          factCheckCount={liveCheckCounts.factChecks}
          onPinThought={pinCurrentThought}
          thoughtPins={thoughtPins}
          onSetPinStatus={setPinStatus}
          onRemovePin={removePin}
          speakerNames={speakerNames}
          error={liveChecksStatus.error}
          below={transcriptFullscreen}
        />}
        onMinimize={() => { setTranscriptMinimized(v => !v); setTranscriptFullscreen(false); }} fullscreen={transcriptFullscreen} onFullscreen={() => setTranscriptFullscreen(v => !v)} />}
      {activity?.stage === 'stopped' && <VoiceIdentityPanel key={recording?.id} recordingId={recording?.id}
        samples={voiceIdentity.samples} transcript={transcript} speakerNames={speakerNames} onRename={renameSpeaker} />}
      <aside hidden={!panel} aria-label="Conversation tools" className="absolute right-3 top-3 z-40 max-h-[calc(100%-1.5rem)] w-[28rem] max-w-[calc(100%-1.5rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-lg">
        <CloseConversationTools onClose={() => setPanel(null)} />
        <div hidden={panel !== 'settings'}>
          <h2 className="pt-12 text-lg font-medium">Settings</h2>
          <ConversationTranscriptionSetting supported={supported} live={Boolean(live)}
            busy={restoring || saving || generating || filling || active || activity?.stage === 'paused' || askingStart || Boolean(pendingRecording)}
            transcribe={transcribe} onChange={setTranscriptionChoice} />
          {talkMapBridge?.ok && (
            <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-slate-800">
              <label className="flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={useTalkMapMac}
                  disabled={active || activity?.stage === 'paused'}
                  onChange={event => setUseTalkMapMac(event.target.checked)}
                />
                <span>Use TalkMap Mac helper (Mic + System Audio)</span>
              </label>
              {useTalkMapMac && (
                <select
                  aria-label="TalkMap capture mode"
                  value={talkMapMode}
                  disabled={active || activity?.stage === 'paused'}
                  onChange={event => setTalkMapMode(event.target.value)}
                  className="mt-2 min-h-9 w-full rounded border border-slate-300 bg-white px-2 text-xs"
                >
                  <option value="meeting">Meeting (Mic + System Audio for Zoom / Meet)</option>
                  <option value="in_person">In-Person (Mic Only)</option>
                </select>
              )}
            </div>
          )}
          {transcribe && (liveVoiceProvider === 'm5_tailnet' || (useTalkMapMac && talkMapBridge?.ok && runtime?.preferences?.m5TailnetUrl)) && <div className="mt-3">
            <VoiceSampleConsent checked={voiceIdentity.enabled} onChange={voiceIdentity.setEnabled}
              disabled={restoring || filling || active || Boolean(pendingRecording) || askingStart || activity?.stage === 'paused'} />
          </div>}
          {runtime ? <Link to="/settings/runtime" className="mt-4 inline-flex min-h-11 items-center text-sm underline underline-offset-4">Manage transcription and intelligence providers</Link> : <>
            <label htmlFor="conversation-provider" className="mt-4 block text-sm">AI provider</label>
            <select id="conversation-provider" value={backend} disabled={generating} onChange={event => setBackend(event.target.value)}
              className="mt-2 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm">
              {Object.entries(MAP_PROVIDERS).map(([value, provider]) => <option key={value} value={value}>{provider.option}</option>)}
            </select>
          </>}
          <button className="mt-4 min-h-11 text-sm underline underline-offset-4" disabled={Boolean(setup) || active} onClick={refreshServices}>Check connections</button>
          <p className="mt-3 text-xs text-slate-500">Connection and latency details are available from the two indicators below.</p>
          <ConversationStorageSettings preference={archive.preference} onChange={archive.choose} error={archive.preferenceError} />
          <div className="mt-4">{archive.status.state !== 'error' && <ConversationStorageStatus status={archive.status} preference={archive.preference} onRetry={archive.retry} />}</div>
        </div>
        <div hidden={panel !== 'map'}>
          {!recordingArtifact?.source && <p className="pt-12 text-sm text-slate-600">Start transcription to map your conversation. Confirmed words will be available here as you speak.</p>}
          {recordingArtifact?.source && <RecordingConversationMap startAnswer={mapAnswer} key={elsewhere ? 'elsewhere' : 'here'} savedBundle={map} retention={recording?.retention} backend={runtime?.preferences.map[0] || chosenBackend} onBackendChange={setBackend} onHealthChange={handleInferenceHealth} source={recordingArtifact.source} privateEnabled={privateSaving} saving={saving || elsewhere} onGeneratingChange={setGenerating} onMapChange={mapReady} onMapStatusChange={setMapError} onScheduleChange={setMapSchedule} mapNowRequest={mapNowRequest} onExplore={exploreMap} recordingBusy={active || (activity?.stage === 'paused' && !savedPause)} usedAttempts={mapAttempts.current} onAttemptsChange={keepAttempts} liveActive={activity?.stage === 'recording'} onPrivateSave={(file, subject) => void savePrivate(file, subject)} />}
        </div>
        <div hidden={panel !== 'files'}>
          {map && <button className="min-h-11 text-sm underline underline-offset-4" onClick={() => setPanel('map')}>Download or save your map</button>}
          {!audio && !recordingArtifact && <p className="pt-12 text-sm text-slate-600">Your audio, transcript and map will be available here. Pause or stop to save audio.</p>}
          <RecordingAudioFiles retention={recording?.retention} audio={audio} recordingId={recording?.id} privateEnabled={privateSaving} busy={active || saving || generating} onPrivateSave={(file, subject) => void savePrivate(file, subject)} />
          <RecordingTranscriptFiles retention={recording?.retention} artifact={recordingArtifact} privateEnabled={privateSaving} saving={active || saving || generating} onPrivateSave={(file, subject) => void savePrivate(file, subject)} />
        </div>
      </aside>
    </section>
    <footer className="relative shrink-0 border-t border-gray-100 bg-white/80 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur-sm sm:px-4">
      <RecordingTimeLeft ms={leftMs} ended={(settled || activity?.stage === 'paused') && activity?.limit ? activity.message : undefined} />
      <div className={active || activity?.stage === 'paused' ? "flex w-full items-center justify-between gap-2 max-[380px]:flex-col-reverse max-[380px]:items-stretch" : "grid w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2"}>
        <ConversationServiceStatus
          backend={backend}
          voiceService={shownVoiceProvider}
          voice={voiceHealth}
          inference={inferenceHealth}
          voiceMetrics={liveVoiceMetrics?.provider === shownVoiceProvider ? liveVoiceMetrics : null}
          mapMetrics={liveMapMetrics}
          personalVoice={Boolean(runtime?.keys.soniox || shownVoiceProvider === 'm5_tailnet')}
          personalInference={Boolean(runtime?.keys[backend])}
          mapOwnKeyRoutes={personalMapRoutes.length ? mapRoutes : null}
          micStream={micStream}
          onMicSilentChange={setMicSilent}
          onVoiceState={setVoiceState}
          watchSoniox={speechOrder.includes('soniox') && !runtime?.keys.soniox}
        />
        <CloudRecordingToolbar active={active} supported={supported} live={Boolean(live)} busy={restoring || saving || generating || filling || askingStart || Boolean(savedPause && setup && recording?.transcribe)} finishing={Boolean(savedPause) && !active} stage={activity?.stage} stopRef={stopControl} resumeRef={resumeControl} transcribe={transcribe} onStart={() => void pressStart()} onPause={() => void session.current?.pause()} onResume={() => { setError(''); if (savedPause) void pressStart('resume'); else void session.current?.resume().catch(failure => setError(failure.message)); }} onStop={() => { if (savedPause && !active) void pressStart('finish'); else stopSession(); }} stopHeld={filling && active} />
        {settled && map && <div className="flex min-w-0 justify-end">
          <button type="button" aria-label="Explore map" onClick={exploreMap} disabled={restoring || saving || generating}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-800 disabled:cursor-not-allowed disabled:opacity-50">
            <Compass size={16} aria-hidden="true" /><span className="sm:hidden">Explore</span><span className="hidden sm:inline">Explore map</span>
          </button>
        </div>}
      </div>
    </footer>
    {pendingRecording && <RecordingConsentDialog confirmLabel={{ resume: 'Resume recording', fill: 'Transcribe', finish: 'Transcribe and finish' }[pendingRecording.action] || ''} retention={pendingRecording.action ? recording?.retention : archive.preference} transcribe={pendingRecording.transcribe} voiceProvider={pendingRecording.voiceProvider || undefined} sonioxFallback={pendingRecording.sonioxFallback} m5Server={pendingRecording.m5Server} agreed={pendingRecording.agreed} mapRecipients={pendingRecording.mapQuestion?.names} maxSeconds={runtime?.keys.soniox ? (capabilities?.transcription?.personal_max_session_seconds ?? capabilities?.transcription?.max_session_seconds) : capabilities?.transcription?.max_session_seconds} onCancel={() => { const { action } = pendingRecording; setPendingRecording(null); if (action === 'finish' && withoutWords(savedPause.pending.length)) void take(() => finishSaved(null)); }} onConfirm={maps => { const plan = pendingRecording; setPendingRecording(null); rememberRecordingConsent(plan.recipients); if (plan.mapQuestion) rememberMapConsent(plan.mapQuestion.words, maps); void carryOut(plan); }} />}
  </main>;
}
