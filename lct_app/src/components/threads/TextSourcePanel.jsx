import { useEffect, useMemo, useRef, useState } from "react";
import PropTypes from "prop-types";
import { X } from "lucide-react";
import SourceSpeakerEditor from "./SourceSpeakerEditor";
import { validYouTubeRef } from "../../services/youtubeMedia";
import { buildMediaSeekUrl, mediaOffsetLabel, selectMediaRef } from "../../services/mediaSeek";
import { readingCopy } from "../../services/mapSpeakers";
import { buildSpeakerDisplayNames, transcriptSpeakerLabels } from "../../services/speakerDisplay";
import { activeUtteranceAtTime } from "./playheadSyncModel";
import CitedBy, { useOpenCitations } from "./CitedBy";

function tierSummary(bundle) {
  const nodes = Array.isArray(bundle?.graph_data) ? bundle.graph_data : [];
  const counts = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  for (const node of nodes) {
    if (counts[node?.semantic_level] != null) counts[node.semantic_level]++;
  }
  const labels = [[5, "arcs"], [4, "themes"], [3, "topics"], [2, "ideas"], [1, "chunks"]];
  return labels.filter(([lvl]) => counts[lvl] > 0).map(([lvl, label]) => `${counts[lvl]} ${label}`).join(" · ");
}

