// What a conversation's recorded audio is downloaded as. Shared by "Files & export" and the map view, so the same
// audio has the same name wherever it is downloaded. Test intent: tests/intent/map-view-download-audio.md
import { joinWebmOpus } from './webmOpusJoin.js';
import { zipStore } from './zipStore.js';

const SUFFIXES = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/ogg': 'ogg' };
const base = mimeType => String(mimeType || '').split(';')[0].trim().toLowerCase();
const isMp3 = segment => ['audio/mpeg', 'audio/mp3'].includes(base(segment.mimeType));
const isWav = segment => ['audio/wav', 'audio/x-wav'].includes(base(segment.mimeType));

export function recordingAudioName(recordingId, mimeType, index, count) {
  const part = count > 1 ? `-part-${String(index + 1).padStart(String(count).length, '0')}` : '';
  return `recording-${recordingId}${part}.${SUFFIXES[base(mimeType)] || 'webm'}`;
}

/**
 * How this audio is downloaded, or null when there is none. A live M5 recording is stored as one file per six-second
 * slice and a paused one as one per stretch, so several WebM parts come out as one recording (kind 'joined'). Parts
 * that cannot be joined without decoding (Safari's MP4) come out as one zip. A meeting is stored twice, as WAV pieces
 * while it runs and as one MP3 when it ends; the MP3 is the whole of it.
 */
export function recordingAudioPlan(recordingId, segments) {
  const parts = (segments || []).filter(segment => segment?.blob?.size);
  if (!parts.length) return null;
  const whole = parts.length > 1 && parts.filter(isWav).length === parts.length - 1 ? parts.find(isMp3) : null;
  if (whole) return { kind: 'file', parts: [whole], name: `recording-${recordingId}.mp3` };
  const kind = parts.length === 1 ? 'file' : parts.every(part => base(part.mimeType) === 'audio/webm') ? 'joined' : 'zip';
  return { kind, parts, name: `recording-${recordingId}.${kind === 'zip' ? 'zip' : SUFFIXES[base(parts[0].mimeType)] || 'webm'}` };
}

/**
 * The plan for a conversation read from this browser (readLocalConversation), with `partial`. Unlike playback
 * (playableLocalAudio), a download needs no timeline: several parts and incomplete audio are offered, and said to be
 * partial. Being wrong in the other direction would tell someone that they hold audio they do not, so anything but a
 * known end is partial:
 * - a recording, unless it ended ('stopped'): the part being captured is stored only when it ends, so every stored
 *   part can be complete while the last words are missing, and a save that failed after a pause leaves 'paused';
 * - a meeting, until its MP3 is here: pieces that were never fetched are in no list, and 'stopped' comes first;
 * - an imported file only when it is cut short: it is stored whole before anything else happens to it.
 */
export function savedAudioPlan(saved) {
  const plan = recordingAudioPlan(saved?.id, saved?.audio?.segments);
  if (!plan) return null;
  const imported = saved.recording?.source === 'audio-import';
  const meeting = !imported && plan.parts.some(isWav);
  const onlyMp3 = plan.parts.length === 1 && isMp3(plan.parts[0]);
  const ended = onlyMp3 ? plan.parts[0].complete : saved.audio.complete && !meeting && (imported || saved.stage === 'stopped');
  return { ...plan, partial: !ended };
}

/**
 * The file itself: { blob, name, zipped, notice }. `notice` says what the person should know about this file. Parts
 * that turn out not to be joinable are never dropped: they come as a zip, whole.
 */
export async function prepareRecordingAudio(plan, { keepGoing } = {}) {
  if (plan.kind === 'file') return { blob: plan.parts[0].blob, name: plan.name, zipped: false, notice: '' };
  let notice = '';
  if (plan.kind === 'joined') {
    try {
      const { blob, cutShort } = await joinWebmOpus(plan.parts.map(part => part.blob), { keepGoing });
      return { blob, name: plan.name, zipped: false, notice: cutShort ? 'Some of this audio was cut short or damaged when it was saved, so a little of it may be missing from the file. The saved copy is unchanged.' : '' };
    } catch (error) {
      if (error?.code !== 'not_joinable') throw error;
      console.warn('[RecordingAudio] The parts stay separate, in a zip:', error.message);
      notice = 'The parts could not be joined into one recording, so they are in one zip file.';
    }
  }
  const files = plan.parts.map((part, index) => ({ blob: part.blob, name: recordingAudioName(plan.name.replace(/^recording-|\.[^.]+$/g, ''), part.mimeType, index, plan.parts.length) }));
  return { blob: await zipStore(files, { keepGoing }), name: plan.name.replace(/\.[^.]+$/, '.zip'), zipped: true, notice };
}

/** Hand a file to the browser's downloads. The caller owns the URL and releases it when the page or view goes. */
export function startDownload(blob, name) {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  return url;
}
