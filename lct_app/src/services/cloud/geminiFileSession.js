// Test intent:
// - Transcribes an audio file using Google Gemini's generateContent API with inline audio bytes
//   and structured JSON output (start, end, speaker, text), passing the personal key via
//   x-goog-api-key header (never in the URL).
// - Parses timed speaker segments into canonical finalTokens.
// - Marks network/auth/rate-limit/5xx errors with canTryNext=true so Sites falls back cleanly.
// - Also canTryNext: a file too large to send inline (refused before it is read or sent), HTTP 400/413,
//   a reply Gemini stopped early (finishReason other than STOP, or a blocked request), and a reply
//   body that is not JSON or does not arrive in time.
// - Also canTryNext: a reply with no candidates and no block reason, and a transcript inside the reply that
//   is empty, not JSON, or has no segments list. Only a well-formed segments list with no usable passages
//   is a result for this provider ("no usable speaker passages", not canTryNext).

import { importFileType, importWait } from './audioImportFile.js';
import { IMPORT_ENGINES } from './importEngines.js';

export const DEFAULT_GEMINI_STT_MODEL = 'gemini-2.5-flash';
const GEMINI_ENDPOINT_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
// Gemini caps an inline generateContent request at 20 MB, and base64 makes the audio 4/3 larger:
// 14 MiB of audio is ~19.6 MB of request body, leaving room for the prompt and schema. Larger files
// go to the next provider instead of being encoded, sent and refused.
const GEMINI_INLINE_MAX_BYTES = IMPORT_ENGINES.gemini.maxBytes;
const GEMINI_REPLY_READ_MS = 30_000;
const NEXT_PROVIDER = 'The next provider in your order will be tried, if there is one. Your original audio is preserved.';
const STOP_DETAIL = {
  MAX_TOKENS: 'the transcript was longer than Gemini\'s output limit',
  SAFETY: 'Gemini\'s safety filter blocked the reply',
};
// Refusals of this request, not of the account or provider: another provider may still manage the file.
const REFUSAL_DETAIL = {
  400: 'Gemini rejected the request (for example, audio too large to send inline, or an invalid key).',
  413: 'the request was too large for Gemini.',
};

function geminiFailure(reason, message, cause) {
  const failure = new Error(message);
  failure.reason = reason;
  failure.canTryNext = true;
  if (cause) failure.cause = cause;
  return failure;
}

const GEMINI_TRANSCRIPT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    segments: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          start: { type: 'NUMBER' },
          end: { type: 'NUMBER' },
          speaker: { type: 'STRING' },
          text: { type: 'STRING' },
        },
        required: ['start', 'end', 'speaker', 'text'],
      },
    },
  },
  required: ['segments'],
};

const TRANSCRIBE_PROMPT =
  'Transcribe this audio verbatim with speaker diarization and accurate timestamps in seconds. ' +
  'Use consistent speaker labels ("Speaker 1", "Speaker 2", etc.). ' +
  'Return JSON matching the schema with chronological segments.';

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

