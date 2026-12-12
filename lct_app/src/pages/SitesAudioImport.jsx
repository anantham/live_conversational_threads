import { Link, useLocation } from 'react-router-dom';
import { SPEECH_PROVIDERS } from '../services/cloud/sitesProviderPreferences';
import { MAP_PROVIDERS } from '../services/cloud/openRouterClient.js';
import { useEffect, useMemo, useState } from 'react';
import { Upload, X } from 'lucide-react';
import { MAX_HASH_BYTES } from '../services/cloud/audioTranscriptCache.js';
import { useAudioImport } from '../hooks/useAudioImport.js';
import { useImportPrivateFiles } from '../hooks/useImportPrivateFiles.js';
import { createRecordingTranscript } from '../services/cloud/recordingTranscript.js';
import ConversationNavigation, { CloseConversationTools } from '../components/recording/ConversationNavigation.jsx';
import ConversationTranscriptPanel from '../components/recording/ConversationTranscriptPanel.jsx';
import VoiceIdentityPanel, { VoiceSampleConsent } from '../components/recording/VoiceIdentityPanel.jsx';
import LiveConversationGraph from '../components/recording/LiveConversationGraph.jsx';
import RecordingAudioFiles from '../components/recording/RecordingAudioFiles.jsx';
import RecordingTranscriptFiles from '../components/recording/RecordingTranscriptFiles.jsx';
import RecordingConversationMap from '../components/recording/RecordingConversationMap.jsx';
import ImportPrivateFiles from '../components/recording/ImportPrivateFiles.jsx';
import PublicTaskStatus from '../components/PublicTaskStatus.jsx';
import { ConversationStorageSettings, ConversationStorageStatus } from '../components/recording/ConversationStorage.jsx';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-4 py-2 text-sm disabled:opacity-50';

