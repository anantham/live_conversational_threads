// Test intent:
// - Transcribes an audio file using Google Gemini's generateContent API with inline audio bytes
//   and structured JSON output (start, end, speaker, text), passing the personal key via
//   x-goog-api-key header (never in the URL).
// - Parses timed speaker segments into canonical finalTokens.
// - Marks network/auth/rate-limit/5xx errors with canTryNext=true so Sites falls back cleanly.

import { importFileType, importWait } from './audioImportFile.js';

export const DEFAULT_GEMINI_STT_MODEL = 'gemini-2.5-flash';
const GEMINI_ENDPOINT_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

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

export function parseGeminiTranscriptPayload(payload) {
  const text = payload?.candidates?.[0]?.content?.parts
    ?.map(part => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim();
  if (!text) return [];
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const rawSegments = Array.isArray(parsed?.segments) ? parsed.segments : [];
  return rawSegments
    .filter(row => row && typeof row.text === 'string' && row.text.trim())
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
        const err = new Error(`Gemini audio transcription returned HTTP ${response.status}. Your original audio is preserved.`);
        if (response.status === 401 || response.status === 403 || response.status === 429 || response.status >= 500) {
          err.canTryNext = true;
        }
        throw err;
      }
      const payload = await response.json();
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
