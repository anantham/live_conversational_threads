import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ChevronDown, Rows3 } from "lucide-react";
import PropTypes from "prop-types";

import { useDataProvider } from "../services/dataProvider";
import MinimalGraph from "../components/MinimalGraph";
import MinimalLegend from "../components/MinimalLegend";
import NodeDetail from "../components/NodeDetail";
import TimelineRibbon from "../components/TimelineRibbon";
import ThreadsFileButton from "../components/threads/ThreadsFileButton";
import DriveThreadsGate from "../components/threads/DriveThreadsGate";
import PublicDriveThreadsGate from "../components/threads/PublicDriveThreadsGate";
import SavedCopyChoice from "../components/threads/SavedCopyChoice";
import GeneratedMapNotice from "../components/threads/GeneratedMapNotice";
import ThreadsViewerHeader from "../components/threads/ThreadsViewerHeader";
import ThreadsViewerToolbar from "../components/threads/ThreadsViewerToolbar";
import SpatialLandscapeCanvas from "../components/threads/SpatialLandscapeCanvas";
import { reportLostSave } from "../services/lostSaveNotices";
import { buildViewerFindGroups } from "../components/threads/viewerFindModel";
import { buildConversationSearchDocuments } from "../services/conversationSearch";
import { buildSpeakerContributions } from "../components/graph/speakerContributions";
import DiscussionView from "../components/discussion/DiscussionView";
import PublicThreadsLoader from "./PublicThreadsLoader";
import MobileConversationDeck from "../components/threads/MobileConversationDeck";
import YouTubeSourcePanel from "../components/threads/YouTubeSourcePanel";
import TextSourcePanel from "../components/threads/TextSourcePanel";
import {CardDisplayProvider,CardDisplaySettings} from "../components/threads/CardDisplaySettings";
import {viewerMenuRow} from "../components/threads/viewerMenuRow";
import {withThreadLanes} from "../components/threads/threadPresentation";
import {buildMobileConversationDeck,mobileDeckStateForNode} from "../components/threads/mobileConversationDeckModel";
import { renameArtifactSpeaker, selectYouTubeRef, validMediaSeconds } from "../services/youtubeMedia";
import { buildSpeakerColorMapForNodes } from "../components/graph/colorModes";
import { COMPACT_VIEWER_QUERY, useMediaQuery } from "../hooks/useMediaQuery";
import { useViewerHistory } from "../hooks/useViewerHistory";
import { buildSpeakerDisplayNames } from "../services/speakerDisplay";
import { useLocalConversationPlayback } from "../hooks/useLocalConversationAudio";
import { useSavedAudioDownload } from "../hooks/useSavedAudioDownload";
import {
  artifactFingerprint,
  flattenThreadsGraph,
  readThreadsFile,
  validateThreadsArtifact,
} from "../services/threadsArtifact";
import { readingCopy } from "../services/mapSpeakers";
import { indexExplicitEdges } from "../services/edgeContract";
import { generatedMapHasAudio, readGeneratedMap, releaseGeneratedMap } from "../services/cloud/generatedMapHandoff.js";
import { applyMergeNodes, applyReturnToThread, applySplitNodeAtVisit, recordBoundaryCorrection } from "../services/cloud/boundaryLearningStore.js";
import { recordUserFlag } from "../services/cloud/mapAudit.js";
import { recordQualitySnapshot } from "../services/cloud/qualityLedgerStore.js";
import { addReactionMarker } from "../components/threads/conversationTimelineModel";
import { viewerLensRequest } from "../services/cloud/viewerLensRequest.js";
import { runEpistemicAnalysis } from "../services/cloud/epistemicPipeline.js";
import { findClaimIndex, withClaimEvidence, withEpistemic } from "../services/cloud/bundleFieldMerge.js";
import { configuredMapRoutes, MAP_PROVIDERS, verifyFactualClaim } from "../services/cloud/openRouterClient.js";
import { useSitesRuntime } from "../contexts/SitesRuntimeContext";
import { enrichGraphNodesWithProvenance } from "../components/graphProvenance";
import {
  getThreadsLibraryRecord,
  getThreadsLibraryRecordByDriveFileId,
  keepSavedArtifact,
  openThreadsArtifact,
  rememberThreadsArtifact,
  replaceSavedArtifact,
  saveArtifactBeside,
} from "../services/threadsLibraryStore";

const NO_ROWS = [];

/**
 * Static, LCT-backend-free viewer for a `.threads` artifact (ADR-036).
 *
 * The whole point: this renders a self-contained conversation map entirely
 * client-side. It makes no private LCT backend calls. A local file is a possession
 * capability; a Drive link instead uses recipient Google authorization solely
 * to fetch the permissioned artifact. (App.jsx exempts /view from the
 * backend-reachability gate.)
 * Explicit &public=1 links use a credential-free public Drive relay instead.
 *
 * The data comes from a `.threads` file (drag-drop, file-picker, ?src=<url>, or
 * a recipient-authorized Google Drive fetch via ?driveFile=<file-id>).
 * We pass NO conversationId to the child components, which gates off every
 * backend call they would otherwise make (fact-check, speaker fetch/save,
 * preference persistence, utterance loading). Audio is not part of the bundle.
 */

// A copy that is not what it was opened with (or it is not known what that was) counts as changed.
const changed = ({ bundle, opened }) => artifactFingerprint(bundle) !== opened;
// Enough of a library record to save to it again.
const withoutBundle = (record) => ({ ...record, bundle: undefined });
// How long to wait for this browser's library before showing a map without it.
const LIBRARY_ANSWER_MS = 8000;
const SHARE_LINK_ERRORS = {
  missing: "This shared map could not be found. The link may have moved or expired; ask whoever sent it for a new one.",
  refused: "The site holding this shared map did not let it be opened. Ask whoever sent the link for a downloaded copy.",
  unreachable: "This shared map could not be reached. Its host may be offline, or may not allow other sites to open its files.",
  notMap: "This link does not lead to a Threads map file.",
};

export default function ThreadsViewer({ privateBundle, onPrivateClose }) {
  return <CardDisplayProvider><ThreadsViewerContent privateBundle={privateBundle} onPrivateClose={onPrivateClose} /></CardDisplayProvider>;
}

