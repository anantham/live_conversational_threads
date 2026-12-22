# TECH_DEBT

## 2026-12-18 · mlx-stt server.py after bounded windows

`lct_python_backend/local_stt/server.py` grew from 854 to about 980 lines with the bounded-window change
(the stored-upload/decode lifecycle `_UploadAudio`, `_diarize` and the startup memory tripwires). The window
planning, stitching and per-window model loops went to `windowing.py`, `stitching.py` and `long_audio.py`.
Next split, after PR #347 (memory counters, idle recycle, upload guard) lands to avoid a conflict: move
`_decode_samples`, `_check_decode` and `_UploadAudio` to `decoding.py`, and VAD/diarizer/ECAPA loaders to
`models.py`, leaving `server.py` the HTTP contract. Tests address `server._decode_samples`, so they move too.

## 2026-12-12 · FluidAudio response assembly

The long service main.swift mixes HTTP transport and voice response assembly.
Keep window selection in SoloVoiceSamples.swift. Extract the optional model
response and timeout handling when adding another encoder.

## 2026-11-29 — From the `bcba7a5d` merge and its review fixes

- `lct_app/sites/openRouter.js`: `generate()` is one function of about 370 lines (input checks, the budget reservation, admission, the provider loop, streaming, reconciliation). The budget steps were added in place. Candidates to split out: admission with its reservation, the provider loop, and shaping the result.
- `lct_app/src/services/serverless/sitesSharedBudgetWorker.test.js` (about 830 lines) and `sitesSharedBudgetEdges.test.js` (about 380) copy one harness: the SQLite adapter, the settings and the request helpers. Every Sites Worker test file carries its own copy of the adapter. Extract a shared harness module, then split the first file by route.
- `lct_python_backend/local_stt/fluidaudio_stt/Sources/fluidaudio-stt/main.swift` is about 965 lines of top-level script code (settings, conversion, connections, diarizer, routes) with no Swift test target. `check_upload_safety.py` (about 520 lines) is its only check and needs a running copy.
- `lct_app/src/pages/SitesTranscriptImport.jsx` and `SitesNewConversation.jsx` each gained budget states on top of long components; the reasons a button is disabled are spread over several conditions.

## 2026-11-25 — Unreferenced-code sweep: candidates kept for an owner decision

A deletion-only sweep removed 19 unreferenced files (see WORKLOG, same date). These
have no production importer either, but each has a reason not to be deleted without
a ruling:

- `experimental/consumption_trigger.py` (366) — deliberately mothballed; ADR-033 and two service docstrings point at it. Imported only by its test.
- `services/embedding_service.py` (320) — imported only by `tests/unit/test_egress_guard_coverage.py`, which uses it to prove egress-guard coverage (ADR-034). Removing it means editing a guard test.
- `services/intent_signal_persistence.py` (247) — ADR-013/016; imported only by its test.
- `services/runtime_data_migration.py` (298) — imported only by its test; may be an operator-run migration.
- `lct_app/src/services/serverless/sttRealtimeClient.js`, `components/audio/audioUpload.js` — unwired, but ADR-060 lists both as pending work.
- `lct_app/src/components/ImportCanvas.jsx` — unrouted, but ADR-059 says canvas import "stays".
- `lct_python_backend/performance_benchmark.py` — no importer; `docs/MONITORING_SETUP.md` documents it as a manual tool.
- `auth_policy.py` still lists the `/api/costs` prefix for the removed, never-mounted `cost_api.py`.
- `NODE_DETAIL_PANEL.md` and `ZOOM_SYSTEM.md`, which describe the removed `contextLoading.js` / `nodeTransitions.js`, were moved to `docs/archive/` on 2026-11-25.
- `docs/TESTING.md`, which described a `tests/test_database/test_db_helpers.py` that does not exist, was moved to `docs/archive/` on 2026-11-25. Other historical docs (plans, audits, ADR-011, `cost-dashboard-counterfactual-scoping.md`) still name removed files and were left as records.

## 2026-11-25 — Documentation: stale candidates left in place

Ten docs were archived (see `docs/archive/README.md`). These were scored the same way
(last edit, share of named files that still exist, inbound links) and left because they
describe code that still exists or are still linked as the reference:

- `lct_python_backend/DATABASE_MIGRATIONS.md`, `GOOGLE_MEET_IMPORT.md`, `INSTRUMENTATION.md`, `PROMPTS_CONFIGURATION.md`, `SPEAKER_ANALYTICS.md` — last edited 2025-11; each names some files that no longer exist. Need a read against the code, then either a refresh or the archive.
- `docs/DATA_MODEL_V2.md` (+ `_CORRECTIONS.md`, 968 lines of corrections kept beside the original) — last edited 2025-11-10, still linked from the root README and `models/__init__.py` as the schema reference. Fold the corrections in or regenerate from the models.
- `docs/FEATURES.md`, `docs/API_DOCUMENTATION.md`, `docs/DEPLOYMENT_CHECKLIST.md`, `docs/MONITORING_SETUP.md` — last edited 2026-06-29; none mentions the Sites deployment.
- No doc at the root or in `docs/README.md` says which stack is production (the Python backend or the Sites worker).
- `docs/WORKLOG.md` (11k lines) and `ISSUES.md` (3.3k lines) only grow. Rotating them by quarter was not done here because other sessions append to both continuously.
- Dated records still cite the archived docs at their old paths and were not edited: ADR-003, ADR-005 and ADR-006 (whose `../ROADMAP.md` link is now broken; ADRs are immutable), the 2026-05-30 and 2026-06-05 audits, one handover, two plans, and the `docs/FEATURE_ROADMAP.md` row in the table below.

## 2026-10-09 — Sites UI regression suite boundaries

The original-layout restoration keeps production controller under200lines and extracts the81-line pure toolbar. Recording/access tests remain mixed journey suites (>400/>300lines); existing test-only split candidate still applies. Incumbent NewConversation/AudioInput controllers were read for presentation evidence and deliberately not coupled to the cloud lifecycle. No broader refactor belongs to this visual repair.

SitesNewConversation.test.jsx combines consent, recording, private file and generated-map journeys (>400lines); SitesAccessPanel.test.jsx combines presentation, session and sign-out journeys (>300lines). The compact-controls slice extracts the production permission dialog while preserving focused behavioral coverage. Consider a separate test-only split into journey files with a small shared synthetic setup; no backend/runtime refactor is needed here.

## 2026-09-08 — ConversationNode presentation size

ConversationNode remains ~580 lines of marker, metric, and action rendering.
This pass changes only the metric strip and shares formatting with mobile.
Extract the presentational strips in a separate refactor; no graph-controller
rewrite is needed for source-duration or player-highlight correctness.

## 2026-09-06 — Viewer release boundaries

MinimalGraph remains a >2,000-line controller combining graph projection,
interaction and camera effects. This release makes only a source-selection
callback and discrete legacy-tier repair there. Extract viewport orchestration
behind the existing viewportMotionTracker boundary in a separately tested pass.
ThreadsViewer is still >600 lines; the new public gate and YouTube source panel
are separate components rather than inline transport/player implementations.
Static initial framing remains an ISSUES.md follow-up, not a claimed repair.

Last updated: 2026-09-01

Guidance: 300 LOC is a heuristic, not a hard gate. When touching large or mixed-concern files, log refactor candidates here.