export default function SitesAudioImport() {
  const location = useLocation();
  const flow = useAudioImport();
  const { setFile } = flow;
  const routedAudioFile = location.state?.audioFile || null;
  useEffect(() => {
    if (routedAudioFile) setFile(routedAudioFile);
  }, [routedAudioFile, setFile]);
  const [panel, setPanel] = useState(null), [minimized, setMinimized] = useState(false), [fullscreen, setFullscreen] = useState(false), [locate, setLocate] = useState(null), [generating, setGenerating] = useState(false), [mapError, setMapError] = useState('');
  const { archive, recording, audio, transcript, map, activity, busy, voiceIdentity, speakerNames, renameSpeaker } = flow;
  useEffect(() => setLocate(null), [recording?.id]); // a passage of one file is not a passage of the next
  const privateFiles = useImportPrivateFiles(busy || generating);
  // Every party that may receive the recording, in the order they are tried. A provider that passes the audio on
  // (OpenRouter Audio) names where it passes it.
  const speechRecipients = flow.speechProviders.map(id => SPEECH_PROVIDERS[id].recipient).join(', ')
    || (flow.loading ? 'the engines in your order' : 'a transcription engine (none can take this file)');
  const artifact = useMemo(() => {
    if (!recording || !transcript.finalTokens.length) return null;
    const source = { recordingId: recording.id, startedAt: recording.startedAt, finalTokens: transcript.finalTokens,
      complete: ['stopped', 'mapping', 'complete'].includes(activity?.stage) };
    try { return { ...createRecordingTranscript(source), source }; }
    catch { return { error: 'The transcript file could not be prepared. Your audio and words are preserved.' }; }
  }, [recording, transcript, activity?.stage]);
  const hasContent = Boolean(audio || map || transcript.finalTokens.length || transcript.partialTokens.length);
  const warnBeforeLeaving = busy || generating || privateFiles.saving || (hasContent && archive.status.state !== 'saved');
  useEffect(() => {
    if (!warnBeforeLeaving) return;
    const protect = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [warnBeforeLeaving]);
  function guardNavigation(event) {
    if (!warnBeforeLeaving) return;
    const link = event.target.closest?.('a[href]');
    if (link && !link.hasAttribute('download') && !window.confirm('Leave this import? Processing will stop. Download unsaved files before leaving.')) event.preventDefault();
  }
  return <main onClickCapture={guardNavigation} className="grid h-[100dvh] w-full grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden bg-[#fdfdfb] text-slate-800">
    <ConversationNavigation title="Import audio" panel={panel} onPanelChange={setPanel} mapUpdating={generating} mapError={mapError} />
    <section aria-label="Audio import canvas" className="relative flex min-h-0 flex-col overflow-hidden">
      <div className="shrink-0 px-5 py-2 text-xs leading-5">
        {activity && !(flow.error && activity.stage === 'error') && <p role="status">{activity.message}{busy && ' · ' + flow.elapsed + ' s elapsed'}{flow.wait && ` · ${flow.wait.next ? `Falls back to ${flow.wait.next}` : 'Gives up'} in ${flow.wait.secondsLeft} s`}</p>}
        {(archive.status.state === 'error' || archive.status.audioLeftOut) && <ConversationStorageStatus status={archive.status} preference={recording?.retention || archive.preference} onRetry={archive.retry} />}
        {flow.fallbackNotice && <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-900">{flow.fallbackNotice}</p>}
        {flow.error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-900">{flow.error}</p>}
        {privateFiles.message && <p role="status">{privateFiles.message}</p>}
        {privateFiles.error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-900">{privateFiles.error}</p>}
        <PublicTaskStatus activity={privateFiles.saving ? 'load' : null} elapsed={privateFiles.elapsed} cancel={privateFiles.cancel} loadingLabel={`Saving ${privateFiles.subject.toLowerCase()} privately`} />
      </div>
      {!recording && <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
        <form className="mx-auto max-w-xl space-y-5" onSubmit={event => { event.preventDefault(); void flow.start(); }}>
          <h2 className="text-xl font-semibold">Import audio</h2>
          <p className="text-sm leading-6 text-slate-600">Turn an MP3, WAV or M4A file into a transcript and connected threads.</p>
          <label className="block text-sm font-medium" htmlFor="audio-import-file">Audio file</label>
          <input id="audio-import-file" type="file" accept=".mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/mp4" className="block w-full min-w-0 text-sm file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-3" disabled={busy} onChange={event => { flow.setFile(event.target.files?.[0] || null); flow.setConsent(false); voiceIdentity?.setEnabled(false); }} />
          <p className="text-sm text-slate-600">An MP3, WAV or M4A file of up to 4 hours and 512 MiB on the M5 speech server. OpenAI, Gemini and OpenRouter take smaller files; what they cannot take is said here before anything is sent. Keep this tab open while processing.</p>
          {flow.fileCheck?.error && <p role="alert" className="text-sm text-rose-800">{flow.fileCheck.error}</p>}
          {flow.file && flow.fileCheck && !flow.fileCheck.error && !flow.fileCheck.ready && <p role="status" className="text-sm">Reading the file’s length on this device…</p>}
          {flow.refusedNote && <p role={flow.speechProviders.length ? 'status' : 'alert'} className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{flow.refusedNote}</p>}
          {flow.mapRoutes ? <>
            <p className="text-sm text-slate-600">Transcription {flow.speechProviders.map(id => SPEECH_PROVIDERS[id].name).join(' → ') || (flow.loading ? '…' : 'unavailable')}</p>
            <p className="text-sm text-slate-600">Threads {flow.mapRoutes.map(({ backend }) => MAP_PROVIDERS[backend].name).join(' → ')}</p>
            <Link className="inline-flex min-h-11 items-center text-sm underline underline-offset-4" to="/settings/runtime">Manage provider order and keys</Link>
          </> : <>
          <label className="block text-sm" htmlFor="import-provider">AI provider for threads</label>
          <select id="import-provider" value={flow.backend} disabled={busy} onChange={event => { flow.setBackend(event.target.value); flow.setConsent(false); }} className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3">
            {Object.entries(MAP_PROVIDERS).map(([value, provider]) => <option key={value} value={value}>{provider.option}</option>)}
          </select>
          </>}
          <label className="flex items-start gap-3 text-sm leading-6"><input type="checkbox" className="mt-1" checked={flow.consent} onChange={event => flow.setConsent(event.target.checked)} />
            {flow.mapRoutes
              ? `I have permission to send this audio to ${speechRecipients} for transcription and its transcript to ${flow.mapRoutes.map(({ backend }) => MAP_PROVIDERS[backend].recipient).join(', ')} in the configured order as needed to create threads.`
              : `I have permission to send this audio to ${speechRecipients} for transcription and its transcript to ${MAP_PROVIDERS[flow.backend].recipient} to create threads.`}
          </label>
          {voiceIdentity && flow.speechProviders.includes('m5_tailnet') && <VoiceSampleConsent
            checked={voiceIdentity.enabled} onChange={voiceIdentity.setEnabled} disabled={!flow.file || busy} />}
          <p className="text-xs leading-5 text-slate-500">{archive.preference === 'local' ? 'Audio, transcript and threads save in this browser. Nothing is published automatically.' : 'Ephemeral mode: download your files before closing this tab.'}</p>
          {archive.preference === 'local' && flow.file && flow.file.size <= MAX_HASH_BYTES && (
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={flow.bypassCache} onChange={event => flow.setBypassCache(event.target.checked)} />
              Re-transcribe (bypass cached transcript for this audio file)
            </label>
          )}
          <button type="submit" className={button + ' bg-slate-900 text-white'} disabled={!flow.file || !flow.fileCheck?.ready || !flow.consent || flow.loading || !flow.speechProviders.length || busy}><Upload size={17} aria-hidden="true" />Create transcript &amp; threads</button>
          {flow.credentialError && <p role="alert" className="text-sm text-rose-800">{flow.credentialError} Engines that need it are not in the list above.</p>}
          {flow.loading && <p role="status" className="text-sm">Reading your saved keys…</p>}
        </form>
      </div>}
      {recording && <>
        {map ? <LiveConversationGraph bundle={map} transcriptVisible={!minimized} onConfigure={() => setPanel('map')} recording audio={audio}
          onShowInTranscript={passage => { setMinimized(false); setLocate({ ...passage, key: Date.now() }); }} /> :
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center" aria-label="Imported conversation graph">
            {busy && artifact?.source && <button className="mt-3 min-h-11 px-3 text-xs underline" onClick={() => setPanel('map')}>Set up live map</button>}
            {!busy && <p className="text-xs text-slate-500">No thread map is saved. {(audio || artifact) && 'Your available audio and transcript are in Files & export.'}</p>}
          </div>}
        <ConversationTranscriptPanel transcript={transcript} speakerNames={speakerNames} onRenameSpeaker={renameSpeaker}
          locate={locate} status={busy ? 'Importing' : artifact?.source?.complete ? 'Finished' : 'Partial'} minimized={minimized} onMinimize={() => { setMinimized(value => !value); setFullscreen(false); }} fullscreen={fullscreen} onFullscreen={() => setFullscreen(value => !value)} />
        {voiceIdentity && !busy && <VoiceIdentityPanel key={recording.id} recordingId={recording.id}
          samples={voiceIdentity.samples} transcript={transcript} speakerNames={speakerNames} onRename={renameSpeaker} />}
      </>}
      <aside hidden={!panel} aria-label="Import tools" className="absolute right-3 top-3 z-40 max-h-[calc(100%-1.5rem)] w-[28rem] max-w-[calc(100%-1.5rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-lg">
        <CloseConversationTools onClose={() => setPanel(null)} />
        {recording && ['map', 'files'].includes(panel) && <ImportPrivateFiles status={privateFiles.status} saving={privateFiles.saving} onCheck={() => void privateFiles.check()} />}
        <div hidden={panel !== 'settings'}><h2 className="pt-12 text-lg font-medium">Settings</h2><fieldset disabled={busy || generating}><ConversationStorageSettings preference={archive.preference} onChange={archive.choose} error={archive.preferenceError} /></fieldset><ConversationStorageStatus status={archive.status} preference={recording?.retention || archive.preference} onRetry={archive.retry} /></div>
        <div hidden={panel !== 'map'}>
          {!artifact?.source && <p className="pt-12 text-sm text-slate-600">Threads appear after your transcript is ready.</p>}
          {artifact?.source && <RecordingConversationMap hasAudio localOnly={!privateFiles.ready} source={artifact.source} savedBundle={map} retention={recording.retention} backend={flow.backend} onBackendChange={flow.setBackend} privateEnabled={privateFiles.ready} saving={activity?.stage === 'mapping' || privateFiles.saving} recordingBusy={busy} liveActive={['transcribing', 'finalizing'].includes(activity?.stage)} onMapAttempt={flow.claimLiveMap} stopSignal={flow.mapStopSignal} onGeneratingChange={setGenerating} onMapStatusChange={setMapError} onMapChange={flow.mapReady} onPrivateSave={privateFiles.save} />}
        </div>
        <div hidden={panel !== 'files'}>
          <RecordingAudioFiles localOnly={!privateFiles.ready} retention={recording?.retention} audio={audio} recordingId={recording?.id} privateEnabled={privateFiles.ready} busy={busy || generating || privateFiles.saving} onPrivateSave={privateFiles.save} />
          <RecordingTranscriptFiles localOnly={!privateFiles.ready} retention={recording?.retention} artifact={artifact} privateEnabled={privateFiles.ready} saving={busy || generating || privateFiles.saving} onPrivateSave={privateFiles.save} />
          {map && <button type="button" className={button + ' mt-4'} onClick={() => setPanel('map')}>Download your map</button>}
        </div>
      </aside>
    </section>
    <footer className="flex min-h-16 flex-wrap items-center justify-center gap-3 border-t border-slate-100 px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      {busy && flow.wait?.next && <button className={button} onClick={flow.skip}>Use {flow.wait.next} now</button>}
      {busy ? <button className={button} onClick={flow.cancel}><X size={17} aria-hidden="true" />Stop processing</button> : recording && <><button className={button} onClick={() => setPanel('files')}>Files &amp; export</button><a href="/import-audio" className={button}>Import another file</a></>}
      {!recording && <button className="min-h-11 px-3 text-xs underline" onClick={() => setPanel('settings')}>Saving preferences</button>}
    </footer>
  </main>;
}
