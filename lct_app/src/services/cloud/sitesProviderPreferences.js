import { normalizeTalkMapBridgeUrl, normalizeTailnetUrl } from '../tailnetEndpoint.js';


export const CLOUD_MAP_PROVIDER_IDS = ['openrouter', 'gemini', 'anthropic'];
export const MAP_PROVIDER_IDS = [...CLOUD_MAP_PROVIDER_IDS, 'm5_ollama'];
export const TALKMAP_BRIDGE_CREDENTIAL_ID = 'talkmap_bridge';
export const M5_SPEECH_CREDENTIAL_ID = 'm5_tailnet';
// The owner's LCT backend token, sent only to the fixed backend origin (ADR-013 amendment 2026-12-22).
export const LCT_BACKEND_CREDENTIAL_ID = 'lct_backend';
export const MAX_MAP_ROUTES = 6;
// The one model OpenRouter Audio sends recordings to, and who runs it. OpenRouter is a router: it passes the audio
// on to that host. The import consent, Settings and the Privacy page are all written from these three values, so
// a change of model changes what the user is told. Keep id, name and host true to each other.
export const OPENROUTER_SPEECH_MODEL = { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', host: 'Google' };
// recipient completes "I have permission to send this audio to …": every party that receives the recording.
export const SPEECH_PROVIDERS = {
  soniox: { name: 'Soniox', detail: 'Live recording only; audio files are never sent to it', recipient: 'Soniox' },
  openai: { name: 'OpenAI', detail: 'Audio files with speaker labels', recipient: 'OpenAI' },
  gemini: { name: 'Gemini', detail: 'Audio files with speaker labels (Google AI Studio)', recipient: 'Google Gemini through Google AI Studio' },
  openrouter: {
    name: 'OpenRouter Audio',
    detail: `Audio files with speaker labels (reuses your OpenRouter key; OpenRouter passes the audio to ${OPENROUTER_SPEECH_MODEL.host} to run ${OPENROUTER_SPEECH_MODEL.name})`,
    recipient: `OpenRouter (which passes it to ${OPENROUTER_SPEECH_MODEL.host} to run ${OPENROUTER_SPEECH_MODEL.name})`,
  },
  m5_tailnet: { name: 'M5 Tailnet STT', detail: 'Live recording, and audio files with speaker labels, on your own Mac over Tailscale (free)', recipient: 'my M5 Tailnet speech server' },
};
// The providers that can transcribe a live recording. The others take audio files only.
export const LIVE_SPEECH_PROVIDERS = ['m5_tailnet', 'soniox'];
export const PROVIDER_PREFERENCES_KEY = 'lct.sites.provider-preferences.v1';
export const MAP_GUIDANCE_LIMIT = 3000;

const STORAGE_KEY = PROVIDER_PREFERENCES_KEY;
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;
const providerPattern = /^[a-z0-9][a-z0-9-]{0,79}$/i;

function normalizeOrder(value, ids, defaultId) {
  const valid = Array.isArray(value) ? value.filter(id => ids.includes(id)) : [defaultId];
  const order = [...new Set(valid)];
  return order.length ? order : [defaultId];
}

// Whether the person chose this order. Until 2026-11-30 every save wrote an order, chosen or not, and ticking the
// M5 put it last, so an order with Soniox first from before then is not a choice of Soniox (owner's ruling,
// 2026-11-30). It carries no mark; an order saved since does. Any other saved order came from the Settings list.
function speechWasChosen(value, order) {
  if (!Array.isArray(value?.speech) || !value.speech.some(id => Object.hasOwn(SPEECH_PROVIDERS, id))) return false;
  return value.speechChosen === true || order[0] !== 'soniox';
}

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object' || !MAP_PROVIDER_IDS.includes(entry.backend)) return null;
  const model = typeof entry.model === 'string' && modelPattern.test(entry.model.trim()) ? entry.model.trim() : '';
  const provider = entry.backend === 'openrouter' && typeof entry.provider === 'string' && providerPattern.test(entry.provider.trim())
    ? entry.provider.trim() : '';
  return { backend: entry.backend, model, ...(entry.backend === 'openrouter' && provider ? { provider } : {}) };
}

