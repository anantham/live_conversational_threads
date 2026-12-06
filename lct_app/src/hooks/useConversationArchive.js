import { useCallback, useEffect, useRef, useState } from 'react';
import { ConversationArchive } from '../services/cloud/conversationArchive.js';
import { getConversationRetention, setConversationRetention } from '../services/cloud/conversationRetention.js';

export function useConversationArchive() {
  const [preference, setPreference] = useState(getConversationRetention);
  const [preferenceError, setPreferenceError] = useState('');
  const [status, setStatus] = useState({ state: 'idle' });
  const writer = useRef(null), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; void writer.current?.flush(); }; }, []);
  const begin = useCallback((recording, mode, { addOnly = false } = {}) => {
    void writer.current?.flush();
    let archive;
    archive = new ConversationArchive(recording, { mode, addOnly, onStatus: value => { if (alive.current && writer.current === archive) setStatus(value); } });
    writer.current = archive;
    setStatus({ state: mode === 'ephemeral' ? 'ephemeral' : 'waiting' });
  }, []);
  const update = useCallback(patch => writer.current?.update(patch), []);
  const append = useCallback(chunk => writer.current?.append(chunk), []);
  const restored = useCallback((value, { addOnly = false } = {}) => {
    void writer.current?.flush();
    const { id, recording, title, transcript, map, stage, segments, audioCacheKey, audioCacheTime, updatedAt, revision, speakerNames, resume, mapAttempts } = value;
    let archive;
    // speakerNames, resume and mapAttempts are carried through so the next save of a reopened conversation does not drop them.
    archive = new ConversationArchive(recording, { initial: { id, recording, title, transcript, map, stage, segments, audioCacheKey, audioCacheTime, updatedAt, revision, ...(speakerNames ? { speakerNames } : {}), ...(resume ? { resume } : {}), ...(mapAttempts ? { mapAttempts } : {}) }, addOnly,
      onStatus: next => { if (alive.current && writer.current === archive) setStatus(next); } });
    writer.current = archive; setStatus({ state: 'saved' });
  }, []);
  // Another tab has this conversation: it is shown here, and nothing here is written.
  const readOnly = useCallback(message => { writer.current = null; setStatus({ state: 'readonly', message }); }, []);
  /** Resolves to false when what is in this tab could not be saved. `retry` tries a save that failed before again. */
  const flush = useCallback(async ({ retry: again = false } = {}) => { const archive = writer.current; await archive?.flush({ retry: again }); return !archive?.failed; }, []);
  const revision = useCallback(() => writer.current?.expectedRevision ?? null, []);
  const retry = useCallback(() => { setStatus({ state: 'saving' }); void writer.current?.flush({ retry: true }); }, []);
  const choose = useCallback(mode => {
    setPreference(mode);
    try { setConversationRetention(mode); setPreferenceError(''); }
    catch { setPreferenceError('This choice applies in this tab, but this browser could not remember it for your next visit.'); }
  }, []);
  return { preference, preferenceError, choose, status, begin, update, append, restored, readOnly, flush, revision, retry };
}
