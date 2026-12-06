import { useEffect, useState } from 'react';
import { readLocalConversation } from '../services/cloud/localConversationStore';
import { playableParts, preparePlayableAudio } from '../services/cloud/playableAudio';

/**
 * The parts of a conversation saved in this browser that can be played against the map's timeline, or null: only
 * complete audio, and several parts only when there is a way to place them in it (see playableAudio.js).
 */
export function playableLocalAudio(saved) {
  return saved?.audio?.complete ? playableParts(saved.audio) : null;
}

const same = seconds => seconds;
const NONE = { id: null, url: '', toAudio: same, toTranscript: same };

/**
 * An object URL for that audio, with the two functions between the transcript's time and its own. Keyed on the
 * conversation id, not on the map object, so editing the map (renaming a speaker, adding a reaction) does not stop
 * playback or read the store again.
 */
export function useLocalConversationPlayback(conversationId, enabled = true, read = readLocalConversation) {
  // The URL is kept with the conversation it belongs to, so the render after a switch never returns
  // the previous conversation's (already revoked) URL.
  const [loaded, setLoaded] = useState(NONE);
  useEffect(() => {
    if (!enabled || !conversationId) return undefined;
    let cancelled = false, objectUrl = '';
    Promise.resolve()
      .then(() => read(conversationId))
      .then(saved => (cancelled ? null : preparePlayableAudio(playableLocalAudio(saved), { keepGoing: () => !cancelled })))
      .then(audio => {
        if (cancelled || !audio) return;
        objectUrl = URL.createObjectURL(audio.blob);
        setLoaded({ id: conversationId, url: objectUrl, toAudio: audio.toAudio, toTranscript: audio.toTranscript });
      })
      .catch(() => { /* local audio is optional */ });
    return () => { cancelled = true; setLoaded(NONE); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [conversationId, enabled, read]);
  return enabled && conversationId && loaded.id === conversationId ? loaded : NONE;
}
