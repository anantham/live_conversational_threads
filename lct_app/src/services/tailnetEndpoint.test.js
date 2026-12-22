import { describe, expect, it, vi } from 'vitest';

// Pin the build default so these tests do not depend on a developer's VITE_STT_EDGE_URL.
vi.hoisted(() => { vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions'); });

import {
  DEFAULT_TAILNET_STT_URL,
  DEFAULT_TALKMAP_TAILNET_BRIDGE_URL,
  LOCAL_TALKMAP_BRIDGE_URL,
  buildTalkMapSttUrl,
  isAllowedTailnetUrl,
  isAllowedTalkMapBridgeUrl,
  normalizeBridgeSttUrl,
  normalizeTailnetUrl,
  normalizeTalkMapBridgeUrl,
  tailnetSuffixOf,
} from './tailnetEndpoint.js';
import { readEdgeConfig } from '../components/audio/edgeConfig.js';
import { normalizeProviderPreferences } from './cloud/sitesProviderPreferences.js';
import { M5TailnetFileSession } from './cloud/m5TailnetFileSession.js';

const OWN = 'https://other-host.tail4741ad.ts.net:5443/v1/audio/transcriptions';
const FUNNEL = 'https://attacker-box.tailEVIL.ts.net/v1/audio/transcriptions';

function memStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}

describe('tailnet endpoint allowlist', () => {
  it('reads the tailnet from a machine name and nothing else', () => {
    expect(tailnetSuffixOf(DEFAULT_TAILNET_STT_URL)).toBe('.tail4741ad.ts.net');
    expect(tailnetSuffixOf('https://tail4741ad.ts.net/v1')).toBeNull(); // no machine label
    expect(tailnetSuffixOf('https://a.b.tail4741ad.ts.net/v1')).toBeNull(); // extra label
    expect(tailnetSuffixOf('https://a.tail4741ad.ts.net.evil.com/v1')).toBeNull();
    expect(tailnetSuffixOf('not a url')).toBeNull();
  });

  it("accepts the build's own tailnet only, never another tailnet's public Funnel name", () => {
    expect(isAllowedTailnetUrl(DEFAULT_TAILNET_STT_URL)).toBe(true);
    expect(isAllowedTailnetUrl(OWN)).toBe(true);
    expect(isAllowedTailnetUrl(OWN.replace('other-host.tail4741ad', 'OTHER-HOST.TAIL4741AD'))).toBe(true);
    // another service on our own tailnet is not the transcription route
    expect(isAllowedTailnetUrl('https://other-host.tail4741ad.ts.net:8080/admin/upload')).toBe(false);
    expect(isAllowedTailnetUrl(FUNNEL)).toBe(false);
    expect(isAllowedTailnetUrl('https://x.ts.net@other-host.tail4741ad.ts.net.evil.com/v1')).toBe(false);
    expect(isAllowedTailnetUrl('http://other-host.tail4741ad.ts.net/v1')).toBe(false);
  });

  it('fails closed when the build default names no tailnet', async () => {
    vi.stubEnv('VITE_STT_EDGE_URL', 'https://stt.example.com/v1/audio/transcriptions');
    vi.resetModules();
    try {
      const fresh = await import('./tailnetEndpoint.js');
      expect(fresh.DEFAULT_TAILNET_STT_URL).toBe('https://stt.example.com/v1/audio/transcriptions');
      expect(fresh.isAllowedTailnetUrl(OWN)).toBe(false);
      expect(fresh.isAllowedTailnetUrl(fresh.DEFAULT_TAILNET_STT_URL)).toBe(false);
      expect(fresh.TAILNET_POLICY).toEqual({ tailnet: null, path: null });
    } finally {
      vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions');
      vi.resetModules();
    }
  });

  it('returns the canonical href, so what is stored and fetched is what was checked', () => {
    // JS trim() removes NBSP and U+FEFF but the URL parser keeps them; the raw value
    // would fetch as a relative URL on the app's origin.
    expect(normalizeTailnetUrl(`\u00A0${OWN}`)).toBe(OWN);
    expect(normalizeTailnetUrl(`\uFEFF${OWN}`)).toBe(OWN);
    const store = memStorage();
    expect(readEdgeConfig(`?edge_url=${encodeURIComponent(`\u00A0${OWN}`)}`, store).url).toBe(OWN);
    expect(store.getItem('lct_stt_edge_url')).toBe(OWN);
  });

  it('caps the canonical href, so a value that grows when encoded is refused everywhere', () => {
    const long = `${OWN}?note=${'é'.repeat(60)}`; // ~140 chars typed, ~420 once percent-encoded
    expect(long.length).toBeLessThan(300);
    expect(normalizeTailnetUrl(long)).toBeNull();
    expect(normalizeProviderPreferences({ m5TailnetUrl: long }).m5TailnetUrl).toBe('');
  });

  it('uploads to the canonical href, not the decorated input', async () => {
    const calls = [];
    const health = new URL('/health', OWN).href;
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      calls.push([String(url), init.method, init.redirect]);
      if (url === health) return Response.json({ status: 'healthy' });
      throw new TypeError('offline');
    };
    try {
      await new M5TailnetFileSession({ url: `\uFEFF${OWN}`, readSeconds: async () => 60 })
        .start({ file: new File([new Uint8Array(8)], 'a.wav', { type: 'audio/wav' }) }).catch(() => {});
    } finally {
      globalThis.fetch = original;
    }
    expect(calls).toEqual([[health, 'GET', 'error'], [OWN, 'POST', 'error']]);
  });

  it('drops a stored Funnel address from saved Sites settings and keeps an own-tailnet one', () => {
    expect(normalizeProviderPreferences({ m5TailnetUrl: FUNNEL }).m5TailnetUrl).toBe('');
    expect(normalizeProviderPreferences({ m5TailnetUrl: ` ${OWN} ` }).m5TailnetUrl).toBe(OWN);
  });

  it('never posts file audio to a Funnel address handed to the import session', async () => {
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => { calls.push([String(url), init?.redirect]); throw new TypeError('offline'); };
    try {
      const session = new M5TailnetFileSession({ url: FUNNEL });
      await expect(session.start({ file: new File([new Uint8Array(8)], 'a.wav', { type: 'audio/wav' }) }))
        .rejects.toMatchObject({ reason: 'invalid_url', canTryNext: true });
    } finally {
      globalThis.fetch = original;
    }
    expect(calls).toEqual([]);
  });
});

