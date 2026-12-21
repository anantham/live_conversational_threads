import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { ArrowDown, ArrowUp, GripVertical, Trash2 } from 'lucide-react';
import { useSitesRuntime } from '../../contexts/SitesRuntimeContext';
import { useTailnetDefault } from '../../hooks/useTailnetDefault';
import ProviderKeyForm from './ProviderKeyForm';
import M5BridgeSettingsCard from './M5BridgeSettingsCard';
import { MAP_PROVIDERS } from '../../services/cloud/openRouterClient';
import { ANTHROPIC_PRICING_URL, anthropicModelPriceLabel } from '../../services/cloud/anthropicModelPrices';
import { CLOUD_MAP_PROVIDER_IDS, MAP_PROVIDER_IDS, MAX_MAP_ROUTES, SPEECH_PROVIDERS, TALKMAP_BRIDGE_CREDENTIAL_ID, enableSpeechProvider, liveSpeechPlan, validModelId } from '../../services/cloud/sitesProviderPreferences';
import { DEFAULT_M5_TAILNET_URL, probeM5TailnetEndpoint } from '../../services/cloud/m5TailnetFileSession';
import { tailnetHealthUrl } from '../../services/cloud/tailnetReach';
import { TAILNET_POLICY, normalizeTailnetUrl } from '../../services/tailnetEndpoint';

const speechGroup = {
  title: 'Speech-to-text',
  intro: 'Drag to set the order. Audio files try the enabled providers from top to bottom, except Soniox, which takes live recordings only.',
  providers: SPEECH_PROVIDERS,
};

// What a live recording will do with this order, from the same rule the recording page uses
// (liveSpeechPlan), so this sentence cannot promise a provider that Start would not use.
function liveRecordingSentence(order) {
  const plan = liveSpeechPlan(order);
  const name = id => SPEECH_PROVIDERS[id].name;
  if (!plan.provider) return 'Live recording saves audio only: none of the enabled providers can transcribe live.';
  if (plan.sonioxFallback) return `Live recording uses ${name('m5_tailnet')}, or ${name('soniox')} if that server cannot be reached when you start.`;
  if (plan.m5WhenSonioxClosed) return `Live recording uses ${name('soniox')}, or ${name('m5_tailnet')} whenever ${name('soniox')} is unavailable.`;
  return `Live recording uses ${name(plan.provider)}.`;
}

// Where the order below comes from, so a device that does not use the M5 says why. It claims only what is known:
// a server that was not reached may be down, elsewhere, or never asked.
function speechOrderSentence({ automatic, state, blocked }, customHost) {
  if (!automatic) return 'You chose this order.';
  if (state === 'off') return 'Default order.';
  if (state === 'reachable') return 'Default order. M5 Tailnet STT is first: this device is on your tailnet.';
  if (state === 'unknown') return 'Default order. Checking whether the M5 Tailnet STT server answers this device.';
  const where = customHost ? ` at ${customHost}, the address saved in this browser` : '';
  return `Default order. M5 Tailnet STT comes first on a device that can reach its server${where}. This one could not.${blocked
    ? ' This browser blocks local network access for this site; if this device is on your tailnet, allow it in the site settings.' : ''}`;
}
const input = 'min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-slate-500 focus:outline-none';
const button = 'min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-35';
const iconBtn = 'inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-30';
const CUSTOM_MODEL = '__custom__';

