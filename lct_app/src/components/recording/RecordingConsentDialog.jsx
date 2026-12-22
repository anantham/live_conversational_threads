import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { OWN_KEY_MAPS } from '../../services/cloud/mapConsent.js';
import { AUDIO_ONLY_SECONDS, durationText, maxRecordingAudioBytes } from '../../services/cloud/recordingLimits.js';

const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-50';

function isLoopbackOrigin(url) {
  try {
    const { hostname } = new URL(url);
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
  } catch {
    return false;
  }
}

// One sentence: where this recording's audio goes. It must name every destination the page may use,
// because the page remembers the answer per destination (recordingConsent.js) and does not ask again.
// The M5 server is named by its address, because the address is part of what is agreed to: the dialog
// comes back when it changes, and must then show what changed.
function destination({ transcribe, viaM5, viaTalkMap, talkMapUrl, talkMapMode, sonioxFallback, m5Server }) {
  if (!transcribe) return 'Audio stays in this browser. Nothing is sent for transcription.';
  if (viaTalkMap) {
    const helperLabel = isLoopbackOrigin(talkMapUrl) ? 'your local TalkMap Mac helper' : 'your TalkMap M5 bridge';
    return <>Audio is captured by {helperLabel} at <span className="break-words font-medium text-slate-900">{talkMapUrl}</span> for on-device transcription.{m5Server && talkMapMode === 'meeting' ? <> Remote audio also goes to your M5 Tailnet speech server at <span className="break-words font-medium text-slate-900">{m5Server}</span> for speaker diarization.</> : ' No audio is sent to a cloud speech provider.'}</>;
  }
  if (!viaM5) return 'Audio goes to Soniox for live transcription.';
  let host = '';
  try { host = new URL(m5Server).host; } catch { host = m5Server; }
  const server = host ? <>your M5 Tailnet speech server at <span className="break-words font-medium text-slate-900">{host}</span></> : 'your M5 Tailnet speech server';
  return <>Audio goes to {server} for live transcription{sonioxFallback ? ', or to Soniox if that server cannot be reached' : ''}.</>;
}

// How long it may last. Said here and not only under "Limits and storage", because a conversation that is cut off in the
// middle cannot be recorded again. The M5 has no limit.
function limit({ transcribe, viaM5, sonioxFallback, maxSeconds }) {
  if (!transcribe) return `The recording stops by itself after at most ${durationText(AUDIO_ONLY_SECONDS)} or 2 MiB of audio.`;
  if (!maxSeconds) return '';
  if (!viaM5) return `The recording stops by itself after at most ${durationText(maxSeconds)}, pauses not counted, or ${Math.round(maxRecordingAudioBytes(maxSeconds) / 1048576)} MiB of audio.`;
  return sonioxFallback ? `With Soniox the recording stops by itself after at most ${durationText(maxSeconds)}.` : '';
}

