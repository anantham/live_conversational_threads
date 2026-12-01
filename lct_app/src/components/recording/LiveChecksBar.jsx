import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { speakerLabel } from '../../services/speakerDisplay.js';

const PIN_STATUS_OPTIONS = [
  { id: 'open', label: 'Still open' },
  { id: 'returned', label: 'Returned' },
  { id: 'let_go', label: 'Let go' },
];

/**
 * Quiet opt-in color-coded toggles on the live canvas for parallel contradiction/crux detection,
 * sneaky/implicit assumption flagging, claim-only external fact-checking with citations,
 * and a zero-cost private "Pin a thought" bookmark button (Alt+P).
 * One small button in the transcript's header, so nothing covers the map until it is pressed; the tags and pins
 * then open above the header, or below it (`below`) when the transcript fills the screen. The button says which
 * checks are on, whether one is running and what they found; an error is always shown.
 */
export default function LiveChecksBar({
  available,
  contradictionsOn,
  assumptionsOn,
  factCheckOn,
  onToggleContradictions,
  onToggleAssumptions,
  onToggleFactCheck,
  epistemicRunning = false,
  factCheckRunning = false,
  contradictionCount = 0,
  assumptionCount = 0,
  factCheckCount = 0,
  onPinThought = null,
  thoughtPins = [],
  speakerNames = null,
  onSetPinStatus = null,
  onRemovePin = null,
  error = '',
  below = false,
}) {
  const [open, setOpen] = useState(false), [pinsOpen, setPinsOpen] = useState(false);
  const toggle = useRef(null), list = useRef(null), focusAfterRemove = useRef(null);
  // The button that was pressed goes with its pin, so focus moves to the next one, or to the toggle after the last.
  useEffect(() => {
    if (focusAfterRemove.current == null) return;
    const left = list.current?.querySelectorAll('[data-remove-pin]') || [];
    (left[Math.min(focusAfterRemove.current, left.length - 1)] || toggle.current)?.focus();
    focusAfterRemove.current = null;
  }, [thoughtPins]);
  const pillBase = 'inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium shadow-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-slate-700';
  const idleStyle = 'border-slate-200 bg-white/95 text-slate-600 hover:bg-stone-100 hover:text-slate-900';
  const checks = [
    { label: 'Contradictions', on: contradictionsOn, running: epistemicRunning, count: contradictionCount, dot: 'bg-rose-500' },
    { label: 'Assumptions', on: assumptionsOn, running: epistemicRunning, count: assumptionCount, dot: 'bg-amber-500' },
    { label: 'Fact-check', on: factCheckOn, running: factCheckRunning, count: factCheckCount, dot: 'bg-emerald-500' },
  ];
  const found = checks.reduce((sum, c) => sum + c.count, 0);
  const plural = n => `${n} pin${n === 1 ? '' : 's'}`;
  const summary = ['Checks', ...checks.filter(c => c.on || c.count).map(c => `${c.label} ${c.on ? (c.running ? 'running' : 'on') : 'off'}${c.count ? `, ${c.count} found` : ''}`),
    ...(thoughtPins.length ? [plural(thoughtPins.length)] : [])].join('; ');
  const openPinsCount = thoughtPins.filter(p => p.status === 'open').length;

  return <div aria-label="Live parallel checks" className="flex shrink-0">
    <button
      ref={toggle}
      type="button"
      aria-expanded={open}
      aria-label={open ? 'Hide checks and pins' : summary}
      title={open ? 'Hide checks and pins' : 'Live checks and pins (Alt+P pins a thought)'}
      onClick={() => { setOpen(!open); setPinsOpen(false); }}
      className={`${pillBase} ${idleStyle}`}
    >
      {open ? <ChevronDown size={14} aria-hidden="true" /> : <>
        {checks.filter(c => c.on).map(c => <span key={c.label} aria-hidden="true" className={`h-2 w-2 rounded-full ${c.dot} ${c.running ? 'motion-safe:animate-pulse' : ''}`} />)}
        <span>Checks</span>
        {found > 0 && <span className="tabular-nums opacity-80">· {found}</span>}
        {thoughtPins.length > 0 && <span className="tabular-nums text-violet-900">· {plural(thoughtPins.length)}</span>}
        <ChevronUp size={14} aria-hidden="true" />
      </>}
    </button>
    {(open || error) && <div className={`pointer-events-none absolute right-3 z-30 flex w-max max-w-[calc(100%-1.5rem)] items-end gap-1.5 ${below ? 'top-full flex-col' : 'bottom-full mb-1.5 flex-col-reverse'}`}>
      {open && <div className="flex flex-wrap items-center justify-end gap-1.5">
        <button
          type="button"
          aria-pressed={contradictionsOn}
          disabled={!available}
          title={available ? 'Flag contradictions and cruxes in the live transcript' : 'Add a personal API key in Settings to enable live checks'}
          onClick={onToggleContradictions}
          className={`pointer-events-auto ${pillBase} ${contradictionsOn ? 'border-rose-300 bg-rose-50 text-rose-900' : idleStyle}`}
        >
          <span aria-hidden="true" className={`h-2 w-2 rounded-full ${epistemicRunning && contradictionsOn ? 'bg-rose-500 motion-safe:animate-pulse' : contradictionsOn ? 'bg-rose-500' : 'bg-rose-300'}`} />
          <span>Contradictions</span>
          {contradictionCount > 0 && <span className="tabular-nums opacity-80">· {contradictionCount}</span>}
        </button>
        <button
          type="button"
          aria-pressed={assumptionsOn}
          disabled={!available}
          title={available ? 'Flag implicit / sneaky assumptions in amber in the live transcript' : 'Add a personal API key in Settings to enable live checks'}
          onClick={onToggleAssumptions}
          className={`pointer-events-auto ${pillBase} ${assumptionsOn ? 'border-amber-300 bg-amber-50 text-amber-900' : idleStyle}`}
        >
          <span aria-hidden="true" className={`h-2 w-2 rounded-full ${epistemicRunning && assumptionsOn ? 'bg-amber-500 motion-safe:animate-pulse' : assumptionsOn ? 'bg-amber-500' : 'bg-amber-300'}`} />
          <span>Assumptions</span>
          {assumptionCount > 0 && <span className="tabular-nums opacity-80">· {assumptionCount}</span>}
        </button>
        <button
          type="button"
          aria-pressed={factCheckOn}
          disabled={!available}
          title={available ? 'Fact-check claims in parallel with primary-source citation links (claim text only, never raw transcript)' : 'Add a personal API key in Settings to enable live fact-checking'}
          onClick={onToggleFactCheck}
          className={`pointer-events-auto ${pillBase} ${factCheckOn ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : idleStyle}`}
        >
          <span aria-hidden="true" className={`h-2 w-2 rounded-full ${factCheckRunning ? 'bg-emerald-500 motion-safe:animate-pulse' : factCheckOn ? 'bg-emerald-500' : 'bg-emerald-300'}`} />
          <span>Fact-check</span>
          {factCheckCount > 0 && <span className="tabular-nums opacity-80">· {factCheckCount}</span>}
        </button>
        {onPinThought && (
          <button
            type="button"
            title="Quietly pin a thought to return to later (Alt+P · private, no AI call)"
            onClick={onPinThought}
            className={`pointer-events-auto ${pillBase} ${thoughtPins.length > 0 ? 'border-violet-300 bg-violet-50 text-violet-900 hover:bg-violet-100' : idleStyle}`}
          >
            <span aria-hidden="true" className={`h-2 w-2 rounded-full ${thoughtPins.length > 0 ? 'bg-violet-500' : 'bg-violet-300'}`} />
            <span>Pin</span>
            {thoughtPins.length > 0 && <span className="tabular-nums opacity-80">· {thoughtPins.length}</span>}
          </button>
        )}
        {thoughtPins.length > 0 && (
          <button
            type="button"
            aria-expanded={pinsOpen}
            onClick={() => setPinsOpen(v => !v)}
            className={`pointer-events-auto ${pillBase} border-violet-200 bg-white/95 text-violet-900 hover:bg-violet-50`}
          >
            <span>{pinsOpen ? 'Hide pins' : `Pins (${openPinsCount} open)`}</span>
          </button>
        )}
      </div>}
      {open && pinsOpen && thoughtPins.length > 0 && (
        <div aria-label="Pinned thoughts" className="pointer-events-auto max-h-56 w-80 max-w-full overflow-y-auto rounded-xl border border-violet-200 bg-white/95 p-2.5 text-xs shadow-sm backdrop-blur-xs">
          <ul ref={list} className="space-y-2">
            {thoughtPins.map((pin, index) => (
              <li key={pin.id} className="rounded-lg border border-violet-100 bg-violet-50/40 px-2.5 py-2">
                <div className="flex items-start gap-1">
                  <p className="line-clamp-2 min-w-0 flex-1 text-[11px] leading-4 text-slate-700">
                    {pin.speaker ? <span className="mr-1 font-medium text-slate-900">{speakerLabel(pin, speakerNames)}:</span> : null}
                    “{pin.excerpt}”
                  </p>
                  {onRemovePin && <button type="button" data-remove-pin aria-label={`Remove pin: ${pin.excerpt}`} title="Remove this pin"
                    onClick={() => { focusAfterRemove.current = index; onRemovePin(pin.id); }}
                    className="-mr-1 -mt-1 inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-violet-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-slate-700">
                    <X size={14} aria-hidden="true" />
                  </button>}
                </div>
                {onSetPinStatus && (
                  <div className="mt-1.5 flex flex-wrap gap-1" role="group" aria-label="Pinned thought status">
                    {PIN_STATUS_OPTIONS.map(opt => {
                      const active = pin.status === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onSetPinStatus(pin.id, opt.id)}
                          className={`rounded-full border px-2 py-0.5 text-[10px] transition-colors ${
                            active
                              ? 'border-violet-600 bg-violet-700 font-medium text-white'
                              : 'border-violet-200 bg-white text-slate-600 hover:bg-violet-50'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <span role="status" className="pointer-events-auto rounded-full bg-rose-50 px-2.5 py-1 text-[11px] text-rose-800">{error}</span>}
    </div>}
  </div>;
}

LiveChecksBar.propTypes = {
  available: PropTypes.bool,
  contradictionsOn: PropTypes.bool,
  assumptionsOn: PropTypes.bool,
  factCheckOn: PropTypes.bool,
  onToggleContradictions: PropTypes.func.isRequired,
  onToggleAssumptions: PropTypes.func.isRequired,
  onToggleFactCheck: PropTypes.func.isRequired,
  epistemicRunning: PropTypes.bool,
  factCheckRunning: PropTypes.bool,
  contradictionCount: PropTypes.number,
  assumptionCount: PropTypes.number,
  factCheckCount: PropTypes.number,
  onPinThought: PropTypes.func,
  thoughtPins: PropTypes.array,
  onSetPinStatus: PropTypes.func,
  onRemovePin: PropTypes.func,
  speakerNames: PropTypes.object,
  error: PropTypes.string,
  below: PropTypes.bool,
};
