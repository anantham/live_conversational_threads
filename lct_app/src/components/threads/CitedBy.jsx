import { useCallback, useState } from "react";
import PropTypes from "prop-types";

// Transcript → map (ADR-077): a quiet marker on a cited passage, opened on demand (drill, don't dump).
export default function CitedBy({ cited, open, onToggle, onSelect }) {
  const count = cited.nodes.length + cited.links.length;
  return <div className="mt-1">
    <button type="button" aria-expanded={open} onClick={onToggle}
      aria-label={`Cited by ${count} map ${count === 1 ? "item" : "items"}`}
      className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] text-slate-400 transition-colors hover:bg-amber-50 hover:text-amber-800 focus-visible:outline-2 focus-visible:outline-amber-600">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500/70" />cited · {count}
    </button>
    {open && <ul className="mt-1 space-y-0.5 border-l border-amber-200 pl-2 text-[11px]">
      {cited.nodes.map(item => <li key={`n:${item.id}`}>
        <button type="button" onClick={() => onSelect?.(item.id)} disabled={!onSelect}
          className="text-left text-slate-600 hover:text-amber-800 disabled:hover:text-slate-600">
          <span className="mr-1 text-[10px] uppercase tracking-wider text-slate-400">{item.tier}</span>{item.name}
        </button>
      </li>)}
      {cited.links.map((link, index) => <li key={`l:${link.id}:${index}`} className="text-slate-500">
        <button type="button" onClick={() => onSelect?.(link.nodeId)} disabled={!onSelect || !link.nodeId}
          className="text-left hover:text-amber-800 disabled:hover:text-slate-500">
          <span className="mr-1 text-[10px] uppercase tracking-wider text-slate-400">link</span>{link.from} → {link.to}
          {link.relation && <span className="text-slate-400"> ({link.relation})</span>}
          <span className="block italic text-slate-400">&ldquo;{link.quote}&rdquo;</span>
        </button>
      </li>)}
    </ul>}
  </div>;
}
CitedBy.propTypes = { cited: PropTypes.object.isRequired, open: PropTypes.bool, onToggle: PropTypes.func, onSelect: PropTypes.func };

/** Which passages have their citations open; each toggles independently. */
export function useOpenCitations() {
  const [open, setOpen] = useState(() => new Set());
  const toggle = useCallback((id) => setOpen(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  return [open, toggle];
}
