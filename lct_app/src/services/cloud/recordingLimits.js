/** An audio-only recording stops after this long. The live Site's Soniox limit is in its status (max_session_seconds). */
export const AUDIO_ONLY_SECONDS = 300;

const count = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
/** 300 → "5 minutes", 90 → "1 minute 30 seconds". */
export function durationText(seconds) {
  const minutes = Math.floor(seconds / 60), rest = seconds % 60;
  return [minutes ? count(minutes, 'minute') : '', rest || !minutes ? count(rest, 'second') : ''].filter(Boolean).join(' ');
}
