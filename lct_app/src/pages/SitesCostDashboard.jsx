import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, Trash2 } from 'lucide-react';
import PageHeader, { pageLinkClass } from '../components/PageHeader.jsx';
import { MAP_PROVIDERS } from '../services/cloud/openRouterClient.js';
import { clearSitesCostEntries, entryTokenCounts, isMeasuredTranscription, readSitesCostEntries, summarizeSitesCosts } from '../services/cloud/sitesCostStore.js';
import { clearQualityLedger, readQualityLedger, summarizeQualityLedger } from '../services/cloud/qualityLedgerStore.js';

const RANGES = [
  { id: '1d', label: '24 hours' },
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
  { id: 'all', label: 'All time' },
];

function formatUsd(value) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(value);
}

function formatNumber(value) {
  return new Intl.NumberFormat('en-US').format(value || 0);
}

function formatSeconds(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  return `${(ms / 1000).toFixed(1)}s`;
}

// A conversation reopened days later keeps its id, so its first-to-last span can run to hours or days.
function formatElapsed(ms) {
  if (ms == null || !Number.isFinite(ms) || ms < 60_000) return formatSeconds(ms);
  const seconds = Math.round(ms / 1000);
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

function providerLabel(id) {
  if (id === 'browser') return 'Browser';
  return MAP_PROVIDERS[id]?.name || id;
}

export default function SitesCostDashboard() {
  const [timeRange, setTimeRange] = useState('7d');
  const [entries, setEntries] = useState(readSitesCostEntries);
  const [qualityRows, setQualityRows] = useState(readQualityLedger);
  const [siteStatus, setSiteStatus] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/cloud/map/status', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
      .then(res => (res.ok ? res.json() : null))
      .then(data => { if (data) setSiteStatus(data); })
      .catch(() => { /* Site status is informational here. */ });
    return () => controller.abort();
  }, []);

  const summary = useMemo(() => summarizeSitesCosts(entries, timeRange), [entries, timeRange]);
  const quality = useMemo(() => summarizeQualityLedger(qualityRows), [qualityRows]);

  function handleClear() {
    clearSitesCostEntries();
    setEntries([]);
  }

  function handleClearQuality() {
    clearQualityLedger();
    setQualityRows([]);
  }

  function handleExportTrace() {
    const payload = { exportedAt: new Date().toISOString(), timeRange, summary, entries };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lct-observability-trace-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <main className="min-h-dvh bg-[linear-gradient(180deg,#fdfdfb_0%,#f4f2ee_100%)] px-4 pb-32 pt-8 font-sans text-slate-800 sm:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <PageHeader title="Costs & Observability"
          links={<Link to="/settings/runtime" className={pageLinkClass}>Providers &amp; keys</Link>}
          description="Usage, latency and spend from this browser: calls, first-token speed, token counts, coverage and errors. No transcript text or API keys are stored here; check your provider console for exact billing."
          actions={
          <div role="group" aria-label="Time range" className="inline-flex flex-wrap rounded-full bg-stone-200/70 p-0.5">
            {RANGES.map(range => (
              <button
                key={range.id}
                type="button"
                aria-pressed={timeRange === range.id}
                onClick={() => setTimeRange(range.id)}
                className={`min-h-10 rounded-full px-3 py-1 text-xs transition-colors ${
                  timeRange === range.id
                    ? 'bg-white font-medium text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {range.label}
              </button>
            ))}
          </div>} />

        {siteStatus && (
          <section className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700 shadow-sm">
            <span className="font-medium text-slate-900">Site generation capacity:</span>{' '}
            {!siteStatus.available ? 'At shared limit or paused'
              : siteStatus.shared_budget_available === false ? 'Shared budget reached or paused' : 'Available'}
            {siteStatus.budget ? ` · Shared budget: ${formatUsd(siteStatus.budget.remaining_usd)} / ${formatUsd(siteStatus.budget.limit_usd)} remaining` : ''}
            {siteStatus.personal ? ' · Personal provider keys enabled' : ''}
          </section>
        )}

        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Calls &amp; reliability</p>
            <p className="mt-1 text-2xl font-semibold text-slate-900">{formatNumber(summary.calls)}</p>
            <p className="mt-0.5 text-xs text-slate-500">
              {summary.successRatePct != null ? `${summary.successRatePct}% ok · ${summary.errorCount} failed` : 'No calls yet'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Tokens &amp; throughput</p>
            <p className="mt-1 text-2xl font-semibold text-slate-900">{formatNumber(summary.totalTokens)}</p>
            <p className="mt-0.5 text-xs text-slate-500">
              {formatNumber(summary.inputTokens)} in · {formatNumber(summary.outputTokens)} out
              {summary.avgTokensPerSec != null ? ` · ${summary.avgTokensPerSec.toFixed(0)} tok/s` : ''}
              {summary.cacheReadTokens > 0 ? ` · ${formatNumber(summary.cacheReadTokens)} cached${summary.cacheHitRatePct != null ? ` (${summary.cacheHitRatePct}%)` : ''}` : ''}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Avg latency &amp; first token</p>
            <p className="mt-1 text-2xl font-semibold text-slate-900">{formatSeconds(summary.avgDurationMs)}</p>
            <p className="mt-0.5 text-xs text-slate-500">
              First token: {formatSeconds(summary.avgTtftMs)}
              {summary.avgCoveragePct != null ? ` · ${Math.round(summary.avgCoveragePct)}% cov` : ''}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Provider-reported cost</p>
            <p className="mt-1 text-2xl font-semibold text-slate-900">
              {summary.hasReportedCost ? formatUsd(summary.reportedCostUsd) : '—'}
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {!summary.hasReportedCost ? 'Token counts only'
                : summary.costReportedCalls === summary.calls ? `Full cost known for all ${summary.calls} calls`
                  : `Full cost known for ${summary.costReportedCalls} of ${summary.calls} calls`}
            </p>
          </div>
        </section>

        {quality.callsTracked > 0 && (
          <section aria-label="Map quality and audit ledger" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Map quality &amp; audit ledger</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {quality.callsTracked} call{quality.callsTracked === 1 ? '' : 's'} tracked
                  {quality.avgRecallPct != null ? ` · avg ${quality.avgRecallPct}% audit recall` : ''}
                  {` · ${quality.totalContradictions} source conflicts · ${quality.totalUserFlags} user flags · ${quality.totalBoundaryCorrections} boundary edits`}
                </p>
              </div>
              <button type="button" onClick={handleClearQuality} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
                <Trash2 size={13} aria-hidden="true" /> Clear ledger
              </button>
            </div>
            <ul className="mt-3 divide-y divide-slate-100 text-xs">
              {quality.rows.slice(0, 15).map(row => (
                <li key={row.conversationId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div>
                    <p className="font-medium text-slate-800">{row.title}</p>
                    <p className="text-[11px] text-slate-500">
                      {row.nodeCount} nodes
                      {row.coveragePct != null ? ` · ${row.coveragePct}% cov` : ''}
                      {row.models?.length ? ` · ${row.models.join(', ')}` : ''}
                    </p>
                  </div>
                  <div className="tabular-nums text-slate-600">
                    {row.recallPct != null ? `Recall ${row.recallPct}% (${row.represented}/${row.points}) · ` : ''}
                    {row.contradictions ? `${row.contradictions} conflicts · ` : ''}
                    {row.userFlags} flags · {row.boundaryCorrections} edits · {row.reactions} reactions
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {summary.calls === 0 ? (
          <section className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center">
            <p className="text-sm font-medium text-slate-700">No generation calls recorded in this range yet.</p>
            <p className="mt-1 text-xs text-slate-500">
              Run a map generation from <Link className="underline" to="/import-transcript">Import transcript</Link>, <Link className="underline" to="/import-audio">Import audio</Link>, or <Link className="underline" to="/new">New recording</Link> and usage will appear here automatically.
            </p>
          </section>
        ) : (
          <>
            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-base font-semibold text-slate-900">By provider &amp; model</h2>
              <div className="mt-3 divide-y divide-slate-100 text-sm">
                {summary.models.map(item => (
                  <div key={`${item.provider}-${item.model}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div>
                      <p className="font-medium text-slate-900">{providerLabel(item.provider)} · {item.model}</p>
                      <p className="text-xs text-slate-500">
                        {formatNumber(item.calls)} calls ({item.okCalls} ok{item.errorCalls ? `, ${item.errorCalls} err` : ''})
                        {item.avgDurationMs != null ? ` · avg ${formatSeconds(item.avgDurationMs)}` : ''}
                        {item.avgTtftMs != null ? ` · first token ${formatSeconds(item.avgTtftMs)}` : ''}
                        {item.avgTokensPerSec != null ? ` · ${item.avgTokensPerSec.toFixed(0)} tok/s` : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-medium text-slate-900">{item.hasCost ? formatUsd(item.costUsd) : `${formatNumber(item.totalTokens)} tok`}</p>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {summary.waterfalls?.length > 0 && (
              <section aria-label="Conversation timing waterfalls" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">Conversation call timing</h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Calls recorded for each conversation, in the order they started. Calls running is the time at least one call was in progress, so calls that overlapped count once.
                    </p>
                  </div>
                  <button type="button" onClick={handleExportTrace} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
                    <Download size={13} aria-hidden="true" /> Export trace JSON
                  </button>
                </div>
                <ul className="mt-3 divide-y divide-slate-100 text-xs">
                  {summary.waterfalls.map(wf => (
                    <li key={wf.conversationId} className="py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-slate-700">{wf.conversationId.slice(0, 16)}</span>
                        <span className="tabular-nums font-medium text-slate-900">
                          Calls running {formatElapsed(wf.busyMs)} · first call to last {formatElapsed(wf.spanMs)}
                          {wf.hasCost ? ` · ${formatUsd(wf.totalCostUsd)}` : ''}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {wf.stages.map((st, idx) => (
                          <span key={`${wf.conversationId}-${idx}`} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${st.outcome === 'error' ? 'bg-rose-100 text-rose-800' : 'bg-slate-100 text-slate-700'}`}>
                            <span className="font-semibold uppercase text-[10px]">{st.kind}</span>
                            <span>{providerLabel(st.provider)}</span>
                            <span>{formatSeconds(st.durationMs)}</span>
                            {st.outcome === 'error' && <span className="font-semibold">{st.errorCode || 'failed'}</span>}
                            {st.cacheHit && <span className="text-emerald-700">cache</span>}
                            {st.speedFactor != null && <span className="text-slate-500">({st.speedFactor}× RT)</span>}
                          </span>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-900">Recent events</h2>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={handleExportTrace} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
                    <Download size={13} aria-hidden="true" /> Export JSON
                  </button>
                  <button type="button" onClick={handleClear} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
                    <Trash2 size={13} aria-hidden="true" /> Clear browser log
                  </button>
                </div>
              </div>
              <ul className="mt-3 divide-y divide-slate-100 text-xs">
                {summary.recent.map(entry => (
                  <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${entry.outcome === 'error' ? 'bg-rose-100 text-rose-800' : 'bg-emerald-100 text-emerald-800'}`}>
                        {entry.outcome === 'error' ? (entry.errorCode || 'error') : entry.kind}
                      </span>
                      <span className="font-medium text-slate-800">{providerLabel(entry.provider)} · {entry.model}</span>
                      {entry.cacheHit && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">cache hit</span>}
                      <span className="text-slate-500">{new Date(entry.at).toLocaleString()}</span>
                    </div>
                    <div className="tabular-nums text-slate-600">
                      {entry.durationMs != null ? `${formatSeconds(entry.durationMs)}` : ''}
                      {isMeasuredTranscription(entry) && entry.speedFactor != null ? ` (${entry.speedFactor}× RT)` : ''}
                      {entry.ttftMs != null ? ` (1st ${formatSeconds(entry.ttftMs)})` : ''}
                      {entryTokenCounts(entry).total > 0 ? ` · ${formatNumber(entryTokenCounts(entry).total)} tok` : ''}
                      {entry.cacheReadTokens > 0 ? ` · ${formatNumber(entry.cacheReadTokens)} cached` : ''}
                      {entry.nodes != null ? ` · ${entry.nodes} nodes` : ''}
                      {entry.coveragePct != null ? ` · ${entry.coveragePct}% cov` : ''}
                      {entry.costUsd != null ? ` · ${formatUsd(entry.costUsd)}` : ''}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </div>
    </main>
  );
}
