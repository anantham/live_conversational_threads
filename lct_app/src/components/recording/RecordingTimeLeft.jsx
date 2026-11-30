import PropTypes from 'prop-types';

const clock = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * How long this recording may still run, and afterwards that a limit ended it (tests/intent/recording-says-its-limit.md).
 * In the footer, which nothing covers: the canvas can be under a full-screen transcript or the tools. Quiet until the
 * last minute. `ms` is null when there is no limit or nothing is recorded.
 */
export default function RecordingTimeLeft({ ms, ended }) {
  const seconds = ms == null ? null : Math.max(0, Math.ceil(ms / 1000));
  const soon = seconds != null && seconds <= 60;
  // Said aloud twice, not every second. The region is always there, so that a change in it is announced.
  const said = !soon ? '' : `${seconds > 15 ? '1 minute' : '15 seconds'} or less left. The recording then stops by itself, and nothing after that is recorded.`;
  return <div className="text-right text-xs tabular-nums">
    {seconds != null && <p aria-live="off" className={`pb-1 ${soon ? 'font-medium text-amber-800' : 'text-slate-500'}`}>{soon ? `${clock(seconds)} left, then recording stops` : `${clock(seconds)} left`}</p>}
    {seconds == null && ended && <p className="pb-1 font-medium text-amber-800">{ended}</p>}
    <p role="status" className="sr-only">{said}</p>
  </div>;
}

RecordingTimeLeft.propTypes = { ms: PropTypes.number, ended: PropTypes.string };