export default function TextSourcePanel({
  bundle,
  selection = null,
  compact = false,
  onClose,
  onRenameSpeaker,
  namesStayInView = false,
  sectionMode,
  onSectionChange,
  audioUrl = "",
  playheadSeconds = null,
  followPlayhead = true,
  onToggleFollowPlayhead,
  onPlayheadTimeUpdate,
  audioSeekRequest = null,
  onAudioSeekHandled,
  citations = null,
  onSelectCitation,
}) {
  const [openCitations, toggleCitations] = useOpenCitations();
  const transcript = typeof bundle.full_transcript === "string" ? bundle.full_transcript : "";
  const utterances = useMemo(() => {
    const rows = readingCopy(bundle).utterances;
    return Array.isArray(rows) ? rows : [];
  }, [bundle]);
  const referenceNotes = bundle.meeting_metadata?.reference_notes || null;
  const hasGeminiNotes = Boolean(referenceNotes && (referenceNotes.summary || referenceNotes.quick_notes || referenceNotes.next_steps));
  const driveMediaRef = useMemo(() => {
    const selected = selectMediaRef(bundle.media_refs);
    return selected?.provider === "google_drive" ? selected : null;
  }, [bundle.media_refs]);
  // The full transcript is the source word for word, so only labels of people with a name are replaced in it.
  const displayLabels = useMemo(() => transcriptSpeakerLabels(transcript, buildSpeakerDisplayNames(bundle)), [transcript, bundle]);
  const unsupportedRecording = (bundle.media_refs || []).some(ref => ref?.provider === "youtube" && !validYouTubeRef(ref));
  const [localMode, setLocalMode] = useState(() => selection?.kind === "utterance" || !transcript ? "utterances" : "transcript");
  const mode = !transcript && localMode !== "gemini" ? "utterances" : sectionMode || localMode;
  const setMode = (next) => { if (onSectionChange) onSectionChange(next); else setLocalMode(next); };
  const selectedRef = useRef(null);
  const scrollRef = useRef(null);
  const audioRef = useRef(null);
  const activePlayheadUtterance = useMemo(
    () => activeUtteranceAtTime(utterances, playheadSeconds),
    [utterances, playheadSeconds],
  );
  // A seek waits for the audio's metadata: setting the position earlier is ignored by some browsers.
  // Once applied, the request is cleared so a reopened drawer does not jump back to it.
  useEffect(() => {
    const element = audioRef.current;
    if (!audioSeekRequest || !Number.isFinite(audioSeekRequest.seconds) || !element) return undefined;
    const apply = () => {
      try { element.currentTime = Math.max(0, audioSeekRequest.seconds); } catch { /* unready media */ }
      onAudioSeekHandled?.();
    };
    if (element.readyState >= 1) { apply(); return undefined; }
    element.addEventListener("loadedmetadata", apply, { once: true });
    return () => element.removeEventListener("loadedmetadata", apply);
  // audioUrl: a seek can be requested while the saved audio is still being read; apply it once the player exists.
  }, [audioSeekRequest, onAudioSeekHandled, audioUrl]);
  // The player lives in this drawer, so closing the drawer stops it; the page's playhead goes with it.
  // A seek that never landed is dropped with the player, so a reopened drawer does not jump to it.
  const playerAlive = useRef(false);
  useEffect(() => {
    if (!audioUrl) return undefined;
    playerAlive.current = true;
    return () => { playerAlive.current = false; onPlayheadTimeUpdate?.(null); onAudioSeekHandled?.(); };
  }, [audioUrl, onPlayheadTimeUpdate, onAudioSeekHandled]);
  const reportTime = (event) => { if (playerAlive.current) onPlayheadTimeUpdate?.(event.currentTarget.currentTime); };
  useEffect(() => {
    if (sectionMode) return;
    if (selection?.kind === "utterance") setLocalMode("utterances");
    else if (selection?.kind === "transcript") setLocalMode("transcript");
  }, [selection, sectionMode]);
  const range = useMemo(() => {
    if (selection?.kind !== "transcript") return null;
    const { start, end } = selection;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > transcript.length) return null;
    return { start, end };
  }, [selection, transcript]);
  // A cited run spans utteranceId..endUtteranceId in source order; every row in it is marked.
  const citedRows = useMemo(() => {
    if (selection?.kind !== "utterance" || selection.utteranceId == null) return null;
    const startIdx = utterances.findIndex((row) => row?.id != null && String(row.id) === String(selection.utteranceId));
    if (startIdx < 0) return null;
    const endIdx = selection.endUtteranceId == null ? startIdx : utterances.findIndex((row) => row?.id != null && String(row.id) === String(selection.endUtteranceId));
    return { start: startIdx, end: endIdx >= startIdx ? endIdx : startIdx };
  }, [selection, utterances]);
  // Scroll on a new selection or section change only, never because the bundle re-rendered
  // (a speaker rename must not yank the reader back to the highlight).
  const citedStart = citedRows?.start, citedEnd = citedRows?.end, rangeStart = range?.start, rangeEnd = range?.end;
  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: citedEnd > citedStart ? "start" : "center" });
  }, [mode, selection, rangeStart, rangeEnd, citedStart, citedEnd]);
  // Declared after the selection scroll: when both run in one commit (Follow in passages), following wins.
  useEffect(() => {
    if (!followPlayhead || activePlayheadUtterance?.id == null) return;
    scrollRef.current?.querySelector?.('[data-playhead-active="true"]')?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [followPlayhead, activePlayheadUtterance?.id, mode]);

  const renderRaw = (start, end) => {
    if (!range || end <= range.start || start >= range.end) return transcript.slice(start, end);
    const markedStart = Math.max(start, range.start);
    const markedEnd = Math.min(end, range.end);
    return <>{transcript.slice(start, markedStart)}<mark ref={selectedRef} className="bg-amber-200">{transcript.slice(markedStart, markedEnd)}</mark>{transcript.slice(markedEnd, end)}</>;
  };
  const renderedTranscript = [];
  let cursor = 0;
  displayLabels.forEach(({ start, end, speakerId, text }, index) => {
    if (cursor < start) renderedTranscript.push(<span key={`raw-${index}`}>{renderRaw(cursor, start)}</span>);
    // A selection that crosses the original label displays its raw bytes so
    // the selected text still agrees with the original source offsets.
    const overlapsSelection = range && start < range.end && end > range.start;
    renderedTranscript.push(overlapsSelection
      ? <span key={`label-${index}`}>{renderRaw(start, end)}</span>
      : <span key={`label-${index}`} data-speaker-id={speakerId}>{text}</span>);
    cursor = end;
  });
  renderedTranscript.push(<span key="raw-last">{renderRaw(cursor, transcript.length)}</span>);

  return <aside aria-label="Text source" style={compact ? { maxHeight: "min(60dvh, 60%)" } : undefined} className={`lct-source-panel flex min-h-0 shrink-0 flex-col border-slate-200 bg-white p-3 text-xs text-slate-700 ${compact ? "overflow-y-auto border-b" : "overflow-hidden w-[360px] max-w-[38vw] border-r"}`}>
    <div className="flex shrink-0 items-center justify-between gap-2">
      <h2 className="font-medium text-slate-800">Original source text</h2>
      <button type="button" onClick={onClose} aria-label="Close source" title="Close source" className="inline-flex size-8 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-slate-700"><X size={16} aria-hidden="true" /></button>
    </div>
    {unsupportedRecording && <p role="status" className="mb-2 shrink-0 text-amber-800">YouTube source unavailable. The recording link or timing information could not be verified. You can still read the transcript below.</p>}
    {audioUrl && (
      <div className="mb-2 shrink-0 space-y-1.5 rounded-lg border border-slate-200 bg-stone-50 p-2">
        <audio
          ref={audioRef}
          controls
          src={audioUrl}
          aria-label="Recorded conversation audio"
          className="h-9 w-full"
          onTimeUpdate={reportTime}
          onSeeked={reportTime}
        />
        {onToggleFollowPlayhead && (
          <div className="flex items-center justify-between text-[11px] text-slate-600">
            {/* Only the passage list marks and follows the playing turn, so the full transcript offers a way there. */}
            {mode === "utterances" ? <button
              type="button"
              aria-pressed={followPlayhead}
              onClick={onToggleFollowPlayhead}
              className={`rounded-full px-2 py-0.5 font-medium transition-colors ${followPlayhead ? "bg-emerald-100 text-emerald-900" : "bg-slate-200/70 text-slate-600"}`}
            >
              {followPlayhead ? "Following playback" : "Follow playback"}
            </button> : utterances.length > 0 ? <button type="button" onClick={() => { setMode("utterances"); if (!followPlayhead) onToggleFollowPlayhead(); }}
              className="rounded-full bg-slate-200/70 px-2 py-0.5 font-medium text-slate-600 transition-colors hover:bg-slate-200">Follow in passages</button> : <span />}
            {Number.isFinite(playheadSeconds) && <span className="font-mono tabular-nums text-slate-400">{mediaOffsetLabel(playheadSeconds) || "0:00"}</span>}
          </div>
        )}
      </div>
    )}
    {((transcript && utterances.length > 0) || hasGeminiNotes) && <div role="group" aria-label="Text source section" className="mb-2 flex flex-wrap gap-1.5">
      {transcript && <button type="button" aria-pressed={mode === "transcript"} onClick={() => setMode("transcript")} className="min-h-11 rounded px-2 aria-pressed:bg-amber-100">Full transcript</button>}
      {utterances.length > 0 && <button type="button" aria-pressed={mode === "utterances"} onClick={() => setMode("utterances")} className="min-h-11 rounded px-2 aria-pressed:bg-amber-100">Passages</button>}
      {hasGeminiNotes && <button type="button" aria-pressed={mode === "gemini"} onClick={() => setMode("gemini")} className="min-h-11 rounded px-2 aria-pressed:bg-amber-100">Compare Gemini</button>}
    </div>}
    {onRenameSpeaker && mode !== "gemini" && <div className="max-h-[45dvh] shrink-0 overflow-y-auto"><SourceSpeakerEditor bundle={bundle} onRenameSpeaker={onRenameSpeaker} namesStayInView={namesStayInView} /></div>}
    <div ref={scrollRef} data-viewer-scroll="text-source" aria-label="Original source passages" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto rounded border border-slate-100 bg-stone-50 p-2 leading-5">
      {mode === "transcript" && transcript && <pre className="whitespace-pre-wrap break-words font-sans">{renderedTranscript}</pre>}
      {mode === "utterances" && utterances.map((row, rowIdx) => {
        const selected = Boolean(citedRows && rowIdx >= citedRows.start && rowIdx <= citedRows.end);
        const firstSelected = selected && rowIdx === citedRows.start;
        const isPlaying = activePlayheadUtterance && String(row.id) === String(activePlayheadUtterance.id);
        const offset = mediaOffsetLabel(row.timestamp_start);
        const driveUrl = driveMediaRef ? buildMediaSeekUrl(driveMediaRef, row.timestamp_start) : null;
        return <div key={row.id} ref={firstSelected ? selectedRef : undefined} aria-current={selected ? "true" : undefined} data-playhead-active={isPlaying ? "true" : undefined} className={`mb-2 rounded p-2 transition-colors ${isPlaying ? "bg-emerald-50/80 ring-1 ring-inset ring-emerald-200" : selected ? "bg-amber-50 ring-1 ring-inset ring-amber-200" : "bg-white"}`}>
          {(row.speaker_id || offset) && <div className="flex flex-wrap items-center justify-between gap-2">
            {row.speaker_id ? <span className="font-medium text-slate-700">{row.speaker_id}</span>
              : !driveUrl && <span className="tabular-nums text-slate-500">{offset}</span>}
            {driveUrl && offset && (
              <a href={driveUrl} target="_blank" rel="noreferrer" className="text-[11px] text-slate-500 underline decoration-slate-300 underline-offset-2 hover:text-slate-900">
                Drive {offset} ↗
              </a>
            )}
          </div>}
          <p className="mt-1 whitespace-pre-wrap break-words">{row.text}</p>
          {citations?.get(String(row.id)) && <CitedBy cited={citations.get(String(row.id))} open={openCitations.has(String(row.id))}
            onToggle={() => toggleCitations(String(row.id))} onSelect={onSelectCitation} />}
        </div>;
      })}
      {mode === "gemini" && hasGeminiNotes && (
        <div className="space-y-3 p-1">
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-800">Threads map (this view)</p>
            {tierSummary(bundle) && <p className="mt-1 text-[11px] font-medium text-slate-700">{tierSummary(bundle)}</p>}
            {bundle.executive_summary && <p className="mt-1.5 whitespace-pre-line text-slate-700">{bundle.executive_summary}</p>}
          </div>
          {referenceNotes.summary && (
            <div className="rounded-lg border border-slate-200 bg-white p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Gemini summary (baseline)</p>
              <p className="mt-1 whitespace-pre-line text-slate-700">{referenceNotes.summary}</p>
            </div>
          )}
          {referenceNotes.next_steps && (
            <div className="rounded-lg border border-slate-200 bg-white p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Gemini next steps</p>
              <p className="mt-1 whitespace-pre-line text-slate-700">{referenceNotes.next_steps}</p>
            </div>
          )}
          {referenceNotes.quick_notes && (
            <div className="rounded-lg border border-slate-200 bg-white p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Gemini quick notes</p>
              <p className="mt-1 whitespace-pre-line text-slate-700">{referenceNotes.quick_notes}</p>
            </div>
          )}
        </div>
      )}
      {!transcript && !utterances.length && mode !== "gemini" && <p>No transcript text is available in this artifact.</p>}
    </div>
  </aside>;
}

TextSourcePanel.propTypes = { bundle: PropTypes.object.isRequired, selection: PropTypes.object, compact: PropTypes.bool, onClose: PropTypes.func, onRenameSpeaker: PropTypes.func, namesStayInView: PropTypes.bool, sectionMode: PropTypes.oneOf(["transcript", "utterances", "gemini"]), onSectionChange: PropTypes.func, audioUrl: PropTypes.string, playheadSeconds: PropTypes.number, followPlayhead: PropTypes.bool, onToggleFollowPlayhead: PropTypes.func, onPlayheadTimeUpdate: PropTypes.func, audioSeekRequest: PropTypes.object , onAudioSeekHandled: PropTypes.func, citations: PropTypes.instanceOf(Map), onSelectCitation: PropTypes.func };
