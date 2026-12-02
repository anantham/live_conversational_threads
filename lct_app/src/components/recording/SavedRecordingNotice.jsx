import PropTypes from 'prop-types';
import { clock } from '../../services/cloud/recordingResume.js';

const action = 'min-h-11 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-slate-700 aria-disabled:opacity-50';
// A silent end is common; only a stretch longer than this is worth saying.
const TAIL_MS = 5000;

/** What a recording opened from this browser has, what is missing, and why it can or cannot go on here. */
export default function SavedRecordingNotice({ saved, elsewhere, busy, onTranscribe }) {
  if (elsewhere) return <p role="status">This conversation is open in another tab, so nothing here is changed or recorded. Close it there and it can be resumed here.</p>;
  if (!saved) return null;
  const missing = saved.pending.length, tail = saved.interrupted && saved.tailMs > TAIL_MS;
  return <div role="status">
    <p className="font-medium text-slate-800">{saved.interrupted ? 'Interrupted' : 'Paused'} · {clock(saved.elapsedMs)} saved</p>
    {saved.interrupted && <p>It ended without being paused, so up to about {saved.known ? 'a second' : 'six seconds'} before that may be missing. Your microphone is off.</p>}
    {missing > 0 && <p>{missing === 1 ? 'One part was saved' : `${missing} parts were saved`} without words. {saved.provider === 'm5_tailnet' ? 'Resume and Finish transcribe' : 'Finish transcribes'} {missing === 1 ? 'it' : 'them'} first. <button type="button" className={action} aria-disabled={busy || undefined} onClick={() => { if (!busy) onTranscribe(); }}>{busy ? 'Transcribing…' : 'Transcribe now'}</button></p>}
    {tail && <p>The last {clock(saved.tailMs)} of the saved audio may have no words. The audio is here; it cannot be transcribed afterwards.</p>}
    {saved.gaps > 0 && <p>{saved.gaps === 1 ? 'One part stays' : `${saved.gaps} parts stay`} without words.</p>}
  </div>;
}
SavedRecordingNotice.propTypes = {
  saved: PropTypes.shape({ interrupted: PropTypes.bool, known: PropTypes.bool, elapsedMs: PropTypes.number, tailMs: PropTypes.number, gaps: PropTypes.number, pending: PropTypes.array, provider: PropTypes.string }),
  elsewhere: PropTypes.bool, busy: PropTypes.bool, onTranscribe: PropTypes.func.isRequired,
};
