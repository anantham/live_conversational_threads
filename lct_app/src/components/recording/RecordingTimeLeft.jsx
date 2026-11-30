import PropTypes from 'prop-types';
import { durationText } from '../../services/cloud/recordingLimits.js';

const clock = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** How long this recording may still run. Quiet until the last minute (tests/intent/recording-says-its-limit.md). */
export default function RecordingTimeLeft({ ms }) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const soon = seconds <= 60;
  // Said aloud twice, not every second. The regions are always there, so that a change in them is announced.
  const said = !soon ? '' : `${durationText(seconds > 15 ? 60 : 15)} left. The recording then stops by itself, and nothing after that is recorded.`;
  return <div className="pb-1 text-right text-xs tabular-nums">
    <p aria-live="off" className={soon ? 'font-medium text-amber-800' : 'text-slate-500'}>{soon ? `${clock(seconds)} left, then recording stops` : `${clock(seconds)} left`}</p>
    <p role="status" className="sr-only">{said}</p>
  </div>;
}

RecordingTimeLeft.propTypes = { ms: PropTypes.number.isRequired };
