// Test intent:
// - Transcribes an audio file through OpenRouter's /api/v1/chat/completions endpoint using an
//   input_audio content block and the user's existing OpenRouter API key.
// - Parses structured JSON segments (start, end, speaker, text) into canonical finalTokens,
//   stripping optional code fences and falling back to plain text when a model returns prose.
// - Marks auth/quota/rate-limit/5xx/network errors with canTryNext=true for clean STT fallback.

import { importFileType, importWait } from './audioImportFile.js';

export const DEFAULT_OPENROUTER_STT_MODEL = 'google/gemini-2.5-flash';
const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const MAX_INLINE_BYTES = 20 * 1024 * 1024;

const TRANSCRIBE_PROMPT =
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

export function parseOpenRouterTranscriptPayload(payload) {
  const rawContent = payload?.choices?.[0]?.message?.content;
  const text = Array.isArray(rawContent)
    ? rawContent.map(p => (typeof p?.text === 'string' ? p.text : '')).join('').trim()
    : String(rawContent || '').trim();
  if (!text) return [];

  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // Fallback to plain prose if model did not wrap in JSON.
    return [{ text, speaker: 'Speaker 1', startMs: 0, endMs: 0 }];
  }

  const rawSegments = Array.isArray(parsed?.segments)
    ? parsed.segments
    : Array.isArray(parsed)
      ? parsed
      : [];
  if (!rawSegments.length) {
    const fallbackText = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
    return fallbackText ? [{ text: fallbackText, speaker: 'Speaker 1', startMs: 0, endMs: 0 }] : [];
  }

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
      if (!this.key) {
        const err = new Error('No OpenRouter API key is configured for audio transcription.');
        err.canTryNext = true;
        throw err;
      }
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

      const response = await importWait(fetch(OPENROUTER_CHAT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.key}`,
          'X-Title': 'Live Conversational Threads',
        },
        body: JSON.stringify({
          model: this.model,
          temperature: 0,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: TRANSCRIBE_PROMPT },
                { type: 'input_audio', input_audio: { data: base64, format } },
              ],
            },
          ],
        }),
        signal,
      }), signal, 180_000);

      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (!response.ok) {
        const err = new Error(`OpenRouter audio transcription returned HTTP ${response.status}. Your original audio is preserved.`);
        if (response.status >= 500 || [401, 402, 403, 408, 413, 422, 429].includes(response.status)) {
          err.canTryNext = true;
        }
        throw err;
      }

      const payload = await response.json();
      const finalTokens = parseOpenRouterTranscriptPayload(payload);
      if (!finalTokens.length) {
        throw new Error('OpenRouter audio transcription returned no usable speech passages. Your original audio is preserved.');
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
      if (!error.canTryNext && error instanceof TypeError) {
        error.canTryNext = true;
      }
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
