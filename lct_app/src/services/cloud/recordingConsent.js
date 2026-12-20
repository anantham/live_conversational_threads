// Remembers, in this browser only, which destinations the person has agreed their recorded audio may
// go to, so the recording dialog is shown once per destination instead of before every recording.
//
// What is stored: one localStorage entry, `lct.recording_consent.v1`, holding the wording version, the
// list of destinations agreed to, and when. No audio, no transcript and no names. Nothing is sent
// anywhere; clearing site data forgets it.
//
// When the dialog is shown again: a recording would send audio to a destination that is not in the list
// (a different provider, a Soniox fallback that was not named before, or an M5 server at a different
// address), the wording version below changes, or the entry cannot be read or was never written
// (blocked storage asks every time).
//
// Soniox has two entries because the dialog says two different things. "soniox:fallback" is "to Soniox
// only if my M5 server cannot be reached"; "soniox" is "to Soniox". Agreeing to the second covers the
// first. Agreeing to the first does not cover the second: someone who accepted Soniox as a last resort
// is asked before Soniox becomes where every recording goes.
import {
  DEFAULT_TAILNET_STT_URL,
  LOCAL_TALKMAP_BRIDGE_URL,
  normalizeTailnetUrl,
  normalizeTalkMapBridgeUrl,
} from '../tailnetEndpoint.js';

const KEY = 'lct.recording_consent.v1';
// Raise this when the dialog's statement or its checkbox changes meaning: everyone is asked again.
export const RECORDING_CONSENT_VERSION = 1;

// The server a live M5 recording uploads to, as the session resolves it: an empty address is the build's
// default, anything else is used as given.
export function m5ServerOrigin(url) {
  const address = typeof url === 'string' && url.trim() ? (normalizeTailnetUrl(url) || url.trim()) : DEFAULT_TAILNET_STT_URL;
  try { return new URL(address).origin; } catch { return address; }
}

// The TalkMap bridge origin a live TalkMap recording connects to: an empty address defaults to local Mac loopback,
// anything else is normalized if trusted or named as given so consent never silently swaps an unrecognized address.
export function talkMapBridgeOrigin(url) {
  const address = typeof url === 'string' && url.trim()
    ? (normalizeTalkMapBridgeUrl(url) || url.trim())
    : LOCAL_TALKMAP_BRIDGE_URL;
  try { return new URL(address).origin; } catch { return address; }
}

const SONIOX = 'soniox', SONIOX_FALLBACK = 'soniox:fallback';

// Every place this recording's audio may be sent. Audio only sends it nowhere, so the list is empty.
export function recordingRecipients({
  transcribe,
  voiceProvider,
  sonioxFallback = false,
  m5Url = '',
  talkMapUrl = '',
  talkMapMode = 'meeting',
}) {
  if (!transcribe) return [];
  if (voiceProvider === 'talkmap_mac') {
    const trimmedM5 = typeof m5Url === 'string' ? m5Url.trim() : '';
    return [
      `talkmap_mac:${talkMapBridgeOrigin(talkMapUrl)}`,
      ...(trimmedM5 && talkMapMode === 'meeting' ? [`m5_tailnet:${m5ServerOrigin(trimmedM5)}`] : []),
    ];
  }
  if (voiceProvider === 'm5_tailnet') return [`m5_tailnet:${m5ServerOrigin(m5Url)}`, ...(sonioxFallback ? [SONIOX_FALLBACK] : [])];
  return [SONIOX];
}

function readAgreed() {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY));
    if (stored?.version !== RECORDING_CONSENT_VERSION || !Array.isArray(stored.recipients)) return null;
    return stored.recipients.filter(recipient => typeof recipient === 'string');
  } catch { return null; }
}

// True only when the person has already agreed, in this browser, to everything this recording would do.
export function hasRecordingConsent(recipients) {
  const agreed = readAgreed();
  return Boolean(agreed) && recipients.every(recipient => agreed.includes(recipient)
    || (recipient === SONIOX_FALLBACK && agreed.includes(SONIOX)));
}

export function rememberRecordingConsent(recipients) {
  try {
    const agreed = new Set([...(readAgreed() || []), ...recipients]);
    localStorage.setItem(KEY, JSON.stringify({ version: RECORDING_CONSENT_VERSION, recipients: [...agreed], agreedAt: Date.now() }));
  } catch { /* Recording works without browser storage; the dialog is then shown each time. */ }
}
