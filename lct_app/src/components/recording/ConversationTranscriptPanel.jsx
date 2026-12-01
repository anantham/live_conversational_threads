import { useMemo, useRef, useState, useEffect } from 'react';
import PropTypes from 'prop-types';
import { ChevronDown, ChevronUp, Copy, Maximize2, Minimize2 } from 'lucide-react';
import { buildTranscriptAnnotations, resolvePinLineId } from './transcriptAnnotations.js';
import { speakerLabel } from '../../services/speakerDisplay.js';

function transcriptLines(tokens) {
  const lines = [];
  for (const token of tokens || []) {
    let line = lines.at(-1);
    if (!line || (token.speaker && token.speaker !== line.speaker) || (line.text.length > 240 && /[.!?]\s*$/.test(line.text))) {
      line = { id: lines.length, text: '', speaker: token.speaker || line?.speaker, displaySpeaker: token.displaySpeaker, startMs: token.startMs, endMs: token.endMs ?? token.startMs };
      lines.push(line);
    }
    line.text += token.text;
    const end = token.endMs ?? token.startMs;
    if (Number.isFinite(end) && (!Number.isFinite(line.endMs) || end > line.endMs)) line.endMs = end;
  }
  return lines;
}

/** The ids of the lines spoken in [start, end) seconds; a line lasts until the next timed one. */
function linesAt(lines, { start, end }) {
  const timed = lines.filter(line => Number.isFinite(line.startMs));
  const from = start * 1000, to = Math.max(Number.isFinite(end) ? end * 1000 : 0, from + 1);
  return timed.filter((line, i) => line.startMs < to && (timed[i + 1]?.startMs ?? Infinity) > from).map(line => line.id);
}

const labelClass = 'mr-2 text-xs font-medium text-slate-500';

/** A speaker label that turns into a name field. One name applies to every turn from that speaker. */
function SpeakerLabel({ speaker, label, named, onRename, onEditingChange }) {
  const [editing, setEditing] = useState(false), [draft, setDraft] = useState('');
  const field = useRef(null), trigger = useRef(null), returnFocus = useRef(false), open = useRef(false);
  useEffect(() => {
    if (editing) { field.current?.focus(); field.current?.select(); }
    else if (returnFocus.current) { returnFocus.current = false; trigger.current?.focus(); }
  }, [editing]);
  useEffect(() => { if (!editing) return undefined; onEditingChange(true); return () => onEditingChange(false); }, [editing, onEditingChange]);
  function finish(save, keepFocus) {
    // Enter removes the field, which blurs it, so two endings can arrive before the next render. A ref, not
    // state, makes only the first one act.
    if (!open.current) return;
    open.current = false;
    returnFocus.current = keepFocus;
    setEditing(false);
    const name = draft.trim();
    if (save && name && name !== label) onRename(speaker, name);
  }
  if (!editing) return <button ref={trigger} type="button" aria-label={`Rename ${label}`} title="Rename this speaker"
    onClick={() => { open.current = true; setDraft(named ? label : ''); setEditing(true); }}
    className={`${labelClass} -my-1 rounded py-1 underline decoration-slate-300 decoration-dotted underline-offset-4 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-700`}>{label}</button>;
  // A bare input, not a form: the label sits inside a paragraph, where a form is not valid markup.
  return <input ref={field} aria-label={`Name for ${label}`} aria-describedby="speaker-rename-hint" value={draft} maxLength={80} placeholder={label}
    onChange={event => setDraft(event.target.value)} onBlur={() => finish(true, false)}
    onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); finish(true, true); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false, true); }
    }}
    className="mr-2 h-7 w-36 rounded border border-slate-300 bg-white px-2 align-baseline text-xs text-slate-800" />;
}
SpeakerLabel.propTypes = { speaker: PropTypes.string.isRequired, label: PropTypes.string.isRequired, named: PropTypes.bool, onRename: PropTypes.func.isRequired, onEditingChange: PropTypes.func.isRequired };

