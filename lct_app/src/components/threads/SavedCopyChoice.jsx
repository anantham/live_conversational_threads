import { useEffect, useId, useRef } from "react";
import PropTypes from "prop-types";

const button = "min-h-11 rounded-lg border border-slate-300 px-4 py-2 text-left text-sm hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700 disabled:opacity-50";
const day = (value) => { const date = new Date(value); return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(); };

/** Another version of a map that is saved here. Nothing has been written; the answer decides. */
export default function SavedCopyChoice({ record, edited, known, busy, error, onKeep, onBoth, onReplace }) {
  const title = useId(), first = useRef(null);
  useEffect(() => { first.current?.focus(); }, []);
  const when = day(record.lastOpenedAt);
  const replace = () => { if (window.confirm(`Replace your copy of “${record.title}” with the file? ${edited ? "Your changes in it will be lost. " : ""}This cannot be undone.`)) onReplace(); };
  return <main className="flex min-h-[100dvh] w-full items-center justify-center bg-[#fafafa] p-4 font-sans text-slate-800">
    <section role="dialog" aria-labelledby={title} className="w-full max-w-md rounded-2xl border border-slate-300 bg-white p-5 sm:p-6">
      <h1 id={title} className="text-lg font-semibold">{known ? "Your copy is different from the file" : "You already have a copy of this map"}</h1>
      <p className="mt-3 break-words text-sm leading-6">“{record.title}” is saved in this browser{when ? `, last opened ${when}` : ""}. {known ? (edited ? "It has your changes; the file does not." : "The file is another version of it.") : `The file you opened is a different version of it${edited ? ", and your copy may have changes of yours" : ""}.`} Nothing has been changed.</p>
      <div className="mt-5 grid gap-3">
        <button ref={first} type="button" className={`${button} border-slate-900 bg-slate-900 text-white hover:bg-slate-800`} disabled={busy} onClick={onKeep}><span className="block font-medium">Open my copy</span><span className="block text-xs">{known ? "Go back to it. " : ""}The file is not used. Your copy stays as it is.</span></button>
        <button type="button" className={button} disabled={busy} onClick={onBoth}><span className="block font-medium">Keep both</span><span className="block text-xs">The file is saved as a second copy and opened. Your copy stays as it is.</span></button>
        <button type="button" className={button} disabled={busy} onClick={replace}><span className="block font-medium">Replace my copy with the file</span><span className="block text-xs">Asks once more.</span></button>
      </div>
      {error && <p role="alert" className="mt-4 text-sm text-rose-900">{error}</p>}
    </section>
  </main>;
}

SavedCopyChoice.propTypes = {
  record: PropTypes.shape({ title: PropTypes.string, lastOpenedAt: PropTypes.string }).isRequired,
  edited: PropTypes.bool, known: PropTypes.bool, busy: PropTypes.bool, error: PropTypes.string,
  onKeep: PropTypes.func.isRequired, onBoth: PropTypes.func.isRequired, onReplace: PropTypes.func.isRequired,
};
