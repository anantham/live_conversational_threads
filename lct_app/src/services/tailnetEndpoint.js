// Test intent:
// - The browser sends audio only to machines on the tailnet named by the build's trusted
//   default endpoint, never to an arbitrary *.ts.net host. Tailscale Funnel publishes any
//   tailnet's machines as public *.ts.net names, so "ends with .ts.net" let a crafted
//   ?edge_url= or a stored setting route a visitor's audio to someone else's Funnel.
// - One predicate serves the ?edge_url= override, saved Sites settings and the file-import
//   session, so no entry point can be looser than another.
// - A build whose default is not a tailnet URL accepts no override (fails closed); the
//   build-time default itself stays usable because it is not user-controlled.
// - Only the default's path (the OpenAI-compatible transcription route) is accepted, so a
//   link cannot aim audio at some other service on the tailnet.
// - Callers store and fetch the normalized href, never the raw input: JS trim() strips
//   characters (NBSP, U+FEFF) the URL parser keeps, so "validate trimmed, fetch raw" would
//   let a crafted value become a relative URL on the app's own origin.
// - The length cap applies to the canonical href, so every consumer agrees on it.
// - The TalkMap M5 Bridge validator enforces the same strict allowlist: only
//   https://<machine>.<trusted-tailnet>.ts.net[:port] or local http://127.0.0.1:<port>,
//   with no path, credentials, query, or hash, failing closed on arbitrary hosts.

const OWNER_STT_URL = 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions';
const OWNER_TALKMAP_BRIDGE_URL = 'https://adityas-macbook-pro.tail4741ad.ts.net:5449';

export const DEFAULT_TAILNET_STT_URL = import.meta.env?.VITE_STT_EDGE_URL || OWNER_STT_URL;
export const LOCAL_TALKMAP_BRIDGE_URL = 'http://127.0.0.1:8789';
export const DEFAULT_TALKMAP_TAILNET_BRIDGE_URL = import.meta.env?.VITE_TALKMAP_BRIDGE_URL || OWNER_TALKMAP_BRIDGE_URL;

// "<machine>.<tailnet>.ts.net" → ".<tailnet>.ts.net"; anything else → null.
export function tailnetSuffixOf(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    const labels = host.split('.');
    if (labels.length !== 4 || labels[2] !== 'ts' || labels[3] !== 'net' || labels.some((label) => !label)) return null;
    return `.${labels.slice(1).join('.')}`;
  } catch {
    return null;
  }
}

const TRUSTED_SUFFIX = tailnetSuffixOf(DEFAULT_TAILNET_STT_URL);
const TRUSTED_BRIDGE_SUFFIX = TRUSTED_SUFFIX || (import.meta.env?.VITE_TALKMAP_BRIDGE_URL
  ? tailnetSuffixOf(import.meta.env.VITE_TALKMAP_BRIDGE_URL)
  : null);
const TRUSTED_PATH = (() => {
  try { return new URL(DEFAULT_TAILNET_STT_URL).pathname; } catch { return null; }
})();
export const MAX_TAILNET_URL_LENGTH = 300;
const BRIDGE_STT_PATH = '/api/v1/stt/transcriptions';
const ALLOWED_BRIDGE_STT_LANGUAGES = new Set(['ml', 'manglish']);
const ALLOWED_BRIDGE_STT_ENGINES = new Set(['sravaani', 'fluidaudio']);

// What the settings UI may tell the user; tailnet is null when overrides are off.
export const TAILNET_POLICY = Object.freeze({
  tailnet: TRUSTED_SUFFIX ? TRUSTED_SUFFIX.slice(1) : null,
  path: TRUSTED_SUFFIX ? TRUSTED_PATH : null,
});

// Returns the canonical href of an acceptable endpoint, or null.
export function normalizeTailnetUrl(value, trustedSuffix = TRUSTED_SUFFIX, trustedPath = TRUSTED_PATH) {
  if (!trustedSuffix || !trustedPath || typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    const ok = parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      tailnetSuffixOf(parsed.href) === trustedSuffix &&
      parsed.pathname === trustedPath;
    return ok && parsed.href.length <= MAX_TAILNET_URL_LENGTH ? parsed.href : null;
  } catch {
    return null;
  }
}

/** The origin an M5 speech key is bound to: scheme, host and port of a trusted speech URL, or ''. */
export function m5CredentialOrigin(url) {
  const valid = typeof url === 'string' && url.trim() ? normalizeTailnetUrl(url) : null;
  return valid ? new URL(valid).origin : '';
}

export function isAllowedTailnetUrl(value, trustedSuffix = TRUSTED_SUFFIX, trustedPath = TRUSTED_PATH) {
  return normalizeTailnetUrl(value, trustedSuffix, trustedPath) !== null;
}

