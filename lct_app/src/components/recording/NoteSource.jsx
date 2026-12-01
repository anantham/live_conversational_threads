import { useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Play } from 'lucide-react';
import { useConversationPlayback } from '../../hooks/useConversationPlayback.js';
import { mediaOffsetLabel } from '../../services/mediaSeek.js';
import { validMediaSeconds } from '../../services/youtubeMedia.js';
import { speakerLabel } from '../../services/speakerDisplay.js';

const SHOWN = 12;

/** The passages a note was made from, in the order they were said: the visit that was opened, or all of them. */
export function notePassages(bundle, node, range) {
  const all = bundle?.utterances || [];
  const cited = new Set(node?.source_ref?.utterance_ids || []);
  if (range?.utteranceId) {
    const from = all.findIndex(u => u.id === range.utteranceId), to = all.findIndex(u => u.id === range.endUtteranceId);
    if (from >= 0) { const visit = all.slice(from, Math.max(from, to) + 1).filter(u => cited.has(u.id)); if (visit.length) return visit; }
  }
  return all.filter(u => cited.has(u.id));
}

/**
 * What a note on the live map came from: the words, who said them and when. Each passage can be played, when this page
 * holds its audio, and found in the transcript.
 */
export default function NoteSource({ bundle, node, range = null, audio = null, playbackBlocked = '', speakerNames = null, onShowInTranscript = null, onClose }) {
  const passages = useMemo(() => notePassages(bundle, node, range), [bundle, node, range]);
  const [shown, setShown] = useState(SHOWN);
  useEffect(() => setShown(SHOWN), [node?.id, range]);
  const playback = useConversationPlayback(playbackBlocked ? null : audio);
  const player = useRef(null), [wanted, setWanted] = useState(null);
  useEffect(() => setWanted(null), [audio, playbackBlocked, node?.id, range]);
  // A press before the audio is ready is kept, and played from there once it is.
  useEffect(() => {
    const element = player.current;
    if (!wanted || playback.state !== 'ready' || !element) return undefined;
    const play = () => { element.currentTime = playback.toAudio(wanted.seconds); Promise.resolve(element.play()).catch(() => { /* the controls are there */ }); };
    if (element.readyState >= 1) { play(); return undefined; }
    element.addEventListener('loadedmetadata', play, { once: true });
    return () => element.removeEventListener('loadedmetadata', play);
  }, [wanted, playback.state, playback.toAudio]);
  const listen = passage => { setWanted({ seconds: passage.timestamp_start }); void playback.prepare(); };
  const canPlay = !['none', 'failed'].includes(playback.state);

  return <aside aria-label="Selected idea" className="absolute bottom-3 right-3 z-20 flex max-h-[70%] w-96 max-w-[calc(100%-1.5rem)] flex-col rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-sm">
    <div className="flex shrink-0 items-start justify-between gap-3"><h2 className="font-semibold">{node.node_name}</h2><button type="button" className="min-h-11 shrink-0 px-2 text-xs" onClick={onClose}>Close idea</button></div>
    {playback.state === 'ready' && <audio ref={player} controls src={playback.url} aria-label="Recorded audio" className="mb-2 h-9 w-full shrink-0" />}
    {playback.state === 'preparing' && <p role="status" className="mb-2 text-xs text-slate-500">Preparing the audio…</p>}
    {playback.state === 'failed' && <p role="status" className="mb-2 text-xs text-slate-500">This recording’s parts could not be joined for playing. The words below are complete.</p>}
    {playbackBlocked && <p className="mb-2 text-xs text-slate-500">{playbackBlocked}</p>}
    <div className="min-h-0 overflow-y-auto">
      {node.summary && <p className="text-slate-600">{node.summary}</p>}
      <h3 className="mt-3 text-xs font-medium text-slate-500">Where it was said</h3>
      {!passages.length && <p className="mt-1 text-xs text-slate-500">This note names no passage.</p>}
      <ul className="mt-1 space-y-1">
        {passages.slice(0, shown).map(passage => {
          const timed = validMediaSeconds(passage.timestamp_start), at = timed ? mediaOffsetLabel(passage.timestamp_start) || '0:00' : '';
          const who = passage.speaker_id ? speakerLabel({ speaker: passage.speaker_id, displaySpeaker: passage.speaker_name || passage.speaker_display }, speakerNames) : '';
          const words = <><span className="mr-1 font-medium text-slate-700">{[at, who].filter(Boolean).join(' · ')}</span><span className="whitespace-pre-wrap">{passage.text}</span></>;
          return <li key={passage.id} className="flex items-start gap-1">
            {timed && canPlay && <button type="button" onClick={() => listen(passage)} aria-label={`Play from ${at}`} title={`Play from ${at}`}
              className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-full text-amber-700 hover:bg-amber-50 focus-visible:outline-2 focus-visible:outline-slate-700"><Play size={14} aria-hidden="true" /></button>}
            {timed && onShowInTranscript
              ? <button type="button" onClick={() => onShowInTranscript({ start: passage.timestamp_start, end: passage.timestamp_end })} title="Show in the transcript"
                className="min-h-8 min-w-0 flex-1 rounded px-1 py-1.5 text-left text-xs leading-5 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-slate-700">{words}</button>
              : <p className="min-w-0 flex-1 px-1 py-1.5 text-xs leading-5">{words}</p>}
          </li>;
        })}
      </ul>
      {passages.length > shown && <button type="button" className="mt-1 min-h-8 px-1 text-xs underline underline-offset-2" onClick={() => setShown(passages.length)}>Show {passages.length - shown} more</button>}
    </div>
  </aside>;
}
NoteSource.propTypes = { bundle: PropTypes.object.isRequired, node: PropTypes.object.isRequired, range: PropTypes.object, audio: PropTypes.object, playbackBlocked: PropTypes.string,
  speakerNames: PropTypes.object, onShowInTranscript: PropTypes.func, onClose: PropTypes.func.isRequired };
