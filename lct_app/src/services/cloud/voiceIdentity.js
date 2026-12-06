import { TAILNET_POLICY, tailnetSuffixOf } from '../tailnetEndpoint.js';

const MIN_SOLO_SECONDS = 5;
const MIN_COHESION = 0.7;
const MODEL_ID = 'ecapa-tdnn-192';
const DIMENSIONS = 192;
const VOICE_ROUTES = new Set(['match', 'contacts', 'sample', 'enroll', 'revoke']);

export function requestQualifiedVoiceSamples(form) {
  form.append('include_voice_samples', 'true');
  form.append('voice_sample_model', MODEL_ID);
}

export function readQualifiedVoiceSamples(payload) {
  const bundle = payload?.speaker_voice_samples;
  if (bundle?.model_id !== MODEL_ID || !bundle.speakers || Array.isArray(bundle.speakers)) return [];
  return Object.entries(bundle.speakers).slice(0, 12).flatMap(([speaker, sample]) => {
    if (!/^[a-zA-Z0-9_-]{1,32}$/.test(speaker)
        || !Array.isArray(sample?.embedding) || sample.embedding.length !== DIMENSIONS
        || !sample.embedding.every(Number.isFinite) || !sample.embedding.some(value => value !== 0)
        || !Number.isFinite(sample.solo_seconds) || sample.solo_seconds < MIN_SOLO_SECONDS
        || !Number.isFinite(sample.cohesion) || sample.cohesion < MIN_COHESION || sample.cohesion > 1) return [];
    return [{
      speaker, model_id: MODEL_ID, embedding: sample.embedding,
      solo_seconds: sample.solo_seconds, cohesion: sample.cohesion,
    }];
  });
}

export function voiceIdentityOrigin(value) {
  try {
    const url = new URL(value.trim());
    if (url.protocol === 'https:' && TAILNET_POLICY.tailnet && tailnetSuffixOf(url.href) === `.${TAILNET_POLICY.tailnet}`
        && !url.username && !url.password
        && url.pathname === '/' && !url.search && !url.hash) return url.origin;
  } catch { /* The user can enter a valid address without contacting it first. */ }
  return '';
}

export async function voiceIdentityRequest({ origin, token, route, body, signal }) {
  const safeOrigin = voiceIdentityOrigin(origin);
  if (!safeOrigin || !token.trim() || !VOICE_ROUTES.has(route)) throw new Error('Voice access is unavailable.');
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 8000);
  try {
    const response = await fetch(`${safeOrigin}/api/voice/${route}`, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: { Authorization: `Bearer ${token.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const result = await response.json();
    if (response.ok) return result;
    const error = new Error('Voice access is unavailable.');
    if (response.status === 409 && result?.detail === 'voice_differs') error.code = 'voice_differs';
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}
