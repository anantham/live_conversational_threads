// Every sentence built here is fixed copy this file chose itself (never the Worker's or a provider's text).
// The mark lets the live recording session show it as it is instead of its general "authorization failed".
const error = message => Object.assign(new Error('Recording ' + message), { fixedCopy: true });

async function readSessionResponse(response, signal) {
  if (!response.body?.getReader) {
    const raw = await response.text();
    if (raw.length * 4 > 8192) throw error('authorization returned an oversized response.');
    return raw;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let raw = '';
  let bytes = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return raw + decoder.decode();
      bytes += value.byteLength;
      if (bytes > 8192) {
        await reader.cancel();
        throw error('authorization returned an oversized response.');
      }
      raw += decoder.decode(value, { stream: true });
    }
  } finally { signal.removeEventListener('abort', abort); void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export async function requestTranscriptionSession({ signal, key }) {
  const response = await fetch('/api/cloud/soniox/session', {
    method: 'POST', credentials: 'same-origin', headers: { 'X-LCT-Soniox-Consent': 'transcribe-v1', ...(key ? { 'X-LCT-Personal-Soniox-Key': key } : {}) }, signal,
  });
  if (!response.ok) {
    const raw = await readSessionResponse(response, signal).catch(() => '');
    let code;
    try { code = JSON.parse(raw)?.code; } catch { /* A malformed refusal cannot authorize fallback. */ }
    // The Site's shared budget refused the session before one was counted or a key was requested.
    // These sentences are also shown when a paused live conversation is resumed, after audio from earlier
    // segments was sent, so they speak only of the refused attempt.
    const budget = { budget_limit: 'authorization was refused: the shared budget for this Site has been reached. No audio was sent for this attempt.',
      budget_invalid: 'authorization was refused: shared transcription is paused because the shared budget for this Site is not set up correctly. No audio was sent for this attempt.',
      budget_unavailable: 'authorization was refused: shared transcription is paused because the shared budget for this Site is not set up correctly. No audio was sent for this attempt.' };
    // The session would fit the budget, but shared requests still in progress hold part of it (about two
    // minutes at most): never "reached". Like the session limit, the import may go on to the next provider.
    const busy = code === 'budget_busy' && response.status === 429;
    const failure = error(response.status === 401 ? 'requires sign-in for this transcription test.'
      : busy ? 'authorization was refused for now: other shared requests in progress are holding part of the shared budget for this Site. No audio was sent for this attempt. Try again in a minute or two.'
        : Object.hasOwn(budget, code ?? '') ? budget[code]
          : 'authorization failed; check shared session limits and provider availability before retrying.');
    if (busy || ['transcription_inactive', 'session_limit', 'sign_in', 'provider_refused', ...Object.keys(budget)].includes(code)) failure.canTryNext = true;
    throw failure;
  }
  const raw = await readSessionResponse(response, signal);
  try { return JSON.parse(raw); }
  catch { throw error('authorization returned an invalid response.'); }
}

export function validateTranscriptionSession(response, maximumSeconds = 900) {
  if (!response || typeof response !== 'object' || Array.isArray(response) ||
      typeof response.api_key !== 'string' || !response.api_key || response.api_key.length > 4096 ||
      typeof response.expires_at !== 'string' || response.expires_at.length > 64 ||
      typeof response.session_id !== 'string' || !response.session_id || response.session_id.length > 256 ||
      !Number.isInteger(response.max_session_seconds) || response.max_session_seconds < 15 || response.max_session_seconds > maximumSeconds || ![900, 1260, 3600].includes(maximumSeconds)) {
    throw error('authorization returned an invalid session.');
  }
  return response;
}
