import { useCallback, useEffect, useRef, useState } from 'react';
import { TALKMAP_BRIDGE_CREDENTIAL_ID } from '../services/cloud/sitesProviderPreferences.js';
import {
  probeTalkMapBridge,
  saveSessionToTalkMapBridge,
  uploadAudioToTalkMapBridge,
} from '../services/cloud/talkMapLocalLiveSession.js';

function buildSyncPayload(recording, bundle) {
  if (bundle && typeof bundle === 'object') {
    return {
      ...bundle,
      conversation_id: bundle.conversation_id || recording.id,
    };
  }
  const startedIso = new Date(recording.startedAt || Date.now()).toISOString();
  return {
    id: recording.id,
    title: `Recording ${new Date(recording.startedAt || Date.now()).toLocaleString()}`,
    utterances: [],
    threads: [],
    metadata: { startedAt: startedIso, source: 'lct_web' },
  };
}

/**
 * Non-blocking post-recording auto-sync to the user's M5 TalkMap Library when a Bridge Bearer token is saved.
 * Never blocks browser-local saving or throws into the recording lifecycle.
 */
export function useM5SessionSync({ recording, stage, quiet = false, bundle, audio, runtime }) {
  const [status, setStatus] = useState({ state: 'idle', message: '' }); // idle | syncing | synced | offline | error
  const syncedRevision = useRef(new Map());
  const audioUploadedIds = useRef(new Set());
  const inFlight = useRef(false);

  const bridgeUrl = runtime?.preferences?.talkMapBridgeUrl || '';
  const bridgeToken = runtime?.keys?.[TALKMAP_BRIDGE_CREDENTIAL_ID] || '';
  const recordingId = recording?.id || '';
  const bundleKey = bundle
    ? `${bundle.conversation_id || recordingId}:${bundle.graph_data?.length || 0}:${bundle.utterances?.length || 0}`
    : `${recordingId}:audio-only`;

  const syncNow = useCallback(async ({ force = false } = {}) => {
    if (!recordingId || !bridgeToken || inFlight.current) return;
    const needsSession = force || syncedRevision.current.get(recordingId) !== bundleKey;
    const hasAudio = Boolean(audio?.blob?.size > 0);
    const needsAudio = hasAudio && (force || !audioUploadedIds.current.has(recordingId));
    if (!needsSession && !needsAudio) return;

    inFlight.current = true;
    setStatus({ state: 'syncing', message: 'Syncing to M5 Library…' });
    try {
      const probe = await probeTalkMapBridge({ url: bridgeUrl, token: bridgeToken });
      if (!probe.ok || !probe.authenticated) {
        setStatus({
          state: 'offline',
          message: probe.status === 'token_required'
            ? 'Saved on this device · M5 Bridge token required for sync'
            : 'Saved on this device · M5 offline (sync skipped)',
        });
        return;
      }
      let remoteId = recordingId;
      if (needsSession) {
        const payload = buildSyncPayload(recording, bundle);
        const saved = await saveSessionToTalkMapBridge(payload, { url: probe.url, token: bridgeToken });
        remoteId = saved?.id || recordingId;
        syncedRevision.current.set(recordingId, bundleKey);
      }
      if (needsAudio) {
        await uploadAudioToTalkMapBridge(remoteId, audio.blob, {
          url: probe.url,
          token: bridgeToken,
          mimeType: audio.mimeType,
        });
        audioUploadedIds.current.add(recordingId);
      }
      setStatus({ state: 'synced', message: 'Synced to M5 Library' });
    } catch {
      setStatus({ state: 'error', message: 'Saved on this device · M5 sync failed' });
    } finally {
      inFlight.current = false;
    }
  }, [recordingId, recording, bundle, bundleKey, audio, bridgeUrl, bridgeToken]);

  useEffect(() => {
    if (!recordingId) {
      setStatus({ state: 'idle', message: '' });
      return;
    }
    if (stage !== 'stopped' || quiet || !bridgeToken) return;
    void syncNow();
  }, [recordingId, stage, quiet, bridgeToken, bundleKey, audio?.blob, syncNow]);

  return {
    syncStatus: status,
    retrySync: () => void syncNow({ force: true }),
  };
}
