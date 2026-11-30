// A conversation's recorded audio as one thing that can be played from any moment of its transcript.
// Test intent: tests/intent/note-to-audio.md
import { joinWebmOpus } from './webmOpusJoin.js';

// A live M5 recording is one file per six-second slice. Older ones were saved without where each slice starts; their
// slices follow each other without a pause, so their joined audio runs with the transcript.
const M5_SLICE_MAX_MS = 7000;
const webm = part => String(part.mimeType || part.blob?.type || '').split(';')[0].trim().toLowerCase() === 'audio/webm';
const same = seconds => seconds;

/** What the store keeps about a part beside its bytes. `offsetMs`: where it starts in the transcript's time. */
export const savedPart = ({ number, mimeType, complete, blob, offsetMs }) => ({ number, mimeType, complete, bytes: blob.size,
  ...(Number.isFinite(offsetMs) ? { offsetMs } : {}) });

/** The parts this audio can be played from, or null when there is no way to place them in the transcript. */
export function playableParts(audio) {
  const parts = audio?.segments || (audio?.blob ? [audio] : []);
  if (!parts.length || !parts.every(part => part?.complete && part.blob?.size)) return null;
  return parts.length === 1 || parts.every(webm) ? parts : null;
}

/**
 * { blob, toAudio, toTranscript } for those parts, or null when they cannot be joined or placed. Both functions take and
 * return seconds: a moment of the transcript as a position in the blob, and back. They differ because the moments between
 * two parts, which nobody recorded, take time in the transcript and none in the audio.
 */
export async function preparePlayableAudio(parts, options) {
  if (!parts?.length) return null;
  if (parts.length === 1) {
    // Its place is not always 0: what was recorded before it can have held no audio.
    const { blob, offsetMs } = parts[0], from = Number.isFinite(offsetMs) ? offsetMs / 1000 : 0;
    return { blob, toAudio: seconds => Math.max(0, seconds - from), toTranscript: seconds => seconds + from };
  }
  let joined;
  try { joined = await joinWebmOpus(parts.map(part => part.blob), options); }
  catch (error) { if (error?.code === 'not_joinable') return null; throw error; }
  const placed = parts.map((part, i) => ({ audio: joined.starts[i], transcript: part.offsetMs }));
  if (!placed.every((part, i) => Number.isFinite(part.transcript) && (!i || part.transcript >= placed[i - 1].transcript))) {
    const ends = [...joined.starts.slice(1), joined.ms];
    return !joined.cutShort && joined.starts.every((start, i) => ends[i] - start <= M5_SLICE_MAX_MS) ? { blob: joined.blob, toAudio: same, toTranscript: same } : null;
  }
  const last = (key, ms) => { let found = 0; for (let i = 1; i < placed.length && placed[i][key] <= ms; i += 1) found = i; return found; };
  return { blob: joined.blob,
    // A moment in a pause is played from where the next part starts, never from the end of the part before it.
    toAudio: seconds => {
      const ms = seconds * 1000, i = last('transcript', ms), end = i + 1 < placed.length ? placed[i + 1].audio : joined.ms;
      return Math.min(placed[i].audio + Math.max(0, ms - placed[i].transcript), end) / 1000;
    },
    toTranscript: seconds => { const ms = seconds * 1000, i = last('audio', ms); return (placed[i].transcript + (ms - placed[i].audio)) / 1000; } };
}
