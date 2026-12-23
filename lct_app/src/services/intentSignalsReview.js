// Test intent: lct_app/tests/intent/intent-signals-review.md (ADR-013 amendment 2026-12-22).
// The owner's browser reads and reviews intent signals directly from the owner's LCT backend on
// the tailnet. The Site Worker never sees the token or the signals, and the token is only ever
// sent to the one build-time backend origin (no caller can choose another).
import { LCT_BACKEND_ORIGIN } from './tailnetEndpoint.js';

export const REVIEW_FILTERS = Object.freeze({
  open: 'active,accumulating,ready', ready: 'ready', abandoned: 'abandoned', all: 'all',
});
const STATUSES = new Set(['active', 'accumulating', 'ready', 'formalized', 'abandoned']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NOTE = 2000;
const TIMEOUT_MS = 15000;

export class IntentSignalsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/**
 * Whether the signed-in Site account is the owner: 'owner', 'not-owner', or 'unknown' when the
 * check itself failed (network, server error, unreadable reply). Only 'owner' opens the page.
 */
export async function readSiteOwner(fetchImpl = fetch, signal) {
  const request = requestSignal(signal);
  try {
    const response = await fetchImpl('/api/cloud/owner', { credentials: 'same-origin', redirect: 'error',
      cache: 'no-store', signal: request.signal });
    if (!response.ok) return 'unknown';
    const owner = (await response.json())?.owner;
    return owner === true ? 'owner' : owner === false ? 'not-owner' : 'unknown';
  } catch {
    return 'unknown';
  } finally { request.done(); }
}

const text = (value) => typeof value === 'string';
const optionalText = (value) => value == null || text(value);
const ids = (value) => Array.isArray(value) && value.every(text);

function validSignal(item) {
  return item && typeof item === 'object' && text(item.id) && UUID.test(item.id) && text(item.conversation_id)
    && text(item.raw_text) && text(item.context_window) && text(item.speaker_id) && STATUSES.has(item.status)
    && typeof item.human_reviewed === 'boolean' && optionalText(item.human_review_note)
    && optionalText(item.conversation_name) && ids(item.source_utterance_ids)
    && Array.isArray(item.sightings) && item.sightings.every((s) => s && text(s.conversation_id));
}

// A timeout plus the caller's cancel, without AbortSignal.any (missing in older Safari). `done`
// releases the timer and the listener on the caller's signal once the request has finished.
// Signal ids are compared, keyed and stored in one form: lower-case.
const canonical = (item) => ({ ...item, id: item.id.toLowerCase() });

function requestSignal(parent) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const stop = () => { clearTimeout(timer); controller.abort(); };
  if (parent?.aborted) stop(); else parent?.addEventListener('abort', stop, { once: true });
  return { signal: controller.signal, done: () => { clearTimeout(timer); parent?.removeEventListener('abort', stop); } };
}

async function call(path, token, init, fetchImpl, signal) {
  const origin = LCT_BACKEND_ORIGIN;
  if (!origin) throw new IntentSignalsError('unavailable', 'This Site build has no owner backend address.');
  if (!text(token) || !token) throw new IntentSignalsError('token', 'Enter the backend token to load intent signals.');
  const request = requestSignal(signal);
  try {
    return await send(origin, path, token, init, fetchImpl, signal, request.signal);
  } finally { request.done(); }
}

async function send(origin, path, token, init, fetchImpl, parent, signal) {
  let response;
  try {
    response = await fetchImpl(`${origin}${path}`, { ...init, mode: 'cors', credentials: 'omit', redirect: 'error',
      cache: 'no-store', signal, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
  } catch (cause) {
    if (parent?.aborted) throw new IntentSignalsError('aborted', 'Superseded.');
    throw new IntentSignalsError('unreachable', `The owner backend could not be reached (${cause?.name || 'network error'}). It is only available on the tailnet.`);
  }
  if (response.status === 401) throw new IntentSignalsError('token', 'The backend refused this token.');
  if (response.status === 503) throw new IntentSignalsError('unconfigured', 'Intent signal review is not configured on the backend.');
  if (response.status === 404) throw new IntentSignalsError('missing', 'That intent signal is no longer available.');
  if (response.status === 409) throw new IntentSignalsError('formalized', 'A formalized intent signal cannot be changed here.');
  if (!response.ok) throw new IntentSignalsError('failed', `The backend could not finish (HTTP ${response.status}).`);
  try { return await response.json(); }
  catch { throw new IntentSignalsError('malformed', 'The backend returned an unreadable reply.'); }
}

export async function listIntentSignals({ token, filter = 'open', fetchImpl = fetch, signal } = {}) {
  const status = REVIEW_FILTERS[filter];
  if (!status) throw new IntentSignalsError('filter', 'Unknown filter.');
  const body = await call(`/api/intent-signals?status=${encodeURIComponent(status)}&limit=200`, token, { method: 'GET' }, fetchImpl, signal);
  if (!body || !Array.isArray(body.items) || !Number.isInteger(body.count) || body.count !== body.items.length
    || !body.items.every(validSignal)) {
    throw new IntentSignalsError('malformed', 'The backend returned intent signals in an unexpected shape.');
  }
  const items = body.items.map(canonical);
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw new IntentSignalsError('malformed', 'The backend returned the same intent signal twice.');
  }
  return items;
}

export async function reviewIntentSignal({ token, id, status, note, fetchImpl = fetch, signal } = {}) {
  if (!['ready', 'abandoned'].includes(status)) throw new IntentSignalsError('status', 'Choose keep or let go.');
  if (!text(id) || !UUID.test(id)) throw new IntentSignalsError('missing', 'That intent signal is no longer available.');
  const trimmed = text(note) ? note.trim().slice(0, MAX_NOTE).trim() : '';
  const body = await call(`/api/intent-signals/${id}`, token, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, ...(trimmed ? { human_review_note: trimmed } : {}) }) }, fetchImpl, signal);
  // The reply must be the review we asked for, applied; anything else is reported, never shown.
  if (!validSignal(body) || body.id.toLowerCase() !== id.toLowerCase() || body.status !== status || body.human_reviewed !== true
    || (trimmed && body.human_review_note !== trimmed)) {
    throw new IntentSignalsError('malformed', 'The backend returned an unexpected review result. Reload to see the saved state.');
  }
  return canonical(body);
}