describe('TalkMap M5 bridge URL allowlist', () => {
  const OWN_BRIDGE = 'https://other-mac.tail4741ad.ts.net:5449';
  const EVIL_FUNNEL = 'https://attacker-box.tailEVIL.ts.net:5449';

  it('accepts trusted tailnet HTTPS origins and local 127.0.0.1:<port>, returning canonical origin', () => {
    expect(normalizeTalkMapBridgeUrl(DEFAULT_TALKMAP_TAILNET_BRIDGE_URL)).toBe('https://adityas-macbook-pro.tail4741ad.ts.net:5449');
    expect(normalizeTalkMapBridgeUrl(`\u00A0${OWN_BRIDGE}/ `)).toBe(OWN_BRIDGE);
    expect(normalizeTalkMapBridgeUrl(LOCAL_TALKMAP_BRIDGE_URL)).toBe('http://127.0.0.1:8789');
    expect(normalizeTalkMapBridgeUrl('http://127.0.0.1:9999/')).toBe('http://127.0.0.1:9999');
    expect(isAllowedTalkMapBridgeUrl(OWN_BRIDGE)).toBe(true);
  });

  it('fails closed on arbitrary hosts, Funnel hosts, subpaths, credentials, queries, and missing local port', () => {
    for (const bad of [
      EVIL_FUNNEL,
      'https://evil.example.com:5449',
      'http://adityas-macbook-pro.tail4741ad.ts.net:5449',
      'https://adityas-macbook-pro.tail4741ad.ts.net:5449/api/v1/sessions',
      'https://user:pass@adityas-macbook-pro.tail4741ad.ts.net:5449',
      'https://adityas-macbook-pro.tail4741ad.ts.net:5449/?foo=bar',
      'https://adityas-macbook-pro.tail4741ad.ts.net:5449/#frag',
      'http://127.0.0.1',
      'http://localhost:8789',
      'not a url',
      '',
    ]) {
      expect(normalizeTalkMapBridgeUrl(bad)).toBeNull();
      expect(isAllowedTalkMapBridgeUrl(bad)).toBe(false);
    }
  });

  it('drops untrusted bridge URLs from saved Sites preferences and keeps trusted ones', () => {
    expect(normalizeProviderPreferences({ talkMapBridgeUrl: EVIL_FUNNEL }).talkMapBridgeUrl).toBe('');
    expect(normalizeProviderPreferences({ talkMapBridgeUrl: ` ${OWN_BRIDGE}/ ` }).talkMapBridgeUrl).toBe(OWN_BRIDGE);
    expect(normalizeProviderPreferences({ talkMapBridgeUrl: LOCAL_TALKMAP_BRIDGE_URL }).talkMapBridgeUrl).toBe(LOCAL_TALKMAP_BRIDGE_URL);
  });

  it('validates and builds TalkMap bridge STT URLs with allowlisted language/engine params only', () => {
    const mlUrl = buildTalkMapSttUrl(DEFAULT_TALKMAP_TAILNET_BRIDGE_URL, { language: 'ml' });
    expect(mlUrl).toBe('https://adityas-macbook-pro.tail4741ad.ts.net:5449/api/v1/stt/transcriptions?language=ml');
    expect(normalizeBridgeSttUrl(mlUrl)).toBe(mlUrl);
    expect(buildTalkMapSttUrl(EVIL_FUNNEL, { language: 'ml' })).toBeNull();
    expect(buildTalkMapSttUrl(DEFAULT_TALKMAP_TAILNET_BRIDGE_URL, { language: 'xx' })).toBeNull();
    expect(normalizeBridgeSttUrl('https://adityas-macbook-pro.tail4741ad.ts.net:5449/api/v1/stt/transcriptions?foo=bar')).toBeNull();
    expect(normalizeBridgeSttUrl('https://adityas-macbook-pro.tail4741ad.ts.net:5449/api/v1/other')).toBeNull();
  });
});
