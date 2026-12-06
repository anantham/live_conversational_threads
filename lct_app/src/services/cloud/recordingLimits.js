/** An audio-only recording stops after this long. The live Site's Soniox limit is in its status (max_session_seconds). */
export const AUDIO_ONLY_SECONDS = 300;
export const BASE_RECORDING_AUDIO_BYTES = 2097152; // 2 MiB

/** Scaled audio size bound: 2 MiB up to 15 minutes (shared/audio-only), scaling linearly for longer personal sessions (24 MiB at 60 min). */
export function maxRecordingAudioBytes(maxSessionSeconds) {
  if (!Number.isFinite(maxSessionSeconds) || maxSessionSeconds <= 900) return BASE_RECORDING_AUDIO_BYTES;
  return Math.max(BASE_RECORDING_AUDIO_BYTES, Math.ceil(maxSessionSeconds / 300) * BASE_RECORDING_AUDIO_BYTES);
}

const count = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
/** 300 → "5 minutes", 90 → "1 minute 30 seconds". */
export function durationText(seconds) {
  const minutes = Math.floor(seconds / 60), rest = seconds % 60;
  return [minutes ? count(minutes, 'minute') : '', rest || !minutes ? count(rest, 'second') : ''].filter(Boolean).join(' ');
}