/** Returns the reply's passages; throws a canTryNext 'bad_reply' failure when the transcript cannot be read. */
export function parseGeminiTranscriptPayload(payload) {
  const text = payload?.candidates?.[0]?.content?.parts
    ?.map(part => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim();
  if (!text) throw geminiFailure('bad_reply', `Gemini's reply contained no transcript text. ${NEXT_PROVIDER}`);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (parseErr) {
    throw geminiFailure('bad_reply', `Gemini's transcript was not valid JSON. ${NEXT_PROVIDER}`, parseErr);
  }
  if (!Array.isArray(parsed?.segments)) {
    throw geminiFailure('bad_reply', `Gemini's transcript had no list of passages. ${NEXT_PROVIDER}`);
  }
  const spoken = parsed.segments.filter(row => row && typeof row.text === 'string' && row.text.trim());
  // Passages were returned but none in the requested shape: a misread reply, not a silent recording.
  if (parsed.segments.length && !spoken.length) {
    throw geminiFailure('bad_reply', `Gemini's passages had no transcript text. ${NEXT_PROVIDER}`);
  }
  return spoken
    .map((row, index) => {
      const start = Number.isFinite(Number(row.start)) && Number(row.start) >= 0 ? Number(row.start) : 0;
      const end = Number.isFinite(Number(row.end)) && Number(row.end) >= start ? Number(row.end) : start;
      const speaker = String(row.speaker || 'Speaker 1').trim() || 'Speaker 1';
      return {
        text: (index ? '\n' : '') + row.text.trim(),
        speaker,
        startMs: Math.round(start * 1000),
        endMs: Math.round(end * 1000),
      };
    });
}

export class GeminiFileSession {
  constructor({ key, model = DEFAULT_GEMINI_STT_MODEL, onStage, onAudio, onTranscript } = {}) {
    Object.assign(this, {
      key: typeof key === 'string' ? key.trim() : '',
      model: typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_GEMINI_STT_MODEL,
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
    this.onStage?.({ stage: 'transcribing', message: 'Transcribing your audio with Gemini.', startedAt: Date.now() });
    try {
      if (!this.key) {
        const err = new Error('Add a personal Gemini API key in Settings to transcribe audio with Gemini.');
        err.canTryNext = true;
        throw err;
      }
      if (upload.size > GEMINI_INLINE_MAX_BYTES) {
        const mib = bytes => Math.ceil(bytes / 1024 / 1024 * 10) / 10;
        throw geminiFailure('too_large',
          `This file (${mib(upload.size)} MiB) is too large for Gemini inline transcription, which accepts up to ` +
          `${mib(GEMINI_INLINE_MAX_BYTES)} MiB, so it was not sent to Gemini. ${NEXT_PROVIDER}`);
      }
      const buffer = await readAudioBuffer(upload);
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const base64 = bytesToBase64(buffer);
      const endpoint = `${GEMINI_ENDPOINT_BASE}/${encodeURIComponent(this.model)}:generateContent`;
      let response;
      try {
        response = await importWait(
          fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': this.key,
            },
            body: JSON.stringify({
              contents: [{
                role: 'user',
                parts: [
                  { text: TRANSCRIBE_PROMPT },
                  { inline_data: { mime_type: mimeType, data: base64 } },
                ],
              }],
              generationConfig: {
                temperature: 0,
                responseMimeType: 'application/json',
                responseSchema: GEMINI_TRANSCRIPT_SCHEMA,
              },
            }),
            signal,
          }),
          signal,
          180_000,
        );
      } catch (networkErr) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const err = new Error('Could not reach Gemini for audio transcription. Your original audio is preserved.');
        err.canTryNext = true;
        err.cause = networkErr;
        throw err;
      }
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (!response.ok) {
        const refusal = REFUSAL_DETAIL[response.status];
        if (refusal) throw geminiFailure('http', `Gemini audio transcription returned HTTP ${response.status}: ${refusal} ${NEXT_PROVIDER}`);
        const err = new Error(`Gemini audio transcription returned HTTP ${response.status}. Your original audio is preserved.`);
        if (response.status === 401 || response.status === 403 || response.status === 429 || response.status >= 500) {
          err.canTryNext = true;
        }
        throw err;
      }
      let payload;
      try {
        payload = await importWait(response.json(), signal, GEMINI_REPLY_READ_MS);
      } catch (readErr) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        throw geminiFailure('bad_reply', readErr instanceof SyntaxError
          ? `Gemini sent a reply that was not valid JSON. ${NEXT_PROVIDER}`
          : `Gemini's reply did not finish arriving within ${GEMINI_REPLY_READ_MS / 1000} seconds, or the connection dropped while reading it. ${NEXT_PROVIDER}`,
        readErr);
      }
      const candidate = payload?.candidates?.[0];
      const blockReason = candidate ? null : payload?.promptFeedback?.blockReason;
      if (blockReason) {
        throw geminiFailure('blocked', `Gemini blocked the transcription request (block reason ${blockReason}). ${NEXT_PROVIDER}`);
      }
      if (!candidate) {
        throw geminiFailure('bad_reply', `Gemini's reply contained no transcript and gave no reason. ${NEXT_PROVIDER}`);
      }
      const finishReason = candidate?.finishReason;
      if (finishReason && finishReason !== 'STOP') {
        const detail = STOP_DETAIL[finishReason] ? `: ${STOP_DETAIL[finishReason]}` : '';
        throw geminiFailure('stopped_early',
          `Gemini stopped before finishing the transcript (finish reason ${finishReason}${detail}). ${NEXT_PROVIDER}`);
      }
      const finalTokens = parseGeminiTranscriptPayload(payload);
      if (!finalTokens.length) {
        throw new Error('Gemini returned no usable speaker passages. Your original audio is preserved.');
      }
      const transcript = {
        finalTokens,
        finalText: finalTokens.map(token => token.text).join(''),
        partialText: '',
        partialTokens: [],
      };
      this.onTranscript?.(transcript);
      this.onStage?.({ stage: 'stopped', message: 'Transcript ready (Gemini).', startedAt: Date.now() });
      return transcript;
    } catch (error) {
      if (!signal.aborted) this.onStage?.({ stage: 'error', message: error.message, startedAt: Date.now() });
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
