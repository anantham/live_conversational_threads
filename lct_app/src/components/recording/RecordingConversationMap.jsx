import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import PropTypes from 'prop-types';
import { describeModelRoute, getRecordingMapStatus, generateRecordingMap, getOrderedMapStatus, generateOrderedRecordingMap, configuredMapRoutes, mapUnavailableReason, sharedBudgetNotice, afterSharedBudgetRefusal, isSharedBudgetBusy, isSharedBudgetRefusal, isBadlyFormedMap, MAP_PROVIDERS } from '../../services/cloud/openRouterClient.js';
import { useSitesRuntime } from '../../contexts/SitesRuntimeContext';
import { useCloudTask } from '../../hooks/useCloudTask.js';
import { useMapStatusRecheck } from '../../hooks/useMapStatusRecheck.js';
import PublicTaskStatus from '../PublicTaskStatus.jsx';
import PrivateRetentionNotice from '../PrivateRetentionNotice.jsx';
import { createRecordingThreads } from '../../services/cloud/recordingThreads.js';
import { stageGeneratedMap } from '../../services/cloud/generatedMapHandoff.js';
import { isNotAdmitted } from '../../services/cloud/liveChecksAdmission.js';
import { MIN_NEW_MAP_CHARS } from './liveMapHeartbeatModel.js';
import { mapRecipientNames, mapRecipients, OWN_KEY_MAPS, ownKeysOnly, readMapConsent, rememberMapConsent } from '../../services/cloud/mapConsent.js';

const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50';
// How often an unavailable panel asks again by itself. A request limit clears slowly or not at all.
const RECHECK_MS = 10_000, RECHECK_AT_LIMIT_MS = 60_000, RECHECK_NOT_ASKED_MS = 500;
// On the visitor's own keys, an automatic update that came back badly formed is asked again, at most this
// often in a row and this long after it started (usually at once). Each time is another paid call and one more of
// the conversation's attempts. So is one the Site did not admit, which a live check that just started can cause; that
// one sends nothing, so it costs nothing.
const MAX_RETRIES = 2, RETRY_MS = 3_000;
const interrupted = 'Waiting stopped. The attempt may still be running or counted; stopping this view does not confirm billing stopped. Keep your transcript and check setup before a deliberate retry.';

const capacityNotice = ({ limitReached }) => limitReached === false
  ? 'Map making is busy: a request just started, or earlier ones failed or have not finished. This page checks again by itself.'
  : limitReached ? 'This Site has reached its limit on map requests. This page checks again by itself; the owner may need to raise the limit.'
    : 'Shared generation capacity is unavailable. This page checks again by itself; unresolved attempts may need owner review.';

