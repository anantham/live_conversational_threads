import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import PropTypes from 'prop-types';
import { SitesRuntimeContext } from './SitesRuntimeContext';
import { SpeechDefaultContext } from './SpeechDefaultContext';
import { DEFAULT_TALKMAP_TAILNET_BRIDGE_URL, LCT_BACKEND_ORIGIN, m5CredentialOrigin, normalizeTalkMapBridgeUrl } from '../services/tailnetEndpoint';
import { LCT_BACKEND_CREDENTIAL_ID, M5_SPEECH_CREDENTIAL_ID, TALKMAP_BRIDGE_CREDENTIAL_ID, PROVIDER_PREFERENCES_KEY, normalizeProviderPreferences, readProviderPreferences, resolveSpeechOrder, saveProviderPreferences } from '../services/cloud/sitesProviderPreferences';
import { tailnetHealthUrl, tailnetReach } from '../services/cloud/tailnetReach';
import { deleteSavedProviderKey, readSavedProviderCredentials, writeSavedProviderKey, writeSavedProviderModels } from '../services/cloud/sitesProviderCredentialStore';
import { DEFAULT_M5_TAILNET_URL } from '../services/cloud/m5TailnetFileSession';

export default function SitesRuntimeProvider({ children }) {
  // What is saved. `preferences` below is what is in force: the same, with the default order resolved.
  const [stored, setStored] = useState(readProviderPreferences);
  const [entries, setEntries] = useState({});
  const [credentialsReady, setCredentialsReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [credentialError, setCredentialError] = useState('');
  const channel = useRef(null);
  const readVersion = useRef(0);

  const reloadCredentials = useCallback(async () => {
    const version = ++readVersion.current;
    try {
      const { entries, unreadable } = await readSavedProviderCredentials();
      if (version !== readVersion.current) return;
      setEntries(entries);
      setCredentialError(unreadable ? 'A saved provider key could not be opened. Replace it in Settings.' : '');
    } catch {
      if (version === readVersion.current) setCredentialError('This browser could not open saved provider keys.');
    } finally {
      if (version === readVersion.current) setCredentialsReady(true);
    }
  }, []);

  useEffect(() => {
    if (typeof window.BroadcastChannel === 'function') {
      channel.current = new window.BroadcastChannel('lct.sites.provider-settings');
      channel.current.onmessage = () => { void reloadCredentials(); };
    }
    void reloadCredentials();
    return () => {
      readVersion.current = readVersion.current + 1;
      channel.current?.close();
      channel.current = null;
    };
  }, [reloadCredentials]);

  // Settings changed in another tab reach this one at once. Without this, a recording page left open
  // kept the provider order it loaded with until it was reloaded, and a later save from this tab wrote
  // that stale order back. The browser fires `storage` only in the other tabs, never in the one that wrote.
  useEffect(() => {
    const sync = event => {
      if (event.storageArea !== window.localStorage) return;
      if (event.key === null || event.key === PROVIDER_PREFERENCES_KEY) setStored(readProviderPreferences());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const refreshProvider = useCallback(async (id, revision) => {
    if (id === TALKMAP_BRIDGE_CREDENTIAL_ID) throw new Error('Check the bridge directly in Settings.');
    // The owner's backend token never goes to the Site Worker's provider check.
    if (id === LCT_BACKEND_CREDENTIAL_ID) throw new Error('The backend token is checked by the review page itself.');
    const { entries } = await readSavedProviderCredentials();
    const entry = entries[id];
    if (!entry || entry.revision !== revision) throw new Error('The saved key changed. Refresh models for the current key.');
    const response = await fetch('/api/cloud/providers/check', {
      method: 'POST', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(9000),
      headers: { 'Content-Type': 'application/json', 'X-LCT-Key-Check': 'check-v1' },
      body: JSON.stringify({ backend: id, key: entry.key }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'The connection check could not finish.');
    if (Array.isArray(result.models)) {
      if (!await writeSavedProviderModels(id, entry.revision, result.models)) {
        throw new Error('The saved key changed. Refresh models for the current key.');
      }
      channel.current?.postMessage(null);
      await reloadCredentials();
    }
    return result.message;
  }, [reloadCredentials]);

  // The server is asked only while the order is the default one, and only by the pages that use it.
  const healthUrl = stored.speechChosen ? null : tailnetHealthUrl(stored.m5TailnetUrl);
  const reach = useSyncExternalStore(tailnetReach.subscribe, tailnetReach.getSnapshot);
  const known = healthUrl && reach.url === healthUrl ? reach : null;
  // 'off': this build accepts no tailnet server, so nothing is ever asked.
  const state = healthUrl || stored.speechChosen ? known?.state || 'unknown' : 'off', blocked = Boolean(known?.blocked);
  const reachable = state === 'reachable';
  const preferences = useMemo(() => ({ ...stored, speech: resolveSpeechOrder(stored, reachable) }), [stored, reachable]);
  const watch = useCallback(() => tailnetReach.watch(healthUrl), [healthUrl]);
  const checkForStart = useCallback(() => tailnetReach.checkForStart(healthUrl), [healthUrl]);
  const check = useCallback(() => tailnetReach.check(healthUrl), [healthUrl]);
  const automatic = !stored.speechChosen;
  const speechDefault = useMemo(() => ({ automatic, state, blocked, watch, check, checkForStart }), [automatic, state, blocked, watch, check, checkForStart]);

  const bridgeOrigin = normalizeTalkMapBridgeUrl(preferences.talkMapBridgeUrl || DEFAULT_TALKMAP_TAILNET_BRIDGE_URL);
  // An M5 speech key goes only to the address it was saved for, like the bridge token. Changing
  // the address hides it until it is saved again; a key saved before binding is hidden too.
  const m5Origin = m5CredentialOrigin(preferences.m5TailnetUrl || DEFAULT_M5_TAILNET_URL);
  // The owner's backend token is bound to the fixed backend origin; a build without one stores none.
  const boundOrigin = useCallback(id => (id === TALKMAP_BRIDGE_CREDENTIAL_ID ? bridgeOrigin : id === M5_SPEECH_CREDENTIAL_ID ? m5Origin
    : id === LCT_BACKEND_CREDENTIAL_ID ? LCT_BACKEND_ORIGIN || '' : null), [bridgeOrigin, m5Origin]);
  const runtime = useMemo(() => ({
    preferences,
    keys: Object.fromEntries(Object.entries(entries)
      .filter(([id, entry]) => boundOrigin(id) === null || (boundOrigin(id) && entry.origin === boundOrigin(id)))
      .map(([id, entry]) => [id, entry.key])),
    // The saved key for `id` only if it is bound to `url`'s origin (for checking an address before it is saved).
    keyFor(id, url) {
      const entry = entries[id];
      if (!entry) return '';
      if (id === M5_SPEECH_CREDENTIAL_ID) return entry.origin && entry.origin === m5CredentialOrigin(url) ? entry.key : '';
      if (id === TALKMAP_BRIDGE_CREDENTIAL_ID) return entry.origin && entry.origin === normalizeTalkMapBridgeUrl(url) ? entry.key : '';
      if (id === LCT_BACKEND_CREDENTIAL_ID) return entry.origin && entry.origin === LCT_BACKEND_ORIGIN ? entry.key : '';
      return entry.key;
    },
    catalogs: Object.fromEntries(Object.entries(entries).map(([id, entry]) => [id, entry.models])),
    catalogRecords: Object.fromEntries(Object.entries(entries).map(([id, entry]) => [id, { revision: entry.revision, fetchedAt: entry.modelsFetchedAt }])),
    credentialsReady,
    storageError,
    credentialError,
    save(patch) {
      // Built from what is saved, never from what the default resolved to. An order saved here is a
      // chosen one, unless the patch says it is not ("Use the default order").
      const next = normalizeProviderPreferences({ ...stored, ...('speech' in patch ? { speechChosen: true } : {}), ...patch });
      try { saveProviderPreferences(next); setStorageError(''); }
      catch { setStorageError('Browser storage is unavailable. Changes apply until you close or reload this tab.'); }
      setStored(next);
    },
    async setKey(id, key) {
      if (key && boundOrigin(id) !== null) await writeSavedProviderKey(id, key, boundOrigin(id));
      else if (key) await writeSavedProviderKey(id, key);
      else await deleteSavedProviderKey(id);
      channel.current?.postMessage(null);
      await reloadCredentials();
    },
    refreshProvider,
  }), [preferences, boundOrigin, stored, entries, credentialsReady, storageError, credentialError, reloadCredentials, refreshProvider]);

  return <SitesRuntimeContext.Provider value={runtime}><SpeechDefaultContext.Provider value={speechDefault}>{children}</SpeechDefaultContext.Provider></SitesRuntimeContext.Provider>;
}

SitesRuntimeProvider.propTypes = { children: PropTypes.node };