| Path | LOC | Concern | Suggested split |
| --- | --- | --- | --- |
| lct_python_backend/services/import_pipeline/hierarchy_integrity.py | 320 | Edge-representation detection/cleanup, canonical membership projection, strict synchronization, and optional-tier degradation now share one pure module | Extract faithful/legacy edge representation helpers into `hierarchy_edge_representation.py`; keep membership synchronization and complete-prefix degradation together until a second projection lens lands |
| lct_python_backend/tests/unit/test_import_hierarchy_repair.py | 305 | LLM repair batching tests and pure hierarchy-integrity/edge-representation tests now cross the decomposition heuristic | Move synchronization, overlap, optional-tier, and edge-cleaning cases to `test_hierarchy_integrity.py`; retain only repair orchestration behavior here |
| lct_app/src/components/home/homeServiceStatusLogic.js | 718 | Settings-driven route plans, HTTP probing, STT/LLM/speaker health normalization, catalog-detail formatting, and home presentation are combined | Extract `sttStatusModel.js`, `llmStatusModel.js`, and `speakerStatusModel.js`; keep transport planning separate from pure presentation so provider health contracts remain testable |
| lct_app/src/pages/Browse.jsx | 648 | The stable library route still combines browser-local library composition, private server-history fetching/filtering/export/delete behavior, and both sections' rendering. The 2026-08-23 drop controller was kept in a separate hook instead of growing this page further. | Extract `LocalArtifactLibrary`, `RemoteConversationLibrary`, and `useRemoteConversationHistory`; keep `Browse.jsx` as route-level composition only |
| lct_app/src/pages/ThreadsViewer.jsx | 535 → 434 | Static artifact loading, browser-library persistence status, transcript export, and graph-view state remain in one route component after the conversation header was extracted | Extract `ThreadsArtifactOpener` and `useThreadsArtifactRoute`; keep graph interaction state separate from load/persistence state |
| lct_app/src/components/TimelineRibbon.jsx | 427 | Thread layout rendering, selection/follow behavior, collapse state, hover disclosure, and label-column resizing now share one component; the layout math is already isolated and tested | Extract `ThreadTimelineToolbar` and `useThreadLabelResize`; keep lane/dot rendering focused on the `buildRibbonLayout` result |
| lct_app/src/pages/NewConversation.jsx | 1346 | The route now also owns live prayer-card state/wiring in addition to graph, transcript, draft/session, participant, and agenda surfaces | Extract `usePrayerCards` plus a `PrayerCardSurface` composition component; then continue the broader route split already noted below |
| lct_python_backend/services/indrasnet_client.py | 577 | One client module now owns match, pending-discussion reads, retrieval, contacts-adjacent timeouts, health, and LCT prayer detection contracts | Split per IndrasNet API family (`indrasnet_prayers_client.py`, `indrasnet_contacts_client.py`, `indrasnet_retrieval_client.py`) behind a shared error/config helper |
| lct_python_backend/consumption_prayer_api.py | 366 | Contact agenda lookup, known-contacts cache/search, and generic LCT prayer detection now share one router | Move `/prayer-detect` into `lct_prayer_api.py` and the contact picker/cache endpoints into a focused contacts router before adding durable card persistence |
| lct_app/src/components/MinimalGraph.jsx | 1728+ | Graph normalization, color maps, React Flow node construction, drilldown, controls and interaction state remain combined. One-hop membership/layout is now isolated in `graphNeighborhoodFocus.js`, but viewport restoration and mode precedence still live in the root component. | Extract a pure `buildConversationNodeData` mapper plus `useGraphNavigationModes` / `useGraphViewport` hooks before adding another interaction mode. |
| lct_app/src/components/NodeDetail.jsx | 1035 | Node metadata, semantic relations, hierarchy navigation, source evidence, edit controls, and audio seeking share one detail surface; adding explicit incoming/outgoing edge presentation crossed the contract through this monolith | Extract `NodeRelationsPanel`, `NodeEvidencePanel`, and `NodeHierarchyPanel`; keep `NodeDetail` as the selection/composition boundary |
| lct_app/src/pages/DebateReport.jsx | 943 | Argument-card rendering, topology view-model construction, clipboard interaction, API loading, and route composition remain coupled | Extract `useDebateReportData`, move card/panel presentation into a `debate/` component directory, and keep `useDebateView` as a pure explicit-edge-aware view-model seam |
| lct_app/src/pages/ShareConversation.jsx | 365 | Recipient authentication, shared graph loading, timeline state, node detail, and audio playback are combined | Extract `useSharedConversation` and reuse a common conversation-view shell so owner/share explicit-edge wiring cannot drift |
| lct_app/src/pages/ViewConversation.jsx | 768 | Owner API loading, graph normalization, semantic-edge indexing, sharing, revisions, observability, audio, and viewer chrome have re-accreted after the earlier split | Extract `useOwnerConversationBundle`, `useConversationRevisions`, and a shared graph/detail shell used by owner and recipient routes |
| lct_python_backend/share_api.py | 985 | Share lifecycle, recipient auth, individual/combined `.threads` serialization, public payload shaping, audio delivery, and topology markers coexist in one router | Extract `threads_export_service.py`, `public_share_reader.py`, and `share_access_service.py`; keep route handlers thin and make the versioned artifact boundary independently testable |
| lct_app/src/components/graph/ConversationNode.jsx | 496 | Card shell, marker/rhetoric chips, footer controls and visual state remain combined even after speaker-turn rendering moved out | Extract marker strips and card controls into focused components; keep `ConversationNode` as composition and interaction boundary |
| ~~lct_python_backend/backend.py~~ | ~~3545~~ → 140 | **RESOLVED** — Split into 13 router modules + 4 shared modules. See `refactor/split-backend-monolith` branch. |
| lct_python_backend/services/llm_helpers.py | 501 | Extracted from backend.py; large LLM prompt inline | Consider moving prompt to separate file if it grows further |
| lct_python_backend/services/prompt_manager.py | 454 | Prompt loading, rendering compatibility, history/versioning, validation, and file persistence now share one service | Split into `prompt_rendering.py`, `prompt_history_store.py`, and keep `prompt_manager.py` as orchestration facade if more prompt families migrate into the library |
| ~~lct_python_backend/models.py~~ | ~~714~~ → 7 files | **RESOLVED (2026-03-05)** — Split into `models/` package: `core.py` (Conversation/Utterance/TranscriptEvent), `graph.py` (Node/Relationship/Cluster), `analysis.py` (Claim/ArgumentTree/IsOughtConflation/Simulacra/Bias/Frame), `interaction.py` (Bookmark/EditsLog/EditFeedback), `system.py` (APICallsLog/AppSetting), `base.py` (Base), `__init__.py` (re-exports, zero consumer changes). |
| ~~lct_python_backend/services/transcript_processing.py~~ | ~~1213~~ → 278 | **RESOLVED** — Decomposed into `transcript_prompts.py` (174 LOC), `transcript_normalizer.py` (358 LOC), `transcript_llm_callers.py` (492 LOC); `transcript_processing.py` kept as facade with `TranscriptProcessor` class + backward-compat re-exports. PR #22. |
| lct_python_backend/services/transcript_llm_callers.py | 590 | Gemini routing, local-provider fallback, prompt resolution, response normalization, and online→local dispatch logic remain coupled in one module | Split prompt resolution into `transcript_prompt_runtime.py`, keep provider-specific callers separated from dispatch/fallback policy, and reduce direct config branching inside the transport functions |
| lct_python_backend/services/transcript_processing.py | 553 | Transcript batching, timer-driven graph flush policy, queue/generation telemetry emission, incremental patch emission, node merge/update orchestration, and backward-compat re-exports have grown back into one module | Split pure batching/timer/status helpers into `transcript_processing_batches.py` and keep `transcript_processing.py` as a thin facade plus public API |
| ~~lct_app/src/components/ThematicView.jsx~~ | ~~976~~ → 267 | **RESOLVED** — Extracted 3 hooks (`useThematicLevels`, `useThematicGraph`, `useThematicKeyboard`), 3 subcomponents (`LevelSelector`, `ThematicSettingsPanel`, `UtteranceDetailPanel`), and shared constants into `components/thematic/`. Root is now a thin orchestrator. |
| ~~lct_app/src/pages/Settings.jsx~~ | ~~494~~ → route split | **RESOLVED (2026-03-13)** — Replaced with `pages/settings/SettingsLayout.jsx`, `RuntimeSettingsPage.jsx`, and `PromptLibraryPage.jsx`, separating runtime configuration from prompt authoring. |
| lct_app/src/pages/NewConversation.jsx | 902 | Live graph orchestration, draft recovery, recovered-draft save lifecycle, transcript overlay selection, stopped-session naming/save actions, node-detail wiring, footer controls, and session-debug export all share one page component | Extract transcript/session lifecycle into `useConversationSessionActions` plus `ConversationSessionTray`, keep overlay selection in `useConversationTranscriptOverlay`, and leave `NewConversation.jsx` as route composition only |
| lct_app/src/components/AudioInput.jsx | 536 | Mic capture, websocket orchestration, HUD composition, live transcript state forwarding, imperative session controls, and debug-event capture/export snapshot all live in one component | Extract imperative session control + transcript forwarding into smaller hooks (`useLiveTranscriptBridge`, `useAudioSessionController`, `useSessionDebugTimeline`) so `AudioInput.jsx` focuses on footer control rendering |
| lct_app/src/components/LlmProvidersPanel.jsx | 645 | Provider list rendering, embedded summary-card mode, edit/add form state, health-check orchestration, and save/reorder/delete mutations are mixed in one component | Split into `ProviderList`, `ProviderEditor`, and `useLlmProviderSettings` so embedded card mode and credentials UX evolve independently |
| lct_python_backend/llm_api.py | 348 | Gemini model discovery, legacy single-provider settings, provider-priority settings, and health-check routing coexist in one router module | Split into `llm_settings_api.py` and `llm_provider_api.py`; move provider-health resolution into a dedicated service |
| lct_python_backend/services/llm_config.py | 360 | Default config, provider URL normalization, client-secret masking, and persistence merge rules now share one module | Split into `llm_provider_config.py` and `llm_provider_secrets.py` to isolate normalization and secret-preservation logic |
| lct_python_backend/services/graph_persistence.py | >1400 | Conversation, utterance, node, relationship, semantic-membership, metadata merge, and transcript-retention persistence rules share one module | Split storage by aggregate (`conversation_store.py`, `utterance_store.py`, `graph_store.py`) and keep deployment/privacy decisions in the dedicated policy module |
| lct_python_backend/services/import_pipeline/import_orchestrator.py | >380 | Import parsing plus persisted-turn extraction, provider-policy enforcement, batching, hierarchy repair/consolidation, and graph persistence are orchestrated in one module | Extract persisted-turn graph generation into `turn_graph_extractor.py`; keep the import facade focused on phase selection and result shaping |
| ~~lct_app/src/pages/ViewConversation.jsx~~ | ~~463~~ → 269 | **RESOLVED** — Replaced with a thinner viewer that composes extracted presentation components (`MinimalGraph`, `TimelineRibbon`, `NodeDetail`, `MinimalLegend`). |
| lct_app/src/components/MinimalGraph.jsx | 1550 | Dagre layout, authored semantic hierarchy mode, legacy clustering fallback, interactive drag state, viewport follow/recenter logic, zoom HUD, cluster detail panel, legend, edge-inspection UI, provisional-draft node styling, and a temporary `react-hooks/rules-of-hooks` suppression all live in one component | Split into `useMinimalGraphViewport.js`, `useMinimalGraphSemanticLevels.js`, `useMinimalGraphClusters.js`, `MinimalGraphHud.jsx`, `MinimalGraphNodeStyles.js`, and `MinimalGraphPanels.jsx` so authored-level rendering can drop the temporary lint suppression and evolve independently from legacy clustering |
| ~~lct_app/src/components/AudioInput.jsx~~ | ~~329~~ → 137 | **RESOLVED** — Extracted `useTranscriptSockets` (233 LOC) and `useAudioCapture` (69 LOC) hooks; AudioInput is now a thin orchestrator. |
| lct_app/src/components/AudioInput.jsx | 382 | Mic button, device picker, live captions, websocket orchestration, and HUD composition are mixed again after phase-1 live health work | Split into `MicControl`, `LiveCaptionStrip`, and a smaller `useAudioSessionController` so the footer UI can evolve without re-entangling transport logic |
| lct_app/src/components/transcript/SessionTranscriptOverlay.jsx | 301 | Shared upload/live overlay now owns line normalization, speaker segmentation, caption strip rendering, expanded transcript rendering, condensation wiring, and meeting branch rail composition | Split into `TranscriptCaptionStrip`, `TranscriptExpandedPanel`, and keep normalization/branching in pure helpers so live-meeting experiments do not keep growing the shared overlay root |
| lct_app/src/components/ServiceStatus.jsx | 282 | Home status now fetches multiple endpoints, interprets legacy-vs-runtime readiness, and renders progressive-disclosure tooltips in one component | Split into `useHomeServiceStatus` plus presentational pill/tooltip components before adding richer setup diagnostics |
| lct_app/src/components/audio/useLiveSessionStatus.js | 766 | Mic-level tracking, websocket freshness, STT in-flight wait heuristics, graph queue/generation timing derivation, graph-patch first-node heuristics, summary copy, detail-card shaping, and now background-refinement observability all live in one hook | Split pure derivation/formatting into `liveSessionStatusModel.js` and keep the hook focused on event ingestion + state transitions |
| ~~lct_python_backend/stt_api.py~~ | ~~426~~ → 264 | **RESOLVED** — Extracted `stt_settings_service.py` (38 LOC), `stt_telemetry_service.py` (107 LOC), and `stt_health_service.py` (72 LOC); router keeps audio upload + websocket + backward-compat wrappers. |
| lct_python_backend/stt_api.py | 377 | Router now carries settings persistence, health probes, cloud-provider smoke tests, audio upload routes, websocket mount wiring, the new BYOK session-mint route, and backward-compat wrappers in one module | Re-split routes into `stt_settings_api.py`, `stt_diagnostics_api.py`, `stt_audio_api.py`, and a small `stt_byok_api.py`; keep websocket mount and compatibility wrappers thin |
| lct_python_backend/services/thread_observability_service.py | 332 | Session lifecycle writes, terminal-state mutation, aggregate rollups, error breakdowns, and conversation-detail shaping all landed in one service for the first observability slice | Split durable writes into `thread_session_store.py` and move aggregate query/rollup logic into `thread_observability_queries.py` before adding dashboards or non-live entrypoints |
| lct_python_backend/middleware.py | 456 | Auth mode selection, admin-route classification, websocket auth helpers, rate limiting, upload/body size enforcement, and URL-import gating all live in one module | Split into `auth_policy.py`, `ws_auth.py`, `rate_limit.py`, and `body_limits.py` so public/admin deployment policy can evolve without touching unrelated enforcement code |
| lct_python_backend/services/stt/stt_ws_session.py | 3367 | Session bootstrap, quota admission, websocket message loop, STT runtime selection, realtime and HTTP event handling, draft-graph orchestration, transcript persistence, flush orchestration, structured websocket error emission, background file-backed refinement scheduling, audio-retention policy, correlated observability logging, speaker reconciliation, graph-persist scheduling, timestamp-window tracking, durable speaker-materialization handoff, and BYOK runtime overlay still share one class. Backend-owned graph persistence has been partially extracted to `live_graph_persistence.py`, but the orchestration glue remains monolithic. | Continue splitting into `stt_ws_session_setup.py`, `stt_ws_audio_ingest.py`, `stt_ws_runtime_events.py`, `stt_ws_draft_graph.py`, `stt_ws_refinement.py`, `stt_ws_observability.py`, and `stt_ws_flush.py`, with quota/BYOK/runtime-selection policy moved into the setup slice and file-backed refinement moved into the refinement slice |
| lct_python_backend/local_stt/server.py | 619 | FastAPI transport, capacity admission, MLX transcription, Silero VAD/evidence serialization, pyannote diarization, ECAPA embeddings, temporary-file lifecycle, and accelerator-cache cleanup still share one executable module | Extract a small `compute_runtime.py` for bounded admission/offloading and separate `vad.py`, `diarization.py`, and `embeddings.py` adapters before adding another local engine; keep `server.py` focused on the HTTP contract |
| lct_python_backend/services/stt_backend_realtime.py | 323 | Backend websocket transport setup, PCM resampling, startup handshake, upstream event normalization, queue draining, and flush/close state all live in one module | Split into `stt_backend_realtime_transport.py` and `stt_backend_realtime_events.py` once a second backend streaming provider lands or the protocol grows beyond the current Whisper adapter |
| lct_python_backend/services/speaker_materialization.py | 300 | Immutable segment-row normalization, deterministic overlap assignment, DB persistence, and utterance read-model mutation landed together in the first Phase 2A slice | If Phase 2B adds an evidence-bounded aligner, split pure overlap/scoring helpers into `speaker_alignment_rules.py` and keep `speaker_materialization.py` focused on persistence/orchestration |
| lct_python_backend/services/stt_openai_realtime.py | 422 | Provider websocket transport, realtime session configuration, PCM resampling, committed-audio bookkeeping, provider-event normalization, and runtime queue management are all mixed in one module | Split into `stt_openai_realtime_transport.py`, `stt_openai_realtime_events.py`, and `stt_audio_resample.py`; keep the top-level runtime focused on orchestration only |
| lct_app/src/components/ContextualGraph.jsx | 839 | Graph rendering, edge styling/hover UX, context cards, transcript view, bookmark/fact-check interactions, and panel state are mixed in one component | Split into `useContextualGraphLayout`, `ContextCard`, `TranscriptCard`, and `ClaimsDrawer`; keep container focused on orchestration |
| ~~lct_app/src/components/SttSettingsPanel.jsx~~ | ~~461~~ → 5 | **RESOLVED (2026-03-13)** — Replaced with thin wrapper over `components/settings/SttSettingsCard.jsx` plus extracted `useSttSettingsForm.js`, `SttEndpointFields.jsx`, and lazy `SttDiagnosticsPanel.jsx`. |
| start.command | 423 | Local stack launch script mixes process ownership detection, port cleanup, service startup, health checks, and optional STT orchestration in one file | Split into `scripts/lib/process_control.sh`, `scripts/lib/health_checks.sh`, and keep `start.command` as thin orchestrator |
| lct_python_backend/import_api.py | 527 | Import router now co-locates Pydantic schemas, health helpers, async diarization job routes, `/process-file` dependency wiring, and the new BYOK token form-field contract in one file | Split request/response schemas into `import_schemas.py`, move health/job route helpers into `import_runtime_api.py`, and keep `import_api.py` as route-only wiring |
| ~~lct_python_backend/services/import_bulk_processor.py~~ | ~~518~~ → 125 | **RESOLVED** — Split SSE encode/stream pumping into `import_bulk_sse.py`, telemetry helpers into `import_bulk_telemetry.py`, and moved worker orchestration into `import_bulk_pipeline.py`; `import_bulk_processor.py` now acts as a thin facade. |
| lct_python_backend/services/import_bulk_pipeline.py | ~~1391~~ → 1151 (2026-06-20) | Worker still owns graph passes, persistence, refinement, diarization enqueue. **Slices 1–4 done:** `import_bulk_stage_events.py` (388 LOC), `import_bulk_checkpoint_flow.py` (174 LOC), `import_bulk_byok.py` (44 LOC). | Split next into `import_bulk_graph_pass.py`, `import_bulk_graph_refinement.py`, `import_bulk_persistence.py`, `import_bulk_artifact_export.py`, `import_bulk_diarization_enqueue.py` while keeping the orchestrator thin |
| lct_app/src/pages/NewConversation.jsx | 902 | The page now mixes conversation bootstrap, overlay-aware graph viewport reservation, shared upload/live transcript overlay composition, stopped-session save/title workflow, footer/session wiring, BYOK control placement, and IndexedDB-backed local draft recovery in one route component | Split viewport/overlay orchestration into `NewConversationViewport.jsx`, move local draft hydrate/prompt logic into `useNewConversationDraftSession`, extract `useConversationTranscriptOverlay` and `useConversationSessionActions`, and keep the route focused on composition |
| lct_app/src/components/upload/useFileUploadStream.js | 587 | Upload transport, SSE parsing, bounded retry/backoff, checkpoint-aware resume UX, progress/ETA derivation, transcript accumulation/dedupe, backend indicator shaping, and BYOK token minting now all live in one hook | Split transport/SSE parsing into `uploadStreamClient.js`, move retry/resume policy into `uploadRetryPolicy.js`, move progress/ETA derivation into `uploadProgressModel.js`, and keep the hook focused on React state orchestration |
| lct_python_backend/tests/unit/test_import_api_process_file.py | 1032 | Import SSE streaming coverage, checkpoint/resume assertions, BYOK overlays, async diarization job endpoints, artifact-reporting assertions, and import-time optional dependency stubs now share one file | Split into `test_import_api_streaming.py`, `test_import_api_resume.py`, `test_import_api_byok.py`, and `test_import_api_diarization_jobs.py`; move shared import-time stubs into `conftest.py` or a dedicated test helper |
| lct_python_backend/tests/integration/test_transcripts_websocket.py | 1248 | Websocket STT happy paths, backend-websocket routing, fallback routing, graph-generation behavior, refinement materialization, and BYOK coverage all live in one integration file, with an import-time Gemini stub now bolted onto the top | Split into `test_transcripts_ws_stt.py`, `test_transcripts_ws_graph.py`, `test_transcripts_ws_refinement.py`, and `test_transcripts_ws_byok.py`; move the optional dependency stub into shared test support |
| lct_python_backend/services/import_graph_refinement.py | 347 | Import-only second-pass graph refinement mixes transcript linearization for prompts, eligibility heuristics, online/local LLM execution, and refinement acceptance scoring in one module | Split into `import_graph_refinement_prompt.py`, `import_graph_refinement_runner.py`, and `import_graph_refinement_scoring.py` if Phase 2 adds richer subthread extraction or alternate refinement strategies |
| lct_python_backend/canvas_api.py | 1244 | Canvas schemas, graph conversion, contextual hub/ring layout heuristics, relationship mapping, transcript artifact export, storage calls, and import/export route handlers are all in one module | Split into `canvas_schemas.py`, `canvas_converter.py`, `canvas_layout.py`, and `canvas_routes.py`; move transcript artifact wiring to `conversation_artifacts.py`/route helpers and keep `canvas_api.py` as router-only wiring |
| ~~lct_app/src/components/FileUpload.jsx~~ | ~~352~~ → 114 | **RESOLVED** — Extracted SSE/state orchestration to `components/upload/useFileUploadStream.js` and moved progress/transcript rendering into `UploadProgressPanel.jsx` + `UploadTranscriptPreview.jsx`; root `FileUpload.jsx` is now a thin shell. |
| lct_python_backend/services/local_llm_client.py | 543 | JSON extraction, local LM Studio client behavior, provider-fallback transport, and sync/async retry logic are still coupled in one module | Split into `llm_json_extract.py`, `llm_provider_transport.py`, and `llm_provider_fallback.py`; keep `LocalLLMClient` focused on local calls only |
| lct_python_backend/experimental/consumption_trigger.py | 366 | Mothballed implicit-consumption detector keeps prompt construction, config resolution, response parsing, LLM call orchestration, and threshold policy in one module | If revived, split prompt text/formatting into `consumption_trigger_prompt.py` and response parsing into `consumption_trigger_parser.py`; keep the current file as a thin orchestrator |
| lct_python_backend/services/file_transcriber.py | 604 | File-type detection, transcript parsers (VTT/SRT/plain/Meet), chunking policy, provider selection/local-first fallback routing, cloud same-provider retry behavior, HTTP STT transport/chunked transcription, and pyannote sidecar alignment are tightly coupled | Continue the existing split into `file_kind.py`, `text_parsers.py`, `provider_selection.py`, `audio_transcriber.py`, and `speaker_alignment.py`; keep only orchestration + result shaping in `transcribe_uploaded_file` |
| lct_python_backend/services/import_diarization_queue.py | 521 | In-memory queue config, job storage, worker orchestration, event emission, telemetry aggregation, and API-facing serialization are mixed | Split into `import_diarization_models.py`, `import_diarization_worker.py`, and `import_diarization_store.py`; keep public API wrappers thin |
| lct_python_backend/services/stt_config.py | 356 | Env defaults, live-vs-diarized OpenAI model migration, cloud provider URL normalization, masked-secret shaping, and DB merge semantics now coexist in one module | Split into `stt_defaults.py`, `stt_cloud_provider_config.py`, and `stt_cloud_provider_secrets.py` so routing/persistence can reuse smaller focused helpers |
| lct_python_backend/services/stt_http_transcriber.py | 1390 | Audio decode helpers, adaptive chunking policy, circuit-breaker TTL memory, diarization extraction, VAD buffering, session state, fallback-attempt observability, cloud smoke-test generation, background-refinement WAV handoff, and multi-provider request/response handling are combined | Split into `audio_decode.py`, `diarization_extract.py`, `vad_buffer.py`, `stt_http_client.py`, `stt_provider_smoke_tests.py`, `stt_circuit_breaker.py`, and a small `stt_refinement_client.py` while keeping session orchestration thin |
| docs/FEATURE_ROADMAP.md | 509 | Product feature backlog, phased delivery plan, prioritization summary, risk notes, and open questions now share one document | Split into a lightweight `docs/FUTURE_FEATURES.md` or `docs/FEATURE_BACKLOG.md` for incoming product ideas, and keep `docs/FEATURE_ROADMAP.md` focused on prioritized roadmap slices |
| lct_python_backend/conversations_api.py | 831 | Regrew well past the 2026 `434 → 193` split (`conversation_reader.py` + `turn_synthesizer.py` were extracted then) — route handlers, serialization, and newer endpoints have re-accreted into the once-thin adapter, so the earlier **RESOLVED** no longer holds. | Re-audit as a live monolith: re-extract the regrown handler groups using the same reader/synthesizer pattern. |
| ~~lct_python_backend/factcheck_api.py~~ | ~~355~~ → 89 | **RESOLVED** — Extracted provider normalization/orchestration and cost aggregation into `factcheck_service.py` + `cost_stats_service.py`; router is now a thin adapter. |
| ~~lct_python_backend/graph_api.py~~ | ~~469~~ → 244 | **RESOLVED** — Split generation + query/serialization concerns into `graph_generation_service.py` and `graph_query_service.py`. |
| ~~lct_python_backend/instrumentation/decorators.py~~ | ~~423~~ → 265 | **RESOLVED** — Extracted response parsing + DB mapping into helper modules and reduced `decorators.py` to wrapper-focused behavior. |
| ~~lct_python_backend/instrumentation/aggregation.py~~ | ~~466~~ → 213 | **RESOLVED** — Split query execution, rollup math, and reporting into `cost_queries.py`, `cost_rollups.py`, and `cost_reporting.py`. |
| lct_python_backend/instrumentation/alerts.py | 373 | Alert rule definitions, evaluation engine, and channel handlers all live in one module | Split into `alert_rules.py`, `alert_manager.py`, and `alert_handlers.py` |
| lct_python_backend/services/import_pipeline/import_orchestrator.py | 421 | Turn import, hierarchy extraction/consolidation, local-provider policy, argument-topology orchestration, marker construction, and persistence sequencing now share one module | Extract argument-role/topology helpers into `import_argument_topology.py`; keep `extract_graph_for_conversation` as the phase coordinator and cover the extracted service through its public result contract |
| ../TemporalCoordination/grimoire/IndrasNet/core/llm.py | 1147 | Local/provider routing, budget/privacy gates, GPU coordinator integration, telemetry, fallback semantics, and now workflow-priority policy inference still share one module | Extract workflow-priority resolution into a smaller policy adapter or `llm_priority.py`; keep `llm.py` focused on provider orchestration |
| ../TemporalCoordination/grimoire/IndrasNet/agents/routes/settings.py | 598 | Generic settings CRUD, retrieval rebuild controls, AI model discovery, online-mode controls, and now GPU priority validation all live in one router module | Split into `settings_general.py`, `settings_ai.py`, and `settings_scheduler.py`; keep `/api/settings` validation rules modular |
| ../TemporalCoordination/grimoire/IndrasNet/indras-ui/src/AgentControl.tsx | 755 | Service health, start/stop controls, polling, GPU monitor composition, and now workflow priority override orchestration all live in one component | Extract priority override fetching/mutations into a `useGpuPriorityOverrides` hook and keep `AgentControl.tsx` as layout/composition only |
| ../TemporalCoordination/grimoire/IndrasNet/agents/routes/services.py | 837 | Windows/WSL service registry, process management, health probing, env-file loading, and now canonical WhisperX WSL launch ownership all live in one router module | Split into `service_registry.py`, `service_health.py`, and `service_process_control.py`; keep the route layer thin so WSL-specific launcher policy does not hide inside the API handler |
| ../TemporalCoordination/grimoire/IndrasNet/core/gpu_backends.py | 865 | GPU backend orchestration now also owns WhisperX WSL restart shelling, health-wait loops, HTTP transport, and fallback semantics in one module | Extract WhisperX restart/health supervision into a `whisperx_runtime.py` helper so backend inference logic is separated from process lifecycle policy |
| ../TemporalCoordination/grimoire/IndrasNet/services/transcription/whisperx_server.py | 818 | Batch transcription, diarization, embeddings, realtime websocket streaming, model lifecycle/reset logic, and server boot wiring all live in one file. The live-finalization patch required touching the streaming protocol inside the monolith. | Split streaming realtime behavior into `whisperx_stream_server.py` or at least `whisperx_streaming.py`; keep batch transcription/diarization endpoints and model lifecycle separate so live protocol fixes do not require editing the full service. |
| ~~lct_python_backend/bookmarks_api.py~~ | ~~470~~ → 204 | **RESOLVED** — Extracted `bookmark_service.py` (155 LOC) with CRUD ops, serializer (eliminated 5× duplication), and UUID helper. Router is now a thin adapter. |
| ~~lct_python_backend/cost_api.py~~ | ~~344~~ → 338 | **RESOLVED** — Already a thin router delegating to instrumentation layer. Fixed `get_db()` stub to use `get_async_session`. No structural decomposition needed. |

