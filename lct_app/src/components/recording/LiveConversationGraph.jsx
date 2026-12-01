import { useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import MinimalGraph from '../MinimalGraph.jsx';
import SpatialLandscapeCanvas from '../threads/SpatialLandscapeCanvas.jsx';
import { flattenThreadsGraph } from '../../services/threadsArtifact.js';
import { indexExplicitEdges } from '../../services/edgeContract.js';
import { enrichGraphNodesWithProvenance } from '../graphProvenance.js';
import { withThreadLanes } from '../threads/threadPresentation.js';
import { readingCopy } from '../../services/mapSpeakers.js';
import { buildSpeakerDisplayNames } from '../../services/speakerDisplay.js';
import { buildSpeakerColorMapForNodes } from '../graph/colorModes.js';
import NoteSource from './NoteSource.jsx';

export default function LiveConversationGraph({ bundle: storedBundle, transcriptVisible, onConfigure, recording, children, quiet, audio = null, playbackBlocked = '', onShowInTranscript = null }) {
  const bundle = useMemo(() => readingCopy(storedBundle), [storedBundle]);
  const [mode, setMode] = useState('landscape');
  // The note that is open, and the visit it was opened at (null: the whole note).
  const [selected, setSelected] = useState(null), [range, setRange] = useState(null), [focus, setFocus] = useState(null), [focusKey, setFocusKey] = useState(0);
  const nodes = useMemo(() => bundle ? withThreadLanes(enrichGraphNodesWithProvenance(indexExplicitEdges(flattenThreadsGraph(bundle.graph_data), bundle.edges, true), bundle.utterances || []), bundle.conversation_threads || []) : [], [bundle]);
  const speakerDisplayNames = useMemo(() => (bundle ? Object.fromEntries(buildSpeakerDisplayNames(bundle)) : {}), [bundle]);
  const speakerColorMap = useMemo(() => buildSpeakerColorMapForNodes(nodes), [nodes]);
  const chosen = nodes.find(n => n.id === selected);
  // `id` can be a function of the note that is open, as the graph view calls it.
  function open(id, visit = null) { setSelected(id); setRange(visit); }
  function select(id) { open(id); setFocus(id); setFocusKey(k => k + 1); }
  const note = chosen && <NoteSource bundle={bundle} node={chosen} range={range} audio={audio} playbackBlocked={playbackBlocked}
    speakerNames={speakerDisplayNames} onShowInTranscript={onShowInTranscript} onClose={() => open(null)} />;

  const viewToggle = (
    <button
      type="button"
      onClick={() => setMode(m => (m === 'landscape' ? 'graph' : 'landscape'))}
      className="rounded-full border border-stone-200 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-stone-100 hover:text-slate-900"
    >
      {mode === 'landscape' ? 'Graph view' : 'Landscape'}
    </button>
  );

  return <div className="relative isolate flex min-h-0 flex-1 flex-col bg-[#fbfaf7]" aria-label="Live conversation graph">
    {bundle ? (
      mode === 'landscape' ? <>
        <div aria-label="Rendered graph" className="flex min-h-0 flex-1 flex-col">
          <SpatialLandscapeCanvas
            bundle={bundle}
            nodes={nodes}
            speakerDisplayNames={speakerDisplayNames}
            speakerColorMap={speakerColorMap}
            onOpenVisit={({ nodeId, utteranceId, endUtteranceId }) => { if (nodeId) open(nodeId, utteranceId ? { utteranceId, endUtteranceId } : null); }}
            overflowMenu={viewToggle}
            showKeyLines={false}
          />
        </div>
        {note}
      </> : <>
        <div className="relative z-50 flex h-11 shrink-0 items-center justify-between border-b border-slate-100 bg-white px-3">
          {bundle.conversation_threads?.length ? <details className="relative max-h-64 w-56 max-w-[70%] overflow-auto rounded-lg border border-slate-200 bg-white text-xs shadow-sm">
            <summary className="min-h-11 cursor-pointer px-3 py-3 font-medium">Threads · {bundle.conversation_threads.length}</summary>
            <div className="px-3 pb-3">{bundle.conversation_threads.map(thread => <details key={thread.id} className="border-t border-slate-100">
              <summary className="min-h-11 cursor-pointer py-3">{thread.title}</summary>
              {thread.steps.map((step, i) => <button key={`${step.moment_id}-${i}`} className="block min-h-11 w-full py-2 text-left text-slate-600 hover:text-slate-900" onClick={() => select(step.moment_id)}>{nodes.find(n => n.id === step.moment_id)?.node_name || 'Source moment'}</button>)}
            </details>)}</div>
          </details> : <span />}
          {viewToggle}
        </div>
        <div className="relative min-h-0 flex-1 bg-white">
          <MinimalGraph graphData={nodes} semanticEdges={bundle.edges} argumentTopology={bundle.argument_topology} selectedNode={selected} setSelectedNode={open}
            focusNode={focus} focusRequestKey={focusKey} viewportReservationKey={String(transcriptVisible)} diagnosticsEnabled={false} hideWeaknessLenses />
        </div>
        {note}
      </>
    ) : recording && quiet ? null : <div className="flex h-full flex-col items-center justify-center px-6 text-center">
      {recording && onConfigure && <button className="mt-3 min-h-11 px-3 text-xs underline underline-offset-4" onClick={onConfigure}>Set up live map</button>}
    </div>}
    {children}
  </div>;
}
LiveConversationGraph.propTypes = { bundle: PropTypes.object, transcriptVisible: PropTypes.bool, onConfigure: PropTypes.func, recording: PropTypes.bool, children: PropTypes.node, quiet: PropTypes.bool,
  audio: PropTypes.object, playbackBlocked: PropTypes.string, onShowInTranscript: PropTypes.func };
