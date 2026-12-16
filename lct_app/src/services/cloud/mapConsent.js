// Remembers, in this browser only, whether maps may be made by themselves while a conversation is recorded, for an order
// of map providers that all use the visitor's own keys. (With a Site key in the order, the box under AI map is ticked
// each time.) The question is asked once for a set of recipients, and again when the set changes
// (tests/intent/map-words-permission.md).
//
// What is stored: `lct.map_consent.v1`, with the wording version and, per set of recipients, yes or no and when. No
// words, names or keys. Where storage is blocked, the answer holds for this page.
const KEY = 'lct.map_consent.v1';
// Raise this when the question changes meaning: everyone is asked again.
export const MAP_CONSENT_VERSION = 1;
// What the question says about how often, so it is kept beside it.
export const OWN_KEY_MAPS = { everySeconds: 25, times: 20 };

// The answers of this page, used from the first time that one could not be stored.
let here = {}, notStored = false;

/** Who would receive the words. For OpenRouter that includes the model provider it passes them to; for M5 Ollama, the bridge origin. */
export function mapRecipients(routes) {
  return [...new Set((routes || []).map(({ backend, provider, bridgeUrl }) => {
    if (backend === 'openrouter' && provider) return `openrouter:${provider}`;
    if (backend === 'm5_ollama' && bridgeUrl) return `m5_ollama:${bridgeUrl}`;
    return backend;
  }))].sort();
}
/** The same for people to read. `providers` is MAP_PROVIDERS. */
export const mapRecipientNames = (routes, providers) => [...new Set(routes.map(({ backend, provider, bridgeUrl }) => {
  if (backend === 'openrouter' && provider) return `OpenRouter, which passes them on to ${provider}`;
  if (backend === 'm5_ollama' && bridgeUrl) {
    let host = bridgeUrl;
    try { host = new URL(bridgeUrl).host; } catch { /* keep raw */ }
    return `your M5 Mac (local Ollama at ${host})`;
  }
  return providers[backend].recipient;
}))].join(', ');
/** Only when every route uses a personal key are the visitor's own keys the whole order. */
export const ownKeysOnly = routes => Boolean(routes?.length && routes.every(route => route.key));

function readAnswers() {
  if (notStored) return here;
  try {
    const stored = JSON.parse(localStorage.getItem(KEY));
    return stored?.version === MAP_CONSENT_VERSION && stored.answers && typeof stored.answers === 'object' ? stored.answers : {};
  } catch { return here; }
}

/** true, false, or null when it has not been asked about these recipients. */
export function readMapConsent(recipients) {
  if (!recipients?.length) return null;
  const answer = readAnswers()[JSON.stringify(recipients)]?.yes;
  return typeof answer === 'boolean' ? answer : null;
}

export function rememberMapConsent(recipients, yes) {
  if (!recipients?.length) return;
  const answers = { ...readAnswers(), [JSON.stringify(recipients)]: { yes: yes === true, at: Date.now() } };
  here = answers;
  try { localStorage.setItem(KEY, JSON.stringify({ version: MAP_CONSENT_VERSION, answers })); } catch { notStored = true; }
}