function ThreadsViewerContent({ privateBundle, onPrivateClose }) {
  const privateMode = privateBundle !== undefined;
  const dataProvider = useDataProvider();
  const sitesRuntime = useSitesRuntime();
  const [epistemicRunning, setEpistemicRunning] = useState(false);
  const [epistemicError, setEpistemicError] = useState("");
  const [verifyingClaimId, setVerifyingClaimId] = useState(null);
  // Why a claim check gave no result. Not part of libraryStatus: a save and a claim check can each fail on
  // the same map, and neither message may replace the other.
  const [claimNotice, setClaimNotice] = useState("");
  const location = useLocation();
  const navigate = useNavigate();
  const { artifactId, publicId } = useParams();
  const generatedMapId = !privateMode && !publicId && location.state?.remember === false ? location.state?.generatedMapId : null;
  const generatedBundle = useMemo(() => readGeneratedMap(generatedMapId), [generatedMapId]);
  const ephemeral = !privateMode && !publicId && location.state?.remember === false && Boolean(generatedMapId || location.state?.threadsBundle);
  const driveFileId = privateMode || typeof window === "undefined"
    ? ""
    : new URLSearchParams(location.search).get("driveFile") || "";
  const DriveOpener = new URLSearchParams(location.search).get("public") === "1"
    ? PublicDriveThreadsGate : DriveThreadsGate;
  const [bundle, setBundle] = useState(null);
  const [historySession, setHistorySession] = useState(0);
  const viewerRoot = useRef(null);
  // Background passes (epistemic lenses, claim checks) finish after the user may have edited the map or
  // opened or closed one. Every change of the bundle goes through one of two helpers, so `bundleRef` is
  // always the latest map and `mapEpochRef` changes exactly when a different map (or none) is shown.
  const bundleRef = useRef(null);
  const mapEpochRef = useRef(0);
  // A new object each time a different map (or none) is shown; it counts that map's saves. Unlike the epoch
  // it ignores unmounting, which StrictMode imitates on mount while the opening save is already running.
  const shownMapRef = useRef({ saves: 0 });
  const onScreenRef = useRef(true);
  const verifyControllerRef = useRef(null);
  const epistemicControllerRef = useRef(null);
  /** Show a different map, or none: cancels and forgets every background pass of the old one. */
  const replaceMap = useCallback((next) => {
    mapEpochRef.current += 1;
    shownMapRef.current = { saves: 0 };
    verifyControllerRef.current?.abort();
    epistemicControllerRef.current?.abort();
    verifyControllerRef.current = null;
    epistemicControllerRef.current = null;
    setVerifyingClaimId(null);
    setClaimNotice("");
    setEpistemicRunning(false);
    setEpistemicError("");
    bundleRef.current = next;
    setBundle(next);
  }, []);
  /** Apply an edit to the map that is shown. */
  const commitEdit = useCallback((next) => {
    bundleRef.current = next;
    setBundle(next);
  }, []);
  // Leaving the viewer is a switch to no map: results that arrive afterwards are dropped.
  // A layout effect, because a passive cleanup can run after promises that settle once the page is gone.
  useLayoutEffect(() => {
    onScreenRef.current = true;
    return () => {
      onScreenRef.current = false;
      mapEpochRef.current += 1;
      verifyControllerRef.current?.abort();
      epistemicControllerRef.current?.abort();
    };
  }, []);
  const [graphNavigation, setGraphNavigation] = useState(null);
  const [graphRevision, setGraphRevision] = useState(0);
  const [discussionExpanded, setDiscussionExpanded] = useState([]);
  const [sourcePosition, setSourcePosition] = useState(null);
  const [textSourceMode, setTextSourceMode] = useState("transcript");
  const [viewMode, setViewMode] = useState(() => !privateMode && typeof window !== "undefined" && window.location.hash.startsWith("#discussion=") ? "discussion" : "landscape");
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [graphToolsHost, setGraphToolsHost] = useState(null);
  const [graphTierHost, setGraphTierHost] = useState(null);
  const [graphReadingHost, setGraphReadingHost] = useState(null);
  const [discussionFocus, setDiscussionFocus] = useState(null);
  const [error, setError] = useState("");
  const [libraryStatus, setLibraryStatus] = useState(null);
  const [dragging, setDragging] = useState(false);
  // True while a ?src= hosted artifact is fetching, so a recipient who opened a
  // shared link sees a loading state — not the "drop a file" prompt — until the
  // map arrives. Seeded from the URL so the very first render is already loading.
  const [srcLoading, setSrcLoading] = useState(
    () =>
      privateMode || Boolean(artifactId || generatedMapId || location.state?.threadsBundle) ||
      (typeof window !== "undefined"
        && ["src", "driveFile"].some((key) => new URLSearchParams(window.location.search).has(key))),
  );
  const [driveRefreshRequested, setDriveRefreshRequested] = useState(false);
  const [selectedNode, setSelectedNode] = useState(null);
  const [mediaNode, setMediaNode] = useState(null);
  const [sourceSeek, setSourceSeek] = useState(null);
  const [sourceTextSelection, setSourceTextSelection] = useState(null);
  const [playheadSeconds, setPlayheadSeconds] = useState(null);
  const [followPlayhead, setFollowPlayhead] = useState(true);
  const [audioSeekRequest, setAudioSeekRequest] = useState(null);
  const conversationId = bundle?.conversation_id || null;
  const hasYouTubeSource = Boolean(bundle && selectYouTubeRef(bundle));
  // A public copy can carry the same conversation id as a recording on this device; its page must not
  // play the owner's private local audio under a "visible to everyone" banner.
  const { url: storedLocalAudioUrl, toAudio, toTranscript } = useLocalConversationPlayback(conversationId, !hasYouTubeSource && !publicId);
  const routedAudioFile = !hasYouTubeSource && !publicId ? (location.state?.audioFile || null) : null;
  const [routedAudioUrl, setRoutedAudioUrl] = useState(null);
  useEffect(() => {
    if (!routedAudioFile || typeof URL?.createObjectURL !== "function") {
      setRoutedAudioUrl(null);
      return undefined;
    }
    const objectUrl = URL.createObjectURL(routedAudioFile);
    setRoutedAudioUrl(objectUrl);
    return () => { URL.revokeObjectURL(objectUrl); };
  }, [routedAudioFile]);
  const localAudioUrl = routedAudioUrl || storedLocalAudioUrl;
  // The player reports its own time; everything else here is in the transcript's.
  const playedTo = useCallback(seconds => setPlayheadSeconds(seconds == null ? null : toTranscript(seconds)), [toTranscript]);
  // Downloads of the same local audio: only in the view of a map just generated from audio, and only for that
  // conversation. Never for a public or private-cloud copy, nor for a file opened afterwards in this page.
  const [audioConversationId, setAudioConversationId] = useState(null);
  const savedAudio = useSavedAudioDownload(conversationId, ephemeral && conversationId === audioConversationId);
  useEffect(() => { setPlayheadSeconds(null); setAudioSeekRequest(null); }, [conversationId]);
  const playerSeekRequest = useMemo(() => (audioSeekRequest ? { ...audioSeekRequest, seconds: toAudio(audioSeekRequest.seconds) } : null), [audioSeekRequest, toAudio]);
  const audioSeekHandled = useCallback(() => setAudioSeekRequest(null), []);
  const [readingPath, setReadingPath] = useState({threadId: null, nodeIds: []});
  const sourceSeekHandled = useCallback(() => setSourceSeek(null), []);
  const [visibleGraphLevel, setVisibleGraphLevel] = useState(null);
  const [argumentTraceFrom, setArgumentTraceFrom] = useState(null);
  // The part of the conversation currently fanned into (null = whole call). Drives
  // the dynamic header so the title/summary track where you've zoomed.
  const [focusNode, setFocusNode] = useState(null);
  // Canvas-only "focus mode": hide all chrome (header, legend, timeline, graph
  // toolbar) so only the nodes remain. Esc exits.
  const [focusMode, setFocusMode] = useState(false);
  const [mobileMapOpen, setMobileMapOpen] = useState(false);
  const [mapTarget, setMapTarget] = useState(null);
  const [mapRequest,setMapRequest]=useState(0);
  const requestMapTarget=useCallback((id)=>{setMapTarget(id);setMapRequest(n=>n+1);},[]);
  const [mobileDeckState, setMobileDeckState] = useState(null);
  const [mobileReadingPath,setMobileReadingPath]=useState("");
  const consumedRouteState = useRef(false);
  const compactViewer = useMediaQuery(COMPACT_VIEWER_QUERY);
  const narrowViewer = useMediaQuery("(max-width: 639px)");

  useEffect(() => {
    if (!compactViewer && viewMode === "cards") {
      setViewMode("graph");
      setMobileMapOpen(false);
    }
  }, [compactViewer, viewMode]);

  useEffect(() => {
    if (privateMode) return;
    const showLinkedDiscussion = () => {
      if (window.location.hash.startsWith("#discussion=")) {
        setFocusMode(false);
        setMobileMapOpen(false);
        setViewMode("discussion");
      }
    };
    window.addEventListener("hashchange", showLinkedDiscussion);
    return () => window.removeEventListener("hashchange", showLinkedDiscussion);
  }, [privateMode]);

  useEffect(() => {
    if (!focusMode) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") setFocusMode(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusMode]);

  // Every save on this device goes through here. The status line and link belong to the map that is shown,
  // so a save that finishes after another map was opened (or none, or the viewer was left) leaves them
  // alone. A failure then is still said, separately: that map is no longer on screen to download. Each save
  // holds the whole map, so only a map's newest save speaks for it.
  const saveMap = useCallback((map, { saved, failed }) => {
    const shown = shownMapRef.current;
    const save = (shown.saves += 1);
    // To the copy that is shown, whatever else has the same conversation id. Decided when the write runs: an edit can be
    // queued behind the opening, or behind a save that had to go to another copy. Where the map came from is only a
    // fallback there, for a copy that was removed meanwhile: another tab may have stored a newer file name and Drive link.
    shown.write = rememberThreadsArtifact(map, () => (shown.copy ? { of: shown.copy, fallbackSource: shown.source }
      : { ...shown.source, unopened: shown.file })).then((record) => {
      shown.copy = withoutBundle(record);
      if (shown.saves === save) shown.unsaved = false;
      if (shownMapRef.current === shown && shown.saves === save) setLibraryStatus({ state: "saved", message: saved, recordId: record.id });
    }).catch((cause) => {
      console.error("[ThreadsViewer] Could not save the map:", cause);
      if (shown.saves !== save) return;
      shown.unsaved = true;
      if (onScreenRef.current && shownMapRef.current === shown) setLibraryStatus({ state: "error", message: failed(cause) });
      else reportLostSave(map.conversation_title || map.conversation_name || "Untitled conversation");
    });
  }, []);

  const showMap = useCallback((data) => {
    try {
      const validated = validateThreadsArtifact(data);
      replaceMap(validated);
      setAudioConversationId(null); // only the handoff below turns it on, for its own map
      setHistorySession((value) => value + 1);
      setGraphNavigation(null);
      setGraphRevision(0);
      setDiscussionExpanded([]);
      setSourcePosition(null);
      setTextSourceMode("transcript");
      setSourceSeek(null);
      setViewMode(!privateMode && typeof window !== "undefined" && window.location.hash.startsWith("#discussion=") ? "discussion" : "landscape");
      setOverviewOpen(false);
      setSourceOpen(false);
      setSourceTextSelection(null);
      setTimelineOpen(false);
      setDiscussionFocus(null);
      setError("");
      setSelectedNode(null);
      setReadingPath({threadId: null, nodeIds: []});
      setMediaNode(null);
      setMobileMapOpen(false);
      setMobileDeckState(null);
    } catch (e) {
      replaceMap(null);
      setError(privateMode ? "This private conversation map cannot be displayed. Return to your files and try another copy." : String(e?.message || e));
    }
  }, [privateMode, replaceMap]);

  // Opening a map that is remembered here: the library decides first, because it may hold a changed copy of it
  // (tests/intent/reopen-keeps-edited-copy.md). `opening` counts the opens, so a late answer shows nothing.
  const openingRef = useRef(0), driveDelivered = useRef("");
  const [opening, setOpening] = useState(false);
  // A version of a saved map that waits for an answer, and the one whose changed copy is shown instead of it.
  const [versionChoice, setVersionChoice] = useState(null), [keptInstead, setKeptInstead] = useState(null);
  const [choiceBusy, setChoiceBusy] = useState(false), [choiceError, setChoiceError] = useState("");
  const showRecord = useCallback((record, message, source) => {
    showMap(record.bundle);
    shownMapRef.current.copy = withoutBundle(record);
    shownMapRef.current.source = source;
    setLibraryStatus({ state: "saved", message, recordId: record.id });
  }, [showMap]);
  const openRemembered = useCallback((data, source) => {
    const turn = (openingRef.current += 1);
    driveDelivered.current = source.driveFileId || "";
    const current = () => onScreenRef.current && openingRef.current === turn;
    setVersionChoice(null); setKeptInstead(null); setChoiceError("");
    let validated;
    try { validated = validateThreadsArtifact(data); } catch { showMap(data); return; } // says why it cannot be read
    replaceMap(null); setError(""); setOpening(true);
    let timer;
    const unanswered = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("This browser's library did not answer.")), LIBRARY_ANSWER_MS); });
    const answer = openThreadsArtifact(validated, source);
    void Promise.race([answer, unanswered]).then((result) => {
      if (!current()) return;
      if (result.outcome === "different") { setVersionChoice({ bundle: validated, source, record: result.record, edited: result.edited }); return; }
      const kept = result.outcome === "kept";
      showRecord(result.record, kept ? "Your saved copy" : "Saved on this device", source);
      if (kept) setKeptInstead({ bundle: validated, source, record: result.record, edited: result.edited, known: true });
    }).catch((cause) => {
      console.error("[ThreadsViewer] Could not open the map in this browser's library:", cause);
      if (!current()) return;
      showMap(validated);
      const shown = Object.assign(shownMapRef.current, { source, file: validated });
      // An answer that comes after all: if what is stored is this very map, edits belong to it.
      void answer.then(({ outcome, record }) => { if (outcome === "new" || outcome === "same") shown.copy ||= withoutBundle(record); }).catch(() => {});
      setLibraryStatus({ state: "error", message: `Open, but not saved: ${String(cause?.message || cause)}` });
    }).finally(() => { clearTimeout(timer); if (current()) setOpening(false); });
  }, [replaceMap, showMap, showRecord]);
  const answerChoice = useCallback((answer) => {
    const choice = versionChoice, turn = openingRef.current;
    if (!choice) return;
    setChoiceError("");
    // The copy is on the screen behind the question. It only goes on.
    if (choice.known && answer === "keep") { setVersionChoice(null); return; }
    setChoiceBusy(true);
    const { bundle: file, source, record } = choice;
    const carryOut = () => (answer === "keep" ? keepSavedArtifact(record.id, file)
      : answer === "both" ? saveArtifactBeside(file, source) : replaceSavedArtifact(file, { ...source, asked: record }));
    // When the copy is on the screen, a save of it that is still under way has to succeed first.
    const { current: shown } = shownMapRef;
    const work = Promise.resolve(shown.write).then(() => {
      if (shown.unsaved) throw new Error("your last change is not saved on this device. Download the map first.");
      return carryOut();
    });
    void work.then((stored) => {
      if (!onScreenRef.current || openingRef.current !== turn) return;
      setVersionChoice(null);
      showRecord(stored, answer === "both" ? "Saved on this device as a second copy" : "Saved on this device", answer === "keep" ? undefined : source);
      setKeptInstead(answer === "keep" ? { ...choice, record: stored, edited: changed(stored), known: true } : null);
    }).catch((cause) => {
      console.error("[ThreadsViewer] Could not carry out the choice:", cause);
      if (!onScreenRef.current || openingRef.current !== turn) return;
      if (cause?.record) setVersionChoice({ ...choice, record: cause.record, edited: changed(cause.record), known: false });
      setChoiceError(`That did not work, and nothing was changed: ${String(cause?.message || cause)}`);
    }).finally(() => { if (onScreenRef.current) setChoiceBusy(false); });
  }, [versionChoice, showRecord]);

  // The question is about the copy as it is on the screen now.
  const askForFile = () => {
    const { copy, unsaved } = shownMapRef.current;
    if (unsaved) { setClaimNotice("Your last change is not saved on this device. Download the map first; then use the file."); return; }
    setVersionChoice({ ...keptInstead, record: { ...copy, bundle }, edited: changed({ ...copy, bundle }) });
  };
  /** Whatever is being opened, or asked, is no longer wanted. */
  const leaveOpening = useCallback(() => {
    openingRef.current += 1; driveDelivered.current = "";
    setOpening(false); setVersionChoice(null); setKeptInstead(null); setChoiceBusy(false); setChoiceError("");
  }, []);
  const ingest = useCallback((data, { sourceName = "", driveFileId: sourceDriveFileId = "", remember = true } = {}) => {
    if (remember && !privateMode) { openRemembered(data, { sourceName, driveFileId: sourceDriveFileId }); return; }
    leaveOpening();
    showMap(data);
  }, [privateMode, openRemembered, leaveOpening, showMap]);

  useEffect(() => {
    if (!privateMode) return;
    ingest(privateBundle, { remember: false });
    setSrcLoading(false);
    setLibraryStatus({ state: "private", message: "Private cloud copy · edits stay in this view" });
  }, [privateMode, privateBundle, ingest]);

  const ingestPublic = useCallback((data) => {
    ingest(data, { remember: false });
    setSrcLoading(false);
    setLibraryStatus({ state: "public", message: "Public copy · edits stay in this view" });
  }, [ingest]);
  useEffect(() => { if (publicId && !privateMode) { leaveOpening(); replaceMap(null); setError(""); setLibraryStatus(null); } }, [publicId, privateMode, leaveOpening, replaceMap]);

  // A Drive link is stable, while its short-lived OAuth token is deliberately
  // not. Reopen the validated artifact already saved for this exact Drive file
  // before mounting Google authorization. Explicit Refresh remains the only
  // operation that contacts Drive again.
  useEffect(() => {
    // What Drive just gave is being opened, or waits for an answer; the saved copy must not be shown over it.
    if (driveDelivered.current && driveDelivered.current === driveFileId) return;
    if (driveDelivered.current && driveFileId) leaveOpening(); // a question about another Drive file is not asked here
    if (privateMode || publicId || !driveFileId || artifactId || location.state?.threadsBundle || driveRefreshRequested) return;
    let cancelled = false;
    setSrcLoading(true);
    void getThreadsLibraryRecordByDriveFileId(driveFileId)
      .then((record) => {
        if (cancelled || !record) return;
        ingest(record.bundle, {
          sourceName: record.sourceName,
          driveFileId,
          remember: false,
        });
        shownMapRef.current.copy = withoutBundle(record);
        setLibraryStatus({ state: "saved", message: "Saved on this device", recordId: record.id });
      })
      .catch((storageError) => {
        // Storage denial/corruption must not strand a valid Drive link. The
        // existing Google authorization gate is the recoverable fallback.
        console.warn("[ThreadsViewer] Could not reopen Drive artifact from this device:", storageError);
      })
      .finally(() => {
        if (!cancelled) setSrcLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [privateMode, artifactId, publicId, driveFileId, driveRefreshRequested, ingest, leaveOpening, location.state]);

  const handleFile = useCallback(
    async (file) => {
      if (privateMode || !file) return;
      try {
        const data = await readThreadsFile(file);
        ingest(data, { sourceName: file.name });
      } catch (e) {
        replaceMap(null);
        setError(`Could not read .threads file: ${String(e?.message || e)}`);
      }
    },
    [privateMode, ingest, replaceMap],
  );

  // Browse passes a parsed bundle through router state so the file opens even
  // when persistent browser storage is unavailable. Generated results explicitly
  // opt out of remembering; ordinary imported files keep the shared remember step.
  useEffect(() => {
    const routedBundle = generatedBundle || location.state?.threadsBundle;
    if (privateMode || publicId || consumedRouteState.current || (!routedBundle && !generatedMapId)) return;
    consumedRouteState.current = true;
    if (!routedBundle) {
      setError("This generated map is no longer available in this page. Open a downloaded .threads copy or generate another map.");
      setSrcLoading(false);
      return;
    }
    ingest(routedBundle, { sourceName: location.state?.sourceName || "", remember: !ephemeral });
    setAudioConversationId(generatedMapHasAudio(generatedMapId) ? routedBundle.conversation_id : null);
    releaseGeneratedMap(generatedMapId);
    if (ephemeral) setLibraryStatus({ state: "memory", message: "Map copy · not saved" });
    setSrcLoading(false);
  }, [ingest, privateMode, publicId, ephemeral, generatedMapId, generatedBundle, location.state]);

  // Stable browser-local deep link used by Browse's "On this device" rows.
  useEffect(() => {
    if (privateMode || ephemeral || !artifactId) return;
    let cancelled = false;
    leaveOpening();
    setSrcLoading(true);
    void getThreadsLibraryRecord(artifactId)
      .then((record) => {
        if (cancelled) return;
        if (!record) {
          throw new Error("This saved conversation is no longer on this device.");
        }
        ingest(record.bundle, { sourceName: record.sourceName, remember: false });
        shownMapRef.current.copy = withoutBundle(record);
        setLibraryStatus({ state: "saved", message: "Saved on this device", recordId: record.id });
      })
      .catch((loadError) => {
        if (!cancelled) {
          replaceMap(null);
          setError(`Could not open saved artifact: ${String(loadError?.message || loadError)}`);
        }
      })
      .finally(() => {
        if (!cancelled) setSrcLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [privateMode, ephemeral, artifactId, ingest, leaveOpening, replaceMap]);

  // Optional ?src=<url> — fetch a hosted .threads (NOT an /api/ call). Lets a
  // share be a plain link to a hosted file without any backend.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (privateMode || publicId || artifactId || location.state?.threadsBundle) return;
    const src = new URLSearchParams(window.location.search).get("src");
    if (!src) return;
    let cancelled = false;
    setSrcLoading(true);
    (async () => {
      try {
        let resp;
        try { resp = await dataProvider.conversations.fetchThreadsFile(src); }
        catch (cause) { throw Object.assign(new Error(`fetch rejected: ${cause?.message || cause}`), { share: "unreachable" }); }
        if (!resp.ok) throw Object.assign(new Error(`fetch failed (${resp.status})`), { share: [404, 410].includes(resp.status) ? "missing" : "refused" });
        let data;
        try { data = await resp.json(); }
        catch (cause) { throw Object.assign(new Error(`unreadable JSON: ${cause?.message || cause}`), { share: "notMap" }); }
        if (!cancelled) ingest(data, { sourceName: src });
      } catch (e) {
        // A visitor sees what happened in plain words; the technical cause goes to the console.
        console.warn("[ThreadsViewer] shared link could not load", { src, cause: String(e?.message || e) });
        if (!cancelled) setError(SHARE_LINK_ERRORS[e?.share] || SHARE_LINK_ERRORS.unreachable);
      } finally {
        if (!cancelled) setSrcLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [privateMode, artifactId, publicId, dataProvider, ingest, location.state]);

  const onDrop = useCallback(
    (e) => {
      e.preventDefault();
      setDragging(false);
      const file = e.dataTransfer?.files?.[0];
      void handleFile(file);
    },
    [handleFile],
  );

  // Screens draw from this copy, which names only speakers the app knows. Saving, renaming, downloading,
  // publishing and requests keep using `bundle`, the map as it is stored.
  const reading = useMemo(() => readingCopy(bundle), [bundle]);
  const baseNodes = useMemo(
    () => (reading
      ? withThreadLanes(enrichGraphNodesWithProvenance(indexExplicitEdges(
        flattenThreadsGraph(reading.graph_data),
        reading.edges,
        true,
      ), reading.utterances || []), reading.conversation_threads || [])
      : []),
    [reading],
  );
  const flatNodes = useMemo(() => {
    const contributions = buildSpeakerContributions(baseNodes, reading?.utterances || []);
    return baseNodes.map(node => ({ ...node, speaker_contributions: contributions.get(String(node.id)) }));
  }, [baseNodes, reading?.utterances]);
  const searchDocuments = useMemo(() => buildConversationSearchDocuments(flatNodes, reading?.utterances || [], reading?.full_transcript), [flatNodes, reading]);
  const speakerColorMap = useMemo(() => buildSpeakerColorMapForNodes(flatNodes), [flatNodes]);
  const speakerDisplayNames = useMemo(() => buildSpeakerDisplayNames(reading || {}), [reading]);
  const findGroups = useMemo(() => buildViewerFindGroups(flatNodes), [flatNodes]);
  const onFindNode = useCallback((id) => {
    setViewMode("discussion");
    setMobileMapOpen(false);
    setDiscussionFocus((previous) => ({ id, requestKey: (previous?.requestKey || 0) + 1 }));
  }, []);
  const onSearchResult = useCallback(item => {
    if (item.kind === "node") { onFindNode(item.nodeId); return; }
    setViewMode("discussion");
    setSourceOpen(true);
    const video = selectYouTubeRef(bundle);
    if (item.kind === "utterance" && video && validMediaSeconds(item.seconds)) {
      setSourceTextSelection(null);
      setSourceSeek({seconds: item.seconds, videoId: video.video_id});
      setSourcePosition({seconds: item.seconds, videoId: video.video_id});
    } else {
      setSourceSeek(null);
      setSourceTextSelection({kind: item.kind, utteranceId: item.utteranceId, start: item.start, end: item.end});
      setTextSourceMode(item.kind === "utterance" ? "utterances" : "transcript");
    }
  }, [bundle, onFindNode]);
  const discussionLinkBase = useMemo(() => {
    if (privateMode || ephemeral || typeof window === "undefined") return null;
    const url = new URL(location.pathname + location.search, window.location.origin);
    if (publicId || artifactId || url.searchParams.has("src") || url.searchParams.has("driveFile")) return url.href;
    if (!libraryStatus?.recordId) return null;
    url.pathname = `/view/${encodeURIComponent(libraryStatus.recordId)}`;
    url.search = "";
    url.hash = "";
    return url.href;
  }, [privateMode, ephemeral, artifactId, publicId, libraryStatus?.recordId, location.pathname, location.search]);
  // Diagnostic (cold-open blank-graph investigation): confirms MinimalGraph
  // mounts only AFTER the .threads bundle is present, with a non-empty node
  // count — distinguishes the data-ready path (blank => camera) from a
  // data-arrival race. Toggle off with window.__MG_DEBUG__ = false.
  useEffect(() => {
    if (!privateMode && !ephemeral && typeof window !== "undefined" && (window.__MG_DEBUG__ ?? true)) {
      console.log("[ThreadsViewer] bundle ready -> MinimalGraph", { graphDataLen: (bundle?.graph_data || []).length, flatNodes: flatNodes.length });
    }
  }, [privateMode, ephemeral, bundle, flatNodes.length]);
  const selectedNodeData = useMemo(
    () =>
      selectedNode
        ? flatNodes.find((n) => String(n.id) === String(selectedNode)) || null
        : null,
    [flatNodes, selectedNode],
  );
  const useSelectedThreadPath = !selectedNode || readingPath.nodeIds.includes(String(selectedNode));
  const graphNavigationNodeIds = useMemo(() => {
    if (useSelectedThreadPath) return readingPath.nodeIds;
    const moments = flatNodes.filter((node) => Number(node.semantic_level || node.level || 0) === 1);
    if (!moments.some((node) => String(node.id) === String(selectedNode))) return [];
    return moments.map((node) => String(node.id));
  }, [flatNodes, readingPath.nodeIds, selectedNode, useSelectedThreadPath]);

  // Download the raw transcript reconstructed from the artifact's chunk
  // source-excerpts (the verbatim words the map was built from) — so a reader
  // can compare the summarized nodes against what was actually said. Grouped by
  // conversation (chronologically) when the artifact is a multi-meeting corpus,
  // ordered within each by sequence/timestamp. Pure client-side; no new hosting.
  const downloadTranscript = useCallback(() => {
    if (!bundle) return;
    const triggerDownload = (text) => {
      const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const safe = (bundle.conversation_title || "transcript").replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
      a.href = url;
      a.download = `${safe}-transcript.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    };
    // Prefer the bundled FULL verbatim transcript (complete turns from source)
    // when present. The chunk reconstruction below is only a lossy fallback — the
    // chunk source-excerpts are representative snippets, not the whole call.
    if (typeof bundle.full_transcript === "string" && bundle.full_transcript.trim()) {
      triggerDownload(
        `# ${bundle.conversation_title || "Conversation"} — full transcript\n`
          + `# ${bundle.transcript_source || "verbatim source"}\n\n`
          + bundle.full_transcript,
      );
      return;
    }
    const nodes = flatNodes || [];
    // A file keeps the speakers as they are stored.
    const storedNodes = flattenThreadsGraph(bundle.graph_data);
    const stored = new Map(nodes.map((node, index) => [node, storedNodes[index]]));
    const chunks = nodes.filter(
      (n) => n.semantic_type === "chunk" || Number(n.semantic_level) === 1 || Number(n.level) === 1,
    );
    const source = chunks.length ? chunks : nodes.filter((n) => n.source_excerpt);
    const seqOf = (n) => {
      const s = Number(n.sequence_number);
      if (Number.isFinite(s)) return s;
      const t = Number(n.timestamp_start);
      if (Number.isFinite(t)) return t;
      return Number.MAX_SAFE_INTEGER;
    };
    const groups = new Map(); // label -> { date, idx, nodes }
    source.forEach((n) => {
      const label = n.meeting_label || "";
      if (!groups.has(label)) groups.set(label, { date: n.meeting_date || "", idx: n.meeting_idx ?? 9999, nodes: [] });
      groups.get(label).nodes.push(n);
    });
    const lines = [
      `# ${bundle.conversation_title || bundle.conversation_name || "Conversation"} — raw transcript`,
      `# Reconstructed from the artifact's source excerpts. Compare against the map at /view.`,
      "",
    ];
    [...groups.entries()]
      .sort((a, b) => (a[1].date || "").localeCompare(b[1].date || "") || a[1].idx - b[1].idx)
      .forEach(([label, meta]) => {
        if (label) {
          lines.push("", `## ${label}${meta.date ? ` — ${meta.date}` : ""}`, "");
        }
        meta.nodes
          .slice()
          .sort((a, b) => seqOf(a) - seqOf(b))
          .forEach((n) => {
            const source = stored.get(n) || n;
            const sp = source.speaker_display || source.speaker_id || "?";
            const ex = (n.source_excerpt || n.summary || "").trim();
            if (ex) lines.push(`[${sp}] ${ex}`);
          });
      });
    triggerDownload(lines.join("\n"));
  }, [bundle, flatNodes]);

  const downloadMap = useCallback(() => {
    if (!bundle) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(bundle)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `recording-${String(bundle.conversation_id || "map").replace(/[^a-z0-9_-]/gi, "-").slice(0, 80)}.threads`;
    document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
  }, [bundle]);

  const openLibrary = useCallback(() => privateMode ? onPrivateClose() : navigate(publicId ? "/public" : "/browse"), [privateMode, onPrivateClose, navigate, publicId]);
  const renameSpeaker = useCallback((speakerId, name) => {
    if (!bundleRef.current) return;
    const updated = renameArtifactSpeaker(bundleRef.current, speakerId, name);
    commitEdit(updated);
    if (privateMode) { setLibraryStatus({ state: "private", message: "Speaker names changed in this view only" }); return; }
    if (publicId) { setLibraryStatus({ state: "public", message: "Speaker names changed in this view only" }); return; }
    if (ephemeral) { setLibraryStatus({ state: "memory", message: "Speaker names changed in this view only · not saved" }); return; }
    setLibraryStatus({ state: "saving", message: "Saving speaker names…" });
    saveMap(updated, { saved: "Speaker names saved on this device",
      failed: () => "Names changed here but could not be saved. Download the reviewed file." });
  }, [publicId, privateMode, ephemeral, commitEdit, saveMap]);

  const handleBoundaryCorrection = useCallback(({ kind, sourceNodeId, targetNodeId, splitUtteranceId }) => {
    const current = bundleRef.current;
    if (!current) return;
    const outcome = kind === "merge"
      ? applyMergeNodes(current, sourceNodeId, targetNodeId)
      : kind === "return_to_thread"
        ? applyReturnToThread(current, sourceNodeId, targetNodeId)
        : kind === "split"
          ? applySplitNodeAtVisit(current, sourceNodeId, splitUtteranceId)
          : { bundle: current, correction: null };
    if (!outcome.correction) return;
    commitEdit(outcome.bundle);
    if (privateMode) { setLibraryStatus({ state: "private", message: "Boundary updated in this view only" }); return; }
    if (publicId) { setLibraryStatus({ state: "public", message: "Boundary updated in this view only" }); return; }
    // An unsaved map leaves nothing on this device: no quality-ledger row (it holds the title), and no
    // learned preferences, whose node titles later imports would otherwise send to the map provider.
    if (ephemeral) { setLibraryStatus({ state: "memory", message: "Boundary updated in this view only · not saved, not learned" }); return; }
    recordQualitySnapshot(outcome.bundle);
    recordBoundaryCorrection(outcome.correction);
    const label = kind === "split"
      ? `Split "${outcome.correction.source_title}" · preference learned`
      : `Linked "${outcome.correction.source_title}" → "${outcome.correction.target_title}" · preference learned`;
    setLibraryStatus({ state: "saving", message: label });
    saveMap(outcome.bundle, { saved: label, failed: () => `${label} (download to save)` });
  }, [privateMode, publicId, ephemeral, commitEdit, saveMap]);

  // Save an edit of a saved map and say what happened either way. Callers handle private, public and
  // unsaved maps before calling, because each of those keeps edits in this view only.
  const persistEdit = useCallback((updated, { saved, failed }) => {
    saveMap(updated, { saved, failed: () => `${failed} Download the map to keep it.` });
  }, [saveMap]);

  const handleAddReaction = useCallback((payload) => {
    if (!bundleRef.current) return;
    const { bundle: updated } = addReactionMarker(bundleRef.current, payload);
    commitEdit(updated);
    if (privateMode || publicId || ephemeral) return;
    recordQualitySnapshot(updated);
    persistEdit(updated, { saved: "Reaction saved on this device", failed: "Reaction added here but could not be saved." });
  }, [privateMode, publicId, ephemeral, persistEdit, commitEdit]);

  const handleFlagNode = useCallback((nodeId, kind) => {
    if (!bundleRef.current) return;
    try {
      const updated = recordUserFlag(bundleRef.current, nodeId, kind);
      commitEdit(updated);
      const msg = `Flagged node as ${kind}`;
      if (privateMode || publicId || ephemeral) { setLibraryStatus({ state: privateMode ? "private" : publicId ? "public" : "memory", message: msg }); return; }
      recordQualitySnapshot(updated);
      persistEdit(updated, { saved: `${msg} · saved on this device`, failed: `${msg} here but could not save it.` });
    } catch { /* Ignore unknown node/flag. */ }
  }, [privateMode, publicId, ephemeral, persistEdit, commitEdit]);

  const epistemicRoutes = useMemo(() => (sitesRuntime ? configuredMapRoutes(sitesRuntime) : []), [sitesRuntime]);
  const epistemicProviderLabel = useMemo(() => {
    const labels = epistemicRoutes.map(({ backend, model, provider }) => {
      const name = MAP_PROVIDERS[backend]?.name || backend;
      const details = [model, provider].filter(Boolean).join(" · ");
      return details ? `${name} (${details})` : name;
    });
    return new Intl.ListFormat("en", { type: "disjunction" }).format([...new Set(labels)]);
  }, [epistemicRoutes]);

  // The two background passes never run at once: the lenses replace the claims a check would attach to.
  const handleRunEpistemic = useCallback(async () => {
    const current = bundleRef.current;
    // Refs as well as state: two clicks in one tick happen before either state change renders.
    if (!current || !epistemicRoutes.length || epistemicRunning || verifyingClaimId
      || epistemicControllerRef.current || verifyControllerRef.current) return false;
    const epoch = mapEpochRef.current;
    const controller = new AbortController();
    epistemicControllerRef.current = controller;
    setEpistemicRunning(true);
    setEpistemicError("");
    try {
      const { source, bundle: numbered, restore } = viewerLensRequest(current);
      const enriched = await runEpistemicAnalysis({ source, bundle: numbered, routes: epistemicRoutes, signal: controller.signal });
      // A different map is shown now (switching cancels this pass): these lenses belong to the old one.
      if (mapEpochRef.current !== epoch) return false;
      const updated = withEpistemic(bundleRef.current, restore(enriched.epistemic));
      // A message about an earlier claim check does not describe these claims.
      setClaimNotice("");
      commitEdit(updated);
      if (!privateMode && !publicId && !ephemeral) {
        persistEdit(updated, { saved: "Epistemic lenses saved on this device", failed: "Epistemic lenses are shown here but could not be saved." });
      }
      return true;
    } catch (cause) {
      if (mapEpochRef.current !== epoch) return false;
      setEpistemicError(cause?.message || "Epistemic analysis did not finish.");
      return false;
    } finally {
      if (mapEpochRef.current === epoch) {
        if (epistemicControllerRef.current === controller) epistemicControllerRef.current = null;
        setEpistemicRunning(false);
      }
    }
  }, [epistemicRoutes, epistemicRunning, verifyingClaimId, privateMode, publicId, ephemeral, persistEdit, commitEdit]);

  // Returns true when a check ran to an outcome the user has been told about, false when none started.
  const handleVerifyClaim = useCallback(async (claimId, claimText) => {
    const current = bundleRef.current;
    if (!current || !epistemicRoutes.length || verifyingClaimId || epistemicRunning
      || verifyControllerRef.current || epistemicControllerRef.current) return false;
    if (findClaimIndex(current, claimId, claimText) < 0) {
      setClaimNotice("This claim could not be matched to exactly one claim in this map. Nothing was sent. Run the lenses again to check it.");
      return false;
    }
    const epoch = mapEpochRef.current;
    // Evidence belongs to this set of claims; re-run lenses may reuse an id for a different claim.
    const analyzedAt = current.epistemic?.analyzed_at;
    const controller = new AbortController();
    verifyControllerRef.current = controller;
    setVerifyingClaimId(claimId);
    setClaimNotice("");
    try {
      // Filed in the local cost ledger under the same key the epistemic pass uses (never sent with the claim).
      const res = await verifyFactualClaim(claimText, controller.signal, epistemicRoutes,
        { conversationId: String(current.conversation_id || "viewer-map").slice(0, 80) });
      // A different map is shown now (switching aborts this request): the result belongs to the old map.
      if (mapEpochRef.current !== epoch) return true;
      const external = {
        ...res.factCheck,
        claim_sent: claimText,
        checked_at: new Date().toISOString(),
        backend: res.backend,
        model: res.model,
      };
      // Merge onto the map as it is now, so edits made while the check ran are kept.
      const updated = withClaimEvidence(bundleRef.current, claimId, external, { analyzedAt });
      if (!updated) {
        setClaimNotice("The claim check finished, but that claim is no longer in this map, so the result was not kept.");
        return true;
      }
      commitEdit(updated);
      if (!privateMode && !publicId && !ephemeral) {
        persistEdit(updated, { saved: "External claim check saved", failed: "The claim check is shown here but could not be saved." });
      }
      return true;
    } catch (cause) {
      if (mapEpochRef.current !== epoch) return true;
      console.error("[ThreadsViewer] External claim check failed:", cause);
      setClaimNotice(`External claim check could not finish: ${String(cause?.message || cause)}`);
      return true;
    } finally {
      if (mapEpochRef.current === epoch) {
        if (verifyControllerRef.current === controller) verifyControllerRef.current = null;
        setVerifyingClaimId(null);
      }
    }
  }, [epistemicRoutes, verifyingClaimId, epistemicRunning, privateMode, publicId, ephemeral, persistEdit, commitEdit]);
  const openAnother = useCallback(() => {
    if (privateMode) { onPrivateClose(); return; }
    replaceMap(null);
    setError("");
    setLibraryStatus(null);
    leaveOpening();
    setMobileMapOpen(false);
    navigate("/view");
  }, [privateMode, onPrivateClose, navigate, leaveOpening, replaceMap]);

  const onGraphNavigationChange = useCallback((snapshot, { replace = false } = {}) => {
    setGraphNavigation(snapshot);
    if (!replace) setGraphRevision((value) => value + 1);
  }, []);
  const exploration = useMemo(() => ({
    viewMode, overviewOpen, sourceOpen, timelineOpen, selectedNode, mediaNode,
    readingPath, discussionFocus, discussionExpanded, sourceTextSelection, sourcePosition, textSourceMode,
    graphNavigation, graphRevision, argumentTraceFrom, focusMode, mobileMapOpen,
    mapTarget, mobileDeckState, mobileReadingPath,
  }), [viewMode, overviewOpen, sourceOpen, timelineOpen, selectedNode, mediaNode,
    readingPath, discussionFocus, discussionExpanded, sourceTextSelection, sourcePosition, textSourceMode,
    graphNavigation, graphRevision, argumentTraceFrom, focusMode, mobileMapOpen,
    mapTarget, mobileDeckState, mobileReadingPath]);
  const restoreExploration = useCallback((saved) => {
    setViewMode(saved.viewMode); setOverviewOpen(saved.overviewOpen);
    setSourceOpen(saved.sourceOpen); setTimelineOpen(saved.timelineOpen);
    setSelectedNode(saved.selectedNode); setMediaNode(saved.mediaNode);
    setReadingPath(saved.readingPath); setDiscussionFocus(saved.discussionFocus);
    setDiscussionExpanded(saved.discussionExpanded); setSourceTextSelection(saved.sourceTextSelection);
    setTextSourceMode(saved.textSourceMode);
    setSourcePosition(saved.sourcePosition); setSourceSeek(saved.sourceOpen ? saved.sourcePosition : null);
    setGraphNavigation(saved.graphNavigation); setGraphRevision(saved.graphRevision);
    setArgumentTraceFrom(saved.argumentTraceFrom); setFocusMode(saved.focusMode);
    setMobileMapOpen(saved.mobileMapOpen); setMapTarget(saved.mapTarget);
    setMobileDeckState(saved.mobileDeckState); setMobileReadingPath(saved.mobileReadingPath);
  }, []);
  const history = useViewerHistory({ enabled: Boolean(bundle), sessionKey: historySession,
    state: exploration, onRestore: restoreExploration, rootRef: viewerRoot });
  const seekSourcePassage = useCallback((seconds) => {
    const video = selectYouTubeRef(bundle);
    if (!video || !validMediaSeconds(seconds)) return;
    const position = { seconds, videoId: video.video_id };
    setSourceTextSelection(null); setSourceOpen(true); setSourcePosition(position); setSourceSeek(position);
  }, [bundle]);
  const openSourcePassage = useCallback(({ id, endId, seconds }) => {
    if (selectYouTubeRef(bundle) && validMediaSeconds(seconds)) { seekSourcePassage(seconds); return; }
    setSourceSeek(null); setSourceTextSelection({kind: "utterance", utteranceId: String(id), ...(endId != null ? { endUtteranceId: String(endId) } : {})}); setTextSourceMode("utterances"); setSourceOpen(true);
  }, [bundle, seekSourcePassage]);

  // Private/public early exits sit after every hook so hook order is stable.
  if (privateMode && !bundle && !srcLoading) return <main className="min-h-dvh bg-[#fdfdfb] p-6 font-sans text-slate-800"><p role="alert" className="max-w-[65ch] text-sm leading-6">{error || "This private conversation map cannot be displayed."}</p><button type="button" className="mt-5 min-h-11 rounded-lg border border-slate-300 px-4 py-2 text-sm" onClick={onPrivateClose}>Back to private files</button></main>;
  if (!privateMode && publicId && !bundle) return <PublicThreadsLoader key={publicId} id={publicId} onArtifact={ingestPublic} />;

  // ---- Another version of a map that is saved here: ask, before anything is written --------
  if (versionChoice) {
    return <SavedCopyChoice record={versionChoice.record} edited={versionChoice.edited} known={versionChoice.known} busy={choiceBusy} error={choiceError}
      onKeep={() => answerChoice("keep")} onBoth={() => answerChoice("both")} onReplace={() => answerChoice("replace")} />;
  }

  // ---- Loading state: fetching a hosted ?src= artifact, or asking this browser's library ---
  if (!bundle && (srcLoading || opening) && !error) {
    return (
      <div className="flex h-[100dvh] w-screen items-center justify-center bg-[#fafafa] font-sans">
        <div className="flex flex-col items-center gap-3 text-slate-500">
          <span
            aria-hidden="true"
            className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-slate-600"
          />
          <p className="text-sm">Loading the conversation map…</p>
        </div>
      </div>
    );
  }

  // ---- Empty state: drop zone ---------------------------------------------
  if (!bundle || driveRefreshRequested) {
    if (driveFileId) {
      return (
        <DriveOpener
          fileId={driveFileId}
          refreshing={driveRefreshRequested}
          onCancel={driveRefreshRequested ? () => setDriveRefreshRequested(false) : undefined}
          onArtifact={(artifact, options) => {
            ingest(artifact, options);
            setDriveRefreshRequested(false);
          }}
        />
      );
    }
    return (
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          // dragleave bubbles as the cursor crosses child elements; only clear
          // the highlight when it actually leaves the window (relatedTarget null).
          if (e.relatedTarget === null) setDragging(false);
        }}
        onDrop={onDrop}
        className={`flex h-[100dvh] w-screen items-center justify-center p-6 font-sans transition ${
          dragging ? "bg-amber-100" : "bg-[#fafafa]"
        }`}
      >
        <div
          className={`flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border-2 border-dashed px-8 py-12 text-center transition ${
            dragging ? "border-amber-400 bg-amber-50" : "border-slate-300 bg-white"
          }`}
        >
          <p className="text-[10px] font-medium uppercase tracking-[0.24em] text-slate-500">
            Threads · conversation map
          </p>
          <h1 className="text-lg font-semibold text-slate-800">
            Open a <span className="font-mono">.threads</span> file
          </h1>
          <p className="text-sm text-slate-500">
            Drop it anywhere on this screen, or pick a file below. Everything
            renders in your browser. Nothing is uploaded. Valid files are
            remembered in this browser&apos;s library.
          </p>
          <ThreadsFileButton
            label="Choose file"
            showIcon={false}
            onFileSelected={handleFile}
            className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
          />
          <button
            type="button"
            onClick={() => navigate("/browse")}
            className="text-xs font-medium text-slate-500 hover:text-slate-700"
          >
            Back to library
          </button>
          {error && (
            <p className="mt-2 rounded bg-red-50 px-3 py-2 text-xs text-red-600">
              {error}
            </p>
          )}
        </div>
      </div>
    );
  }

  // ---- Loaded state: the map ----------------------------------------------
  const hasThreads = Array.isArray(bundle.conversation_threads) && bundle.conversation_threads.length > 0;
  const refreshFromDrive = !publicId && driveFileId ? () => setDriveRefreshRequested(true) : undefined;
  const originNotice = privateMode
    ? <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 border-b border-slate-200 bg-slate-100 px-4 text-sm text-slate-700"><span>Private cloud copy · edits stay in this view</span><button type="button" onClick={onPrivateClose} className="min-h-11 font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700">Close private conversation</button></div>
    : ephemeral ? <GeneratedMapNotice audio={savedAudio} onDownloadMap={downloadMap} />
      : publicId && <div className="shrink-0 border-b border-slate-200 bg-amber-50 px-4 py-2 text-xs text-slate-700">Public copy · visible to everyone · edits stay in this view</div>;
  // Shown in every layout, so a claim check that ends after the reader changed view still says so.
  const sourceNotice = <>
    {originNotice}
    {keptInstead && !originNotice && <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 border-b border-slate-200 bg-slate-100 px-4 text-xs text-slate-700">
      <span className="py-1">{keptInstead.edited ? "This is your saved copy, with your changes. The file you opened is not." : "This is your saved copy. The file you opened is another version of it."}</span>
      <button type="button" className="min-h-11 font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700" onClick={askForFile}>Use the file instead</button>
    </div>}
    {claimNotice && <p role="alert" className="shrink-0 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 sm:px-5">{claimNotice}</p>}
  </>;
  const namesStayInView = privateMode || ephemeral || Boolean(publicId);
  const renderedViewMode = !compactViewer && viewMode === "cards" ? "graph" : viewMode;
  const renderSourcePanel = (node) => sourceTextSelection || !selectYouTubeRef(bundle)
    ? <TextSourcePanel bundle={bundle} selection={sourceTextSelection} compact={narrowViewer} onRenameSpeaker={renameSpeaker} namesStayInView={namesStayInView} onClose={() => setSourceOpen(false)} sectionMode={textSourceMode} onSectionChange={setTextSourceMode} audioUrl={localAudioUrl} playheadSeconds={playheadSeconds} followPlayhead={followPlayhead} onToggleFollowPlayhead={() => setFollowPlayhead((v) => !v)} onPlayheadTimeUpdate={playedTo} audioSeekRequest={playerSeekRequest} onAudioSeekHandled={audioSeekHandled} />
    : <YouTubeSourcePanel bundle={bundle} node={node} nodes={flatNodes} compact={narrowViewer} onRenameSpeaker={renameSpeaker} namesStayInView={namesStayInView} seekRequest={sourceSeek} onSeekHandled={sourceSeekHandled} onNavigatePassage={seekSourcePassage} recordTimings={!privateMode} onClose={() => setSourceOpen(false)} />;
  const toolbar = <ThreadsViewerToolbar
    viewMode={renderedViewMode} modes={["landscape", "graph", "discussion", ...(compactViewer ? ["cards"] : [])]}
    onViewModeChange={(mode) => { setViewMode(mode); setMobileMapOpen(mode === "graph"); }}
    graphToolsRef={setGraphToolsHost} graphTierRef={setGraphTierHost} findGroups={findGroups} onFindNode={onFindNode} searchDocuments={searchDocuments} onSearchResult={onSearchResult} meaningSearch={!privateMode}
    history={history}
    sourceAvailable={Boolean(selectYouTubeRef(bundle) || bundle.media_refs?.some((ref) => ref?.provider === "youtube") || bundle.full_transcript || bundle.utterances?.length)} sourceOpen={sourceOpen} onToggleSource={() => { setSourceTextSelection(null); setSourceSeek(null); setSourceOpen((value) => !value); }}
    onDownloadTranscript={downloadTranscript}
    onEnterFocus={() => { if (renderedViewMode === "discussion") setViewMode("graph"); setSourceOpen(false); setMobileMapOpen(false); setFocusMode(true); }}
    onOpenLibrary={openLibrary} onOpenAnother={openAnother} onRefreshFromDrive={refreshFromDrive}
    cardSettings={<CardDisplaySettings rowClassName={viewerMenuRow} />} libraryStatus={libraryStatus} coverage={bundle.coverage}
  />;
  const header = <ThreadsViewerHeader bundle={bundle} focusNode={focusNode} libraryStatus={libraryStatus} overviewOpen={overviewOpen} onToggleOverview={() => setOverviewOpen((value) => !value)} />;
  if (renderedViewMode === "landscape") {
    const sourceAvailable = Boolean(selectYouTubeRef(bundle) || bundle.media_refs?.some((ref) => ref?.provider === "youtube") || bundle.full_transcript || bundle.utterances?.length);
    const landscapeOverflow = (
      <details className="group relative">
        <summary aria-label="More options" title="More options" className="inline-flex size-8 cursor-pointer list-none items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-stone-200/80 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-slate-700">
          <ChevronDown size={16} aria-hidden="true" className="transition-transform group-open:rotate-180" />
          <span className="sr-only">More</span>
        </summary>
        <div className="absolute right-0 top-10 z-[70] w-56 rounded-xl border border-stone-200 bg-white p-1.5 text-xs text-slate-700 shadow-lg">
          <div role="group" aria-label="Conversation view" className="space-y-0.5 border-b border-stone-100 pb-1.5">
            <button type="button" aria-label="Current view: Landscape. Switch to Graph view." onClick={() => setViewMode("graph")} className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left hover:bg-stone-100"><span>Graph view</span></button>
            <button type="button" onClick={() => setViewMode("discussion")} className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left hover:bg-stone-100"><span>Discussion outline</span></button>
            {compactViewer && <button type="button" onClick={() => setViewMode("cards")} className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left hover:bg-stone-100"><span>Cards</span></button>}
          </div>
          <div className="space-y-0.5 pt-1.5">
            {sourceAvailable && <button type="button" onClick={() => { setSourceTextSelection(null); setSourceSeek(null); setSourceOpen((v) => !v); }} className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left hover:bg-stone-100"><span>{sourceOpen ? "Close source" : "Open source"}</span></button>}
            <button type="button" onClick={downloadTranscript} className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left hover:bg-stone-100"><span>Download transcript</span></button>
            <button type="button" onClick={downloadMap} className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left hover:bg-stone-100"><span>Download .threads</span></button>
            <button type="button" onClick={openLibrary} className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left hover:bg-stone-100"><span>Library</span></button>
            <button type="button" onClick={openAnother} className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left hover:bg-stone-100"><span>Open another file</span></button>
            {refreshFromDrive && <button type="button" onClick={refreshFromDrive} className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left hover:bg-stone-100"><span>Refresh from Drive</span></button>}
          </div>
          {(bundle.coverage || libraryStatus) && (
            <div className="mt-1.5 border-t border-stone-100 px-2.5 pt-1.5 text-[11px] text-slate-400">
              {bundle.coverage?.auditable && <p>{bundle.coverage.covered_turns}/{bundle.coverage.total_turns} turns linked</p>}
              {libraryStatus?.message && <p>{libraryStatus.message}</p>}
            </div>
          )}
        </div>
      </details>
    );
    return (
      <div ref={viewerRoot} className="flex h-[100dvh] w-full max-w-full min-h-0 flex-col overflow-hidden bg-[#fbfaf7] font-sans">
        {sourceNotice}
        {/* The landscape has no header, and its status line sits inside the closed "More options" menu,
            so a failure (an unsaved edit, a claim check that did not finish) needs its own visible line. */}
        {libraryStatus?.state === "error" && (
          <p role="alert" className="shrink-0 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 sm:px-5">{libraryStatus.message}</p>
        )}
        <div className={`flex min-h-0 min-w-0 flex-1 ${narrowViewer ? "flex-col" : ""}`}>
          {sourceOpen && renderSourcePanel(selectedNodeData || focusNode)}
          <SpatialLandscapeCanvas
            bundle={reading}
            nodes={flatNodes}
            speakerDisplayNames={speakerDisplayNames}
            speakerColorMap={speakerColorMap}
            onFocusNodeChange={setFocusNode}
            onBoundaryCorrection={handleBoundaryCorrection}
            onFlagNode={handleFlagNode}
            onAddReaction={handleAddReaction}
            onRunEpistemic={handleRunEpistemic}
            epistemicRunning={epistemicRunning}
            epistemicError={epistemicError}
            epistemicProviderLabel={epistemicProviderLabel}
            onVerifyClaim={epistemicRoutes.length ? handleVerifyClaim : undefined}
            verifyingClaimId={verifyingClaimId}
            playheadSeconds={playheadSeconds}
            onOpenVisit={({ utteranceId, endUtteranceId, seconds }) => {
              if (localAudioUrl && Number.isFinite(seconds) && seconds >= 0) {
                setAudioSeekRequest({ seconds, key: Date.now() });
                setPlayheadSeconds(seconds);
              }
              if (utteranceId) openSourcePassage({ id: utteranceId, endId: endUtteranceId, seconds });
              else if (validMediaSeconds(seconds) && selectYouTubeRef(bundle)) seekSourcePassage(seconds);
              else { setSourceTextSelection(null); setSourceSeek(null); setSourceOpen(true); }
            }}
            overflowMenu={landscapeOverflow}
          />
        </div>
      </div>
    );
  }
  if (viewMode === "discussion") return <div ref={viewerRoot} className="flex h-[100dvh] w-full max-w-full min-h-0 flex-col overflow-hidden">
    {sourceNotice}
    {header}
    {toolbar}
    <div className={`flex min-h-0 min-w-0 flex-1 ${narrowViewer ? "flex-col" : ""}`}>
      {sourceOpen && renderSourcePanel(null)}
      <div className="min-h-0 min-w-0 flex-1"><DiscussionView nodes={flatNodes} utterances={reading.utterances || NO_ROWS} speakerColorMap={speakerColorMap} focusRequest={discussionFocus} linkBase={discussionLinkBase} expandedIds={discussionExpanded} onExpandedChange={setDiscussionExpanded} navigationRestoreKey={history.restoreKey} onOpenPassage={openSourcePassage} /></div>
    </div>
    {flatNodes.length > 0 && <TimelineRibbon graphData={flatNodes} selectedNode={discussionFocus?.id}
      setSelectedNode={(value) => setDiscussionFocus((previous) => {
        const id = typeof value === "function" ? value(previous?.id) : value;
        return id ? { id, requestKey: (previous?.requestKey || 0) + 1 } : previous;
      })}
      semanticLevel={hasThreads ? 1 : visibleGraphLevel} expanded={timelineOpen} onExpandedChange={setTimelineOpen} activeThreadId={readingPath.threadId} onReadingPathChange={setReadingPath} />}
  </div>;
  if (compactViewer && viewMode === "cards") {
    return (
      <div ref={viewerRoot} className="flex h-[100dvh] min-h-0 flex-col">{sourceNotice}{header}{toolbar}<div className="min-h-0 flex-1 [&>div]:h-full"><MobileConversationDeck
        bundle={bundle}
        reading={reading}
        deckState={mobileDeckState}
        readingPath={mobileReadingPath}
        onReadingPathChange={setMobileReadingPath}
        graphNodes={flatNodes}
        libraryStatus={libraryStatus}
        onDeckStateChange={setMobileDeckState}
        onDownloadTranscript={downloadTranscript}
        onOpenLibrary={openLibrary}
        onRefreshFromDrive={refreshFromDrive}
        onOpenAnother={openAnother}
        onShowMap={(id) => {requestMapTarget(id);setMobileMapOpen(true);setViewMode("graph");}}
        onRenameSpeaker={renameSpeaker}
        namesStayInView={namesStayInView}
      /></div></div>
    );
  }

  const viewerFocusMode = focusMode || (compactViewer && mobileMapOpen);
  const nodeDetailsVisible = Boolean(selectedNodeData) && (!narrowViewer || !sourceOpen);
  return (
    <div ref={viewerRoot} className="flex h-[100dvh] w-full max-w-full flex-col overflow-hidden bg-[#fbfaf7] font-sans">
      {sourceNotice}
      {!focusMode && (!compactViewer || !mobileMapOpen || overviewOpen) && (
        <ThreadsViewerHeader
          bundle={bundle}
          focusNode={focusNode}
          libraryStatus={libraryStatus}
          overviewOpen={overviewOpen}
          onToggleOverview={() => setOverviewOpen((value) => !value)}
        />
      )}

      {!focusMode && toolbar}
      <div className="flex min-h-0 flex-1 flex-col">
      <div className={`flex min-h-0 min-w-0 flex-1 ${narrowViewer ? "flex-col" : ""}`}>
        {sourceOpen && renderSourcePanel(selectedNodeData || flatNodes.find((n) => String(n.id) === String(mediaNode)))}
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        <MinimalGraph
          diagnosticsEnabled={!privateMode && !ephemeral}
          graphData={flatNodes}
          speakerDisplayNames={speakerDisplayNames}
          navigationState={graphNavigation}
          navigationRestoreKey={history.restoreKey}
          onNavigationStateChange={onGraphNavigationChange}
          semanticEdges={bundle.edges}
          argumentTopology={bundle.argument_topology}
          focusNode={mapTarget}
          focusRequestKey={mapRequest}
          semanticZoom={false}
          selectedNode={selectedNode}
          setSelectedNode={setSelectedNode}
          onVisibleLevelChange={(view) => {
            if (!privateMode && !ephemeral && typeof window !== "undefined" && (window.__MG_DEBUG__ ?? true)) {
              console.log("[ThreadsViewer] onVisibleLevelChange", { mode: view?.mode, level: view?.level, label: view?.label, ribbonLevel: view?.mode === "semantic" ? view.level : null });
            }
            setVisibleGraphLevel(view?.mode === "semantic" ? view.level : null);
          }}
          onFocusChange={setFocusNode}
          onActiveNodeChange={setMediaNode}
          chromeless={focusMode}
          argumentTraceFrom={argumentTraceFrom}
          setArgumentTraceFrom={setArgumentTraceFrom}
          toolbarTarget={graphToolsHost}
          toolbarTierTarget={graphTierHost}
          toolbarMode
          hideWeaknessLenses
          readingMode
          readingControlsTarget={viewerFocusMode ? undefined : graphReadingHost}
          navigationNodeIds={graphNavigationNodeIds}
          navigationScope={useSelectedThreadPath && readingPath.nodeIds.length > 0 ? "selected thread" : "conversation"}
          sidebarWidth={selectedNodeData && !narrowViewer ? 320 : 0}
          viewportReservationKey={`${sourceOpen}:${Boolean(selectedNodeData)}`}
        />
        {compactViewer && mobileMapOpen && (
          <button
            type="button"
            onClick={() => {
              const target=selectedNode || mediaNode || mapTarget;
              const next=target && mobileDeckStateForNode(buildMobileConversationDeck(flatNodes,bundle.utterances || []),target);
              if(next) setMobileDeckState(next);
              setMobileMapOpen(false);
              setViewMode("cards");
            }}
            title="Return to conversation cards"
            aria-label="Return to conversation cards"
            className="absolute right-3 bottom-3 z-50 inline-flex h-12 items-center gap-1.5 rounded-full border border-slate-200 bg-white/90 px-3 text-[11px] font-medium text-slate-600 shadow-sm backdrop-blur hover:bg-white hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            <Rows3 aria-hidden="true" className="h-4 w-4" />
            Cards
          </button>
        )}
        {focusMode && (
          <button
            type="button"
            onClick={() => setFocusMode(false)}
            title="Exit focus mode (Esc)"
            className="absolute right-3 top-3 z-50 min-h-11 rounded-md bg-white/70 px-3 py-1 text-[11px] text-slate-500 shadow-sm backdrop-blur hover:bg-white hover:text-slate-800 sm:min-h-0 sm:px-2.5"
          >
            ✕ Exit focus
          </button>
        )}
        {nodeDetailsVisible && (
          <button
            type="button"
            aria-label="Close node details"
            className="absolute inset-0 z-[35] bg-slate-950/20 backdrop-blur-[1px] sm:hidden"
            onClick={() => setSelectedNode(null)}
          />
        )}
        {nodeDetailsVisible && (
          <NodeDetail
            embedded
            node={selectedNodeData}
            chunkDict={bundle.chunk_dict || {}}
            artifactUtterances={reading.utterances || []}
            mediaRefs={bundle.media_refs || []}
            onSeekMedia={selectYouTubeRef(bundle) ? seekSourcePassage : undefined}
            onOpenPassage={openSourcePassage}
            contextNodes={flatNodes}
            readingPathNodeIds={readingPath.nodeIds}
            onSelectNode={(id)=>{requestMapTarget(id);setSelectedNode(id);}}
            onClose={() => setSelectedNode(null)}
            onTraceAncestors={setArgumentTraceFrom}
          />
        )}
      </div>
      </div>

      {!viewerFocusMode && <MinimalLegend
        inline
        speakerColorMap={speakerColorMap}
        speakerDisplayNames={speakerDisplayNames}
        controls={<div ref={setGraphReadingHost} className="flex min-w-0 flex-1 justify-center empty:hidden" />}
      />}
      </div>

      {!focusMode && flatNodes.length > 0 && (
        <TimelineRibbon
          graphData={flatNodes}
          selectedNode={selectedNode || mediaNode || mapTarget}
          setSelectedNode={(value)=>{
            const id = typeof value === "function" ? value(selectedNode || mediaNode || mapTarget) : value;
            if (!id) return;
            requestMapTarget(id); setSelectedNode(id); setMediaNode(id);
          }}
          semanticLevel={hasThreads ? 1 : visibleGraphLevel}
          expanded={timelineOpen}
          onExpandedChange={setTimelineOpen}
          onReadingPathChange={setReadingPath}
          activeThreadId={readingPath.threadId}
        />
      )}
    </div>
  );
}

ThreadsViewer.propTypes = { privateBundle: PropTypes.object, onPrivateClose: PropTypes.func };
ThreadsViewerContent.propTypes = ThreadsViewer.propTypes;