const ANNOTATION_STYLES = {
  contradiction: {
    wrap: 'rounded-r-lg border-l-2 border-rose-400 bg-rose-50/70 px-2.5 py-1.5',
    badge: 'bg-rose-100 text-rose-900',
  },
  agreement: {
    wrap: 'rounded-r-lg border-l-2 border-teal-400 bg-teal-50/70 px-2.5 py-1.5',
    badge: 'bg-teal-100 text-teal-900',
  },
  open_hinge: {
    wrap: 'rounded-r-lg border-l-2 border-indigo-400 bg-indigo-50/70 px-2.5 py-1.5',
    badge: 'bg-indigo-100 text-indigo-900',
  },
  assumption: {
    wrap: 'rounded-r-lg border-l-2 border-amber-400 bg-amber-50/70 px-2.5 py-1.5',
    badge: 'bg-amber-100 text-amber-900',
  },
  supported: {
    wrap: 'rounded-r-lg border-l-2 border-emerald-400 bg-emerald-50/60 px-2.5 py-1.5',
    badge: 'bg-emerald-100 text-emerald-900',
  },
  contested: {
    wrap: 'rounded-r-lg border-l-2 border-rose-400 bg-rose-50/70 px-2.5 py-1.5',
    badge: 'bg-rose-100 text-rose-900',
  },
  uncertain: {
    wrap: 'rounded-r-lg border-l-2 border-sky-400 bg-sky-50/70 px-2.5 py-1.5',
    badge: 'bg-sky-100 text-sky-900',
  },
  pin: {
    wrap: 'rounded-r-lg border-l-2 border-violet-400 bg-violet-50/60 px-2.5 py-1.5',
    badge: 'bg-violet-100 text-violet-900',
  },
};

const PIN_STATUS_LABELS = {
  open: 'Pinned · Still open',
  returned: 'Pinned · Returned',
  let_go: 'Pinned · Let go',
};

function styleForAnnotation(item) {
  if (item.kind === 'fact_check') return ANNOTATION_STYLES[item.status] || ANNOTATION_STYLES.uncertain;
  if (item.kind === 'contradiction' && item.stance === 'agreement') return ANNOTATION_STYLES.agreement;
  if (item.kind === 'contradiction' && item.stance === 'open') return ANNOTATION_STYLES.open_hinge;
  return ANNOTATION_STYLES[item.kind] || ANNOTATION_STYLES.assumption;
}