## Dead & redundant code — rationality/stub audit (2026-05-30)

From the 8-agent audit (`docs/AUDIT_RATIONALITY_2026-05-30.md`). Logged per CLAUDE.md #3/#11; **nothing removed** — each needs an ADR/schema check before deletion (#6). Consolidation candidates:

- **Three graph-generation backends.** Keep `transcript_llm_callers.generate_lct_json` (live) + `graph_generation_service.py` (turn fallback). **Delete `services/graph_generation.py` + `tests/test_graph_generation.py`** — orphaned, stale Node schema (`title`/`source_node_id` vs live `node_name`/`from_node_id`), latent `self.prompt_loader` AttributeError, and 6 no-op prompts polluting `prompts.json`. Confusingly named next to the live path.
- **Dead claim/argument analysis surface.** `claim_api.py` + `argument_api.py` define handlers but **no `APIRouter`** and are never mounted; detectors (`claim_detector.py`, `is_ought_detector.py`, `argument_mapper.py`) have no other caller and use broken root-relative imports (`from services...`). Wire or delete — do not leave half-wired.
- **`conversation_pipeline/` orchestrator + 8 stages (ADR-030 §D3).** Fully built + tested, transport-agnostic — imported only by tests. The monoliths it was meant to retire still own the live flow: `services/stt_ws_session.py` (3308 LOC) and `services/import_bulk_pipeline.py` (1523 LOC). Decide: finish cutover or delete; track explicitly so it is not mistaken for live behavior.
- **Detector LLM-routing copy-paste (×5).** `bias/frame/claim/is_ought/simulacra_detector` each re-implement `load_llm_config → local_chat_json | anthropic.Anthropic(...).messages.create(model='claude-3-5-sonnet-20241022')`, **bypassing `llm_gateway`** and re-hardcoding the model. Extract a `BaseNodeDetector` + one `llm_gateway.chat_json_object` helper.
- **Three LLM access paths.** Gateway (canonical) vs direct Anthropic (detectors) vs direct httpx→OpenRouter (`thematic_analyzer.py:207`). Route all through `llm_gateway` for cost tracking + fallback.
- **`ThematicAnalyzer` generation half** dead (superseded by clusterers); only `_serialize_existing_structure` is used. Extract the serializer, delete the rest.
- **Orphaned frontend components** (imported nowhere live; only `MinimalGraph.jsx` renders): `archive/TranscriptApp.jsx`, `StructuralGraph.jsx`, `ContextualGraph.jsx`, `ExportCanvas.jsx`, `ThematicView.jsx` (+ thematic stack), `HorizontalTimeline.jsx`, `SttSettingsPanel.jsx`, `UploadTranscriptPreview.jsx`.
- **Duplicate turn-synthesis** — `turn_synthesizer.build_turn_graph_from_utterances` vs `graph_generation_service.build_turn_based_nodes` (same grouping/label/truncate). Share one core.
- **Dead claim-similarity retrieval** — `find_similar_claims` (brute force, 0 callers) duplicates the never-created pgvector ivfflat index. Pick one.
- **Alert delivery stubs** — `instrumentation/alerts.py:333-353` email/slack/webhook are log-only TODOs, never registered, yet `DEFAULT_ALERT_RULES` reference `AlertChannel.EMAIL` (silent no-op). Only `LOG` works.
- **Import-style split** — root-relative `from services/models` vs package `from lct_python_backend.*`; standardize (this is what makes `claim_api`/`argument_api` unimportable).
- **RESOLVED — FluidAudio runnable/planned coupling.** The bundled runtime is
  now `available`, while `_diar_runnable` requires explicit backend enablement
  plus a configured URL. Home speaker truth comes from FluidAudio's live
  `/health.diarization` field, so a reachable ASR process cannot imply a loaded
  diarizer.

