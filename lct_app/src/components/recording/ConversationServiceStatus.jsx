import { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Mic, Sparkles } from 'lucide-react';
import { getOrderedMapStatus, MAP_PROVIDERS } from '../../services/cloud/openRouterClient.js';
import MicLevelMeter from './MicLevelMeter.jsx';

const accountBalanceText = {
  available: 'Account balance checked: credit available.',
  exhausted: 'Account balance checked: no credit remains.',
  permission_required: 'Account balance check refused. OpenRouter requires management-key access.',
  unavailable: 'Account balance check could not finish. Check again to retry.',
};

// Red only for something that actually failed. "Available but not yet confirmed" is a quiet ring, not a warning.
const colors = { checking: 'bg-slate-300', ready: 'bg-emerald-500', idle: 'bg-white ring-1 ring-inset ring-slate-500', ownKey: 'bg-white ring-1 ring-inset ring-slate-500', uncertain: 'bg-amber-500', limited: 'bg-amber-500', paused: 'bg-amber-500', error: 'bg-rose-500', off: 'bg-slate-400' };
const headlines = { checking: 'Checking', ready: 'Working', idle: 'Available', ownKey: 'Available with your key', off: 'Switched off', limited: 'Not available right now', paused: 'Paused', error: 'Not reachable' };
// What a visitor can do, in plain words. The provider's own check stays under Details.
// One shared budget covers maps and live transcription, so a used-up or paused budget closes both together.
// The map sentences for those states therefore promise only audio recording, never a transcript.
const plain = {
  soniox: { checking: 'Checking live transcription.', idle: 'Live transcription is ready. It is confirmed once your first words arrive.', off: 'Live transcription is switched off on this site. You can still record audio.',
    limited: 'Live transcription has reached its shared limit. You can still record audio.', paused: 'Shared live transcription is paused on this Site. You can still record audio.', busy: 'Live transcription is busy. Try again in a minute.', stale: 'This check is out of date. Check again.', error: 'The check could not reach live transcription. You can still record audio.' },
  map: { checking: 'Checking map making.', idle: 'Maps can be made from your transcript.', ownKey: 'The Site\'s own key has reached its shared limit. A map request will use your own key, which is also in your provider order.',
    ownKeyPaused: 'Shared map making is paused on this Site. A map request will use your own key, which is also in your provider order.', off: 'Map making is switched off on this site.',
    limited: 'Map making has reached its shared limit. You can still record audio.', paused: 'Shared map making is paused on this Site. You can still record audio.', busy: 'Map making is busy. Try again in a minute.', stale: 'This check is out of date. Check again.', error: 'The check could not reach map making. Recording and the transcript still work.' },
};
// The Site's own key is at a shared limit, or shared calls are paused. The shared budget does not apply to a
// route on the visitor's own key, so the order's own status says whether a map request would still be served
// (it would not at the attempt limit, which applies to every route, or on a Site that does not accept
// personal keys).
async function ownKeyWouldServe(health, routes, signal) {
  if (!routes || !health.enabled || !['exhausted', 'paused'].includes(health.capacity)) return false;
  try { return (await getOrderedMapStatus(signal, routes)).available === true; }
  catch { return false; } // Not known: the indicator keeps describing the Site's own key.
}

