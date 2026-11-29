// Test intent:
// - Transcribes an audio file through OpenRouter's /api/v1/chat/completions endpoint using an
//   input_audio content block and the user's existing OpenRouter API key.
// - Parses structured JSON segments (start, end, speaker, text) into canonical finalTokens,
//   stripping optional code fences.
// - A reply that is not the requested transcript is never saved as one: a reply cut off at the output
//   limit, prose (a refusal, for instance), JSON without passages, passages without text, an error
//   object or a body that is not JSON all raise reason 'bad_reply' and hand over to the next provider.
//   A well-formed reply with no passages stays a no-speech result for this provider.
// - A time that is given but is not a plain number of seconds ("01:30", "4.2s", a negative number) is never saved
//   as zero: the reply is 'bad_reply' and hands over. A missing time keeps its default (start 0, end = start).
// - A speaker label longer than the transcript file allows is shortened to fit, and the console says so.
// - Marks auth/quota/rate-limit/5xx/network/timeout errors with canTryNext=true for clean STT fallback.
// - Each failure to get a transcript from OpenRouter names its reason for the cost ledger (no_key, network,
//   timeout, http, bad_reply, no_speech) instead of all being recorded as 'stt_failed'. A request left
//   unanswered for 180 s is a timeout that names OpenRouter, not "could not reach".
// - Only a failure of the request itself is a network failure. A fault raised after a good reply (in the caller's
//   onTranscript, say) is reported as it is and never hands the file to another provider.
// - Asks OpenRouter to route only to providers that do not keep or train on the data
//   (data_collection: 'deny'), the setting a personal OpenRouter key gets on the text path.

import { importFileType, importWait } from './audioImportFile.js';
import { OPENROUTER_SPEECH_MODEL } from './sitesProviderPreferences.js';

// OpenRouter passes the recording on to whoever runs this model. The words that tell the user so (import consent,
// Settings, Privacy) are written from the same OPENROUTER_SPEECH_MODEL, next to its host.
export const DEFAULT_OPENROUTER_STT_MODEL = OPENROUTER_SPEECH_MODEL.id;
export const OPENROUTER_AUDIO_URL = 'https://openrouter.ai/api/v1/chat/completions';
const MAX_INLINE_BYTES = 20 * 1024 * 1024;
const REQUEST_MS = 180_000;
const REPLY_READ_MS = 60_000;
const NEXT_PROVIDER = 'The next provider in your order will be tried, if there is one. Your original audio is preserved.';
// recordingTranscript.js refuses a longer speaker label, and the page then cannot prepare the transcript file.
const MAX_SPEAKER_LABEL = 128;
const PLAIN_SECONDS = /^\d+(?:\.\d+)?$/;

function openRouterFailure(reason, message, cause) {
  const failure = new Error(message);
  failure.reason = reason;
  failure.canTryNext = true;
  if (cause) failure.cause = cause;
  return failure;
}

// Exported so Settings can show the prompt this request carries.
export const OPENROUTER_TRANSCRIBE_PROMPT =
  'Transcribe this audio verbatim with speaker diarization and accurate timestamps in seconds. ' +
  'Use consistent speaker labels ("Speaker 1", "Speaker 2", etc.). ' +
  'Return ONLY compact JSON matching {"segments":[{"start":0.0,"end":4.2,"speaker":"Speaker 1","text":"..."}]}.';

function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function readAudioBuffer(file) {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Could not read audio file.'));
    reader.readAsArrayBuffer(file);
  });
}

export function audioFormatFromMime(mimeType, fileName = '') {
  const m = String(mimeType || '').toLowerCase();
  if (m.includes('wav')) return 'wav';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'm4a';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('flac')) return 'flac';
  if (m.includes('webm')) return 'webm';
  const ext = String(fileName || '').split('.').pop()?.toLowerCase();
  if (['wav', 'mp3', 'm4a', 'ogg', 'flac', 'webm', 'aac'].includes(ext)) return ext;
  return 'wav';
}