function normalizeMapChain(value) {
  let raw = Array.isArray(value?.mapChain) ? value.mapChain.map(normalizeEntry).filter(Boolean) : [];
  if (!raw.length) {
    const legacyOrder = normalizeOrder(value?.map, MAP_PROVIDER_IDS, 'openrouter');
    const legacyProvider = typeof value?.openrouterProvider === 'string' && providerPattern.test(value.openrouterProvider)
      ? value.openrouterProvider : '';
    raw = legacyOrder.map(backend => normalizeEntry({
      backend,
      model: value?.models?.[backend] || '',
      ...(backend === 'openrouter' && legacyProvider ? { provider: legacyProvider } : {}),
    })).filter(Boolean);
  }
  const seen = new Set();
  const chain = [];
  for (const entry of raw) {
    const signature = `${entry.backend}|${entry.model}|${entry.provider || ''}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    chain.push(entry);
    if (chain.length >= MAX_MAP_ROUTES) break;
  }
  return chain.length ? chain : [{ backend: 'openrouter', model: '' }];
}

export function normalizeProviderPreferences(value) {
  const mapChain = normalizeMapChain(value);
  // models and openrouterProvider are derived from the chain. Reading them back from the input as well
  // would keep a model alive after the user set its row to "Site default" or removed the row.
  const hasChain = Array.isArray(value?.mapChain) && value.mapChain.length > 0;
  const map = [...new Set(mapChain.map(entry => entry.backend))];
  const models = Object.fromEntries(MAP_PROVIDER_IDS.flatMap(id => {
    const fromChain = mapChain.find(entry => entry.backend === id && entry.model)?.model;
    const legacy = hasChain ? undefined : value?.models?.[id];
    const model = fromChain || (typeof legacy === 'string' && modelPattern.test(legacy) ? legacy : '');
    return model ? [[id, model]] : [];
  }));
  const chainProvider = mapChain.find(entry => entry.backend === 'openrouter' && entry.provider)?.provider || '';
  const openrouterProvider = chainProvider || (!hasChain && typeof value?.openrouterProvider === 'string' && providerPattern.test(value.openrouterProvider) ? value.openrouterProvider : '');
  // normalizeTailnetUrl owns the length cap (on the canonical href), as the settings field does.
  const m5TailnetUrl = typeof value?.m5TailnetUrl === 'string' ? normalizeTailnetUrl(value.m5TailnetUrl) || '' : '';
  const talkMapBridgeUrl = typeof value?.talkMapBridgeUrl === 'string' ? normalizeTalkMapBridgeUrl(value.talkMapBridgeUrl) || '' : '';
  const m5SttLanguage = value?.m5SttLanguage === 'ml' || value?.m5SttLanguage === 'manglish' ? 'ml' : '';
  const order = normalizeOrder(value?.speech, Object.keys(SPEECH_PROVIDERS), 'soniox');
  const speechChosen = speechWasChosen(value, order);
  return {
    // When nobody chose it this starts with Soniox: what the default resolves to on a device is never saved.
    speech: order,
    speechChosen,
    map,
    mapChain,
    models,
    openrouterProvider,
    m5TailnetUrl,
    talkMapBridgeUrl,
    m5SttLanguage,
    guidance: typeof value?.guidance === 'string' ? value.guidance.slice(0, MAP_GUIDANCE_LIMIT) : '',
  };
}

// The order in force. A chosen order is used exactly as chosen. Otherwise, on a device the M5's server answers, the
// M5 comes first and the rest follow as saved (owner's ruling, 2026-11-30); on any other device it is as saved,
// which for someone who saved nothing is Soniox alone.
export function resolveSpeechOrder({ speech, speechChosen }, m5Reachable) {
  if (speechChosen) return speech;
  return m5Reachable ? ['m5_tailnet', ...speech.filter(id => id !== 'm5_tailnet')] : speech;
}

// Which enabled provider a live recording uses. The recording page and the sentence in Settings both
// read this, so what Settings says cannot drift from what Start does. sonioxAvailable is false when the
// Site has Soniox switched off or its shared limit is reached; Settings cannot know that and assumes true.
export function liveSpeechPlan(order, { sonioxAvailable = true } = {}) {
  const enabled = (Array.isArray(order) ? order : []).filter(id => LIVE_SPEECH_PROVIDERS.includes(id));
  const usable = enabled.filter(id => id !== 'soniox' || sonioxAvailable);
  const provider = usable[0] || null;
  return {
    provider,
    // Only the M5 hands over: its server is checked before anything is recorded. A Soniox start that
    // fails does not move on to the M5.
    sonioxFallback: provider === 'm5_tailnet' && usable.includes('soniox'),
    // The M5 is enabled below Soniox, so it is used only while Soniox is closed.
    m5WhenSonioxClosed: enabled[0] === 'soniox' && enabled.includes('m5_tailnet'),
  };
}

// Where a provider lands when its box is ticked. The M5 is the person's own server and costs nothing,
// so turning it on puts it first; the arrows move it afterwards. Everything else joins at the end.
export function enableSpeechProvider(order, id) {
  const rest = order.filter(provider => provider !== id);
  return id === 'm5_tailnet' ? [id, ...rest] : [...rest, id];
}

export function readProviderPreferences() {
  try { return normalizeProviderPreferences(JSON.parse(localStorage.getItem(STORAGE_KEY))); }
  catch { return normalizeProviderPreferences(); }
}

export function saveProviderPreferences(value) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeProviderPreferences(value)));
}

export function validPersonalKey(value) {
  return typeof value === 'string' && /^[!-~]{1,512}$/.test(value);
}

export function validModelId(value) {
  return typeof value === 'string' && modelPattern.test(value.trim());
}