function isLocalLoopbackOrigin(parsed) {
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') return false;
  if (!/^\d{1,5}$/.test(parsed.port)) return false;
  const port = Number(parsed.port);
  return port >= 1 && port <= 65535;
}

/**
 * Returns the canonical origin (no trailing slash) of a trusted TalkMap M5 bridge URL, or null.
 * Allows only https://<machine>.<trusted-tailnet>.ts.net[:port] or local http://127.0.0.1:<port>.
 * Fails closed on arbitrary hosts, Funnel hosts from other tailnets, subpaths, credentials, or query strings.
 */
export function normalizeTalkMapBridgeUrl(value, trustedSuffix = TRUSTED_BRIDGE_SUFFIX) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    if (parsed.pathname !== '/') return null;
    const isTrustedTailnet = Boolean(trustedSuffix) &&
      parsed.protocol === 'https:' &&
      tailnetSuffixOf(parsed.href) === trustedSuffix;
    const ok = isTrustedTailnet || isLocalLoopbackOrigin(parsed);
    return ok && parsed.origin.length <= MAX_TAILNET_URL_LENGTH ? parsed.origin : null;
  } catch {
    return null;
  }
}

// The owner's LCT backend (Asus) for owner-only review pages (ADR-013 amendment 2026-12-22).
// Fixed at build time and accepted only as https://<machine>.<trusted tailnet>.ts.net[:port]
// with no path, so no setting or link can aim the owner's backend token anywhere else.
const OWNER_LCT_BACKEND_URL = 'https://asus-strix-scar.tail4741ad.ts.net';
export function normalizeLctBackendOrigin(value, trustedSuffix = TRUSTED_BRIDGE_SUFFIX) {
  if (typeof value !== 'string' || !value.trim() || !trustedSuffix) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') return null;
    const ok = parsed.protocol === 'https:' && tailnetSuffixOf(parsed.href) === trustedSuffix;
    return ok && parsed.origin.length <= MAX_TAILNET_URL_LENGTH ? parsed.origin : null;
  } catch {
    return null;
  }
}
export const LCT_BACKEND_ORIGIN = normalizeLctBackendOrigin(import.meta.env?.VITE_LCT_BACKEND_URL || OWNER_LCT_BACKEND_URL);

export function isAllowedTalkMapBridgeUrl(value, trustedSuffix = TRUSTED_BRIDGE_SUFFIX) {
  return normalizeTalkMapBridgeUrl(value, trustedSuffix) !== null;
}

/**
 * Validates a TalkMap Bridge STT transcription URL (<validBridgeOrigin>/api/v1/stt/transcriptions)
 * with optional allowlisted `language` (ml|manglish) or `engine` (sravaani|fluidaudio) query parameters.
 */
export function normalizeBridgeSttUrl(value, trustedSuffix = TRUSTED_BRIDGE_SUFFIX) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.username || parsed.password || parsed.hash) return null;
    if (parsed.pathname !== BRIDGE_STT_PATH) return null;
    const origin = normalizeTalkMapBridgeUrl(parsed.origin, trustedSuffix);
    if (!origin) return null;
    const out = new URL(BRIDGE_STT_PATH, origin);
    for (const [k, v] of parsed.searchParams.entries()) {
      if (k === 'language' && ALLOWED_BRIDGE_STT_LANGUAGES.has(v)) out.searchParams.set('language', v);
      else if (k === 'engine' && ALLOWED_BRIDGE_STT_ENGINES.has(v)) out.searchParams.set('engine', v);
      else return null;
    }
    return out.href.length <= MAX_TAILNET_URL_LENGTH ? out.href : null;
  } catch {
    return null;
  }
}

/**
 * Builds a validated TalkMap Bridge STT transcription URL from a bridge root URL and options.
 */
export function buildTalkMapSttUrl(bridgeUrl, { language = '', engine = '' } = {}, trustedSuffix = TRUSTED_BRIDGE_SUFFIX) {
  const origin = normalizeTalkMapBridgeUrl(bridgeUrl, trustedSuffix);
  if (!origin) return null;
  const out = new URL(BRIDGE_STT_PATH, origin);
  if (language) {
    if (!ALLOWED_BRIDGE_STT_LANGUAGES.has(language)) return null;
    out.searchParams.set('language', language);
  }
  if (engine) {
    if (!ALLOWED_BRIDGE_STT_ENGINES.has(engine)) return null;
    out.searchParams.set('engine', engine);
  }
  return out.href.length <= MAX_TAILNET_URL_LENGTH ? out.href : null;
}

export function isLocalBrowserHost(hostname = globalThis.location?.hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1';
}