/**
 * Seconds as the prompt asks for them: a number, or that number written as a string.
 * A time that was not given is undefined. Anything else is NaN: it is not guessed at and never read as zero.
 */
function readSeconds(value) {
  if (value == null) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const written = value.trim();
  return PLAIN_SECONDS.test(written) ? Number(written) : NaN;
}

export function parseOpenRouterTranscriptPayload(payload) {
  const choice = payload?.choices?.[0];
  const rawContent = choice?.message?.content;
  const text = Array.isArray(rawContent)
    ? rawContent.map(p => (typeof p?.text === 'string' ? p.text : '')).join('').trim()
    : String(rawContent || '').trim();
  if (!text) throw openRouterFailure('bad_reply', `OpenRouter's reply contained no transcript text. ${NEXT_PROVIDER}`);
  // A reply stopped at the output limit is incomplete even if what arrived happens to parse.
  if (choice.finish_reason === 'length') {
    throw openRouterFailure('bad_reply', `OpenRouter stopped before finishing the transcript (it reached the model's output limit). ${NEXT_PROVIDER}`);
  }

  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (parseErr) {
    // Prose is not a transcript: it may be a refusal, or JSON that was cut off.
    throw openRouterFailure('bad_reply', `OpenRouter's transcript was not valid JSON. ${NEXT_PROVIDER}`, parseErr);
  }

  const rawSegments = Array.isArray(parsed?.segments) ? parsed.segments : Array.isArray(parsed) ? parsed : null;
  if (!rawSegments) throw openRouterFailure('bad_reply', `OpenRouter's transcript had no list of passages. ${NEXT_PROVIDER}`);
  const spoken = rawSegments.filter(row => row && typeof row.text === 'string' && row.text.trim());
  // Passages were returned but none in the requested shape: a misread reply, not a silent recording.
  if (rawSegments.length && !spoken.length) {
    throw openRouterFailure('bad_reply', `OpenRouter's passages had no transcript text. ${NEXT_PROVIDER}`);
  }

  let shortened = 0;
  const tokens = spoken
    .map((row, index) => {
      const givenStart = readSeconds(row.start);
      const givenEnd = readSeconds(row.end);
      if (Number.isNaN(givenStart) || Number.isNaN(givenEnd)) {
        throw openRouterFailure('bad_reply', `OpenRouter's transcript had a timestamp that is not a plain number of seconds. ${NEXT_PROVIDER}`);
      }
      const start = givenStart ?? 0;
      // No end, or one before the start: the passage ends where it starts.
      const end = givenEnd >= start ? givenEnd : start;
      const speaker = String(row.speaker || 'Speaker 1').trim() || 'Speaker 1';
      if (speaker.length > MAX_SPEAKER_LABEL) shortened += 1;
      return {
        text: (index ? '\n' : '') + row.text.trim(),
        speaker: speaker.slice(0, MAX_SPEAKER_LABEL),
        startMs: Math.round(start * 1000),
        endMs: Math.round(end * 1000),
      };
    });
  if (shortened) {
    console.warn(`[openRouterFileSession] Speaker labels longer than ${MAX_SPEAKER_LABEL} characters were shortened to fit the transcript file: ${shortened} of ${tokens.length} passages.`);
  }
  return tokens;
}

export class OpenRouterFileSession {
  constructor({ key, model = DEFAULT_OPENROUTER_STT_MODEL, onStage, onAudio, onTranscript } = {}) {
    Object.assign(this, {
      key: typeof key === 'string' ? key.trim() : '',
      model: typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_OPENROUTER_STT_MODEL,
      onStage,
      onAudio,
      onTranscript,
    });
    this.controller = new AbortController();
  }