export default function RecordingConversationMap({ startAnswer, localOnly = false, source, savedBundle, retention = 'ephemeral', backend: selectedBackend, onBackendChange, onHealthChange, privateEnabled, saving, onPrivateSave, onGeneratingChange, onMapChange, onMapStatusChange, liveActive = false, recordingBusy = false, onMapAttempt, stopSignal, onScheduleChange, mapNowRequest = 0, onExplore, usedAttempts = 0, onAttemptsChange, hasAudio = false }) {
  const runtime = useSitesRuntime();
  const routes = useMemo(() => runtime ? configuredMapRoutes(runtime) : null, [runtime]);
  // Only an order of the visitor's own keys has an answer that is remembered (mapConsent.js). One Site-key fallback in it
  // is on a shared allowance, and the box below is then ticked by hand each time.
  const personalOnly = useMemo(() => ownKeysOnly(routes), [routes]);
  const wouldReceive = useMemo(() => mapRecipients(routes), [routes]);
  const maxAutoAttempts = personalOnly ? OWN_KEY_MAPS.times : 6;
  const autoIntervalMs = personalOnly ? OWN_KEY_MAPS.everySeconds * 1000 : 45_000;
  const [served, setServed] = useState(null);
  const [localBackend, setLocalBackend] = useState('openrouter');
  const backend = selectedBackend ?? localBackend;
  const setBackend = value => { setLocalBackend(value); onBackendChange?.(value); };
  const [automatic, setAutomatic] = useState(false), [attemptCount, setAttemptCount] = useState(usedAttempts);
  const userToggledAuto = useRef(false), autoStarted = useRef(false);
  const [retryCount, setRetryCount] = useState(0), retries = useRef(0), latestAutomatic = useRef(automatic);
  latestAutomatic.current = automatic;
  const generateLatest = useRef(null), downloadURLs = useRef(new Set());
  const lastAttempt = useRef(0), lastText = useRef(''), mappedText = useRef(''), generating = useRef(false), attempts = useRef(0);
  const [checkedStatus, setStatus] = useState(null), [consentedBackend, setConsent] = useState(null);
  // Permission, the user's decline and the setup check are keyed on what the chain contains. The routes
  // array is rebuilt whenever saved keys are re-read (any Settings tab refreshing a model list), and keying
  // on its identity silently restored permission the user had just withdrawn.
  const routeSelection = useMemo(() => routes
    ? JSON.stringify(routes.map(route => [route.backend, route.model || '', route.provider || '', route.key || '']))
    : backend, [routes, backend]);
  const latestRoutes = useRef(routes), latestBackend = useRef(backend);
  latestRoutes.current = routes; latestBackend.current = backend;
  const status = checkedStatus?.selection === routeSelection ? checkedStatus.data : null;
  // Why a set-up route cannot be used: the Site's shared budget, or capacity. The panel says which.
  const unavailable = mapUnavailableReason(status);
  // With personal keys only, a yes given before counts while a recording, meeting or import runs: it was about that, so
  // it does not tick the box for one request. What was answered for the recipients it began with binds a recording: other
  // recipients need a tick of their own, a yes given elsewhere since does not start it, and a no given elsewhere stops it
  // for good. Unticking the box always wins.
  // A recording page says what was answered at Start (`startAnswer`): this panel comes with the first words, and the order
  // can have changed before them. A meeting or import began here.
  const begunWith = useRef({}), [, setAnswered] = useState(0); // the second only renders what the first now says
  const recipientSet = JSON.stringify(wouldReceive), remembered = personalOnly ? readMapConsent(wouldReceive) : null;
  if (liveActive && routes?.length && begunWith.current.id !== source.recordingId) begunWith.current = startAnswer ? { ...startAnswer } : { id: source.recordingId, recipientSet, yes: remembered === true };
  const sameAsBegun = personalOnly && begunWith.current.id === source.recordingId && begunWith.current.recipientSet === recipientSet;
  if (sameAsBegun && remembered !== true) begunWith.current.yes = false;
  const answeredYes = sameAsBegun && begunWith.current.yes;
  const consent = consentedBackend === routeSelection || (answeredYes && Boolean(status?.enabled));
  const recipients = routes
    ? mapRecipientNames(routes, MAP_PROVIDERS)
    : MAP_PROVIDERS[backend].recipient;
  // The box shows the yes also while setup is unavailable or not yet known: nothing is sent then, but it will be, and it
  // must be possible to withdraw it meanwhile.
  const ticked = consent || answeredYes;
  const [result, setResult] = useState(null), [error, setError] = useState(''), [url, setURL] = useState('');
  // Why nothing is known: the setup check 'failed', or was 'not-asked' because the one before it was still closing.
  const [setupFailed, setSetupFailed] = useState(null);
  const { run, cancel, activity, elapsed } = useCloudTask('recording-map');
  const alive = useRef(true), currentSource = useRef(source), statusEpoch = useRef(0);
  currentSource.current = source;
  const navigate = useNavigate();
  const readStatus = useCallback(signal => latestRoutes.current
    ? getOrderedMapStatus(signal, latestRoutes.current) : getRecordingMapStatus(signal, latestBackend.current), []);
  const checkStatus = useCallback(async () => {
    setError(''); setSetupFailed(null);
    const epoch = ++statusEpoch.current;
    const response = await run('load', readStatus);
    if (!alive.current || epoch !== statusEpoch.current) return;
    if (response.data) setStatus({ selection: routeSelection, data: response.data });
    else {
      setStatus(null);
      // Without an outcome nothing was asked, which is no error. A check the user cancelled stays cancelled.
      if (!response.outcome) { setSetupFailed('not-asked'); return; }
      setSetupFailed(response.outcome === 'cancelled' ? null : 'failed');
      setError(response.outcome === 'cancelled' || response.outcome === 'timeout'
      ? 'Generation setup stopped or timed out. Keep the transcript and retry setup.' : 'Generation setup is unavailable. Recording and local downloads remain available. Retry generation setup.'); }
  }, [run, readStatus, routeSelection]);
  // Capacity comes back by itself (a moment after another request, five minutes after one that failed), so the
  // panel asks again instead of staying "unavailable" until someone presses Retry. Not for the shared budget:
  // status cannot see that a longer request would be refused, so only a deliberate check clears that.
  const recheckMs = activity ? null
    : unavailable === 'capacity' ? (status.limitReached ? RECHECK_AT_LIMIT_MS : RECHECK_MS)
    : status || !setupFailed ? null : setupFailed === 'not-asked' ? RECHECK_NOT_ASKED_MS : RECHECK_MS;
  useMapStatusRecheck(recheckMs, async signal => {
    const epoch = statusEpoch.current;
    const data = await readStatus(signal);
    if (signal.aborted || !alive.current || epoch !== statusEpoch.current) return;
    setStatus({ selection: routeSelection, data });
    if (setupFailed) { setSetupFailed(null); setError(''); }
  });
  useEffect(() => {
    alive.current = true; setConsent(null); setStatus(null); void checkStatus();
    return () => { alive.current = false; cancel(); };
  }, [source.recordingId, checkStatus, cancel]);
  // A recording that was left and resumed goes on counting, so leaving does not buy more updates.
  const startingAttempts = useRef(usedAttempts), reportedAttempts = useRef(usedAttempts);
  startingAttempts.current = usedAttempts;
  useEffect(() => { setResult(null); setServed(null); setAutomatic(false); userToggledAuto.current = false; autoStarted.current = false; attempts.current = startingAttempts.current; reportedAttempts.current = attempts.current; setAttemptCount(attempts.current); lastText.current = ''; mappedText.current = ''; lastAttempt.current = 0; }, [source.recordingId]);
  // A tick while paused was for one request. It does not stay over the answer of the recording that goes on.
  useEffect(() => { if (liveActive && personalOnly) setConsent(null); }, [liveActive, personalOnly]);
  // A different chain means different recipients: automatic updates stop and do not start again by themselves.
  useEffect(() => { setAutomatic(false); }, [routeSelection]);
  // A retry belongs to the automatic updates it started in. Another recording or another chain switches those off too.
  useEffect(() => { retries.current = 0; setRetryCount(0); }, [automatic]);
  // Automatic updates start by themselves once per recording. After a failure (a badly formed map: after its
  // retries), the attempt limit, or the user switching them off, they stay off until the user switches them on again.
  useEffect(() => {
    if (answeredYes && consent && liveActive && status?.available && !userToggledAuto.current && !autoStarted.current) {
      autoStarted.current = true;
      setAutomatic(true);
    }
  }, [answeredYes, consent, liveActive, status?.available]);
  useEffect(() => {
    const stop = () => { setAutomatic(false); cancel(); };
    stopSignal?.addEventListener('abort', stop, { once: true });
    if (stopSignal?.aborted) stop();
    return () => stopSignal?.removeEventListener('abort', stop);
  }, [stopSignal, cancel]);
  useEffect(() => {
    if (!savedBundle || result?.bundle === savedBundle || savedBundle.conversation_id !== source.recordingId) return;
    const json = JSON.stringify(savedBundle), filename = `recording-${source.recordingId}.threads`;
    // A map opened from this device already covers its own transcript; without this the canvas would
    // offer to map every word again, and automatic updates would re-send them.
    if (!mappedText.current && typeof savedBundle.full_transcript === 'string') { mappedText.current = savedBundle.full_transcript; lastText.current ||= savedBundle.full_transcript; }
    setResult({ bundle: savedBundle, json, filename, file: new File([json], filename, { type: 'application/json' }) });
  }, [savedBundle, source.recordingId, result?.bundle]);
  useEffect(() => { if (attemptCount === reportedAttempts.current) return; reportedAttempts.current = attemptCount; onAttemptsChange?.(attemptCount); }, [attemptCount, onAttemptsChange]);
  useEffect(() => { onMapStatusChange?.(error); }, [error, onMapStatusChange]);
  useEffect(() => { onGeneratingChange(activity === 'generate'); return () => onGeneratingChange(false); }, [activity, onGeneratingChange]);
  useEffect(() => {
    if (!result) { setURL(''); return; }
    const next = URL.createObjectURL(result.file); downloadURLs.current.add(next); setURL(next);
    // Keep prior snapshot downloads valid through a simultaneous map update.
  }, [result]);
  useEffect(() => { const urls = downloadURLs.current; return () => { urls.forEach(url => URL.revokeObjectURL(url)); urls.clear(); }; }, []);
  useEffect(() => {
    if (!source.complete || !result || result.bundle.transcription_complete || result.bundle.full_transcript !== source.finalTokens.map(t => t.text).join('')) return;
    const bundle = result.bundle;
    const completed = createRecordingThreads({ ...source, graph: { nodes: bundle.graph_data, edges: bundle.edges,
      metadata: { conversation_title: bundle.conversation_title, executive_summary: bundle.executive_summary }, conversation_threads: bundle.conversation_threads } });
    setResult(completed); onMapChange?.(completed.bundle);
  }, [source, result, onMapChange]);
  async function generate(fromTimer = false) {
    if (fromTimer && (!automatic || attempts.current >= maxAutoAttempts)) { setAutomatic(false); return; }
    if (stopSignal?.aborted || !consent || !status?.enabled || !status.available || activity || generating.current || saving) return;
    // A no given in another tab counts now, not at the next words that arrive.
    if (consentedBackend !== routeSelection && answeredYes && readMapConsent(wouldReceive) !== true) { begunWith.current.yes = false; setAnswered(n => n + 1); setAutomatic(false); return; }
    const requestedSource = source, requestedSelection = routeSelection;
    generating.current = true;
    onMapAttempt?.();
    lastAttempt.current = Date.now();
    lastText.current = requestedSource.finalTokens.map(t => t.text).join('');
    attempts.current++;
    setAttemptCount(attempts.current);
    setError('');
    const healthStarted = Date.now();
    const response = await run('generate', signal => routes
      ? generateOrderedRecordingMap(requestedSource, signal, routes, runtime.preferences.guidance)
      : generateRecordingMap(requestedSource, signal, backend));
    generating.current = false;
    if (!alive.current || stopSignal?.aborted || currentSource.current.recordingId !== requestedSource.recordingId) return;
    // Off while the request ran means off: nothing is sent again for someone who has just said stop.
    const again = latestAutomatic.current && personalOnly
      && (isBadlyFormedMap(response.error) || isNotAdmitted(response.error))
      && retries.current < MAX_RETRIES && attempts.current < maxAutoAttempts;
    retries.current = again ? retries.current + 1 : 0;
    setRetryCount(retries.current);
    const latencyMs = Math.max(0, Date.now() - healthStarted);
    // One sentence for both places: this panel, and the status box, which is in view while the panel is closed.
    const reason = response.data ? '' : ['cancelled', 'timeout'].includes(response.outcome) ? interrupted : response.error.message;
    onHealthChange?.({
      service: response.data?.backend || backend,
      ok: response.data ? true : ['cancelled', 'timeout'].includes(response.outcome) ? null : false,
      at: Date.now(),
      detail: response.data ? `Last map completed in ${(latencyMs / 1000).toFixed(1)} s.` : again ? `${reason} It is tried again by itself.` : reason,
      model: response.data?.model || '',
      latencyMs: response.data ? latencyMs : null,
      usage: response.data?.usage || null,
    });
    if (response.data) {
      mappedText.current = requestedSource.finalTokens.map(t => t.text).join('');
      setResult(response.data);
      setServed(response.data.backend ? `${MAP_PROVIDERS[response.data.backend].name} · ${response.data.model}` : null);
      onMapChange?.(response.data.bundle);
    }
    else {
      // Nothing was mapped, so a later retry or the final update on Stop must still see these words as new.
      lastText.current = mappedText.current;
      // A request the shared budget refused (for good, or while other requests hold it) sent nothing and the
      // Worker counted no attempt, so it is taken back out of this conversation's count as well.
      if (isSharedBudgetRefusal(response.error) || isSharedBudgetBusy(response.error)) {
        attempts.current = Math.max(0, attempts.current - 1);
        setAttemptCount(attempts.current);
      }
      // Status tests the smallest request, so it can say yes for a request the shared budget then refuses.
      // Stop inviting the same call until setup is checked again. A refusal that clears by itself (other
      // requests holding the budget, admission) does not do this.
      if (isSharedBudgetRefusal(response.error)) {
        setStatus(current => current?.selection === requestedSelection ? { ...current, data: afterSharedBudgetRefusal(current.data) } : current);
      }
      if (!again) { setAutomatic(false); setError(reason); }
    }
  }
  generateLatest.current = generate;
  // A tick or untick while words come in is the answer to the dialog's question. An untick at any other time withdraws a
  // yes that was given to these recipients; a tick then is about one request.
  function answer(yes) {
    if (!personalOnly || (!liveActive && (yes || remembered !== true))) return false;
    rememberMapConsent(wouldReceive, yes);
    setAnswered(n => n + 1);
    if (yes) begunWith.current = { id: source.recordingId, recipientSet, yes };
    return yes;
  }
  // Updates run while recording and once it is complete. A recording that ended with a gap is neither, and a retry
  // that was promised before it ended still comes; in a pause it waits.
  const updatesRun = liveActive || source.complete || (retryCount > 0 && !recordingBusy);
  // The canvas shows this schedule while the panel is closed. It carries counts and times only, never transcript text.
  const scheduleState = activity === 'generate' ? 'mapping'
    : !status && activity === 'load' ? 'checking'
    : unavailable === 'capacity' && status.limitReached === false ? 'busy'
    : !status?.enabled || !status.available ? 'unavailable'
    : !consent ? 'needs-consent'
    : error ? 'error'
    : attemptCount >= maxAutoAttempts ? 'limit'
    // The timer below is held while a save or a setup check runs, so no countdown is promised then.
    : automatic && !saving && !activity && updatesRun ? 'scheduled' : 'manual';
  const canMapNow = Boolean(consent && status?.enabled && status.available && !activity && !saving);
  useEffect(() => {
    onScheduleChange?.({ state: scheduleState, canMapNow, complete: source.complete, lastAttemptAt: lastAttempt.current,
      mappedChars: mappedText.current.length, intervalMs: retryCount ? RETRY_MS : autoIntervalMs, minNewChars: retryCount ? 0 : MIN_NEW_MAP_CHARS,
      attemptsUsed: attemptCount, maxAttempts: maxAutoAttempts });
  }, [scheduleState, canMapNow, source.complete, source.recordingId, attemptCount, retryCount, autoIntervalMs, maxAutoAttempts, onScheduleChange, result]);
  useEffect(() => () => onScheduleChange?.(null), [onScheduleChange]);
  // A deliberate request from the canvas. It counts as an attempt, like the button in this panel.
  const handledMapNow = useRef(mapNowRequest);
  useEffect(() => {
    if (mapNowRequest === handledMapNow.current) return;
    handledMapNow.current = mapNowRequest;
    void generateLatest.current();
  }, [mapNowRequest]);
  useEffect(() => {
    if (!automatic || !consent || !status?.available || activity || saving || attempts.current >= maxAutoAttempts || !updatesRun) return;
    const timer = window.setInterval(() => {
      const text = currentSource.current.finalTokens.map(t => t.text).join('');
      const enough = retryCount ? true : currentSource.current.complete ? text !== lastText.current : text.length - lastText.current.length >= MIN_NEW_MAP_CHARS;
      if (enough && Date.now() - lastAttempt.current >= (retryCount ? RETRY_MS : autoIntervalMs)) void generateLatest.current(true);
    }, 1000);
    return () => window.clearInterval(timer);
  // Transcript events update the snapshot without restarting the scheduling clock.
  }, [automatic, consent, status, activity, saving, updatesRun, source.recordingId, source.complete, backend, attemptCount, retryCount, maxAutoAttempts, autoIntervalMs]);
  return <section aria-label="Conversation map" className="mt-8 border-t border-slate-200 pt-6">
    <h2 className="text-lg font-medium">AI map</h2>
    <p className="mt-3 max-w-[65ch] text-sm leading-6 text-slate-600">Turn finalized words into a map linked to their source. {source.complete ? 'The recording is complete.' : 'This is a partial transcript; unfinished words are excluded.'} {retention === 'local' ? 'The map saves in this browser; it is never published automatically.' : 'Generation does not save or publish it.'}</p>
    {routes ? <div className="mt-3 text-sm leading-6 text-slate-600">
      <p>{routes.map(({ backend, model }) => model ? `${MAP_PROVIDERS[backend].name} (${model})` : MAP_PROVIDERS[backend].name).join(' → ')}</p>
      <Link className="underline underline-offset-4" to="/settings/runtime">Manage provider order and keys</Link>
    </div> : <>
    <label className="mt-4 block text-sm font-medium" htmlFor="map-inference-backend">AI provider</label>
    <select id="map-inference-backend" className="mt-2 min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm" value={backend} disabled={Boolean(activity) || saving} onChange={event => { setConsent(null); setStatus(null); setBackend(event.target.value); }}>
      {['gemini', 'openrouter', 'anthropic'].map(value => <option key={value} value={value}>{MAP_PROVIDERS[value].option}</option>)}
    </select>
    </>}
    {status?.models?.length > 0 && <ul className="mt-2 text-sm text-slate-600">{status.models.map(model => <li key={model}>{model}</li>)}</ul>}
    {status?.model && <p className="mt-3 break-words text-sm text-slate-600">{describeModelRoute(status)}</p>}
    {!activity && !status?.enabled && <p className="mt-3 text-sm leading-6 text-slate-600">Generation is waiting for provider setup and confirmed spending limits. Transcript download remains available.</p>}
    {unavailable === 'budget' && <p className="mt-3 text-sm leading-6 text-slate-600">{sharedBudgetNotice(status)} Use “Retry generation setup” to check again.</p>}
    {unavailable === 'capacity' && <p className="mt-3 text-sm leading-6 text-slate-600">{capacityNotice(status)}</p>}
    {status?.audience === 'authenticated' && <p className="mt-3 text-sm text-slate-600">This generation test requires sign-in. <Link className="underline underline-offset-4" to="/private-files">Sign in from Private files</Link></p>}
    <label className="mt-4 flex items-start gap-3 text-sm leading-6"><input type="checkbox" className="mt-1" checked={ticked} disabled={!ticked && (Boolean(activity) || saving || !status?.enabled)} onChange={event => { const agreed = event.target.checked; const remembers = answer(agreed); setConsent(agreed && !remembers ? routeSelection : null); if (!agreed) { userToggledAuto.current = true; setAutomatic(false); if (activity === 'generate') cancel(); } }} />I have permission to send these finalized words to {recipients} to generate a map. Their processing policies apply.</label>
    {personalOnly && liveActive && <p className="mt-1 text-xs leading-5 text-slate-500">Your answer is remembered in this browser for these recipients. While it is yes, maps start by themselves in later recordings, meetings and audio imports.</p>}
    <label className="mt-3 flex items-start gap-3 text-sm leading-6"><input type="checkbox" aria-label="Update map while I speak" className="mt-1" checked={automatic} disabled={!consent || !status?.available || attempts.current >= maxAutoAttempts} onChange={event => { userToggledAuto.current = true; if (event.target.checked) setError(''); setAutomatic(event.target.checked); }} />Update map while I speak</label>
    <p className="mt-1 text-xs leading-5 text-slate-500">Updates use new confirmed words, at most once every {Math.round(autoIntervalMs / 1000)} seconds. Automatic updates stop after {maxAutoAttempts} attempts per conversation. {personalOnly && `A badly formed map is asked for again, up to ${MAX_RETRIES} times. `}{attemptCount > 0 && `${attemptCount} attempts used.`}</p>
    {attemptCount >= maxAutoAttempts && <p role="status" className="mt-2 text-xs text-slate-600">Automatic updates have reached their limit. You can still request a map deliberately if shared capacity is available.</p>}
    <div className="mt-4 flex flex-wrap gap-3"><button className={`${button} border-slate-900 bg-slate-900 text-white`} disabled={!consent || !status?.available || Boolean(activity) || saving} onClick={() => void generate()}>{result ? 'Generate another map' : 'Generate conversation map'}</button><button className={button} disabled={Boolean(activity) || saving} onClick={() => void checkStatus()}>Retry generation setup</button></div>
    <PublicTaskStatus activity={activity} elapsed={elapsed} cancel={cancel} loadingLabel="Checking generation setup" />
    {error && <p role="alert" className="mt-4 rounded-lg bg-rose-50 p-4 text-sm leading-6 text-rose-900">{error}</p>}
    {result && <div className="mt-6">
      {served && <p className="text-sm text-slate-600">Generated by {served}</p>}
      {result.bundle.full_transcript !== source.finalTokens.map(t => t.text).join('') && <p className="text-xs text-amber-800">The map covers an earlier snapshot. New words are waiting for the next update.</p>}
      <p role="status" className="text-sm leading-6">{retention === 'local' ? 'Your map is ready. Browser saving status appears above; you can also download a copy.' : 'Your map is ready in this tab. Download audio, transcript and map before leaving the recording page.'}</p>
      {!localOnly && <PrivateRetentionNotice id="map-private-retention" />}
      <div className="mt-4 flex flex-wrap gap-3"><button className={button} disabled={Boolean(activity) || saving || recordingBusy} onClick={() => onExplore ? onExplore() : navigate('/view', { state: { generatedMapId: stageGeneratedMap(result.bundle, { audio: hasAudio }), remember: false } })}>Explore map</button>{url && <a className={button} href={url} download={result.filename}>Download map</a>}{!localOnly && <button className={button} aria-describedby="map-private-retention" disabled={!privateEnabled || Boolean(activity) || saving || liveActive} onClick={() => onPrivateSave(result.file, 'Map')}>Save map privately</button>}</div>
      {!localOnly && !privateEnabled && <p className="mt-3 text-sm text-slate-600">Private saving needs sign-in and enabled personal storage. You can download this map now.</p>}
      {!localOnly && <p className="mt-3 text-sm leading-6 text-slate-600">To share a public copy, download the map and use <Link className="underline underline-offset-4" to="/public">Public conversations</Link>. That step has separate confirmation and file limits.</p>}
      <details className="mt-4 text-sm"><summary className="cursor-pointer">Copy map data if download is unavailable</summary><label htmlFor="recording-map-json" className="mt-3 block">Conversation map JSON</label><textarea id="recording-map-json" readOnly value={result.json} rows={5} className="mt-2 w-full rounded-lg border border-slate-300 p-3 text-sm" /></details>
    </div>}
  </section>;
}

RecordingConversationMap.propTypes = { startAnswer: PropTypes.shape({ id: PropTypes.string, recipientSet: PropTypes.string, yes: PropTypes.bool }), localOnly: PropTypes.bool, savedBundle: PropTypes.object, retention: PropTypes.string, backend: PropTypes.string, onBackendChange: PropTypes.func, onHealthChange: PropTypes.func, source: PropTypes.object.isRequired, privateEnabled: PropTypes.bool,
  saving: PropTypes.bool.isRequired, onPrivateSave: PropTypes.func.isRequired, onGeneratingChange: PropTypes.func.isRequired, onMapChange: PropTypes.func, onMapStatusChange: PropTypes.func, liveActive: PropTypes.bool, recordingBusy: PropTypes.bool, onMapAttempt: PropTypes.func, stopSignal: PropTypes.object,
  onScheduleChange: PropTypes.func, mapNowRequest: PropTypes.number, onExplore: PropTypes.func, usedAttempts: PropTypes.number, onAttemptsChange: PropTypes.func, hasAudio: PropTypes.bool };
