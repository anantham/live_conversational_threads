import { saveLocalConversation } from './localConversationStore.js';

// The store's own refusals say why; anything else gets the general sentence.
const REFUSED = new Set(['archive_conflict', 'archive_chunk_exists']);

const writing = new Map();
/** Resolves when the save this conversation has running in this page, with everything queued behind it, has ended. A page that is left saves its last changes in the background. */
export const archiveSaving = id => writing.has(id);
export async function archiveSettled(id) {
  try { await writing.get(id); } catch { /* reported to its owner */ }
}

/** One conversation owns its write queue; retries retain every uncommitted chunk. */
export class ConversationArchive {
  constructor(recording, { mode = 'local', write = saveLocalConversation, onStatus = () => {}, initial = null, addOnly = false } = {}) {
    this.mode = mode; this.write = write; this.addOnly = addOnly; this.onStatus = onStatus;
    this.snapshot = { id: recording.id, recording, title: 'Recorded conversation', transcript: { finalText: '', partialText: '', finalTokens: [], partialTokens: [] }, map: null, stage: 'idle', segments: [], updatedAt: Date.now() };
    this.chunks = []; this.revision = 0; this.saved = 0; this.failed = false; this.running = null;
    this.expectedRevision = initial?.revision ?? null;
    this.heldBack = null;
    if (initial) this.snapshot = initial;
  }
  update(patch) {
    if (this.heldBack && patch.segments) { this.heldBack.segments = patch.segments; patch = { ...patch, segments: [] }; }
    this.snapshot = { ...this.snapshot, ...patch, updatedAt: Date.now() };
    this.snapshot.title = this.snapshot.map?.conversation_title || this.snapshot.transcript.finalText?.trim().slice(0, 80) || 'Recorded conversation';
    this.revision++;
    if (this.mode === 'ephemeral') { this.onStatus({ state: 'ephemeral' }); return; }
    if (!this.chunks.length && !this.snapshot.segments?.length && !this.snapshot.transcript?.finalTokens?.length && !this.snapshot.map) { this.onStatus({ state: 'waiting' }); return; }
    if (this.failed) return;
    this.onStatus({ state: 'saving' });
    if (!this.timer) this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, 200);
  }
  append(chunk) { if (this.mode !== 'ephemeral') this.chunks.push({ ...chunk, recordingId: this.snapshot.id }); this.update({}); }
  async flush({ retry = false } = {}) {
    clearTimeout(this.timer); this.timer = null;
    if (retry) this.failed = false;
    if (retry && this.heldBack && !this.running) {
      const { chunks, segments } = this.heldBack, recording = { ...this.snapshot.recording };
      delete recording.audioLeftOut;
      this.heldBack = null; this.chunks = [...chunks, ...this.chunks]; this.snapshot = { ...this.snapshot, segments, recording };
      this.revision++;
    }
    if (this.mode === 'ephemeral' || this.failed || (!this.chunks.length && !this.snapshot.segments?.length && !this.snapshot.transcript?.finalTokens?.length && !this.snapshot.map)) return;
    if (this.running) return this.running;
    this.running = (async () => {
      while (this.saved < this.revision && !this.failed) {
        const revision = this.revision, count = this.chunks.length, snapshot = this.snapshot;
        try {
          this.expectedRevision = await this.write(snapshot, this.chunks.slice(0, count), this.expectedRevision, ...(this.addOnly ? [{ addOnly: true }] : []));
          this.chunks.splice(0, count); this.saved = revision;
          if (this.saved === this.revision) this.onStatus({ state: 'saved', at: Date.now(), ...(this.heldBack ? { audioLeftOut: true } : {}) });
        } catch (error) {
          // An imported original is the user's own file, still where they picked it. When this browser cannot store it,
          // the words and the map are saved without it, instead of being lost along with it, and the page says so and
          // offers to try again. A recording's audio exists nowhere else, so that still fails and waits for a retry.
          if (!REFUSED.has(error?.code) && this.chunks.length && this.snapshot.recording?.originalOnDevice) {
            this.heldBack = { chunks: this.chunks, segments: this.snapshot.segments };
            this.chunks = [];
            this.snapshot = { ...this.snapshot, segments: [], recording: { ...this.snapshot.recording, audioLeftOut: true } };
            continue;
          } this.failed = true; this.onStatus({ state: 'error', message: REFUSED.has(error?.code) ? error.message : 'Not saved on this device. Keep this tab open, download your files or retry browser saving.' }); }
      }
    })();
    const { id } = this.snapshot, running = this.running;
    writing.set(id, running);
    try { await running; } finally { this.running = null; if (writing.get(id) === running) writing.delete(id); }
  }
}