  async start({ file }) {
    const signal = this.controller.signal;
    const mimeType = importFileType(file);
    const upload = file.type === mimeType ? file : new File([file], file.name, { type: mimeType });
    this.onAudio?.({
      blob: upload,
      mimeType,
      complete: true,
      segments: [{ number: 1, blob: upload, mimeType, complete: true }],
    });

    try {
      if (!this.key) throw openRouterFailure('no_key', 'No OpenRouter API key is configured for audio transcription.');
      if (upload.size > MAX_INLINE_BYTES) {
        const err = new Error('Audio file exceeds the 20 MB OpenRouter inline audio limit.');
        err.canTryNext = true;
        throw err;
      }

      this.onStage?.({
        stage: 'transcribing',
        message: 'Transcribing your audio via OpenRouter.',
        startedAt: Date.now(),
      });

      const buffer = await readAudioBuffer(upload);
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const base64 = bytesToBase64(buffer);
      const format = audioFormatFromMime(mimeType, upload.name);

      let response;
      // Started before the wait below starts its own timer of the same length, and timers of equal length fire in
      // the order they were started: when that wait gives up, this has already recorded that the time ran out.
      let timedOut = false;
      const requestTimer = setTimeout(() => { timedOut = true; }, REQUEST_MS);
      try {
        response = await importWait(fetch(OPENROUTER_AUDIO_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.key}`,
          'X-Title': 'Live Conversational Threads',
        },
        body: JSON.stringify({
          model: this.model,
          temperature: 0,
          // Only providers that do not keep or train on the audio, as for a personal key on the text path.
          provider: { data_collection: 'deny' },
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: OPENROUTER_TRANSCRIBE_PROMPT },
                { type: 'input_audio', input_audio: { data: base64, format } },
              ],
            },
          ],
        }),
        signal,
        }), signal, REQUEST_MS);
      } catch (requestErr) {
        // A cancel also lands here; the handler below reports it as a cancellation.
        throw timedOut
          ? openRouterFailure('timeout', `OpenRouter did not answer within ${REQUEST_MS / 1000} seconds, so the request was stopped. OpenRouter may still bill it. ${NEXT_PROVIDER}`, requestErr)
          : openRouterFailure('network', 'Could not reach OpenRouter for audio transcription. Your original audio is preserved.', requestErr);
      } finally {
        clearTimeout(requestTimer);
      }

      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (!response.ok) {
        const err = new Error(`OpenRouter audio transcription returned HTTP ${response.status}. Your original audio is preserved.`);
        err.reason = 'http';
        if (response.status >= 500 || [401, 402, 403, 408, 413, 422, 429].includes(response.status)) {
          err.canTryNext = true;
        }
        throw err;
      }

      let payload;
      try {
        payload = await importWait(response.json(), signal, REPLY_READ_MS);
      } catch (readErr) {
        throw openRouterFailure('bad_reply', readErr instanceof SyntaxError
          ? `OpenRouter sent a reply that was not valid JSON. ${NEXT_PROVIDER}`
          : `OpenRouter's reply did not finish arriving within ${REPLY_READ_MS / 1000} seconds, or the connection dropped while reading it. ${NEXT_PROVIDER}`,
        readErr);
      }
      const finalTokens = parseOpenRouterTranscriptPayload(payload);
      if (!finalTokens.length) {
        const err = new Error('OpenRouter audio transcription returned no usable speech passages. Your original audio is preserved.');
        err.reason = 'no_speech';
        throw err;
      }
      const transcript = {
        finalTokens,
        finalText: finalTokens.map(t => t.text).join(''),
        partialText: '',
        partialTokens: [],
      };
      this.onTranscript?.(transcript);
      this.onStage?.({ stage: 'stopped', message: 'Transcript ready (OpenRouter).', startedAt: Date.now() });
      return transcript;
    } catch (error) {
      if (signal.aborted || error?.name === 'AbortError') {
        throw new DOMException('Aborted', 'AbortError');
      }
      // Nothing here decides whether another provider may be tried: each failure above says so itself. A fault
      // raised after a good reply (in the caller's onTranscript, say) is not a reason to send the audio elsewhere.
      this.onStage?.({ stage: 'error', message: error.message, startedAt: Date.now() });
      throw error;
    } finally {
      this.controller.abort();
    }
  }

  cancel() {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    this.onStage?.({ stage: 'cancelled', message: 'Import stopped. Your original audio is preserved.', startedAt: Date.now() });
  }
}