## Known failing / non-running unit tests (filed 2026-05-31; amended 2026-06-20)

Historical baseline: merge-base `4e313f3` / tip `2f99913` — **1000 passed / 6 failed**. Detail in `docs/HANDOVER_2026-05-31_merge-to-main-and-feat-rebase-plan.md`.

| Test | Status (2026-06-20) | Notes |
|---|---|---|
| `test_conversation_export_api`, `test_conversation_participants_api`, `test_conversations_api_relationship_maps` | **fixed** | Top-level `from google.cloud import storage` removed from `conversations_api.py` (lazy import on hard-delete GCS path only); `gcs_helpers.py` was already lazy. |
| `test_canvas_api_converter`, `test_consumption_prayer_api`, `test_gcs_helpers_save_fallback`, `test_thread_observability_api` | verify | May still need `google-cloud-storage` installed or conftest stub if they import GCS at collection time — re-run collection after `conversations_api` fix. |
| `test_speaker_naming_api` | **fixed** | Fixture mounts `router_conversations`. |
| `test_transcript_processing_schema::test_normalize_generated_output_adds_required_defaults` | **fixed** | Asserts `semantic_level==1` (matches `transcript_normalizer` default). |
| `test_transcript_processing_runtime::test_graph_timer_forces_update` | open | Known asyncio event-loop cross-pollution in full suite (passes alone). |

