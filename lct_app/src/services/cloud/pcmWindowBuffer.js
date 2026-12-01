export const PCM_SAMPLE_RATE = 16_000;
export const PCM_WINDOW_MS = 7_000;
export const PCM_HOP_MS = 6_000;
export const PCM_SILENCE_RMS = 0.004;

export function encodeMonoWav(samples) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const wav = new DataView(buffer);
  wav.setUint32(0, 0x52494646); // RIFF
  wav.setUint32(4, buffer.byteLength - 8, true);
  wav.setUint32(8, 0x57415645); // WAVE
  wav.setUint32(12, 0x666d7420); // fmt
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); // PCM
  wav.setUint16(22, 1, true); // mono
  wav.setUint32(24, PCM_SAMPLE_RATE, true);
  wav.setUint32(28, PCM_SAMPLE_RATE * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  wav.setUint32(36, 0x64617461); // data
  wav.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    wav.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

const samplesAt = ms => Math.round(ms * PCM_SAMPLE_RATE / 1000);
const milliseconds = samples => Math.round(samples * 1000 / PCM_SAMPLE_RATE);

/** The fractional resampling phase is shared across audio callbacks, avoiding clock drift at 44.1 kHz. */
export class PcmWindowBuffer {
  constructor({ sourceRate = PCM_SAMPLE_RATE, windowMs = PCM_WINDOW_MS, hopMs = PCM_HOP_MS, silenceRms = PCM_SILENCE_RMS } = {}) {
    this.sourceRate = sourceRate;
    this.windowSamples = samplesAt(windowMs);
    this.hopSamples = samplesAt(hopMs);
    if (!Number.isSafeInteger(sourceRate) || sourceRate < PCM_SAMPLE_RATE ||
      !(this.windowSamples >= this.hopSamples && this.hopSamples > 0)) throw new RangeError('Invalid PCM window settings.');
    this.silenceRms = silenceRms;
    this.buffer = new Float32Array(this.windowSamples);
    this.used = 0;
    this.offset = 0;
    this.coveredTo = 0;
    this.phase = 0;
    this.sum = 0;
    this.count = 0;
  }

  push(input) {
    const windows = [];
    for (const sample of input) {
      // Average the source samples in each output period before writing one 16 kHz sample.
      this.sum += sample;
      this.count += 1;
      this.phase += PCM_SAMPLE_RATE;
      if (this.phase < this.sourceRate) continue;
      this.buffer[this.used++] = this.sum / this.count;
      this.sum = 0;
      this.count = 0;
      this.phase -= this.sourceRate;
      if (this.used === this.windowSamples) {
        windows.push(this.extract(this.hopSamples));
        this.buffer.copyWithin(0, this.hopSamples);
        this.used -= this.hopSamples;
        this.offset += this.hopSamples;
      }
    }
    return windows;
  }

  flush() {
    // History left by the last full window is already covered. Send only a tail containing new audio.
    if (this.offset + this.used <= this.coveredTo) return null;
    const tail = this.extract(this.used);
    this.offset += this.used;
    this.used = 0;
    return tail;
  }

  extract(advance) {
    const samples = this.buffer.subarray(0, this.used);
    let squares = 0;
    for (const sample of samples) squares += sample * sample;
    this.coveredTo = this.offset + this.used;
    return {
      startMs: milliseconds(this.offset),
      endMs: milliseconds(this.coveredTo),
      cutoffMs: milliseconds(this.offset + advance),
      blob: Math.sqrt(squares / samples.length) < this.silenceRms ? null : encodeMonoWav(samples),
    };
  }
}

const words = text => text.trim().split(/\s+/);
const comparableWord = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const perWindowSpeaker = speaker => String(speaker ?? '').startsWith('window-');

/** Count repeated boundary words only where the two passages overlap in time and plausibly share a speaker. */
function repeatedPrefix(previous, next) {
  if (next.startMs >= previous.endMs || next.endMs <= previous.startMs) return 0;
  if (previous.speaker !== next.speaker && !(perWindowSpeaker(previous.speaker) && perWindowSpeaker(next.speaker))) return 0;
  const a = words(previous.text).map(comparableWord), b = words(next.text).map(comparableWord);
  for (let n = Math.min(a.length, b.length); n > 0; n -= 1) {
    if (b.slice(0, n).every((word, i) => word && word === a[a.length - n + i])) return n;
  }
  return 0;
}

/** Assemble successful windows in capture order so a delayed retry can fill an earlier gap. */
export function reconcileWindowPassages(windows, { final = false } = {}) {
  const committed = [];
  let previous = null;
  for (const window of windows) {
    const tokens = window.tokens.map(token => ({ ...token }));
    if (previous) {
      for (const prior of previous.tokens) {
        if (prior.endMs <= window.startMs) continue;
        for (const next of tokens) {
          if (!prior.text || !next.text) continue;
          const overlap = repeatedPrefix(prior, next);
          if (!overlap) continue;
          // Prefer a refinement of a provisional passage. For a committed line, keep its prefix and
          // remove only the repeated leading words from the new passage.
          if (prior.startMs >= previous.cutoffMs && overlap === words(prior.text).length) {
            prior.text = '';
            break;
          }
          next.text = words(next.text).slice(overlap).join(' ');
          next.startMs = Math.min(next.endMs, Math.max(next.startMs, prior.endMs));
        }
      }
      committed.push(...previous.tokens.filter(token => token.text));
    }
    previous = { ...window, tokens };
  }
  const provisional = [];
  for (const token of previous?.tokens ?? []) {
    if (!token.text) continue;
    if (final || token.startMs < previous.cutoffMs) committed.push(token);
    else provisional.push(token);
  }
  return { committed, provisional };
}