export default function ConversationTranscriptPanel({
  transcript, status, minimized, onMinimize, fullscreen, onFullscreen, speakerNames, onRenameSpeaker,
  annotationBundle = null, annotationFlags = null, thoughtPins = [], tools = null, locate = null,
}) {
  const lines = useMemo(() => transcriptLines(transcript.finalTokens), [transcript.finalTokens]);
  const annotationsByLine = useMemo(
    () => (annotationBundle && annotationFlags ? buildTranscriptAnnotations(annotationBundle, lines, annotationFlags) : new Map()),
    [annotationBundle, lines, annotationFlags],
  );
  const pinsByLine = useMemo(() => {
    const map = new Map();
    if (!Array.isArray(thoughtPins) || !thoughtPins.length || !lines.length) return map;
    for (const pin of thoughtPins) {
      const target = resolvePinLineId(pin, lines);
      if (target == null) continue;
      if (!map.has(target)) map.set(target, []);
      map.get(target).push(pin);
    }
    return map;
  }, [thoughtPins, lines]);
  const [copyStatus, setCopyStatus] = useState(''), [editors, setEditors] = useState(0);
  const scroll = useRef(null), follow = useRef(true), editing = useRef(0);
  const trackEditing = useRef(open => { editing.current += open ? 1 : -1; setEditors(editing.current); }).current;
  // New words keep arriving while a name is being typed; following them would scroll the field out of view.
  useEffect(() => { if (follow.current && !editing.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [transcript]);
  // A passage asked for from the map ({ start, end } in seconds, `key` per request): its lines are marked and brought into
  // view. New words then stop pulling the list down until the reader is back at its end.
  const located = useMemo(() => new Set(locate ? linesAt(lines, locate) : []), [lines, locate]);
  const firstLocated = located.size ? Math.min(...located) : null;
  const shownFor = useRef(null); // each request is brought into view once, not again when the transcript is expanded later
  useEffect(() => {
    if (!locate || minimized || firstLocated == null || shownFor.current === locate) return;
    shownFor.current = locate;
    follow.current = false;
    scroll.current?.querySelector(`[data-line="${firstLocated}"]`)?.scrollIntoView?.({ block: 'center' });
  }, [locate, minimized, firstLocated]);
  async function copy() {
    try { await navigator.clipboard.writeText(transcript.finalText); setCopyStatus('Copied confirmed transcript.'); }
    catch { setCopyStatus('Select the transcript text to copy it.'); }
  }
  return <section aria-label="Live transcript" className={`flex shrink-0 flex-col border-t border-slate-200 bg-white ${fullscreen ? 'absolute inset-0 z-30' : minimized ? 'h-14' : 'h-[26vh] sm:h-[34vh] min-h-32 max-h-[45%]'}`}>
    <div className="relative flex shrink-0 items-center gap-2 px-4 text-xs">
      <button type="button" aria-expanded={!minimized} onClick={onMinimize} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left font-medium" aria-label={minimized ? 'Expand transcript' : 'Collapse transcript'}>
        {minimized ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />} Transcript <span className="truncate font-normal text-slate-500">{status}</span>
      </button>
      {tools}
      {!minimized && <><button className="flex min-h-11 min-w-11 items-center justify-center" onClick={() => void copy()} disabled={!transcript.finalText} aria-label="Copy transcript"><Copy size={16} aria-hidden="true" /></button><button className="flex min-h-11 min-w-11 items-center justify-center" onClick={onFullscreen} aria-label={fullscreen ? 'Exit full screen transcript' : 'Full screen transcript'}>{fullscreen ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}</button></>}
    </div>
    {!minimized && <div ref={scroll} onScroll={event => { const el = event.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }} className="min-h-0 flex-1 overflow-y-auto px-5 pb-4" role="region" aria-label="Transcript history" tabIndex={0}>
      {copyStatus && <p role="status" className="mb-2 text-xs text-slate-500">{copyStatus}</p>}
      {onRenameSpeaker && <p id="speaker-rename-hint" className={editors ? 'mb-2 text-xs text-slate-500' : 'sr-only'}>The name replaces this speaker’s label on every turn and in the map. Enter saves, Escape cancels.</p>}
      {!lines.length && !transcript.partialText && <p className="text-sm text-slate-500">Your words will appear here.</p>}
      {lines.map(line => {
        const notes = annotationsByLine.get(line.id) || [];
        const linePins = pinsByLine.get(line.id) || [];
        const leadStyle = notes.length
          ? styleForAnnotation(notes[0]).wrap
          : linePins.length
            ? ANNOTATION_STYLES.pin.wrap
            : '';
        const paragraph = !line.speaker
          ? <p className="whitespace-pre-wrap text-sm leading-6">{line.text}</p>
          : (() => {
              const name = speakerNames?.[line.speaker];
              const label = speakerLabel(line, speakerNames);
              return <p className="whitespace-pre-wrap text-sm leading-6">
                {onRenameSpeaker ? <SpeakerLabel speaker={line.speaker} label={label} named={Boolean(name)} onRename={onRenameSpeaker} onEditingChange={trackEditing} />
                  : <span className={labelClass}>{label}</span>}{line.text}</p>;
            })();
        const key = line.speaker ? `${line.id}:${line.speaker}` : String(line.id);
        const asked = located.has(line.id), mark = asked ? 'rounded-r-lg border-l-2 border-amber-500 bg-amber-100/70 px-2.5 py-1.5' : '';
        if (!notes.length && !linePins.length) return <div key={key} data-line={line.id} aria-current={asked ? 'true' : undefined} className={`mb-3 ${mark}`}>{paragraph}</div>;
        return <div key={key} data-line={line.id} aria-current={asked ? 'true' : undefined} data-transcript-annotated="true" className={`mb-3 space-y-1.5 ${mark || leadStyle}`}>
          {paragraph}
          <div className="space-y-1">
            {linePins.map(pin => (
              <div key={pin.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px] leading-4 text-slate-700">
                <span className={`inline-flex rounded-full px-2 py-0.5 font-medium ${ANNOTATION_STYLES.pin.badge}`}>
                  {PIN_STATUS_LABELS[pin.status] || 'Pinned'}
                </span>
              </div>
            ))}
            {notes.map(note => {
              const st = styleForAnnotation(note);
              return <div key={note.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px] leading-4 text-slate-700">
                <span className={`inline-flex rounded-full px-2 py-0.5 font-medium ${st.badge}`}>{note.badge}</span>
                {note.text && <span>{note.text}</span>}
                {note.sources?.length > 0 && (
                  <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    {note.sources.map((src, idx) => (
                      <a key={`${note.id}-src-${idx}`} href={src.url} target="_blank" rel="noreferrer"
                        className="font-medium text-slate-800 underline decoration-slate-400 underline-offset-2 hover:text-slate-950">
                        {src.title} ↗
                      </a>
                    ))}
                  </span>
                )}
              </div>;
            })}
          </div>
        </div>;
      })}
      {transcript.partialText && <p className="whitespace-pre-wrap text-sm leading-6 text-slate-500">{transcript.partialText}</p>}
    </div>}
  </section>;
}
ConversationTranscriptPanel.propTypes = { transcript: PropTypes.object.isRequired, status: PropTypes.string, minimized: PropTypes.bool, onMinimize: PropTypes.func.isRequired, fullscreen: PropTypes.bool, onFullscreen: PropTypes.func.isRequired,
  speakerNames: PropTypes.object, onRenameSpeaker: PropTypes.func, annotationBundle: PropTypes.object, annotationFlags: PropTypes.object, thoughtPins: PropTypes.array, tools: PropTypes.node, locate: PropTypes.object };