### 2026-08-25 — NodeDetail remains a mixed-concern component

`lct_app/src/components/NodeDetail.jsx` is over 1,000 lines and combines evidence
navigation, speaker correction, media playback, fact checks, and node metadata.
Extract an `EvidenceTranscript` component before adding further evidence modes.

### 2026-08-25 — Viewer responsive repair touched existing monoliths

| File | Current concern | Recommended split |
| --- | --- | --- |
| `lct_app/src/components/MinimalGraph.jsx` | Graph normalization, semantic-tier state, camera policy, weakness lenses, control chrome, and ReactFlow orchestration remain coupled in ~1,700 lines | Extract `useGraphCamera`, `WeaknessLensRail`, and `GraphDisplayControls`; keep the root focused on graph composition |
| `lct_app/src/pages/Browse.jsx` | Local library, server history, contact corpus export, file-drop import, and destructive actions share ~650 lines | Extract `LocalThreadsLibrary`, `ServerConversationLibrary`, and a contact-filter model/controller |
| `lct_app/src/components/TimelineRibbon.jsx` | Layout consumption, responsive policy, resize gestures, selection, and rendering share ~400 lines | Extract `TimelineHeader`, `ThreadLabelGutter`, and `TimelineRail`; keep layout math in the existing pure module |

### 2026-08-26 — Macro quotient view contained outside the graph monolith

`MinimalGraph.jsx` remains a roughly 1,750-line orchestration monolith spanning
normalization, hierarchy views, camera policy, edge rendering, interaction, and
ReactFlow composition. This slice kept the mathematical projection in the new
pure `macroGraphProjection.js` and the geometric policy in `graphLayout.js`, so
the approved algorithm is independently testable. Before adding another view
lens, extract authored-tier view construction and camera policy behind typed
pure inputs; preserve the v2 explicit-edge boundary and the invariant that a
visibility toggle cannot alter layout geometry.

### 2026-08-28 — Viewer navigation state remains in the graph monolith

`MinimalGraph.jsx` is now about 2,059 lines. The semantic/camera decision,
provenance rollup, and navigation candidate algorithms were contained in pure
modules, but keyboard orchestration and pending cross-tier focus still live in
the root component. Extract `useSemanticTierNavigation` and `useGraphKeyboard`
before adding another navigation axis. `NodeDetail.jsx` remains about 1,133
lines; the new source-reference fallback strengthens the existing case for an
`EvidenceTranscript` extraction rather than adding further evidence modes
inside the drawer.

### 2026-08-28 — Camera and edge contracts extracted, orchestration still oversized

`MinimalGraph.jsx` is now about 2,116 lines. The approved repair extracted the
programmatic camera lifecycle into the pure `viewportMotionTracker.js`, but the
component still owns every trigger for initial fit, focus framing, auto-follow,
mobile framing, and Center. Complete the existing `useGraphCamera` extraction
before adding another camera mode.

`edge_enrichment.py` is about 605 lines and now combines context retrieval,
prompt assembly, provider invocation, response normalization, and compatibility
adaptation. Extract an `edge_response_contract.py` containing evidence
validation/canonicalization and the node adapter; keep provider orchestration in
`edge_enrichment.py`. `graph_persistence.py` (~1,495 lines) and
`transcript_processing.py` (~815 lines) remain pre-existing mixed-concern
monoliths; the new provenance matcher was kept in its own pure module rather
than expanding either one further.

