// Test intent: lct_app/tests/intent/intent-signals-review.md (ADR-013 amendment 2026-12-22).
// The owner's browser reads and reviews intent signals directly from the owner's LCT backend on
// the tailnet. The Site Worker never sees the token or the signals.
import { LCT_BACKEND_ORIGIN } from './tailnetEndpoint.js';

export const REVIEW_FILTERS = Object.freeze({
  open: 'active,accumulating,ready', ready: 'ready', abandoned: 'abandoned', all: 'all',
});
const STATUSES = new Set(['active', 'accumulating', 'ready', 'formalized', 'abandoned']);
const MAX_NOTE = 2000;
const TIMEOUT_MS = 15000;

export class IntentSignalsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** Whether the signed-in Site account is the owner. Anything but an explicit yes is a no. */
export async function readSiteOwner(fetchImpl = fetch) {
  try {
    const response = await fetchImpl('/api/cloud/owner', { credentials: 'same-origin', redirect: 'error',
      cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) return false;
    return (await response.json())?.owner === true;
  } catch {
    return false;
  }
}

const text = (value) => typeof value === 'string';
const ids = (value) => Array.isArray(value) && value.every(text);

function validSignal(item) {
  return item && typeof item === 'object' && text(item.id) && text(item.conversation_id) && text(item.raw_text)
    && text(item.context_window) && text(item.speaker_id) && STATUSES.has(item.status) && ids(item.source_utterance_ids)
    && Array.isArray(item.sightings);
}

async function call(path, token, init, fetchImpl, origin) {
  if (!origin) throw new IntentSignalsError('unavailable', 'This Site build has no owner backend address.');
  if (!text(token) || !token) throw new IntentSignalsError('token', 'Save the backend token to load intent signals.');
  let response;
  try {
    response = await fetchImpl(`${origin}${path}`, { ...init, mode: 'cors', credentials: 'omit', redirect: 'error',
      cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
  } catch {
    throw new IntentSignalsError('unreachable', 'The owner backend could not be reached. It is only available on the tailnet.');
  }
  if (response.status === 401) throw new IntentSignalsError('token', 'The backend refused this token. Save the current one.');
  if (response.status === 503) throw new IntentSignalsError('unconfigured', 'Intent signal review is not configured on the backend.');
  if (response.status === 404) throw new IntentSignalsError('missing', 'That intent signal is no longer available.');
  if (response.status === 409) throw new IntentSignalsError('formalized', 'A formalized intent signal cannot be changed here.');
  if (!response.ok) throw new IntentSignalsError('failed', `The backend could not finish (HTTP ${response.status}).`);
  try { return await response.json(); }
  catch { throw new IntentSignalsError('malformed', 'The backend returned an unreadable reply.'); }
}

export async function listIntentSignals({ token, filter = 'open', fetchImpl = fetch, origin = LCT_BACKEND_ORIGIN } = {}) {
  const status = REVIEW_FILTERS[filter];
  if (!status) throw new IntentSignalsError('filter', 'Unknown filter.');
  const body = await call(`/api/intent-signals?status=${encodeURIComponent(status)}&limit=200`, token, { method: 'GET' }, fetchImpl, origin);
  if (!body || !Array.isArray(body.items) || !body.items.every(validSignal)) {
    throw new IntentSignalsError('malformed', 'The backend returned intent signals in an unexpected shape.');
  }
  return body.items;
}

export async function reviewIntentSignal({ token, id, status, note, fetchImpl = fetch, origin = LCT_BACKEND_ORIGIN } = {}) {
  if (!['ready', 'abandoned'].includes(status)) throw new IntentSignalsError('status', 'Choose ready or abandoned.');
  if (!text(id) || !/^[0-9a-f-]{36}$/i.test(id)) throw new IntentSignalsError('missing', 'That intent signal is no longer available.');
  const trimmed = text(note) ? note.trim().slice(0, MAX_NOTE) : '';
  const body = await call(`/api/intent-signals/${id}`, token, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, ...(trimmed ? { human_review_note: trimmed } : {}) }) }, fetchImpl, origin);
  if (!validSignal(body)) throw new IntentSignalsError('malformed', 'The backend returned an unexpected review result.');
  return body;
}
