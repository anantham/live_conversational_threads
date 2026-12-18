import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useSitesRuntime } from '../../contexts/SitesRuntimeContext';
import {
  DEFAULT_TALKMAP_TAILNET_BRIDGE_URL,
  TAILNET_POLICY,
  normalizeTalkMapBridgeUrl,
} from '../../services/tailnetEndpoint';
import { TALKMAP_BRIDGE_CREDENTIAL_ID, validPersonalKey } from '../../services/cloud/sitesProviderPreferences';
import {
  fetchTalkMapLlmModels,
  fetchTalkMapSttStatus,
  probeTalkMapBridge,
} from '../../services/cloud/talkMapLocalLiveSession';

const input = 'min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-slate-500 focus:outline-none';
const button = 'min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-35';

const STATUS_BADGE = {
  connected: {
    label: 'M5 Connected',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  token_required: {
    label: 'Token Required',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  offline: {
    label: 'M5 Offline / Tailscale Disconnected',
    className: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  invalid_url: {
    label: 'Invalid URL',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
  },
};

export default function M5BridgeSettingsCard({ onOllamaModels }) {
  const { preferences, save, keys, credentialsReady, setKey } = useSitesRuntime();
  const [urlDraft, setUrlDraft] = useState(null);
  const [urlInvalid, setUrlInvalid] = useState(false);
  const [tokenDraft, setTokenDraft] = useState('');
  const [tokenWorking, setTokenWorking] = useState(false);
  const [tokenFeedback, setTokenFeedback] = useState('');
  const [probe, setProbe] = useState({ testing: false, result: null, llm: null, stt: null });
  const probeRun = useRef(0);

  const savedUrl = preferences.talkMapBridgeUrl || '';
  const shownUrl = urlDraft ?? (savedUrl || DEFAULT_TALKMAP_TAILNET_BRIDGE_URL);
  const savedOrigin = normalizeTalkMapBridgeUrl(savedUrl || DEFAULT_TALKMAP_TAILNET_BRIDGE_URL);
  const draftMatches = savedOrigin && normalizeTalkMapBridgeUrl(shownUrl.trim() || DEFAULT_TALKMAP_TAILNET_BRIDGE_URL) === savedOrigin;
  const savedToken = keys[TALKMAP_BRIDGE_CREDENTIAL_ID] || '';

  useEffect(() => {
    probeRun.current += 1;
    setProbe({ testing: false, result: null, llm: null, stt: null });
  }, [savedUrl, savedToken]);

  useEffect(() => {
    setTokenDraft('');
    setTokenFeedback('');
  }, [savedOrigin]);

  async function handleSaveToken(event) {
    event.preventDefault();
    const trimmed = tokenDraft.trim();
    if (!draftMatches || !validPersonalKey(trimmed) || tokenWorking) return;
    setTokenWorking(true);
    setTokenFeedback('');
    try {
      await setKey(TALKMAP_BRIDGE_CREDENTIAL_ID, trimmed);
      setTokenDraft('');
      setTokenFeedback('M5 Bridge token saved in this browser.');
    } catch (err) {
      setTokenFeedback(err?.message || 'Could not save the M5 Bridge token.');
    } finally {
      setTokenWorking(false);
    }
  }

  async function handleRemoveToken() {
    if (tokenWorking) return;
    setTokenWorking(true);
    setTokenFeedback('');
    try {
      await setKey(TALKMAP_BRIDGE_CREDENTIAL_ID, '');
      setTokenFeedback('M5 Bridge token removed.');
    } catch (err) {
      setTokenFeedback(err?.message || 'Could not remove the M5 Bridge token.');
    } finally {
      setTokenWorking(false);
    }
  }

  async function handleTestConnection() {
    const trimmed = shownUrl.trim();
    const endpoint = trimmed ? normalizeTalkMapBridgeUrl(trimmed) : normalizeTalkMapBridgeUrl(DEFAULT_TALKMAP_TAILNET_BRIDGE_URL);
    if (!endpoint) {
      setUrlInvalid(true);
      setProbe({ testing: false, result: { ok: false, status: 'invalid_url', message: 'Not saved.' }, llm: null, stt: null });
      return;
    }
    setUrlInvalid(false);
    if (trimmed) {
      save({ talkMapBridgeUrl: endpoint });
      setUrlDraft(null);
    }
    const run = ++probeRun.current;
    setProbe({ testing: true, result: null, llm: null, stt: null });
    const token = endpoint === savedOrigin ? savedToken : '';
    const result = await probeTalkMapBridge({
      url: endpoint,
      token,
      fallbackToLocal: false,
    });
    if (run !== probeRun.current) return;
    let llm = null;
    let stt = null;
    if (result.ok && result.authenticated) {
      [llm, stt] = await Promise.all([
        fetchTalkMapLlmModels({ url: result.url, token }),
        fetchTalkMapSttStatus({ url: result.url, token }),
      ]);
      if (run !== probeRun.current) return;
      if (llm?.ok && Array.isArray(llm.models)) {
        onOllamaModels?.(llm.models, llm.defaultModel || result.defaultModel || '');
      }
    }
    setProbe({ testing: false, result, llm, stt });
  }

  const badge = probe.result ? STATUS_BADGE[probe.result.status] || STATUS_BADGE.offline : null;

  return (
    <section id="m5-bridge" className="scroll-mt-5 space-y-3">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-lg font-semibold text-slate-900">M5 Tailscale Bridge</h3>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">
            Connect to TalkMap on your M5 Mac over Tailscale for shared library sync, audio playback, local Ollama maps, and Malayalam / Manglish (SraVaani) speech-to-text.
          </p>
        </div>
        {badge && (
          <span
            role="status"
            className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${badge.className}`}
          >
            {badge.label}
          </span>
        )}
      </header>

      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="space-y-1.5">
          <label className="grid gap-1 text-xs font-medium text-slate-600">
            M5 Bridge URL ({TAILNET_POLICY.tailnet ? `HTTPS on ${TAILNET_POLICY.tailnet}` : 'trusted tailnet HTTPS'} or http://127.0.0.1:&lt;port&gt;)
            <div className="flex flex-wrap gap-2">
              <input
                className={`${input} flex-1 min-w-[16rem]`}
                value={shownUrl}
                placeholder={DEFAULT_TALKMAP_TAILNET_BRIDGE_URL}
                aria-invalid={urlInvalid || undefined}
                aria-describedby={urlInvalid ? 'm5-bridge-url-error' : undefined}
                onChange={event => {
                  setUrlDraft(event.target.value);
                  setUrlInvalid(false);
                  probeRun.current += 1;
                  if (probe.result || probe.testing) setProbe({ testing: false, result: null, llm: null, stt: null });
                }}
                onBlur={event => {
                  const val = event.target.value.trim();
                  if (!val) {
                    save({ talkMapBridgeUrl: '' });
                    setUrlInvalid(false);
                    setUrlDraft(null);
                    return;
                  }
                  const normalized = normalizeTalkMapBridgeUrl(val);
                  if (normalized) {
                    save({ talkMapBridgeUrl: normalized });
                    setUrlInvalid(false);
                    setUrlDraft(null);
                  } else {
                    setUrlInvalid(true);
                  }
                }}
              />
              <button
                type="button"
                className={button}
                disabled={probe.testing}
                onClick={() => void handleTestConnection()}
              >
                {probe.testing ? 'Testing…' : 'Test M5 connection'}
              </button>
            </div>
          </label>
          {urlInvalid && (
            <p id="m5-bridge-url-error" role="alert" className="text-xs text-rose-700">
              Not saved. Use an HTTPS address on {TAILNET_POLICY.tailnet || 'your configured tailnet'} (without a path) or http://127.0.0.1:&lt;port&gt;.
            </p>
          )}
          {probe.result && probe.result.status !== 'invalid_url' && (
            <div role="status" className="space-y-1 text-xs text-slate-600">
              <p className={probe.result.status === 'connected' ? 'text-emerald-700' : probe.result.status === 'token_required' ? 'text-amber-800' : 'text-slate-600'}>
                {probe.result.status === 'connected'
                  ? `M5 Connected${probe.result.version ? ` · TalkMap v${probe.result.version}` : ''}${Number.isFinite(probe.result.latencyMs) ? ` (${probe.result.latencyMs} ms)` : ''}`
                  : probe.result.status === 'token_required'
                    ? 'Token Required — TalkMap answered over Tailscale, but needs your M5 Bridge Bearer token.'
                    : 'M5 Offline / Tailscale Disconnected — browser recordings remain saved locally.'}
              </p>
              {probe.llm?.ok && (
                <p className="text-slate-500">
                  M5 Ollama: {probe.llm.defaultModel || probe.llm.models[0]?.id || 'ready'}
                  {probe.llm.models.length > 1 ? ` (${probe.llm.models.length} models available)` : ''}
                </p>
              )}
              {probe.stt?.ok && (
                <p className="text-slate-500">
                  M5 STT: FluidAudio {probe.stt.engines?.fluidaudio?.ready ? 'ready' : 'unavailable'} · SraVaani (ml/manglish) {probe.stt.engines?.sravaani?.ready ? 'ready' : 'unavailable'}
                </p>
              )}
            </div>
          )}
        </div>

        <form onSubmit={event => void handleSaveToken(event)} className="space-y-2 border-t border-slate-100 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span className="font-medium text-slate-800">
              M5 Bridge Bearer token · {savedToken ? 'Saved in this browser' : 'Not set'}
            </span>
            {savedToken && (
              <button
                type="button"
                className="text-xs text-rose-700 underline underline-offset-2 disabled:opacity-40"
                disabled={tokenWorking}
                onClick={() => void handleRemoveToken()}
              >
                Remove token
              </button>
            )}
          </div>
          <label className="grid gap-1 text-xs text-slate-600">
            M5 Bridge token
            <div className="flex flex-wrap gap-2">
              <input
                type="password"
                autoComplete="new-password"
                className={`${input} flex-1 min-w-[16rem]`}
                value={tokenDraft}
                maxLength={512}
                placeholder={savedToken ? 'Enter a replacement Bearer token' : 'Paste your TalkMap M5 Bearer token'}
                onChange={event => setTokenDraft(event.target.value)}
              />
              <button
                type="submit"
                className={button}
                disabled={!draftMatches || !credentialsReady || tokenWorking || !validPersonalKey(tokenDraft.trim()) || tokenDraft.trim() === savedToken}
              >
                Save token
              </button>
            </div>
          </label>
          {tokenFeedback && <p role="status" className="text-xs text-slate-600">{tokenFeedback}</p>}
        </form>
      </div>
    </section>
  );
}

M5BridgeSettingsCard.propTypes = {
  onOllamaModels: PropTypes.func,
};