The 2026-08-31 held-worktree salvage moved bounded-window planning into the
separate `edge_enrichment_windows.py`, but orchestration and cross-window result
aggregation raised `edge_enrichment.py` to roughly 722 lines. The earlier
`edge_response_contract.py` extraction is now higher priority: it should own
payload validation, canonical directed-triple deduplication, citation union,
and compatibility-node adaptation, leaving window execution/provider telemetry
in the orchestration service. `graph_persistence.py` remains roughly 1,383
lines after its faithful/authored representations became additive; extract the
relationship persistence phase before adding another relationship source.

### 2026-08-30 — ThreadsViewer still owns ingestion and presentation routing

`lct_app/src/pages/ThreadsViewer.jsx` remains roughly 540 lines after the mobile
deck was kept in separate sub-300-line model, card, chrome, options, and sheet
modules. The page still combines route/Drive/cache ingestion, persistence
status, loading/error/opener states, desktop graph orchestration, and compact-
surface selection. Before adding another artifact source, extract a
`useThreadsArtifactLoader` controller and declarative loaded/empty/error route
states; keep the page responsible only for choosing desktop graph versus mobile
deck presentation.

### 2026-08-30 — Rescue packets must not expand current LLM/mobile monoliths

The consolidation audit found useful dormant telemetry and live-history state,
but their old integration points would worsen current mixed-concern files.
`local_llm_client.py` (~850 lines) combines provider transport, fallback,
response normalization, logging, and telemetry; a durable facts contract should
live in an extracted event envelope/store rather than another inline decorator.
`llm_gateway.py` (~519 lines) should remain orchestration-only. Likewise,
`MobileConversationDeck.jsx` (~324 lines) already owns gestures, notices,
controlled/uncontrolled state, modal suspension, and rendering; live-follow
versus pinned-history state should be a pure model/controller extraction, not
more component-local state. These are implementation constraints if S3-A and
S4-A are approved, not authorization to refactor them during the inventory.

S3-A followed that boundary: the facts envelope/observer is 251 lines and its
database adapter is 86 lines. `llm_gateway.py` is now 604 lines and remains
orchestration-only, while `local_llm_client.py` is 910 lines after adding result
metadata extraction. The remaining refactor candidate is still to split
provider transport/normalization from sync and async fallback; it was not mixed
into this telemetry packet because that would broaden the consolidation risk.

S4-A extracted the live/historical state lifecycle into the 61-line
`useMobileConversationDeckState.js` controller, but the gesture, notice,
shortcut, evidence-selection, and composition concerns leave
`MobileConversationDeck.jsx` at roughly 348 lines. Before adding another gesture
or navigation mode, extract a `useMobileDeckGestures` hook and the transient
notice lifecycle; do not create a second mobile presentation surface.

The pure `mobileConversationDeckModel.js` is also roughly 370 lines after the
live follow/pin contract. Its concerns are still cohesive, but the temporal
cursor rules and hierarchy/index construction now deserve separate modules if
another navigation policy is added. Keep movement/reconciliation pure and do
not move cursor policy back into React components.

### 2026-08-31 — Native observability scripts are bounded but still oversized

`ops/observability/install_observability_tasks.ps1` is 956 lines even
after migration and process-ownership logic moved into separate modules. It
still combines the public task plan, ACL setup, inventory/integrity checks,
readiness probes, task registration, reconciliation, component lifecycle,
adoption, rollback, and status shaping. Before adding another component or
migration mode, extract task-plan/status, task registration/reconciliation, and
runtime-copy verification into focused modules while keeping the install switch
as the thin transactional orchestrator.

`ops/observability/start_observability.ps1` is 680 lines and combines
the pinned component manifest, verified download/install, process ownership,
configuration validation, readiness, fixed-cadence watchdog supervision, and
manual fallback. Extract the immutable component manifest and verified
installer, then isolate the health/readiness watchdog behind a small public
contract before changing versions or adding platforms. The 2026-09-01 rollout
also showed that wrapper entry, validation, spawn request, native PID
publication, listener ownership, and readiness need one launch-correlated event
stream; the current split can report a stale prior stderr tail when a new native
PID was never created.
`ops/observability/run_observability_task.ps1` is 176 lines and remains cohesive
as the Scheduled Task wrapper; do not move lifecycle orchestration into it.
`lct_python_backend/telemetry/otel.py` is roughly 355 lines; separate privacy
hooks/runtime gauges from provider construction before adding another exporter
or content-bearing instrumentor.

The 2026-09-01 forensic-attribution change deliberately reused the existing
Collector instead of adding a fifth supervised Windows component. Its launcher
change stayed limited to the Prometheus argument list, Collector runtime-root
environment, and configuration validation environment. The module extraction
recommendation above remains open before any future component, download, or
cross-platform lifecycle mode is added.

`lct_python_backend/tests/unit/test_native_observability_supervision.py` is now
790 lines and mixes configuration/privacy contracts with Windows task,
migration, and watchdog behavior. Before another observability feature, extract
the Collector/Prometheus configuration and installed-tool validation cases into
`test_native_observability_config.py`; keep shared path and PowerShell helpers in
one small test-support module rather than duplicating them.

### 2026-09-01 — Attendee integration and runtime migration boundaries

`lct_python_backend/services/attendee_bridge.py` is 537 lines and combines
webhook parsing, bot lifecycle transitions, registry persistence, downstream
transcription dispatch, and error shaping. The stable runtime-path decision was
kept in the new 69-line `runtime_paths.py` rather than expanding it further.
Before adding another attendee event family, extract registry persistence and
bot-state transitions behind typed services, leaving the bridge as transport
orchestration.

`lct_python_backend/services/runtime_data_migration.py` is 298 lines. It is near
the decomposition heuristic but currently has one cohesive, security-sensitive
transaction: validate, back up, merge, atomically replace, and verify. Keep that
sequence together until another runtime-data family exists; if one is added,
extract generic validated-registry I/O without separating fail-closed conflict
checking from the transaction.

### 2026-08-30 — ImportDiarizationQueue mixes custody and processing

`services/import_pipeline/import_diarization_queue.py` is over 550 lines and
combines delayed-request custody, secret minimization, worker lifecycle,
transcription, speaker materialization, graph generation, event storage, and
retention. The consolidation security repair keeps sanitization in small pure
functions, but a later refactor should extract a typed `QueuedImportRequest`
builder/custody policy and a separate worker executor. This is especially
important before replacing the in-memory queue with durable storage: the
credential-free delayed-work invariant must remain at the serialization
boundary rather than depending on every worker implementation.

### 2026-08-31 — STT authority extracted; session orchestration remains oversized

S5-B removed the 410-line legacy preference/hostname routing implementation
and replaced it with a 62-line explicit import authority resolver plus the
shared 54-line `stt_authority.py` contract. The live/session integration still
lives inside the pre-existing multi-thousand-line `stt_ws_session.py`; further
authority features should enter through the resolver contract rather than add
new selection branches to that session monolith.

`local_stt/server.py` remains a roughly 620-line process boundary combining
HTTP admission, model/VAD/diarizer/embedder lifecycle, audio staging, response
adaptation, and accelerator cleanup. The consolidation keeps admission wording
and its regression beside the existing endpoint rather than obscuring the
reviewed behavior in a refactor. Before adding another engine or preprocessing
stage, extract a request-lifecycle service that owns the bounded processing
slot and cleanup, leaving the FastAPI endpoint as validation/response glue.

### 2026-09-25 — Consolidation scope and document growth

MobileDeckCard.jsx remains 234 lines with two cohesive rendering variants;
adding the two native-touch classes needs no decomposition. Its enclosing
MobileConversationDeck gesture/navigation monolith remains a previously logged
candidate; it was not edited in this consolidation. Keep native browser-touch
regressions when extracting that controller later.

ISSUES.md and WORKLOG.md are long append-only operational ledgers. This task
adds receipts rather than restructuring history. Archive closed dated entries
and introduce an index in a dedicated documentation change when navigation
cost warrants it; do not mix that migration into source consolidation.

## 2026-09-25 — Audio library component size

IndrasNetAudioLibrary.jsx is 345 lines because listing, polling, import, and
rendering live together. Its action state is still local to one Browse section
and the tested flow is small. If more source types or actions are added,
extract a useAudioSourceAction hook and keep rendering in the component;
do not create a second processing state machine for the current feature.

## 2026-10-02 — Browse source boundaries

Browse.jsx is639lines after the scoped Sites exclusions. It mixes browser-local file/draft rendering with legacy server listing, contact filtering, export/delete controls and owner-audio entry. The Sites guard avoids mounting the owner sections without changing local/Vercel behavior. Future work should extract a browser-local library and a server-history component with separately owned loading/actions; preserve current public-behavior tests. This is a refactor candidate, not part of the public-entry slice.

## 2026-10-02 — Public viewer boundaries

ThreadsViewer.jsx (~744lines) mixes ingestion sources, local remembering, speaker editing and three presentation modes. The new public loader/task presentation lives in separate modules and the existing viewer receives only a bounded public-ID/no-remember branch. Future extraction should centralize source ingestion and persistence policy while keeping public reads/edits separate from local history. Browse's previously logged monolith is only changed to link to the separate public library. No broad refactor in this feature.

