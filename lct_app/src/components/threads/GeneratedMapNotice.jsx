import PropTypes from 'prop-types';

const action = 'min-h-11 font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700';

function said({ state, partial, kind, busy, saving, asked }) {
  if (state === 'checking') return saving ? 'Waiting for this recording to finish saving…' : '';
  if (state === 'none' && asked && busy) return 'Checking for audio saved in this browser…';
  if (state === 'none') return 'No audio saved in this browser';
  if (state === 'error') return busy ? 'Checking for audio saved in this browser…' : 'Could not check for audio saved in this browser';
  if (state !== 'ready') return '';
  if (busy && kind !== 'file') return 'Preparing the audio…';
  return partial ? 'Partial audio saved in this browser' : 'Audio saved in this browser';
}

/**
 * The bar above a generated map: this view's copy of the map is not saved, and what can be downloaded.
 * "Not saved" is about the copy, so the bar also says whether the recording's audio is in this browser.
 */
export default function GeneratedMapNotice({ audio, onDownloadMap }) {
  const { state, partial, kind, count, busy, message, asked } = audio;
  // One button that changes its words, so whoever pressed it keeps the keyboard focus whatever the answer is.
  const check = state === 'error' || (state === 'none' && asked);
  const label = check ? 'Check again' : `Download ${partial ? 'partial ' : ''}audio${kind === 'zip' ? ` (zip of ${count} parts)` : ''}`;
  return <div className="shrink-0 border-b border-slate-200 bg-slate-100 px-4 text-sm text-slate-700">
    <div className="flex flex-wrap items-center justify-between gap-x-4">
      <p className="min-w-0 py-1"><span>Map copy · kept in this view · not saved</span><span role="status">{said(audio) && <span className="block text-xs text-slate-600">{said(audio)}</span>}</span></p>
      <div className="flex flex-wrap items-center gap-x-4">
        {(check || state === 'ready') && <button type="button" className={`${action} aria-disabled:opacity-50`} aria-disabled={busy || undefined} onClick={() => void (check ? audio.retry() : audio.download())}>{label}</button>}
        <button type="button" className={action} onClick={onDownloadMap}>Download map</button>
      </div>
    </div>
    {message && <p role="alert" className="pb-2 text-xs text-rose-900">{message}</p>}
  </div>;
}

GeneratedMapNotice.propTypes = {
  audio: PropTypes.shape({
    state: PropTypes.oneOf(['off', 'checking', 'ready', 'none', 'error']).isRequired,
    kind: PropTypes.oneOf(['file', 'joined', 'zip']), count: PropTypes.number.isRequired,
    partial: PropTypes.bool.isRequired, busy: PropTypes.bool.isRequired, saving: PropTypes.bool.isRequired, asked: PropTypes.bool.isRequired, message: PropTypes.string.isRequired,
    download: PropTypes.func.isRequired, retry: PropTypes.func.isRequired,
  }).isRequired,
  onDownloadMap: PropTypes.func.isRequired,
};
