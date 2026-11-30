import { useCallback, useEffect, useRef, useState } from 'react';
import { archiveSaving, archiveSettled } from '../services/cloud/conversationArchive.js';
import { readLocalConversation } from '../services/cloud/localConversationStore.js';
import { prepareRecordingAudio, savedAudioPlan, startDownload } from '../services/cloud/recordingAudioFiles.js';

const OFF = Object.freeze({ id: null, state: 'off', kind: null, count: 0, partial: false, saving: false, asked: false });
/** What the view shows. The audio itself is left in the browser's store. */
const describe = (id, plan) => plan ? { id, state: 'ready', kind: plan.kind, count: plan.parts.length, partial: plan.partial } : { ...OFF, id, state: 'none' };

/**
 * The audio of one conversation saved in this browser, offered as one download. Nothing is uploaded, no audio is read
 * and no object URL exists until it is pressed. Pressing reads the store again, so audio saved or removed since the
 * view opened is not missed. URLs are released on leaving the view and on switching conversation, and work that ends
 * after a switch downloads nothing.
 *
 * `saving`: the page that was left is still saving. `asked`: something was pressed here for this conversation.
 * state: 'off' (not asked for), 'checking', 'ready', 'none' (read, no audio there) or 'error' (could not be read).
 */
export function useSavedAudioDownload(conversationId, enabled, read = readLocalConversation) {
  const id = enabled && conversationId ? conversationId : null;
  // Both kept with their conversation, so the render after a switch never shows the previous one's.
  const [loaded, setLoaded] = useState(OFF);
  const [activity, setActivity] = useState({ id: null, busy: false, message: '' });
  const view = useRef(null);

  const check = useCallback(async current => {
    // The page that was left may still be saving; what it saves last belongs to this answer.
    await archiveSettled(current.id);
    if (view.current !== current) return null;
    const plan = savedAudioPlan(await read(current.id));
    if (view.current !== current) return null;
    setLoaded(before => ({ ...OFF, ...describe(current.id, plan), asked: before.asked }));
    return plan;
  }, [read]);

  useEffect(() => {
    if (!id) return undefined;
    const current = { id, urls: [], busy: false };
    view.current = current;
    setLoaded({ ...OFF, id, state: 'checking', saving: archiveSaving(id) }); setActivity({ id, busy: false, message: '' });
    check(current).catch(error => {
      if (view.current !== current) return;
      console.warn('[SavedAudioDownload] The audio saved in this browser could not be read:', error?.message || error);
      setLoaded({ ...OFF, id, state: 'error' });
    });
    return () => { if (view.current === current) view.current = null; for (const url of current.urls) URL.revokeObjectURL(url); };
  }, [id, check]);

  const run = useCallback(async work => {
    const current = view.current;
    if (!current || current.busy) return;
    current.busy = true; setLoaded(before => ({ ...before, asked: true })); setActivity({ id: current.id, busy: true, message: '' });
    let message = '';
    try { message = await work(current); }
    catch (error) {
      if (view.current === current) console.warn('[SavedAudioDownload] The audio could not be read or prepared:', error?.message || error);
      message = 'The audio could not be read. Nothing was downloaded. Try again.';
    }
    current.busy = false;
    if (view.current === current) setActivity({ id: current.id, busy: false, message });
  }, []);
  const download = useCallback(() => run(async current => {
    const plan = await check(current);
    if (!plan) return 'That audio is no longer saved in this browser.';
    const { blob, name, notice } = await prepareRecordingAudio(plan, { keepGoing: () => view.current === current });
    if (view.current === current) current.urls.push(startDownload(blob, name));
    return notice;
  }), [run, check]);
  const retry = useCallback(() => run(async current => {
    try { await check(current); return ''; }
    catch (error) {
      if (view.current === current) console.warn('[SavedAudioDownload] The audio saved in this browser still could not be read:', error?.message || error);
      return 'It still could not be read.';
    }
  }), [run, check]);

  if (!id) return { ...OFF, busy: false, message: '', download, retry };
  const own = activity.id === id ? activity : { busy: false, message: '' };
  return { ...(loaded.id === id ? loaded : { ...OFF, id, state: 'checking' }), busy: own.busy, message: own.message, download, retry };
}