## 2026-10-02 — Hosted recording lifecycle

The new recordingSession.js is slightly over300lines. It owns one capture lifecycle, including bounded authorization, microphone teardown and final-chunk handling; Soniox transport and timing receipts are already separate. Keep these state transitions together for this first slice. If another capture source is added, extract the setup/response bounds without duplicating cancellation ownership. SitesNewConversation.jsx separates this flow from the large legacy NewConversation page; the latter is unchanged. The new page's capability check and private-save task handling are candidates for the existing shared task hook after live behavior is established. No broad refactor is needed to verify guest access.

## 2026-10-02 — Transcript companion boundaries

The transcript adapter (~106lines), file section (~46lines), and hosted recording page (~147lines) keep token normalization, local file presentation, and capture/save lifecycle separate. Stream validation remains within its cohesive ~215line transport. Reuse the existing private-save task for both audio and transcript; a broader shared-task extraction is still a later candidate, not a reason to rewrite capture or change the legacy page during this slice.

## 2026-10-02 — Private viewer source and diagnostic boundaries

ThreadsViewer (~720lines) now supports an explicit private in-memory bundle in addition to public/local/Drive sources. Loading remains isolated in PrivateConversation and privateThreads; centralizing viewer source/persistence policy is still a later extraction candidate. MinimalGraph (~2200lines) mixes layout, camera, interaction and HUD wiring; this slice adds only stable per-instance diagnostic guards. Separate diagnostic context from camera/state hooks when decomposing that existing monolith. No broad refactor or new graph state machine is required for private reopening. PublicTaskStatus now accepts a private load label; a neutral component name can follow a future shared task presentation cleanup, preserving public callers.

## 2026-10-02 — Google identity fixture boundaries

The private-storage public API test file now exceeds300lines because it exercises real generated SQLite, byte effects and recovery interleavings as well as provider-qualified identities. Its cohesive harness is retained for this slice; a later shared synthetic D1/JWKS fixture can remove duplication with the separate auth suite without coupling tests to private helpers. Auth policy, verifier, storage and recovery remain separate small production modules; no broader refactor is needed here.

### 2026-10-03 — Generated recording viewer keeps handoff separate

2026-10-04 note:graphProvenance.js (~310lines) cohesively derives source IDs, ownership and evidence metrics across the hierarchy. Keep its shared traversal intact for this bounded repair. colorModes.js (~500lines) holds several independent palettes; a later extraction can move speaker ownership/palette and other lenses into separate pure modules, retaining public color API regression checks. ThreadsViewer remains the existing ingestion/presentation extraction candidate; this change only chooses the shared palette, with no graph/viewer monolith rewrite.

ThreadsViewer's existing ingestion/persistence/presentation monolith remains the same extraction candidate. The generated-map handoff is a separate small module with one bounded page-memory slot; no source payload enters generated BrowserRouter state. SitesNewConversation.test.jsx now exceeds300lines while covering the complete synthetic recording/transcript/generation boundary. Retain its cohesive public-behavior checks for this slice; later extract shared capture/status fixtures, preserving actual BrowserRouter history and source/file-byte assertions rather than testing private helpers. No broad refactor is included.

- 2026-10-15: SitesAccessPanel.jsx remains a large existing session/access UI (~300 lines). This slice only corrects stale activation copy; extracting the session timing hook is optional and deferred to avoid identity regression.

## 2026-10-02 — Static viewer exploration

MinimalGraph.jsx (~2,260 lines), ThreadsViewer.jsx (~730 lines), and
NodeDetail.jsx (~1,175 lines) combine several concerns. The current changes stay
within the existing viewer and add small search, contribution, and Source modules.
Future work should extract authored layout/viewport motion and reading navigation
from MinimalGraph, separate artifact loading/media state from ThreadsViewer, and
extract evidence and nearby-navigation sections from NodeDetail. Preserve the
public interaction regressions during those extractions; no broad refactor was
included in this feature.

YouTubeSourcePanel.jsx (~247 lines) is still one source interaction boundary.
Extract its SDK lifecycle/status hook if another provider or loading policy is
added. Keep player ownership, pending seeks, cancellation, and measured waits
under one lifecycle rather than separate competing timers.

The blank-player follow-up keeps the Source panel below 300 lines and extracts
the visible Play/Pause interaction into SourcePlaybackControls.jsx. Readiness
and playback waits are separate phases; each timer has one owner and is cleaned
up on completion, failure, retry, or unmount. Extract the SDK lifecycle only when
the existing provider boundary grows; no broad Source rewrite is warranted here.

The live phone follow-up adds only a detail-sheet visibility condition and pane
containment to ThreadsViewer. Keep narrow-screen pane reservation and modal
visibility together when extracting its layout boundary; treating each panel's
viewport-height cap independently caused the Source interaction obstruction.

### 2026-10-02 — Exploration continuity follow-up

Session history is extracted into useViewerHistory.js and graph snapshot
validation into graphNavigationSnapshot.js. MinimalGraph still owns multiple
camera effects; restoration must suppress every automatic fit/center path.
Extract a single viewport coordinator in a dedicated future refactor, retaining
the actual-browser manual-pan/Back regression. ThreadsViewer still mixes artifact
loading and pane navigation; its explicit snapshot boundary should guide a later
split. NodeDetail's evidence/navigation sections remain prior candidates.

Native video controls supersede the additional SourcePlaybackControls in the
public viewer. That unused component and its isolated tests are a removal
candidate for a separate cleanup; the SDK readiness, retry and cancellation
lifecycle remains active and tested in YouTubeSourcePanel.

### 2026-10-02 — Reading-control extraction boundary

The center reading-control markup now lives in `GraphReadingControls.jsx`, but
`MinimalGraph.jsx` still owns path filtering, keyboard handling, and stepping
amid its camera and graph state. If reading navigation gains more behavior,
extract that state and its event lifecycle together; keep graph tier selection
and viewport effects in the current owner until their separate coordinator
refactor. Preserve the existing selected-thread and conversation path tests.
<!-- viewer-color-only-cards:2026-10-03 -->

## ConversationNode presentation decomposition candidate (2026-10-03)

ConversationNode.jsx is approximately625 lines, mixing card layout, speaker
presentation, provenance metrics, dimension/rhetoric chips and control styles.
A future split can extract metric/chip presentation from the card renderer.
The approved color-only change is a small visibility repair; extracting those
concerns now would enlarge review and legacy-consumer risk without improving it.

# 2026-10-12 — Relationship authoring boundary

`edge_enrichment.py` (~800 lines) mixes retrieval, prompt/evidence rendering,
provider calls, parsing, compatibility adaptation and scan aggregation. The current
consolidation extracts the evidence boundary only where necessary for shared use;
keep retrieval/provider lifecycle decomposition separate. `stt_ws_session.py` is
also a large lifecycle owner: reuse its existing utterance identity/text storage
for edge input instead of creating a parallel transcript store.

### 2026-10-14 — Bounded evidence planner

`edge_enrichment_windows.py` grows from345 to roughly425 lines to page complete
source evidence without a second extraction path. It remains one coherent pure
planner. Future performance work can separate passage projection/budgeting from
hierarchy packing; current actual100-node planning takes8.165s for61requests.
The caller now offloads this pure preparation so the CLI status loop can run.
Avoid caching or a parallel planner in this coverage repair; any optimization should preserve
exact formatted-budget checks, complete associations and boundary visibility.

### 2026-10-14 — Viewer graph navigation boundaries

`MinimalGraph.jsx` exceeds 2,300 lines and owns tier selection, viewport motion,
history restoration, keyboard navigation and rendering. A later bounded refactor
could extract viewport restore/visibility decisions and motion coordination into
a dedicated graph-navigation module. The current reliability repair keeps the
existing ownership to avoid changing tier behavior during this release slice.

## 2026-10-16 — Cloud live workspace

Keep the bounded RecordingSession engine intact; conversation continuity is now separated into cloudConversationSession rather than extending its300-line transport state machine. SitesNewConversation and RecordingConversationMap remain under250lines. Existing MinimalGraph is large and reused unmodified; future graph/tool layout decomposition is separate from this migration.

- 2026-10-16: SitesNewConversation remains the recording controller (~220 lines); extracted navigation and service indicators. SitesAccessPanel mixes identity lifecycle and panel layout (~280 lines); future presentation extraction should preserve the existing auth timeout/reset tests. No broad auth refactor in this slice.

- 2026-10-16: Browser storage is isolated into localConversationStore/ConversationArchive/useConversationArchive and small settings/library components. Browse and SitesAccessPanel remain large existing orchestration files; extracted recorded-library UI instead of growing their persistence concerns. Future candidate: split account presentation from identity controller; no broad rewrite in retention slice.

- 2026-10-18: Account-state repair extracts only the session-response contract from SitesAccessPanel, retaining its bounded request/cancellation lifecycle. Existing presentation/lifecycle split remains a later candidate; no broad identity-controller rewrite.

## 2026-10-19 — Attendee controller audio buffer configuration

The pinned public upstream bots/bot_controller/bot_controller.py is a large mixed-concern controller. The guest journey derives a two-line buffer override without rewriting or dirtying that checkout. Candidate upstream refactor: expose bounded audio chunk sizing as explicit pipeline configuration, keeping existing defaults for other bot types. Current scope retains exact-source/hash guards and does not split the upstream monolith.

