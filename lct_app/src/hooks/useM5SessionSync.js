import { useLayoutEffect, useRef, useState } from 'react';
import { TALKMAP_BRIDGE_CREDENTIAL_ID } from '../services/cloud/sitesProviderPreferences.js';
import { DEFAULT_TALKMAP_TAILNET_BRIDGE_URL, normalizeTalkMapBridgeUrl } from '../services/tailnetEndpoint.js';
import { playableParts } from '../services/cloud/playableAudio.js';
import { joinWebmOpus } from '../services/cloud/webmOpusJoin.js';
import {
  probeTalkMapBridge,
  saveSessionToTalkMapBridge,
  uploadAudioToTalkMapBridge,
} from '../services/cloud/talkMapLocalLiveSession.js';

function buildSyncPayload(recording, bundle) {
  // TalkMap keys upserts on id, not conversation_id. Retries must address the same session.
  if (bundle) return { ...bundle, id: recording.id };
  return {
    id: recording.id,
    title: `Recording ${new Date(recording.startedAt).toLocaleString()}`,
    utterances: [],
    threads: [],
    metadata: { started_at: new Date(recording.startedAt).toISOString(), source: 'lct_web' },
  };
}

async function wholeAudio(audio, signal) {
  // CloudConversationSession.blob is only the last stretch. Concatenating independent
  // containers also loses playable audio, so require a clean remux before any POST.
  const parts = playableParts(audio);
  if (!parts) return null;
  if (parts.length === 1) return parts[0].blob;
  const joined = await joinWebmOpus(parts.map(part => part.blob), { keepGoing: () => !signal.aborted });
  return joined.cutShort ? null : joined.blob;
}

// TalkMap assigns its own ID to a missing or non-UUID one, which would leave a shared copy the
// browser cannot address. Only a UUID recording is exported, and that is checked before any write.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// TalkMap SiteSyncService considers a request complete at this many body bytes.
const MAX_BODY_BYTES = 64 * 1024 * 1024;
const idle = { state: 'idle', message: '' };

/** A one-time export. Credentials, recording consent and map consent never trigger it. */
export function useM5SessionSync({ recording, stage, quiet = false, bundle, audio, runtime }) {
  const [syncStatus, setStatus] = useState(idle);
  const request = useRef(null);
  // A session POST replaces a whole library entry. Remember possible writes through
  // credential and stage changes, without retaining tokens, maps or audio.
  const exportsByKey = useRef(new Map());
  const origin = normalizeTalkMapBridgeUrl(runtime?.preferences?.talkMapBridgeUrl?.trim() || DEFAULT_TALKMAP_TAILNET_BRIDGE_URL);
  const token = runtime?.keys?.[TALKMAP_BRIDGE_CREDENTIAL_ID]?.trim();
  const id = recording?.id;
  const key = JSON.stringify([origin, id]);
  const eligible = Boolean(Number.isFinite(new Date(recording?.startedAt).getTime()) && stage === 'stopped' && !quiet && typeof id === 'string' && UUID.test(id) && audio && origin && token
    && runtime.credentialsReady !== false && (!bundle || bundle.conversation_id === id));

  // A replacement recording, credential or destination invalidates pending work, including
  // the gap between saving the session and uploading its bytes.
  useLayoutEffect(() => {
    setStatus(exportsByKey.current.get(key) || idle);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [eligible, key, token]);

  async function send() {
    const previous = exportsByKey.current.get(key);
    if (!eligible || request.current || (previous && !previous.remoteId)) return;
    const controller = new AbortController();
    request.current = controller;
    const options = { url: origin, token, signal: controller.signal };
    setStatus({ state: 'sending', message: `Sending to ${origin}…` });
    let failure = 'Could not prepare the complete recording. Nothing was sent. Download the separate parts instead.';
    try {
      const blob = audio.complete && await wholeAudio(audio, controller.signal);
      if (!blob?.size) throw new Error(failure);
      if (controller.signal.aborted) return;

      const payload = previous?.remoteId ? null : buildSyncPayload(recording, bundle);
      if (blob.size > MAX_BODY_BYTES || (payload && new Blob([JSON.stringify(payload)]).size > MAX_BODY_BYTES)) {
        failure = 'The audio or recording details exceed the M5 limit of 64 MiB per request. Nothing was sent. Download your files instead.';
        throw new Error(failure);
      }
      failure = 'The M5 did not confirm the connection. Check Tailscale and the bridge token. No recording was sent.';
      const probe = await probeTalkMapBridge({ ...options, fallbackToLocal: false });
      if (controller.signal.aborted) return;
      if (!probe.ok || !probe.authenticated || probe.url !== origin) throw new Error(failure);
      let remoteId = previous?.remoteId;
      if (!remoteId) {
        failure = 'The M5 did not confirm the session. A copy may already exist. Check the shared library.';
        exportsByKey.current.set(key, { state: 'uncertain', message: failure });
        const saved = await saveSessionToTalkMapBridge(payload, options);
        if (saved?.ok !== true || saved.id?.toLowerCase() !== id.toLowerCase()) throw new Error(failure);
        remoteId = saved.id;
        exportsByKey.current.set(key, { state: 'error', message: 'The M5 saved the session. Retry audio only to finish the export.', remoteId });
        if (controller.signal.aborted) return;
      }
      failure = 'The M5 saved the session but did not confirm all the audio. Check the shared library before trying again.';
      exportsByKey.current.set(key, { state: 'error', message: failure, remoteId });
      const receipt = await uploadAudioToTalkMapBridge(remoteId, blob, { ...options, mimeType: blob.type || audio.mimeType });
      if (receipt?.ok !== true || receipt.id !== remoteId || receipt.bytes !== blob.size) throw new Error(failure);
      const sent = { state: 'sent', message: `Sent to the shared M5 Library at ${origin}. Later changes stay here.` };
      exportsByKey.current.set(key, sent);
      if (!controller.signal.aborted) setStatus(sent);
    } catch {
      if (!controller.signal.aborted) {
        const stored = exportsByKey.current.get(key);
        const failed = stored?.state === 'uncertain' ? stored : { state: 'error', message: failure, ...(stored?.remoteId ? { remoteId: stored.remoteId } : {}) };
        if (stored?.remoteId) exportsByKey.current.set(key, failed);
        setStatus(failed);
      }
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  const contents = bundle ? 'audio, recording details, transcript and map' : 'audio and recording details';
  const action = syncStatus.remoteId ? 'Retry audio only' : `Send ${contents}`;
  const label = eligible ? `${action} to the shared M5 Library at ${origin}` : '';
  return { syncStatus, label, send };
}
