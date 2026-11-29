// Test intent: lct_app/tests/intent/ranked-evidence.md
import { useId } from "react";
import PropTypes from "prop-types";
import { ChevronDown } from "lucide-react";

/**
 * A node's few strongest cited lines, verbatim; each opens the source at exactly that line.
 * Closed lines are not rendered, so they take no space and nothing can focus or read them;
 * `reserveSpace` keeps only the space (`visibility: hidden` can't be focused or read either).
 * `onToggle` (screens that cannot hover) puts them behind a button.
 */
export default function KeyLines({ lines, nodeId, nodeTitle, onOpenVisit, open, reserveSpace, onToggle }) {
  const sectionId = useId();
  if (!lines?.length) return null;
  const section = open || reserveSpace ? (
    <section id={sectionId} aria-label={`Key lines for ${nodeTitle}`} style={open ? undefined : { visibility: "hidden" }}>
      <ul className="space-y-1.5">
        {lines.map((line) => (
          <li key={line.utteranceId}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenVisit?.({ nodeId, utteranceId: line.utteranceId, endUtteranceId: line.utteranceId, seconds: line.startSeconds });
              }}
              title={`Open source at ${line.label}`}
              className="block w-full rounded-md px-2 py-1 text-left text-[13px] leading-5 text-slate-700 transition-colors hover:bg-stone-200/60 focus-visible:outline-2 focus-visible:outline-slate-700"
            >
              <span className="line-clamp-2">“{line.text}”</span>
              <span className="mt-0.5 block text-[11px] text-slate-500">
                {line.speaker ? `${line.speaker} · ` : ""}
                <span className="font-mono tabular-nums">{line.label}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  ) : null;
  if (!onToggle) return section;
  return (
    <div>
      <button
        type="button"
        aria-label={`Key lines: ${nodeTitle}`}
        aria-expanded={Boolean(open)}
        aria-controls={open ? sectionId : undefined}
        onClick={onToggle}
        className="inline-flex min-h-11 items-center gap-1 rounded text-xs font-medium text-slate-600 transition-colors hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700"
      >
        Key lines
        <ChevronDown size={12} aria-hidden="true" className={open ? "rotate-180" : undefined} />
      </button>
      {section}
    </div>
  );
}

KeyLines.propTypes = {
  lines: PropTypes.arrayOf(
    PropTypes.shape({
      utteranceId: PropTypes.string.isRequired,
      speaker: PropTypes.string,
      text: PropTypes.string.isRequired,
      startSeconds: PropTypes.number,
      label: PropTypes.string.isRequired,
    }),
  ),
  nodeId: PropTypes.string.isRequired,
  nodeTitle: PropTypes.string.isRequired,
  onOpenVisit: PropTypes.func,
  open: PropTypes.bool,
  reserveSpace: PropTypes.bool,
  onToggle: PropTypes.func,
};