## 2026-10-20 — Pinned Meet UI dialog controls
Public upstream GoogleMeetUIMethods is1297lines across joining, media/layout, language and login. This slice derives an exact-hash guarded14line readiness condition plus three dialog-close wait replacements, preserving the upstream checkout. Split layout/language interaction concerns upstream later; broad decomposition is deferred. Current derivative1311lines (+1.08%); no frontend bundle growth from this Python overlay, no any types, complexity/coverage/performance metrics for a broad refactor are not applicable. Behavioral regression exercises public UI methods with real recovery dependencies and synthetic WebDriver controls, with hidden/disabled/stale/ambiguous cases.

- 2026-10-20 first-failure proposal: the prepared diagnostic derivative is1317lines (+1.54% over pinned1297); currently served/stopped readiness derivative remains1311. Diagnostic adds one default-off once-per-bot existing private-artifact callback, no broad refactor or frontend bundle change. Actual recovery tests for the new diagnostic remain unrun; source compilation/guard checks are not runtime coverage.

## 2026-10-20 — Pinned Meet browser payload (2606→2619 lines)

Presentation routing touches a 2606-line public upstream payload containing participant directory, media transport, protobuf decoding and DOM controls. Keep the narrow hash-pinned derivative for this repair; future upstream contribution/extraction should separate participant resolution, caption transport and audio/video transport with public wire-contract tests. No broad refactor in this approved journey.

## 2026-10-20 — Capture-source decomposition during audio import

RecordingSession mixed microphone capture with Soniox HTTP authorization. Extracted its unchanged bounded HTTP reader/request to sonioxSessionClient.js for microphone and file sources. SitesNewConversation remains a large mixed lifetime/UI component; reuse the existing small graph/transcript/archive components in SitesAudioImport without a broad recording-page rewrite. Future candidate: share a conversation-review shell after the two journeys stabilize; not required for this feature.

## 2026-10-21 — Account presentation regression suite boundary

SitesAccessPanel.jsx is261lines and the route-only import parity does not warrant a lifecycle refactor. SitesAccessPanel.test.jsx is550lines mixing account transport, Google challenge, sign-out, route placement and focus with shared fixtures. Existing split candidate remains: later move route/focus scenarios into a dedicated suite with shared synthetic response setup. Current change parameterizes an existing public behavior test rather than adding another copy or changing authentication logic.

## 2026-10-21 — Pinned upstream Meet UI remains a large external integration surface

The public GoogleMeetUIMethods source used by the isolated Asus recovery is1317lines with login, admission, layout, captions and diagnostics. This repair changes only the derived select_language boundary through a hash-pinned generator; avoid unrelated upstream rewrites while capture acceptance is incomplete. Future upstream contribution should separate idempotent caption-language configuration from login/layout and test its DOM ownership/postconditions. New generator and authored fixtures should remain cohesive and small. Not a blocker or new architecture decision for the current bounded repair.

## 2026-10-26 — Native source dependency-link and prerequisite-receipt safeguards

Official native source tracks a node_modules link into the task checkout. Calling an installer despite dependencies_present=true can mutate that shared target; a successful tool transport does not imply a successful prerequisite command. Current incident recovered with lock-inventory-equal preserved packages, original link and passing full1236checks/build. Follow-up: source workflow should refuse redundant install on a present shared dependency link, and wrap dependent save/publish in explicit successful-check receipts. Current clean archive was inspected and payload-compared before successful publication; this is not a claim that a general orchestration guard is implemented. Do not broaden this provider trial into dependency upgrades or tooling redesign.


27 October 2026: SitesAudioImport.test.jsx grows258→324lines with three live-import/cancellation regressions. Its fixture currently supports import, private saving and live maps; a future fixture-module extraction and separate live-import suite would improve concern separation. Production hook/page/map controls remain117/99/130lines and need no decomposition for this slice. No refactor included.

The27October review adjudication adds two public completion-race regressions to SitesAudioImport.test.jsx (358lines); the earlier fixture/suite decomposition candidate remains deferred. No additional production refactor or code change after3327405.

## 2026-11-22 — Hosted recording and audio import journey fixtures

`SitesNewConversation.test.jsx` has 779 lines and `SitesAudioImport.test.jsx`
has 399. Both mix navigation, retention, private saving, and map generation.
A future test-only split can separate capture and navigation journeys from map
generation while sharing synthetic media, router, and capability fixtures.
The request ownership repairs keep coverage on the public pages.

## 2026-11-24 — Hosted map generation and provider settings

`lct_app/sites/openRouter.js` now handles route parsing, admission, dispatch and diagnostics for direct and ordered generation. If another transport or admission lane is added, extract the shared admission and provider dispatch into distinct modules. The current handlers share a single admission and deadline. The two new audio fallback cases in `SitesAudioImport.test.jsx` also fit the existing proposal to split capture and map journeys while sharing fixture setup.

### 2026-11-24 — Claude diagnostic coverage

`lct_app/sites/openRouter.js` now reaches roughly 300 lines. The Claude-specific wire check and error sanitization live in `anthropicDiagnostics.js`, while both paths use the same admission and dispatch. If this route grows again, extract admission and the transport loop. `sitesTieredGeneration.test.js` also mixes direct, ordered, and diagnostic behavior. When adding more diagnostic cases, extract the shared in-memory D1 and map fixtures and move diagnostics into its own test file.

### 2026-11-24 — Hosted provider settings component

`lct_app/src/components/settings/SitesProviderSettings.jsx` is 339 lines and combines key editing and diagnostics with speech and map ordering. The IndexedDB and metadata request logic live outside the component. If credential management grows, extract the shared key form and its feedback into a dedicated component.

### 2026-11-25 — Windowed transcript import panel

`lct_app/src/pages/SitesTranscriptImport.jsx` combines local file intake, transcript preview and windowed generation state. If the import flow grows, extract `MultiWindowPipelinePanel` and its readiness and cancellation handling into a focused component. The window splitting and artifact assembly already run independently in `longTranscriptPipeline.js`.

## 2026-11-29 — fluidaudio-stt server is one 660-line script with no unit tests

`lct_python_backend/local_stt/fluidaudio_stt/Sources/fluidaudio-stt/main.swift` holds configuration, segment
building, speaker assignment, audio decoding, the diarizer and recognizer services, CORS and the whole
transcription handler as top-level code in an executable target, which a test target cannot import. The
live-text work added its client as a separate file (`LiveTextClient.swift`, depends on nothing in
`main.swift`) and a behaviour check through HTTP (`scripts/check_live_text.py`), but pure logic such as
`buildSegments`, `assignSpeaker`, `LiveTextClient.parse` and the text-selection rule still has no unit test.
Suggested split: a library target (segments, speaker assignment, live-text client, text selection) plus a
thin executable for the HTTP wiring, with an XCTest target for the library.

The upload handler now combines voice-sample routing and live profiles.
Extract request-field validation and the per-profile tracker policy when revisiting this
route. Keep socket and upload handling behind the existing HTTP checks. The profile
fixture now exercises routed requests on a disposable listener.

`lct_app/src/pages/SitesTranscriptImport.jsx` combines local file intake, transcript preview and windowed generation state. If the import flow grows, extract `MultiWindowPipelinePanel` and its readiness and cancellation handling into a focused component. Window splitting already runs independently in `longTranscriptPipeline.js` (the old windowed pipeline was removed on 2026-11-27; generation runs through `glanceDetailPipeline.js`).

### 2026-11-29 — Landscape canvas

`lct_app/src/components/threads/SpatialLandscapeCanvas.jsx` is 929 lines: navigation and paging state, the header, the lens preview, the boundary menu and the card itself. The card is the natural split (a `LandscapeCard` component with its own hover, focus and key-line state); the lens preview and the boundary menu are already self-contained functions.

### 2026-11-30 — Recording page

`lct_app/src/pages/SitesNewConversation.jsx` is 885 lines (720 before pause and resume): setup checks, starting, resuming and finishing, live checks, pins, saving and the whole layout. The natural split is a `useRecordingController` hook for everything between a press and a session (`pressStart` to `begin`, `claim`, `taking`, `savedWork`), which is also where the hard rules are.

## 2026-12-16 · Hook and release fixtures

scripts/ci_local.sh handles both scope selection and execution. If check setup grows again, extract the tool discovery functions and keep the real-push contract in scripts/test_ci_local_gating.sh. The Git fixtures in sitesRelease.test.js could move together to a fixture module if another suite needs them. Keep their environment separate from releaseGuard's production Git environment.

## 2026-12-17 · Finding Sites decisions

The Sites milestone board, issue list and work log retain long historical
records. Preserve their links and chronology. If navigation becomes difficult,
split completed periods into dated archives with a short current index. Keep
duplicate ADR numbers disambiguated by filename, including both ADR-071 records.

## 2026-12-18 · #344 routing

SitesNewConversation.jsx (923 lines) mixes consent, saved sessions and
recording control. Extract the saved and new recording destination plans
together. openRouterClient.js (604 lines) should delegate provider sequencing
for all tasks to a common implementation. RecordedConversations.jsx
(397 lines) can split local rows from the paired library and its request
lifetime. Keep explicit export independent from local storage and recording.
