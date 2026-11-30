// Which engines may transcribe an imported file, and what each of them takes. Soniox is not one: it
// transcribes live recordings only (owner's ruling, 2026-11-30).
// Each limit is checked before anything is sent, so a file an engine would refuse is never uploaded to it.
import { SPEECH_PROVIDERS } from './sitesProviderPreferences.js';

const MIB = 1024 * 1024;
export const MAX_IMPORT_SECONDS = 4 * 60 * 60;
export const IMPORT_ENGINES = {
  // The M5 speech server's own limits (FLUIDAUDIO_STT_MAX_UPLOAD_MB, FLUIDAUDIO_STT_MAX_AUDIO_SECONDS).
  m5_tailnet: { maxBytes: 512 * MIB, maxSeconds: MAX_IMPORT_SECONDS },
  // OpenAI documents 25 MB (decimal). It does not document a length; developers report that the diarizing
  // model refuses a single file over 1400 s.
  openai: { maxBytes: 25_000_000, maxSeconds: 1400, bytesText: '25 MB (23.8 MiB)' },
  // Both send the file inside the request, where base64 makes it a third larger.
  gemini: { maxBytes: 14 * MIB, maxSeconds: MAX_IMPORT_SECONDS },
  openrouter: { maxBytes: 20 * MIB, maxSeconds: MAX_IMPORT_SECONDS },
};
const KEYED = ['openai', 'gemini', 'openrouter'];
const name = id => SPEECH_PROVIDERS[id].name;

// The saved speech order without Soniox and without engines that have no key here. When that leaves nothing
// the M5 is the default: it needs no key, and the agreement on the page names it.
export function importEngineOrder(speech, keys = {}) {
  const order = (Array.isArray(speech) ? speech : [])
    .filter(id => Object.hasOwn(IMPORT_ENGINES, id) && (!KEYED.includes(id) || keys[id]));
  return order.length ? order : ['m5_tailnet'];
}

const size = bytes => `${Math.ceil(bytes / MIB * 10) / 10} MiB`;
// Never rounds down, so a file just over a limit is not printed as if it were at it.
export function lengthText(value) {
  const seconds = Math.ceil(value), hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
  return [hours && `${hours} h`, minutes && `${minutes} min`, seconds % 60 && `${seconds % 60} s`].filter(Boolean).join(' ') || '0 s';
}

/** Why this engine cannot take this file, or ''. An unknown length is left to the engine to judge. */
export function engineRefusal(id, { bytes, seconds = null }) {
  const limit = IMPORT_ENGINES[id];
  if (bytes > limit.maxBytes) return `takes files up to ${limit.bytesText || size(limit.maxBytes)}, and this one is ${size(bytes)}`;
  if (seconds > limit.maxSeconds) return `takes up to ${lengthText(limit.maxSeconds)} of audio, and this file is ${lengthText(seconds)} long`;
  return '';
}

/** Splits the order into the engines this file may go to and the ones it may not, each with its reason. */
export function planImport(order, file) {
  const refused = order.map(id => ({ id, reason: engineRefusal(id, file) })).filter(({ reason }) => reason);
  return { engines: order.filter(id => !refused.some(row => row.id === id)), refused };
}

/** What to say about engines that cannot take this file, and, when none can, what to do instead. */
export function refusalText({ engines, refused }) {
  if (!refused.length) return '';
  const reasons = refused.map(({ id, reason }) => `${name(id)} ${reason}.`).join(' ');
  if (engines.length) return `Not used for this file: ${reasons}`;
  return `No engine in your order can take this file, so it cannot be sent. ${reasons} ${refused.some(({ id }) => id === 'm5_tailnet')
    ? 'Split the file into shorter parts and import each.'
    : `Turn on ${name('m5_tailnet')} in Settings (files up to ${size(IMPORT_ENGINES.m5_tailnet.maxBytes)} and 4 hours), or split the file into shorter parts.`}`;
}

/** Added to an M5 failure when this browser has no other engine to offer. */
export const NO_OTHER_ENGINE = 'No other way to transcribe files is set up in this browser. Connect this device to the Tailscale network of the M5 speech server, or add an OpenAI, Gemini or OpenRouter key in Settings.';
export const hasKeyedEngine = (keys = {}) => KEYED.some(id => Boolean(keys[id]));