function reorderList(list, fromIndex, toIndex) {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= list.length || toIndex >= list.length) {
    return list;
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

function rankBadgeClass(index) {
  return index === 0
    ? 'inline-flex items-center rounded-full bg-slate-900 px-2.5 py-0.5 text-[11px] font-medium text-white'
    : 'inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600';
}

function modelsForProvider(backend, catalogs) {
  return catalogs[backend] || [];
}

function modelOptionLabel(backend, { id, label }) {
  const price = backend === 'anthropic' ? anthropicModelPriceLabel(id) : '';
  if (price) return `${label} · ${price}`;
  return label === id ? id : `${label} (${id})`;
}

function SpeechOrder() {
  const { preferences, save, keys, keyFor } = useSitesRuntime();
  const speechDefault = useTailnetDefault();
  const [m5Draft, setM5Draft] = useState(null);
  const [m5Probe, setM5Probe] = useState({ testing: false, result: null });
  const [m5Invalid, setM5Invalid] = useState(false);
  const probeRun = useRef(0);
  const [dragIndex, setDragIndex] = useState(null);
  const dragId = useRef(null);
  const [overIndex, setOverIndex] = useState(null);
  // While a row is dragged or the address is being edited, an answer about the tailnet must not move the rows or
  // take the field away: the list keeps the order it had when that began.
  const [editingAddress, setEditingAddress] = useState(false);
  const settled = useRef(preferences.speech);
  if (!speechDefault?.automatic || (dragIndex === null && !editingAddress)) settled.current = preferences.speech;
  const order = settled.current;
  // Until the first answer it is not known what this list starts from, so it cannot be changed yet.
  const undecided = Boolean(speechDefault?.automatic && speechDefault.state === 'unknown');
  const customHost = preferences.m5TailnetUrl && tailnetHealthUrl(preferences.m5TailnetUrl) !== tailnetHealthUrl()
    ? new URL(preferences.m5TailnetUrl).host : '';
  const ids = [...order, ...Object.keys(speechGroup.providers).filter(id => !order.includes(id))];
  const m5Url = m5Draft ?? (preferences.m5TailnetUrl || DEFAULT_M5_TAILNET_URL);

  // A test result describes the address it tested. When the saved address changes underneath it (another
  // tab saved a different one), the result is dropped, as it is when the field is edited here.
  const testedUrl = useRef(preferences.m5TailnetUrl);
  useEffect(() => {
    if (testedUrl.current === preferences.m5TailnetUrl) return;
    testedUrl.current = preferences.m5TailnetUrl;
    probeRun.current += 1;
    setM5Probe({ testing: false, result: null });
  }, [preferences.m5TailnetUrl]);

  function move(id, direction) {
    const index = order.indexOf(id), next = reorderList(order, index, index + direction);
    if (next !== order) save({ speech: next });
  }

  // Only a drag that began on a row of this list counts. The drag data is never read back: text dropped
  // on a field inside a row, or a row dragged over from the other list, must not reorder anything here.
  function handleDrop(targetIndex) {
    // A drop that moves nothing chooses nothing.
    const next = reorderList(order, order.indexOf(dragId.current), targetIndex);
    if (next !== order) save({ speech: next });
    dragId.current = null;
    setDragIndex(null);
    setOverIndex(null);
  }

  // Pointing the M5 at another server is a choice about it, so the order on screen is kept as chosen. Left on
  // the default, a mistyped address would not answer, and the M5 row would drop out along with its address field.
  function saveAddress(endpoint) {
    testedUrl.current = endpoint; // saved from here, so the effect above leaves a running test alone
    const same = tailnetHealthUrl(endpoint) === tailnetHealthUrl(preferences.m5TailnetUrl);
    save({ m5TailnetUrl: endpoint, ...(same ? {} : { speech: order }) });
  }

  async function handleTestM5() {
    const trimmed = m5Url.trim();
    const endpoint = trimmed ? normalizeTailnetUrl(trimmed) : '';
    if (endpoint === null) {
      setM5Invalid(true);
      return;
    }
    saveAddress(endpoint);
    const run = ++probeRun.current;
    setM5Probe({ testing: true, result: null });
    // Only a key saved for this address may be sent to it.
    const result = await probeM5TailnetEndpoint(endpoint, { token: keyFor ? keyFor('m5_tailnet', endpoint || DEFAULT_M5_TAILNET_URL) : '' });
    // If the address was edited while this ran, the answer is about a different address: drop it.
    if (run === probeRun.current) setM5Probe({ testing: false, result });
  }

  return <section id="speech-to-text" className="scroll-mt-5 space-y-3">
    <header>
      <h3 className="text-lg font-semibold text-slate-900">{speechGroup.title}</h3>
      <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">{speechGroup.intro}</p>
      <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">{liveRecordingSentence(order)}</p>
      {speechDefault && <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">{speechOrderSentence(speechDefault, customHost)}{!speechDefault.automatic && <>{' '}
        <button type="button" className="underline underline-offset-2" onClick={() => save({ speech: ['soniox'], speechChosen: false })}>Use the default order</button></>}
        {speechDefault.automatic && customHost && speechDefault.state === 'unreachable' && <>{' '}
        <button type="button" className="underline underline-offset-2" onClick={() => save({ m5TailnetUrl: '' })}>Use the default address</button></>}</p>}
    </header>
    <ol className="space-y-2.5">
      {ids.map(id => {
        const index = order.indexOf(id);
        const enabled = index >= 0;
        const { name, detail } = speechGroup.providers[id];
        const isDragging = enabled && dragIndex === index;
        const isOver = enabled && overIndex === index && dragIndex !== null && dragIndex !== index;
        return <li
          key={id}
          draggable={enabled && order.length > 1 && !undecided}
          onDragStart={event => {
            if (!enabled) return;
            dragId.current = id;
            setDragIndex(index);
            event.dataTransfer?.setData('application/x-lct-provider-row', String(index));
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={event => {
            if (!enabled || (dragId.current === null && dragIndex === null)) return;
            event.preventDefault();
            if (overIndex !== index) setOverIndex(index);
          }}
          onDragLeave={event => { if (overIndex === index && !event.currentTarget.contains(event.relatedTarget)) setOverIndex(null); }}
          onDrop={event => {
            if (!enabled || dragId.current === null) return;
            event.preventDefault();
            handleDrop(index);
          }}
          onDragEnd={() => { dragId.current = null; setDragIndex(null); setOverIndex(null); }}
          className={`space-y-2.5 rounded-xl border p-4 transition ${
            enabled
              ? 'border-slate-200 bg-white shadow-xs'
              : 'border-dashed border-slate-200 bg-slate-50/70'
          } ${isDragging ? 'opacity-50' : ''} ${isOver ? 'ring-2 ring-slate-900/25 border-slate-400' : ''}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              {enabled ? (
                <span
                  aria-hidden="true"
                  title={order.length > 1 ? 'Drag to reorder' : undefined}
                  className={`inline-flex h-8 w-6 items-center justify-center text-slate-400 ${order.length > 1 ? 'cursor-grab active:cursor-grabbing hover:text-slate-700' : 'opacity-30'}`}
                >
                  <GripVertical size={16} />
                </span>
              ) : (
                <span className="inline-block w-6" aria-hidden="true" />
              )}
              <label className="flex min-h-10 cursor-pointer items-center gap-3">
                <input type="checkbox" checked={enabled} disabled={undecided || (index === 0 && order.length === 1)}
                  onChange={event => save({ speech: event.target.checked ? enableSpeechProvider(order, id) : order.filter(provider => provider !== id) })} />
                <span>
                  <span className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                    {name}
                    {enabled && <span className={rankBadgeClass(index)}>{index === 0 ? 'First choice' : `Fallback ${index}`}</span>}
                  </span>
                  <span className="block text-xs text-slate-500">{detail ?? (keys[id] ? 'Personal account' : 'Site configuration')}</span>
                </span>
              </label>
            </div>
            {enabled && <div className="flex items-center gap-1">
              <button type="button" className={iconBtn} disabled={undecided || !index} onClick={() => move(id, -1)} aria-label={`Move ${name} up`} title={`Move ${name} up`}><ArrowUp size={14} /></button>
              <button type="button" className={iconBtn} disabled={undecided || index >= order.length - 1} onClick={() => move(id, 1)} aria-label={`Move ${name} down`} title={`Move ${name} down`}><ArrowDown size={14} /></button>
            </div>}
          </div>
          {id === 'm5_tailnet' && enabled && (TAILNET_POLICY.tailnet ? (
            <div className="space-y-1.5 pl-8">
              <label className="grid gap-1 text-xs text-slate-600">
                Tailnet endpoint (an HTTPS address on {TAILNET_POLICY.tailnet})
                <div className="flex flex-wrap gap-2">
                  <input
                    className={`${input} flex-1 min-w-[16rem]`}
                    value={m5Url}
                    placeholder={DEFAULT_M5_TAILNET_URL}
                    aria-invalid={m5Invalid || undefined}
                    aria-describedby={m5Invalid ? 'm5-tailnet-error' : undefined}
                    onChange={event => {
                      setM5Draft(event.target.value);
                      setM5Invalid(false);
                      probeRun.current += 1;
                      if (m5Probe.result || m5Probe.testing) setM5Probe({ testing: false, result: null });
                    }}
                    onFocus={() => setEditingAddress(true)}
                    onBlur={event => {
                      setEditingAddress(false);
                      const val = event.target.value.trim();
                      const endpoint = val ? normalizeTailnetUrl(val) : '';
                      if (endpoint !== null) { saveAddress(endpoint); setM5Invalid(false); setM5Draft(null); }
                      else setM5Invalid(true);
                    }}
                  />
                  <button
                    type="button"
                    className={button}
                    disabled={m5Probe.testing}
                    onClick={handleTestM5}
                  >
                    {m5Probe.testing ? 'Testing…' : 'Test endpoint'}
                  </button>
                </div>
              </label>
              {m5Invalid && !m5Probe.result && <p id="m5-tailnet-error" role="alert" className="text-xs text-rose-700">Not saved. Use an HTTPS address on {TAILNET_POLICY.tailnet} ending in {TAILNET_POLICY.path}, under 300 characters.</p>}
              {m5Probe.result && (
                <p
                  role="status"
                  className={`text-xs ${m5Probe.result.ok ? 'text-emerald-700' : 'text-rose-700'}`}
                >
                  {m5Probe.result.message}
                </p>
              )}
            </div>
          ) : <p className="text-xs text-slate-600">This build has no tailnet endpoint to point at, so the address cannot be changed here.</p>)}
          <div className="pl-8">
            <ProviderKeyForm backend={id} name={name} speech />
          </div>
        </li>;
      })}
    </ol>
  </section>;
}

function FallbackRow({
  entry, index, total, onUpdate, onMove, onRemove, m5OllamaModels = [], m5OllamaDefault = '',
  isDragging, isOver, onDragStart, onDragOver, onDragLeave, onDrop, onDragEnd,
}) {
  const { keys, catalogs } = useSitesRuntime();
  const [customMode, setCustomMode] = useState(false);
  const [customDraft, setCustomDraft] = useState('');
  const isM5Ollama = entry.backend === 'm5_ollama';
  const options = isM5Ollama ? m5OllamaModels : modelsForProvider(entry.backend, catalogs);
  const hasKey = isM5Ollama ? Boolean(keys[TALKMAP_BRIDGE_CREDENTIAL_ID]) : Boolean(keys[entry.backend]);
  const inList = !entry.model || options.some(item => item.id === entry.model);
  const rankLabel = index === 0 ? 'First choice' : `Fallback ${index}`;

  function handleProviderChange(nextBackend) {
    const nextModels = nextBackend === 'm5_ollama' ? m5OllamaModels : modelsForProvider(nextBackend, catalogs);
    const nextModel = nextBackend === 'm5_ollama' ? '' : (keys[nextBackend] ? (nextModels[0]?.id || '') : '');
    setCustomMode(false);
    onUpdate(index, { backend: nextBackend, model: nextModel });
  }

  function handleModelSelect(value) {
    if (value === CUSTOM_MODEL) {
      setCustomDraft(entry.model || '');
      setCustomMode(true);
      return;
    }
    setCustomMode(false);
    onUpdate(index, { ...entry, model: value });
  }

  function commitCustom() {
    const trimmed = customDraft.trim();
    if (validModelId(trimmed)) onUpdate(index, { ...entry, model: trimmed });
    setCustomMode(false);
  }

  return <li
    draggable={total > 1}
    onDragStart={onDragStart}
    onDragOver={onDragOver}
    onDragLeave={onDragLeave}
    onDrop={onDrop}
    onDragEnd={onDragEnd}
    className={`space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs transition ${
      isDragging ? 'opacity-50' : ''
    } ${isOver ? 'ring-2 ring-slate-900/25 border-slate-400' : ''}`}
  >
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          title={total > 1 ? 'Drag to reorder' : undefined}
          className={`inline-flex h-8 w-6 items-center justify-center text-slate-400 ${total > 1 ? 'cursor-grab active:cursor-grabbing hover:text-slate-700' : 'opacity-30'}`}
        >
          <GripVertical size={16} />
        </span>
        <span className={rankBadgeClass(index)}>{rankLabel}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" className={iconBtn} disabled={index === 0} onClick={() => onMove(index, -1)} aria-label={`Move ${rankLabel} up`} title={`Move ${rankLabel} up`}><ArrowUp size={14} /></button>
        <button type="button" className={iconBtn} disabled={index >= total - 1} onClick={() => onMove(index, 1)} aria-label={`Move ${rankLabel} down`} title={`Move ${rankLabel} down`}><ArrowDown size={14} /></button>
        <button type="button" className={`${iconBtn} hover:text-rose-700`} disabled={total <= 1} onClick={() => onRemove(index)} aria-label={`Remove ${rankLabel}`} title={`Remove ${rankLabel}`}><Trash2 size={14} /></button>
      </div>
    </div>
    <div className="grid gap-3 pl-8 sm:grid-cols-2">
      <label className="grid gap-1 text-xs font-medium text-slate-600">Provider
        <select className={input} aria-label={`${rankLabel} provider`} value={entry.backend} onChange={event => handleProviderChange(event.target.value)}>
          {MAP_PROVIDER_IDS.map(id => <option key={id} value={id}>
            {MAP_PROVIDERS[id].name}{id === 'm5_ollama'
              ? (keys[TALKMAP_BRIDGE_CREDENTIAL_ID] ? ' (Tailscale)' : ' (Token required)')
              : (keys[id] ? ' (Personal key)' : ' (Site)')}
          </option>)}
        </select>
      </label>
      {customMode ? <div className="grid gap-1 text-xs font-medium text-slate-600">
        <label htmlFor={`custom-model-${index}`}>Custom model ID</label>
        <div className="flex gap-2">
          <input id={`custom-model-${index}`} className={input} value={customDraft} maxLength={160}
            placeholder="Enter model ID"
            onChange={event => setCustomDraft(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commitCustom(); } }} />
          <button type="button" className={button} disabled={!validModelId(customDraft)} onClick={commitCustom}>Set</button>
          <button type="button" className={button} onClick={() => setCustomMode(false)}>Cancel</button>
        </div>
      </div> : <label className="grid gap-1 text-xs font-medium text-slate-600">Model
        <select className={input} aria-label={`${rankLabel} model`} value={entry.model || ''} onChange={event => handleModelSelect(event.target.value)}>
          <option value="">{isM5Ollama ? (m5OllamaDefault ? `M5 default (${m5OllamaDefault})` : 'M5 default model') : 'Site default'}</option>
          {!inList && entry.model && <option value={entry.model}>{entry.model} (saved ID)</option>}
          {options.map(item => <option key={item.id} value={item.id}>{modelOptionLabel(entry.backend, item)}</option>)}
          <option value={CUSTOM_MODEL}>Custom model ID…</option>
        </select>
      </label>}
      {entry.backend === 'openrouter' && hasKey && <label className="grid gap-1 text-xs font-medium text-slate-600 sm:col-span-2">Upstream provider slug (optional)
        <input className={input} defaultValue={entry.provider || ''} key={`${index}-${entry.backend}-${entry.provider || ''}`} maxLength={80}
          placeholder="Auto (let OpenRouter route)"
          onBlur={event => onUpdate(index, { ...entry, provider: event.target.value.trim() })} />
      </label>}
    </div>
    {isM5Ollama && !hasKey && <p className="pl-8 text-xs text-amber-800">Add your M5 Bridge token in the M5 Tailscale Bridge section above to use M5 Local Ollama over Tailscale.</p>}
    {!isM5Ollama && entry.model && !hasKey && <p className="pl-8 text-xs text-amber-800">Add a personal {MAP_PROVIDERS[entry.backend].name} key above to use a specific model; without one, this step uses Site configuration.</p>}
    {!isM5Ollama && !entry.model && hasKey && <p className="pl-8 text-xs text-amber-800">{options.length ? 'Select a model to use your personal key.' : 'Enter a custom model ID if your model is unavailable.'}</p>}
  </li>;
}
FallbackRow.propTypes = {
  entry: PropTypes.object.isRequired,
  index: PropTypes.number.isRequired,
  total: PropTypes.number.isRequired,
  onUpdate: PropTypes.func.isRequired,
  onMove: PropTypes.func.isRequired,
  onRemove: PropTypes.func.isRequired,
  m5OllamaModels: PropTypes.array,
  m5OllamaDefault: PropTypes.string,
  isDragging: PropTypes.bool,
  isOver: PropTypes.bool,
  onDragStart: PropTypes.func,
  onDragOver: PropTypes.func,
  onDragLeave: PropTypes.func,
  onDrop: PropTypes.func,
  onDragEnd: PropTypes.func,
};

function IntelligenceSettings({ m5OllamaModels = [], m5OllamaDefault = "" }) {
  const { preferences, save, keys, catalogs } = useSitesRuntime();
  const [dragIndex, setDragIndex] = useState(null);
  const dragIndexRef = useRef(null);
  const [overIndex, setOverIndex] = useState(null);
  const chain = preferences.mapChain || [{ backend: 'openrouter', model: '' }];

  function updateEntry(index, nextEntry) {
    const next = chain.map((item, i) => (i === index ? nextEntry : item));
    save({ mapChain: next });
  }

  function moveEntry(index, direction) {
    save({ mapChain: reorderList(chain, index, index + direction) });
  }

  // As in the speech list: only a drag that began here counts, and the drag data is never read back.
  function handleDrop(targetIndex) {
    const from = dragIndexRef.current;
    if (Number.isInteger(from) && targetIndex >= 0 && from !== targetIndex) {
      save({ mapChain: reorderList(chain, from, targetIndex) });
    }
    dragIndexRef.current = null;
    setDragIndex(null);
    setOverIndex(null);
  }

  function removeEntry(index) {
    if (chain.length <= 1) return;
    save({ mapChain: chain.filter((_, i) => i !== index) });
  }

  function addEntry() {
    if (chain.length >= MAX_MAP_ROUTES) return;
    const used = new Set(chain.map(item => `${item.backend}|${item.model}`));
    const preferredOrder = [
      ...CLOUD_MAP_PROVIDER_IDS.filter(id => keys[id]),
      ...CLOUD_MAP_PROVIDER_IDS.filter(id => !keys[id]),
      'm5_ollama',
    ];
    for (const backend of preferredOrder) {
      if (keys[backend]) {
        const candidate = modelsForProvider(backend, catalogs).find(item => !used.has(`${backend}|${item.id}`));
        if (candidate) { save({ mapChain: [...chain, { backend, model: candidate.id }] }); return; }
      } else if (!used.has(`${backend}|`)) {
        save({ mapChain: [...chain, { backend, model: '' }] });
        return;
      }
    }
    const fallbackBackend = preferredOrder[0];
    const fallbackModel = modelsForProvider(fallbackBackend, catalogs).find(item => !used.has(`${fallbackBackend}|${item.id}`))?.id || '';
    save({ mapChain: [...chain, { backend: fallbackBackend, model: fallbackModel }] });
  }

  return <section id="intelligence" className="scroll-mt-5 space-y-6">
    <header>
      <h3 className="text-lg font-semibold text-slate-900">Intelligence</h3>
      <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">
        Connect personal keys per provider, then order the models that turn transcripts into maps. You can add multiple models from the same provider.
      </p>
    </header>

    <div className="space-y-2">
      <h4 className="text-sm font-semibold text-slate-800">Provider accounts & keys</h4>
      <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white px-4">
        {CLOUD_MAP_PROVIDER_IDS.map(id => {
          const { name } = MAP_PROVIDERS[id];
          return <li key={id} className="py-3">
            <ProviderKeyForm backend={id} name={name} summaryName />
          </li>;
        })}
      </ul>
    </div>

    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-slate-800">Model fallback order</h4>
        <button type="button" className={button} disabled={chain.length >= MAX_MAP_ROUTES} onClick={addEntry}>+ Add model</button>
      </div>
      {chain.some(entry => entry.backend === 'anthropic') && (
        <p className="text-xs text-slate-600">
          Claude base rates in USD per million tokens. Haiku 5.5 uses the higher rate above 100,000 input tokens.{' '}
          <a className="underline underline-offset-2" href={ANTHROPIC_PRICING_URL} target="_blank" rel="noreferrer">Anthropic pricing</a>
        </p>
      )}
      <ol className="space-y-2.5">
        {chain.map((entry, index) => <FallbackRow
          key={`${index}-${entry.backend}-${entry.model}`}
          entry={entry}
          index={index}
          total={chain.length}
          onUpdate={updateEntry}
          onMove={moveEntry}
          onRemove={removeEntry}
          m5OllamaModels={m5OllamaModels}
          m5OllamaDefault={m5OllamaDefault}
          isDragging={dragIndex === index}
          isOver={overIndex === index && dragIndex !== null && dragIndex !== index}
          onDragStart={event => {
            dragIndexRef.current = index;
            setDragIndex(index);
            event.dataTransfer?.setData('application/x-lct-provider-row', String(index));
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={event => {
            if (dragIndexRef.current === null && dragIndex === null) return;
            event.preventDefault();
            if (overIndex !== index) setOverIndex(index);
          }}
          onDragLeave={event => { if (overIndex === index && !event.currentTarget.contains(event.relatedTarget)) setOverIndex(null); }}
          onDrop={event => {
            if (dragIndexRef.current === null) return;
            event.preventDefault();
            handleDrop(index);
          }}
          onDragEnd={() => { dragIndexRef.current = null; setDragIndex(null); setOverIndex(null); }}
        />)}
      </ol>
    </div>
  </section>;
}

IntelligenceSettings.propTypes = {
  m5OllamaModels: PropTypes.array,
  m5OllamaDefault: PropTypes.string,
};

export default function SitesProviderSettings() {
  const { storageError, credentialError, credentialsReady } = useSitesRuntime();
  const [m5OllamaModels, setM5OllamaModels] = useState([]);
  const [m5OllamaDefault, setM5OllamaDefault] = useState('');
  return <div className="max-w-3xl space-y-7">
    <header>
      <h2 className="text-xl font-semibold text-slate-900">Providers</h2>
      <p className="mt-1 text-sm leading-6 text-slate-600">Keys, model lists, and fallback order are saved in this browser.</p>
    </header>
    <nav aria-label="Provider categories" className="flex flex-wrap gap-x-4 gap-y-1 text-sm font-medium text-slate-700">
      <a className="inline-flex min-h-11 items-center underline underline-offset-4" href="#speech-to-text">Speech-to-text</a>
      <a className="inline-flex min-h-11 items-center underline underline-offset-4" href="#m5-bridge">M5 Tailscale Bridge</a>
      <a className="inline-flex min-h-11 items-center underline underline-offset-4" href="#intelligence">Intelligence</a>
    </nav>
    {!credentialsReady && <p role="status" className="text-sm text-slate-600">Loading saved provider keys…</p>}
    {credentialError && <p role="alert" className="text-sm text-rose-800">{credentialError}</p>}
    {storageError && <p role="alert" className="text-sm text-rose-800">{storageError}</p>}
    <SpeechOrder />
    <M5BridgeSettingsCard onOllamaModels={(models, def) => { setM5OllamaModels(models); setM5OllamaDefault(def); }} />
    <IntelligenceSettings m5OllamaModels={m5OllamaModels} m5OllamaDefault={m5OllamaDefault} />
  </div>;
}
