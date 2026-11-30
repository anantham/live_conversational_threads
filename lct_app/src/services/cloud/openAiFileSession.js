import { importFileType, importWait } from './audioImportFile.js';
import { engineRefusal, IMPORT_ENGINES, lengthText } from './importEngines.js';
import { transcribeAudio } from '../serverless/sttClient.js';

export class OpenAIFileSession {
  constructor({ key, onStage, onAudio, onTranscript }) {
    Object.assign(this, { key, onStage, onAudio, onTranscript });
    this.controller = new AbortController();
  }

  async start({ file }) {
    const signal = this.controller.signal;
    const mimeType = importFileType(file);
    const upload = file.type === mimeType ? file : new File([file], file.name, { type: mimeType });
    this.onAudio({ blob: upload, mimeType, complete: true,
      segments: [{ number: 1, blob: upload, mimeType, complete: true }] });
    this.onStage({ stage: 'transcribing', message: 'Transcribing your audio with OpenAI.', startedAt: Date.now() });
    try {
      const refusal = engineRefusal('openai', { bytes: upload.size });
      if (refusal) throw Object.assign(new Error(`OpenAI ${refusal}, so it was not sent. Your original audio is preserved.`), { reason: 'too_large', canTryNext: true });
      const response = await importWait(transcribeAudio(this.key, upload, { signal, redactErrors: true }), signal, 125_000);
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const finalTokens = response.segments.filter(row => row.text && Number.isFinite(row.start) && Number.isFinite(row.end)
        && row.start >= 0 && row.end >= row.start).map((row, index) => ({
        text: (index ? '\n' : '') + row.text, speaker: row.speaker,
        startMs: Math.round(row.start * 1000), endMs: Math.round(row.end * 1000),
      }));
      if (!finalTokens.length) throw new Error('OpenAI returned no usable speaker passages. Your original audio is preserved.');
      const transcript = { finalTokens, finalText: finalTokens.map(token => token.text).join(''), partialText: '', partialTokens: [] };
      this.onTranscript(transcript);
      this.onStage({ stage: 'stopped', message: 'Transcript ready.', startedAt: Date.now() });
      return transcript;
    } catch (error) {
      // A refusal of this file, not an uncertain outcome: most often it is longer than OpenAI takes, when its
      // length could not be read here. The next engine in the order may take it.
      if ([400, 413].includes(error?.status)) {
        error.message += ` OpenAI takes files up to ${IMPORT_ENGINES.openai.bytesText} and about ${lengthText(IMPORT_ENGINES.openai.maxSeconds)} of audio.`;
        Object.assign(error, { reason: 'http', canTryNext: true });
      }
      if (!signal.aborted) this.onStage({ stage: 'error', message: error.message, startedAt: Date.now() });
      throw error;
    } finally {
      this.controller.abort();
    }
  }

  cancel() {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    this.onStage({ stage: 'cancelled', message: 'Import stopped. Your original audio is preserved.', startedAt: Date.now() });
  }
}
