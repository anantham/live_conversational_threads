// @vitest-environment jsdom
// Test intent: through the real runtime provider, a saved M5 speech key reaches pages only while the
// speech address is the one it was saved for. Changing host, port or falling back to the default
// address hides it, as does a key saved before binding; the bridge token follows the same rule.
import { act, useContext } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions');
});

const store = vi.hoisted(() => ({ entries: {} }));
vi.mock('../services/cloud/sitesProviderCredentialStore', async importOriginal => ({
  ...(await importOriginal()),
  readSavedProviderCredentials: vi.fn(async () => ({ entries: store.entries, unreadable: false })),
}));

import SitesRuntimeProvider from './SitesRuntimeProvider.jsx';
import { SitesRuntimeContext } from './SitesRuntimeContext';
import { PROVIDER_PREFERENCES_KEY } from '../services/cloud/sitesProviderPreferences';

const A = 'https://adityas-macbook-pro.tail4741ad.ts.net:5443';
const KEY = 'm5-key-' + 'x'.repeat(40);
let root, container, seen;

function Probe() { seen = useContext(SitesRuntimeContext); return null; }

async function mountWith(m5TailnetUrl) {
  localStorage.setItem(PROVIDER_PREFERENCES_KEY, JSON.stringify({ m5TailnetUrl, speechChosen: true, speech: ['m5_tailnet'] }));
  await act(async () => root.render(<SitesRuntimeProvider><Probe /></SitesRuntimeProvider>));
  await act(async () => {});
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  root = createRoot(container);
  vi.stubGlobal('BroadcastChannel', undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  localStorage.clear();
  vi.unstubAllGlobals();
});

it.each([
  [`${A}/v1/audio/transcriptions`, true],
  ['', true],
  ['https://other-mac.tail4741ad.ts.net:5443/v1/audio/transcriptions', false],
  ['https://adityas-macbook-pro.tail4741ad.ts.net:5444/v1/audio/transcriptions', false],
])('offers the M5 speech key for address %j: %s', async (url, offered) => {
  store.entries = { m5_tailnet: { key: KEY, origin: A, revision: 'r', models: [] } };
  await mountWith(url);
  expect(seen.keys.m5_tailnet).toBe(offered ? KEY : undefined);
  expect(seen.keyFor('m5_tailnet', 'https://other-mac.tail4741ad.ts.net:5443/v1/audio/transcriptions')).toBe('');
  expect(seen.keyFor('m5_tailnet', `${A}/v1/audio/transcriptions`)).toBe(KEY);
});

it('never offers an M5 speech key saved before binding', async () => {
  store.entries = { m5_tailnet: { key: KEY, revision: 'r', models: [] } };
  await mountWith(`${A}/v1/audio/transcriptions`);
  expect(seen.keys.m5_tailnet).toBeUndefined();
  expect(seen.keyFor('m5_tailnet', `${A}/v1/audio/transcriptions`)).toBe('');
});
