import { useCallback, useEffect, useRef, useState } from 'react';
import { playableParts, preparePlayableAudio } from '../services/cloud/playableAudio.js';

const IDLE = { audio: null, state: 'idle', url: '', toAudio: null };

/**
 * The audio this page holds, ready to play on request. Nothing is joined and no object URL exists until `prepare` is
 * called; a change of audio or leaving the page releases it. state: 'none' (nothing playable here), 'idle', 'preparing',
 * 'ready' or 'failed'.
 */
export function useConversationPlayback(audio) {
  const [prepared, setPrepared] = useState(IDLE);
  const current = useRef(null);
  useEffect(() => {
    const view = { url: '' };
    current.current = view;
    // The same audio can come back, after a stretch of recording: what was prepared before must not.
    return () => { current.current = null; setPrepared(IDLE); if (view.url) URL.revokeObjectURL(view.url); };
  }, [audio]);
  const parts = playableParts(audio);
  const own = prepared.audio === audio ? prepared : IDLE;
  const prepare = useCallback(async () => {
    const view = current.current, available = playableParts(audio);
    if (!view || view.busy || view.url || !available) return;
    view.busy = true;
    setPrepared({ ...IDLE, audio, state: 'preparing' });
    let next = null;
    try { next = await preparePlayableAudio(available, { keepGoing: () => current.current === view }); }
    catch (error) { if (current.current === view) console.warn('[ConversationPlayback] The audio could not be prepared:', error?.message || error); }
    view.busy = false;
    if (current.current !== view) return;
    if (next) view.url = URL.createObjectURL(next.blob);
    setPrepared(next ? { audio, state: 'ready', url: view.url, toAudio: next.toAudio } : { ...IDLE, audio, state: 'failed' });
  }, [audio]);
  return { state: parts ? own.state : 'none', url: own.url, toAudio: own.toAudio, prepare };
}