// Shown the first time a recording would send audio somewhere the person has not yet agreed to in this
// browser. The page decides when; this component only asks.
export default function RecordingConsentDialog({ transcribe, retention = 'ephemeral', maxSeconds, voiceProvider = 'soniox', sonioxFallback = false, m5Server = '', talkMapUrl = '', talkMapMode = 'meeting', agreed = false, mapRecipients = '', confirmLabel = '', onCancel, onConfirm }) {
  const viaM5 = transcribe && voiceProvider === 'm5_tailnet';
  const viaTalkMap = transcribe && voiceProvider === 'talkmap_mac';
  const limitText = viaTalkMap ? '' : limit({ transcribe, viaM5, sonioxFallback, maxSeconds });
  const dialog = useRef(null), permission = useRef(null), submitting = useRef(false);
  // `agreed`: the recording itself was agreed to before, and only the question about maps is open.
  const [consent, setConsent] = useState(agreed), [maps, setMaps] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    const previousFocus = document.activeElement;
    element.showModal();
    permission.current?.focus();
    return () => {
      element.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  function confirm(event) {
    event.preventDefault();
    if (!consent || submitting.current) return;
    submitting.current = true;
    onConfirm(maps);
  }

  return <dialog ref={dialog} aria-labelledby="recording-consent-title" aria-describedby={`recording-consent-destination${limitText ? ' recording-consent-limit' : ''}`}
    onCancel={event => { event.preventDefault(); onCancel(); }}
    className="m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border-0 bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-950/30 sm:p-6">
    <form onSubmit={confirm}>
      <h2 id="recording-consent-title" className="text-xl font-semibold tracking-tight">{transcribe ? 'Record and transcribe' : 'Record audio locally'}</h2>
      <p id="recording-consent-destination" className="mt-3 text-sm leading-6 text-slate-700">{destination({ transcribe, viaM5, viaTalkMap, talkMapUrl, talkMapMode, sonioxFallback, m5Server })}</p>
      {limitText && <p id="recording-consent-limit" className="mt-2 text-sm leading-6 text-slate-700">{limitText}</p>}
      {!agreed && <label className="mt-4 flex items-start gap-3 text-sm leading-6">
        <input ref={permission} className="mt-1.5" type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />
        I will only record people who have agreed to this.
      </label>}
      {mapRecipients && <label className="mt-4 flex items-start gap-3 text-sm leading-6">
        <input ref={agreed ? permission : undefined} className="mt-1.5" type="checkbox" checked={maps} onChange={event => setMaps(event.target.checked)} />
        <span>Make maps while I record (optional). With your own key, the words so far go to {mapRecipients}, at most every {OWN_KEY_MAPS.everySeconds} seconds and {OWN_KEY_MAPS.times} times. This also counts for later recordings, meetings and audio imports. Without it no words are sent for maps.</span>
      </label>}
      <p className="mt-3 text-xs leading-5 text-slate-500">You are asked once in this browser, and again if the destination changes.{mapRecipients ? ' You can change the answer about maps under AI map.' : ''}</p>
      <details className="mt-3 text-xs leading-5 text-slate-600">
        <summary className="inline-flex min-h-8 cursor-pointer items-center underline underline-offset-4">Limits and storage</summary>
        <div className="mt-1 space-y-2">
          <p>{retention === 'local' ? 'Your audio, transcript and maps save automatically in this browser. Saving here uploads nothing; a cloud save or sharing is a separate choice, and so is sending words to make maps.' : 'Ephemeral: your recording stays in this tab until you download it or choose a private save.'}</p>
          {viaM5 && <p>Audio is sent in 6-second parts.{sonioxFallback ? ' If Soniox takes over when you start, its own duration limit applies.' : ''}</p>}
          {viaTalkMap && m5Server && talkMapMode === 'meeting' && <p>Remote audio is sent to your M5 server in 6-second parts for speaker diarization.</p>}
          {transcribe && !viaM5 && !viaTalkMap && <p>The Soniox connection stops within {maxSeconds} seconds, including finalization. Pause closes it. Resume starts a new connection within the same conversation duration limit; shared session limits also apply.</p>}
          <p>{viaM5 || viaTalkMap ? '' : transcribe ? `Local audio is limited to ${Math.round(maxRecordingAudioBytes(maxSeconds) / 1048576)} MiB. ` : 'Local recording stops within 5 minutes or 2 MiB. '}{retention === 'local' ? 'Keep this tab open while recording.' : 'Keep this tab open until you download or save your audio.'}</p>
        </div>
      </details>
      <a href="/privacy" target="_blank" rel="noreferrer" className="mt-1 inline-flex min-h-8 items-center text-xs underline underline-offset-4">Privacy and data use</a>
      <div className="mt-5 flex flex-wrap justify-end gap-3">
        <button type="button" className={button} onClick={onCancel}>Cancel</button>
        <button type="submit" className={`${button} border-slate-900 bg-slate-900 text-white hover:bg-slate-800`} disabled={!consent}>{confirmLabel || (transcribe ? 'Start transcription' : 'Start recording')}</button>
      </div>
    </form>
  </dialog>;
}

RecordingConsentDialog.propTypes = {
  retention: PropTypes.string,
  transcribe: PropTypes.bool.isRequired,
  maxSeconds: PropTypes.number,
  voiceProvider: PropTypes.string,
  sonioxFallback: PropTypes.bool,
  m5Server: PropTypes.string,
  talkMapUrl: PropTypes.string,
  talkMapMode: PropTypes.string,
  confirmLabel: PropTypes.string,
  agreed: PropTypes.bool,
  mapRecipients: PropTypes.string,
  onCancel: PropTypes.func.isRequired,
  onConfirm: PropTypes.func.isRequired,
};
