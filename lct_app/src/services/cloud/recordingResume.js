// What a saved recording needs to go on where it stopped. Test intent: tests/intent/pause-and-resume.md
//
// A session reports `resume` with every chunk and stage, and it is stored in the same transaction as that chunk:
// { v: 1, provider, elapsedMs, countedMs, segment, base, gaps, pending: [{ number, offsetMs, recordedMs? }], speakers: { sessionId, epochs } }
// - segment: the highest part number begun, stored or not. The next part is the one after it.
// - countedMs: how much of that time counts against the other engine's limit.
// - base: how many leading transcript tokens an M5 session must leave exactly as they are (another engine's).
// - pending: M5 parts recorded and not transcribed, the one being recorded included, with their place in time
//   and how long they were recorded, if that is known: a server may refuse one that really was too short.
// - gaps: parts that stay without words.

const RECORDER_TYPES = /^audio\/(webm|ogg|mp4)(;|$)/i;
// Records from before `resume` existed: a live M5 recording stored one chunk per slice of at most six seconds, the
// other engine one per quarter second.
const OLD_SLICE_MS = 6000, OLD_CHUNK_MS = 250;
const count = value => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

function readInfo(value) {
  if (value?.v !== 1) return null;
  return {
    provider: ['m5_tailnet', 'soniox'].includes(value.provider) ? value.provider : null,
    elapsedMs: count(value.elapsedMs), segment: count(value.segment), base: count(value.base), gaps: count(value.gaps),
    countedMs: Number.isFinite(value.countedMs) ? count(value.countedMs) : null,
    pending: (Array.isArray(value.pending) ? value.pending : []).filter(part => count(part?.number) && Number.isFinite(part.offsetMs))
      .map(({ number, offsetMs, recordedMs }) => ({ number, offsetMs: Math.max(0, offsetMs), ...(Number.isFinite(recordedMs) ? { recordedMs: Math.max(0, recordedMs) } : {}) })),
    speakers: typeof value.speakers?.sessionId === 'string' && Array.isArray(value.speakers.epochs)
      ? { sessionId: value.speakers.sessionId, epochs: value.speakers.epochs.filter(epoch => typeof epoch === 'string') } : null,
  };
}

const wordsReachMs = tokens => (tokens || []).reduce((latest, token) => Math.max(latest, token?.endMs || token?.startMs || 0), 0);

/**
 * A conversation read from this browser, as a recording that can go on, or null. `interrupted`: its last state was
 * never saved, so the end may be missing. `pending` lists only parts whose audio is here. `tailMs`: how far the saved
 * audio goes on after the last word, for an engine that cannot be given stored audio.
 */
export function savedRecording(value) {
  if (!value || value.stage === 'stopped' || value.recording?.source) return null;
  const parts = value.audio?.segments || [], listed = value.segments || [];
  const info = readInfo(value.resume);
  // A meeting is stored in the same shape, in parts its recorder on another machine made.
  if (!parts.length || parts.some(part => !RECORDER_TYPES.test(part.mimeType || '')) || listed.some(part => part.chunkId)) return null;
  // Words that were never confirmed are kept rather than dropped when the recording goes on.
  const tokens = [...(value.transcript?.finalTokens || []), ...(value.transcript?.partialTokens || [])], words = wordsReachMs(tokens);
  const estimate = parts.reduce((sum, part) => sum + (part.chunks > 1 ? part.chunks * OLD_CHUNK_MS : OLD_SLICE_MS), 0);
  const elapsedMs = Math.max(words, info ? info.elapsedMs : estimate);
  const here = new Set(parts.map(part => part.number));
  const provider = info?.provider ?? null;
  return {
    provider, elapsedMs,
    segment: Math.max(info?.segment || 0, ...parts.map(part => count(part.number)), ...listed.map(part => count(part.number))),
    segments: parts.map(({ number, blob, mimeType, complete }) => ({ number, blob, mimeType, complete })),
    transcript: { finalTokens: tokens, partialTokens: [], finalText: tokens.map(token => token.text).join(''), partialText: '' },
    // Without the report, whose tokens these are is unknown, so none of them may be moved or rewritten.
    // Only an M5 session's own passages may be.
    base: provider === 'm5_tailnet' ? Math.min(info.base, tokens.length) : tokens.length,
    gaps: info?.gaps || 0,
    pending: info ? info.pending.filter(part => here.has(part.number)) : [],
    countedMs: info?.countedMs ?? (provider === 'm5_tailnet' ? 0 : elapsedMs),
    speakers: info?.speakers || null,
    recipients: Array.isArray(value.recording?.recipients) ? value.recording.recipients.filter(item => typeof item === 'string') : null,
    mapAttempts: count(value.mapAttempts),
    interrupted: value.stage !== 'paused',
    known: Boolean(info),
    tailMs: value.recording?.transcribe && provider !== 'm5_tailnet' ? Math.max(0, elapsedMs - words) : 0,
  };
}

/** How many parts of a finished recording have no words: it is not complete while there are any. */
export function partsWithoutWords(value) {
  const info = readInfo(value?.resume);
  const here = new Set((value?.audio?.segments || []).map(part => part.number));
  return info ? info.gaps + info.pending.filter(part => here.has(part.number)).length : 0;
}

export function clock(ms) {
  const seconds = Math.floor(ms / 1000), h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = String(seconds % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