function formatDuration(ms) {
  if (!Number.isFinite(ms)) return null;
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function formatUsd(costUsd) {
  if (!Number.isFinite(costUsd)) return null;
  if (costUsd === 0) return '$0.00';
  return costUsd < 0.01 ? `$${costUsd.toFixed(4)}` : `$${costUsd.toFixed(3)}`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function TelemetryRows({ service, metrics }) {
  if (!metrics) return null;
  const isVoice = service === 'soniox' || service === 'm5_tailnet' || service === 'talkmap_mac';
  const rows = [];
  if (isVoice) {
    if (metrics.provider) {
      const providerLabel = metrics.provider === 'm5_tailnet'
        ? 'M5 Tailnet'
        : metrics.provider === 'talkmap_mac'
          ? 'TalkMap Mac'
          : 'Soniox';
      rows.push(['Provider', providerLabel]);
    }
    if (Number.isFinite(metrics.ttftMs)) rows.push(['TTFT', formatDuration(metrics.ttftMs)]);
    if (Number.isFinite(metrics.lastLatencyMs)) rows.push(['Chunk latency', formatDuration(metrics.lastLatencyMs)]);
    if (metrics.words > 0) rows.push(['Words', `${metrics.words.toLocaleString()}${metrics.speakers ? ` · ${metrics.speakers} spk` : ''}`]);
    if (Number.isFinite(metrics.wpm)) rows.push(['Pace', `${metrics.wpm} wpm`]);
    if (Number.isFinite(metrics.lastWordAt)) {
      const ago = Math.max(0, Math.round((Date.now() - metrics.lastWordAt) / 1000));
      rows.push(['Last word', ago === 0 ? 'just now' : `${ago} s ago`]);
    }
    if (Number.isFinite(metrics.audioSeconds) || Number.isFinite(metrics.audioBytes)) {
      const parts = [
        Number.isFinite(metrics.audioSeconds) ? `${metrics.audioSeconds} s` : '',
        formatBytes(metrics.audioBytes) || '',
      ].filter(Boolean);
      if (parts.length) rows.push(['Audio', parts.join(' · ')]);
    }
    if (Number.isFinite(metrics.costUsd)) rows.push(['Est. cost', formatUsd(metrics.costUsd)]);
  } else {
    if (metrics.model) rows.push(['Model', metrics.model]);
    if (metrics.wordsReady > 0) rows.push(['Confirmed', `${metrics.wordsReady.toLocaleString()} words`]);
    if (Number.isFinite(metrics.lastLatencyMs)) rows.push(['Last run', formatDuration(metrics.lastLatencyMs)]);
    if (Number.isFinite(metrics.tokensPerSec)) rows.push(['Speed', `${metrics.tokensPerSec} tok/s`]);
    if (metrics.inputTokens || metrics.outputTokens) {
      rows.push(['Tokens', `${(metrics.inputTokens ?? 0).toLocaleString()} in / ${(metrics.outputTokens ?? 0).toLocaleString()} out`]);
    }
    if (metrics.runs) rows.push(['Runs', String(metrics.runs)]);
    if (Number.isFinite(metrics.costUsd)) rows.push(['Session cost', formatUsd(metrics.costUsd)]);
    if (Number.isFinite(metrics.sevenDayCostUsd)) rows.push(['7-day total', formatUsd(metrics.sevenDayCostUsd)]);
  }
  if (!rows.length) return null;
  return <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[11px] tabular-nums">
    {rows.map(([k, v]) => <div key={k} className="contents">
      <dt className="text-slate-400">{k}</dt>
      <dd className="truncate text-right font-medium text-slate-700" title={v}>{v}</dd>
    </div>)}
  </dl>;
}
TelemetryRows.propTypes = { service: PropTypes.string.isRequired, metrics: PropTypes.object };

// One provider's public check, repeated every minute while the page is visible. `skip` is for a provider
// that has no public check (a personal key, or the M5).
function useServiceCheck(service, { skip = false, revision = 0, ownKeyRoutes = null } = {}) {
  const [check, setCheck] = useState(null), [now, setNow] = useState(Date.now());
  // The visitor's provider order, given only when it holds a route on their own key. The check reads the
  // latest one, and runs again when what the order contains changes (saved keys are read after the page loads).
  const routesNow = useRef(ownKeyRoutes); routesNow.current = ownKeyRoutes;
  const routesKey = ownKeyRoutes ? ownKeyRoutes.map(route => `${route.backend}:${route.model || ''}:${route.key ? 'own' : 'site'}`).join('|') : '';
  useEffect(() => {
    let alive = true, pending;
    setCheck(null);
    if (skip) return undefined;
    async function refresh() {
      if (document.visibilityState === 'hidden' || pending) return;
      const controller = new AbortController(); pending = controller;
      const deadline = setTimeout(() => controller.abort(), 8000);
      try {
        let rejectAbort;
        const stopped = new Promise((_, reject) => { rejectAbort = () => reject(new Error('Check stopped')); controller.signal.addEventListener('abort', rejectAbort, { once: true }); });
        let response, value, ownKeyServes;
        try {
          [response, value] = await Promise.race([(async () => { const res = await fetch(`/api/cloud/health/${service}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal }); return [res, await res.json()]; })(), stopped]);
          if (!response.ok || value.service !== service || typeof value.enabled !== 'boolean' || typeof value.reachable !== 'boolean' || !Number.isFinite(value.checked_at)) throw new Error('Unusable health response');
          // A second read that hangs or fails must not cost the health answer already in hand.
          ownKeyServes = await Promise.race([ownKeyWouldServe(value, routesNow.current, controller.signal), stopped]).catch(() => false);
        }
        finally { controller.signal.removeEventListener('abort', rejectAbort); }
        if (alive) setCheck({ ...value, ownKeyServes, receivedAt: Date.now() });
      } catch { if (alive && !controller.signal.aborted) setCheck({ service, enabled: true, reachable: false, detail: 'Connection check failed. Try again.', checked_at: Date.now(), receivedAt: Date.now() });
        else if (alive) setCheck({ service, enabled: true, reachable: false, detail: 'Connection check timed out. Try again.', checked_at: Date.now(), receivedAt: Date.now() }); }
      finally { clearTimeout(deadline); pending = null; }
    }
    void refresh();
    const timer = setInterval(() => { setNow(Date.now()); void refresh(); }, 60_000);
    const visible = () => { setNow(Date.now()); void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { alive = false; pending?.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [service, revision, skip, routesKey]);
  return { check, now };
}

const exhausted = check => check?.capacity === 'exhausted' || check?.allowance === 'exhausted';
// The Site paused shared calls on purpose (its shared budget cannot be read).
const sharedPaused = check => check?.capacity === 'paused';

// Keeps asking about Soniox while the indicator shows another provider, so the page still learns when
// Soniox's shared limit is reached or shared calls are paused, and when that lifts. The indicator only
// checks the provider it shows; without this, a page that had moved to the M5 at the limit stayed there until it was reloaded, and a
// page with the M5 first never learned that its Soniox fallback was closed.
function SonioxLimitWatch({ onState }) {
  const { check } = useServiceCheck('soniox');
  const current = check?.service === 'soniox' ? check : null;
  const state = !current ? null : current.enabled && exhausted(current) ? 'limited' : current.enabled && sharedPaused(current) ? 'paused' : 'idle';
  useEffect(() => { if (state) onState?.(state); }, [state, onState]);
  return null;
}
SonioxLimitWatch.propTypes = { onState: PropTypes.func };

function ServiceIndicator({ service, label, Icon, evidence, personal, metrics, micStream, onMicSilentChange, onState, ownKeyRoutes = null }) {
  const [open, setOpen] = useState(false), [revision, setRevision] = useState(0);
  const [micSilent, setMicSilent] = useState(false);
  const reportMicSilent = useCallback(value => { setMicSilent(value); onMicSilentChange?.(value); }, [onMicSilentChange]);
  const micLabel = micStream?.getAudioTracks?.()[0]?.label || '';
  const isLocalM5 = service === 'm5_tailnet' || service === 'm5_ollama' || service === 'talkmap_mac';
  const { check, now } = useServiceCheck(service, { skip: Boolean(personal) || isLocalM5, revision, ownKeyRoutes });
  const current = check?.service === service ? check : null;
  const result = evidence?.service === service && Date.now() - evidence.at < 120_000 ? evidence : null;
  const stale = current && now - current.receivedAt > 120_000;
  const failed = result?.ok === false;
  // Soniox keys may lack permission to list models; that says nothing about transcription.
  const listingOnly = current?.probe === 'model_listing' && current?.access === 'permission_denied';
  const verified = result?.ok === true && (!current || current.receivedAt < result.at || (current.enabled && (current.capacity === 'busy' || (current.available && (current.reachable || listingOnly) && current.allowance !== 'exhausted'))));
  const limited = exhausted(current);
  // The check did reach the service, so this is its own state and never "Not reachable".
  const paused = sharedPaused(current);
  // The Site's own key is at a shared limit or paused, but the order's status says a map request would be
  // served by the visitor's own key. "Not available right now" and "Paused" would be untrue then. Like
  // "Available", this is a claim that something works, so an out-of-date check does not make it.
  const ownKey = (limited || paused) && current?.ownKeyServes === true;
  const state = failed ? 'error' : verified ? 'ready' : (isLocalM5 || personal) ? 'idle' : !current ? 'checking' : !current.enabled ? 'off' : limited && !ownKey ? 'limited' : paused && !ownKey ? 'paused' : stale || current.capacity === 'busy' ? 'uncertain' : ownKey ? 'ownKey' : !current.available || (!current.reachable && !listingOnly) ? 'error' : 'idle';
  const busy = state === 'uncertain' && !stale;
  // The page uses this to stop promising a transcript once the shared limit is reached or shared calls
  // are paused. A failed attempt says nothing about either, so an "exhausted" or "paused" check is reported
  // even while the headline still describes that failure. A newer successful attempt (ready) does outrank it.
  const reported = !verified && current?.enabled && limited ? 'limited' : !verified && current?.enabled && paused ? 'paused' : state;
  useEffect(() => { onState?.(reported); }, [reported, onState]);
  const headline = failed ? 'Last attempt failed' : isLocalM5 && !verified ? (service === 'm5_ollama' ? 'M5 Ollama selected' : service === 'talkmap_mac' ? 'TalkMap Mac selected' : 'M5 Tailnet selected') : personal && !verified ? 'Personal key set' : state === 'uncertain' ? (busy ? 'Busy' : 'Check is out of date') : headlines[state];
  const copy = plain[service === 'soniox' || isLocalM5 ? 'soniox' : 'map'];
  const summary = failed || verified ? result.detail || (failed ? 'The last attempt did not finish.' : 'Working this session.') : isLocalM5 ? (service === 'm5_ollama' ? 'Local map generation on your M5 Mac over Tailscale ($0.00). Configure the M5 Bridge URL and token in Settings.' : service === 'talkmap_mac' ? 'On-device audio capture and live transcription via TalkMap Mac helper ($0.00).' : 'Live transcription in 6-second parts on your M5 server ($0.00). It is checked when you start; if it cannot be reached, nothing is sent to it.') : personal ? 'Check this key from Providers in Settings.' : copy[state === 'uncertain' ? (busy ? 'busy' : 'stale') : state === 'ownKey' && paused ? 'ownKeyPaused' : state];
  return <div className="relative" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onFocus={() => setOpen(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }} onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>
    <button type="button" aria-label={`${label}: ${headline}${micSilent ? '. No sound is reaching the microphone' : ''}`} aria-expanded={open} aria-controls={`status-${service}`} onClick={() => setOpen(true)} className="flex h-11 w-8 flex-col items-center justify-center gap-1 rounded-lg text-slate-500 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-slate-700"><Icon size={15} aria-hidden="true" /><MicLevelMeter stream={micStream || null} onSilentChange={reportMicSilent} /><span aria-hidden="true" className={`h-2 w-2 rounded-full ${colors[state]}`} /></button>
    {open && <div id={`status-${service}`} className="absolute bottom-full left-0 z-[70] w-64 max-w-[calc(100vw-3rem)] rounded-xl border border-slate-200 bg-white p-4 text-xs leading-5 text-slate-600 shadow-lg">
      <p className="font-medium text-slate-800">{label}: {headline}</p>
      <p className="break-words">{summary}</p>
      {/* A personal key has no Site check and so no Details to hold this. */}
      {!current && result?.detail && !failed && !verified && <p className="break-words">This session: {result.detail}</p>}
      {micStream && <p className="mt-2 border-t border-slate-100 pt-2">{micLabel ? <>Input: <span className="font-medium text-slate-700">{micLabel}</span></> : 'Microphone is open.'}
        {micSilent && <span className="mt-1 block text-amber-800">No sound is reaching this input. Check that it is the microphone you mean to use and that it is not muted.</span>}</p>}
      <TelemetryRows service={service} metrics={metrics} />
      {current && <details className="mt-2 text-slate-500"><summary className="cursor-pointer">Details</summary>
        <p>{service === 'soniox' ? 'Soniox' : MAP_PROVIDERS[service]?.name || service} check: {current.detail}</p>
        {Number.isFinite(current.latency_ms) && <p>API check: {current.latency_ms} ms</p>}
        <p>Checked {new Date(current.checked_at).toLocaleTimeString()}</p>
        {current.allowance === 'key_available' && <p>Key allowance available.</p>}
        {service === 'openrouter' && current.account_balance && <p>{accountBalanceText[current.account_balance] || accountBalanceText.unavailable}</p>}
        {current.allowance === 'unknown' && !current.account_balance && !paused && <p>Credit balance unavailable to this check.</p>}
        {result?.detail && !failed && !verified && <p className="break-words">This session: {result.detail}</p>}
      </details>}
      {!personal && !isLocalM5 && <button className="mt-2 min-h-11 underline underline-offset-4" onClick={() => { setRevision(v => v + 1); }}>Check again</button>}
    </div>}
  </div>;
}
ServiceIndicator.propTypes = { service: PropTypes.string.isRequired, label: PropTypes.string.isRequired, Icon: PropTypes.elementType.isRequired, evidence: PropTypes.object, personal: PropTypes.bool, metrics: PropTypes.object, micStream: PropTypes.object, onMicSilentChange: PropTypes.func, onState: PropTypes.func, ownKeyRoutes: PropTypes.array };
export default function ConversationServiceStatus({ backend, voiceService = 'soniox', voice, inference, voiceMetrics, mapMetrics, personalVoice, personalInference, micStream, onMicSilentChange, onVoiceState, mapOwnKeyRoutes = null, watchSoniox = false }) {
  return <div aria-label="Service status" className="flex shrink-0 items-center gap-1">{watchSoniox && voiceService !== 'soniox' && <SonioxLimitWatch onState={onVoiceState} />}<ServiceIndicator service={voiceService} label="Live transcription" Icon={Mic} evidence={voice} personal={personalVoice} metrics={voiceMetrics} micStream={micStream} onMicSilentChange={onMicSilentChange} onState={voiceService === "soniox" ? onVoiceState : undefined} /><ServiceIndicator service={backend} label="Map making" Icon={Sparkles} evidence={inference} personal={personalInference} metrics={mapMetrics} ownKeyRoutes={mapOwnKeyRoutes} /></div>;
}
ConversationServiceStatus.propTypes = { backend: PropTypes.string.isRequired, voiceService: PropTypes.string, voice: PropTypes.object, inference: PropTypes.object, voiceMetrics: PropTypes.object, mapMetrics: PropTypes.object, personalVoice: PropTypes.bool, personalInference: PropTypes.bool, micStream: PropTypes.object, onMicSilentChange: PropTypes.func, onVoiceState: PropTypes.func, mapOwnKeyRoutes: PropTypes.array, watchSoniox: PropTypes.bool };
