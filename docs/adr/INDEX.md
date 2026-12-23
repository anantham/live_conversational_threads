# Architecture Decision Records — Index

Updated 17 December 2026. Status describes the record at the time of writing.
A proposed record may have shipped since. Check the relevant PR and runtime
before using this index as evidence of deployment.

**TalkMap bridge** · [Pair an iPad and check Calendar support](../IPAD_SETUP.md)
· [API contract](../TALKMAP_BRIDGE_API.md) · [Trust](ADR-074-talkmap-bridge.md)
· [Export](ADR-075-shared-library-export.md) · [Inference](ADR-076-multilingual-inference.md)

## Numbered records

| ADR | Title | Date | Status |
|-----|-------|------|--------|
| [ADR-001](ADR-001-google-meet-transcript-support.md) | Google Meet Transcript Support with Speaker Diarization | 2025-11-10 | Proposed |
| [ADR-002](ADR-002-hierarchical-coarse-graining.md) | Hierarchical Coarse-Graining for Multi-Scale Visualization | 2025-11-10 | Approved |
| [ADR-003](ADR-003-observability-and-storage-foundation.md) | Observability, Metrics, and Storage Baseline | 2025-11-11 | Proposed |
| [ADR-004](ADR-004-dual-view-architecture.md) | Dual-View Architecture for Conversation Visualization | 2025-11-11 | Approved |
| [ADR-005](ADR-005-prompts-configuration-system.md) | Externalized Prompts Configuration System | 2025-11-11 | Approved |
| [ADR-006](ADR-006-testing-strategy-quality-assurance.md) | Testing Strategy and Quality Assurance Framework | 2025-11-27 | Proposed |
| [ADR-007](ADR-007-system-invariants-data-integrity.md) | System Invariants and Data Integrity Rules | 2025-11-27 | Proposed |
| [ADR-008](ADR-008-local-stt-transcripts.md) | Local STT Ingestion with Append-Only Transcript Events | 2026-01-12 | Approved |
| [ADR-009](ADR-009-local-llm-defaults.md) | Local-First LLM Defaults with Optional Online Mode | 2026-01-12 | Proposed |
| [ADR-010](ADR-010-minimal-conversation-schema-and-pause-resume.md) | Minimal Conversation Schema for Pause/Resume and Thread Legibility | 2026-02-13 | Proposed |
| [ADR-011](ADR-011-minimal-live-conversation-ui.md) | Minimal Live Conversation UI Redesign | 2026-02-14 | Draft |
| [ADR-012](ADR-012-realtime-speaker-diarization-sidecar.md) | Real-Time Speaker Diarization Sidecar for Local Speech-to-Graph | 2026-02-10 | Proposed |
| [ADR-013](ADR-013-intent-signals-prayers-schema.md) | Intent Signals (Prayers) Schema and Layer 1→2 Formalization Bridge | 2026-03-05 | Approved |
| [ADR-014](ADR-014-stage-based-runtime-settings-and-explicit-live-fallback-order.md) | Stage-Based Runtime Settings and Explicit Live STT Fallback Order | 2026-03-13 | Approved |
| [ADR-015](ADR-015-settings-route-split-and-progressive-disclosure.md) | Settings Route Split and Progressive Disclosure | 2026-03-14 | Approved |
| [ADR-016](ADR-016-review-experience-mvp-thematic-zoom-series-cross-session-signals.md) | Review Experience MVP — Thematic Zoom Integration, Conversation Series, Cross-Session Intent Signal Linking | 2026-03-17 | Approved |
| [ADR-017](ADR-017-capability-oriented-live-runtime-pipeline.md) | Capability-Oriented Live Runtime Pipeline | 2026-03-19 | Approved |
| [ADR-018](ADR-018-edit-history-training-data-export.md) | Edit History Contracts and Training Data Export | 2026-03-19 | Proposed |
| [ADR-019](ADR-019-event-sourced-transcript-graph-and-artifact-materialization.md) | Event-Sourced Transcript, Graph, and Artifact Materialization | 2026-03-20 | Approved |
| [ADR-020](ADR-020-session-scoped-openai-byok-for-stt-and-graph.md) | Session-Scoped OpenAI BYOK for Live/Import STT and Graph Generation | 2026-04-03 | Approved |
| [ADR-021 ⚠](ADR-021-authored-four-level-conversation-hierarchy.md) | Authored Four-Level Conversation Hierarchy | 2026-04-13 | Approved |
| [ADR-021](ADR-021-browser-local-draft-recovery.md) | Browser-Local Draft Recovery for Interrupted Conversation Sessions | 2026-04-03 | Approved |
| [ADR-022](ADR-022-checkpoint-aware-upload-retry-and-resume.md) | Checkpoint-Aware Upload Retry and Resume for Bulk Imports | 2026-04-03 | Approved |
| [ADR-023](ADR-023-orchestrated-live-whisper-websocket-and-async-diarization.md) | Orchestrated Live Whisper Websocket and Async Diarization | 2026-04-08 | Approved |
| [ADR-024](ADR-024-indrasnet-gpu-priority-policy-and-live-stt-hard-preemption.md) | IndrasNet GPU Priority Policy and Live-STT Hard Preemption | 2026-04-09 | Approved |
| [ADR-025](ADR-025-wsl-whisperx-launcher-ownership-and-line-ending-durability.md) | WSL WhisperX Launcher Ownership and Line-Ending Durability | 2026-04-09 | Approved |
| [ADR-026](ADR-026-two-phase-live-flush-contract.md) | Two-Phase Live Flush Contract for `/ws/transcripts` | 2026-04-09 | Approved |
| [ADR-027](ADR-027-prompt-manager-canonical-for-transcript-and-refinement-prompts.md) | PromptManager as the Canonical Runtime Source for Transcript and Refinement Prompts | 2026-04-13 | Approved |
| [ADR-028](ADR-028-session-state-model-and-ux-terminology.md) | Session State Model and UX Terminology for Live Conversations | 2026-04-14 | Approved |
| [ADR-029](ADR-029-usage-quota-and-rate-limiting.md) | Usage Quota and Rate Limiting for STT Services | 2026-04-14 | Proposed |
| [ADR-030](ADR-030-system-invariants-and-pipeline-standards.md) | System Invariants and Pipeline Standards | 2026-04-15 | Approved |
| [ADR-031](ADR-031-post-streaming-hierarchy-consolidation.md) | Post-Streaming Hierarchy Consolidation (Option A) | 2026-05-12 | Approved |
| [ADR-032](ADR-032-temporal-swim-lane-layout-and-semantic-edges.md) | Temporal Swim-Lane Layout + Semantic Edge Taxonomy + Enrichment Context | 2026-05-19 | Accepted |
| [ADR-033](ADR-033-consumption-prayer-matching.md) | Consumption Prayer Matching in the Live Conversation Path | 2026-05-24 | Accepted |
| [ADR-034 ⚠](ADR-034-egress-chokepoint-proposal.md) | Network-Layer Egress Chokepoint for `LCT_LOCAL_ONLY` | 2026-06-05 | Proposed |
| [ADR-034](ADR-034-public-lct-deployment-tiered-isolation.md) | Public LCT Deployment — Tiered Access with an Isolated Public Instance | 2026-05-31 | Approved |
| [ADR-035](ADR-035-crux-detection.md) | Crux Detection | 2026-05-30 | Decided |
| [ADR-036](ADR-036-shareable-conversation-graph-artifact-and-waitlist.md) | Shareable Conversation-Graph Artifact + Waitlist Demand Capture | 2026-06-05 | Proposed |
| [ADR-037](ADR-037-inference-backend-catalog-and-three-lane-settings.md) | Inference Backend Catalog & Three-Lane Settings | 2026-05-30 | Decided |
| [ADR-038](ADR-038-engine-agnostic-privacy-boundary.md) | Engine-Agnostic Privacy Boundary — shared redact/restore/leak-verify primitive enforced at the transport chokepoint | 2026-06-07 | Proposed |
| [ADR-039](ADR-039-subject-side-privacy-review-surface.md) | Subject-Side Privacy Review Surface (ADR-055 P2) | 2026-06-21 | Approved |
| [ADR-040](ADR-040-backend-port-ownership-and-restart-authority.md) | Backend Port Ownership & Restart Authority (:43181) | 2026-06-23 | Withdrawn |
| [ADR-056](ADR-056-m5-edge-stt-cut-audio-relay.md) | M5 Edge STT — Cut the Audio Relay by Moving Live STT to the M5 | 2026-06-23 | Proposed |
| [ADR-058](ADR-058-human-gated-identity.md) | Human-Gated Identity — Voice→Person Attribution + Contact-Identity Curation | 2026-06-24 | Proposed |
| [ADR-059](ADR-059-unified-conversation-ingest-and-zombie-cleanup.md) | Unified Conversation Ingest — Narrow-Waist Transcription/Extraction Split + Zombie Cleanup | 2026-06-30 | Proposed |
| [ADR-060](ADR-060-serverless-byok-thin-proxy.md) | Serverless BYOK — Universal Access via a Thin Stateless OpenAI Proxy | 2026-07-01 | Proposed |
| [ADR-061](ADR-061-stt-fallback-as-ordered-engine-list.md) | STT Fallback as an Ordered Engine List | 2026-07-02 | Proposed |
| [ADR-062](ADR-062-overlapping-semantic-memberships-derived-zoom-projections.md) | Overlapping Semantic Memberships with Derived Zoom Projections | 2026-08-13 | Approved |
| [ADR-063](ADR-063-personal-private-retention-and-provider-trust.md) | Personal-Private Retention and Explicit Provider Trust | 2026-08-15 | Approved |
| [ADR-064](ADR-064-durable-facts-only-llm-call-telemetry.md) | Durable Facts-Only LLM Call Telemetry | 2026-08-31 | Approved |
| [ADR-065](ADR-065-one-mobile-deck-for-live-and-history.md) | One Mobile Conversation Deck for Live and Historical Reading | 2026-08-31 | Approved |
| [ADR-066](ADR-066-explicit-local-stt-authority-set.md) | Explicit Local STT Authority Set | 2026-08-31 | Approved |
| [ADR-067](ADR-067-native-operational-observability-stack.md) | Native Operational Observability Stack | 2026-08-30 | Approved |
| [ADR-068](ADR-068-stable-per-user-mutable-runtime-data.md) | Stable Per-User Mutable Runtime Data | 2026-09-01 | Approved |
| [ADR-069](ADR-069-supervisor-liveness-and-restart-policy.md) | Supervisor Liveness and Restart Policy | 2026-09-11 | Approved in stages |
| [ADR-070](ADR-070-audio-library-and-discussion-projection.md) | Audio library import and discussion projection | 2026-09-25 | Implemented locally |
| [ADR-071](ADR-071-browser-owned-guest-meeting-capture.md) | Browser-owned guest meeting capture | 2026-10-19 | Direction approved |
| [ADR-071 ⚠](ADR-071-viewer-local-search-and-readable-thread-navigation.md) | Local search and readable thread navigation | 2026-10-01 | Selected for implementation |
| [ADR-072](ADR-072-viewer-exploration-continuity.md) | Viewer exploration continuity | 2026-10-02 | Scope approved |
| [ADR-073](ADR-073-glance-detail-laminar-maps.md) | Glance → detail generation on a laminar evidence backbone, with second-family audit | 2026-11-25 | Proposed |
| [ADR-074](ADR-074-talkmap-bridge.md) | TalkMap as the M5 gateway for the Site | 2026-12-17 | Proposed in #344 |
| [ADR-075](ADR-075-shared-library-export.md) | Explicit recording export to a shared M5 library | 2026-12-17 | Proposed in #344 |
| [ADR-076](ADR-076-multilingual-inference.md) | M5 speech languages and map providers | 2026-12-17 | Proposed in #344 |
| [ADR-077](ADR-077-two-way-evidence-links.md) | Two-way evidence links: quote-backed map links, transcript ↔ map navigation | 2026-12-22 | Accepted |

## Dated records

| ADR | Title | Date | Status |
|-----|-------|------|--------|
| [2026-10-02](2026-10-02-private-conversation-reopening.md) | Reopen private cloud conversation maps | 2026-10-02 | Implementation record |
| [2026-10-02](2026-10-02-recording-threads-bridge.md) | Preserve recording evidence in generated cloud conversation maps | 2026-10-02 | Implementation record |
| [2026-10-02](2026-10-02-recording-transcript-files.md) | Recording transcript artifacts for the cloud journey | 2026-10-02 | Implementation record |
| [2026-10-02](2026-10-02-sites-google-identity.md) | Optional Google identity on the existing Sites Worker | 2026-10-02 | Implementation record |
| [2026-10-02](2026-10-02-sites-private-files.md) | Sites private file storage | 2026-10-02 | Implementation record |
| [2026-10-02](2026-10-02-sites-public-threads.md) | Guest public .threads library | 2026-10-02 | Implementation record |
| [2026-10-02](2026-10-02-sites-soniox-live.md) | Soniox live transcription for the existing Site | 2026-10-02 | Implementation record |
| [2026-10-03](2026-10-03-openrouter-generation-contract.md) | Prepare OpenRouter generation without identity or provider activation | 2026-10-03 | Implementation record |
| [2026-10-03](2026-10-03-openrouter-worker.md) | Prepare hosted OpenRouter generation with durable admission | 2026-10-03 | Implementation record |
| [2026-10-03](2026-10-03-recording-map-client.md) | Connect finalized recording to consented map generation | 2026-10-03 | Implementation record |
| [2026-10-16](2026-10-16-local-conversation-retention.md) | Browser saving and optional cloud copies | 2026-10-16 | Approved |
| [2026-11-05](2026-11-05-openrouter-admission-window.md) | Map-generation admission: a rolling window and self-releasing slots | 2026-11-05 | Proposed |
| [2026-11-24](2026-11-24-anthropic-sites-generation.md) | Direct Anthropic generation on Sites | 2026-11-24 | Implemented in source |
| [2026-11-24](2026-11-24-sites-provider-preferences.md) | Central provider and prompt settings on Sites | 2026-11-24 | Implemented in source |
| [2026-11-25](2026-11-25-youtube-transcript-import.md) | Import a transcript from a pasted YouTube link | 2026-11-25 | Proposed |
| [2026-11-26](2026-11-26-recording-screen-without-consent-step.md) | Clean recording screen (amended 2026-11-29: the consent dialog stays) | 2026-11-26 | Proposed; amended 2026-11-29 |
| [2026-11-28](2026-11-28-main-is-the-only-integration-branch.md) | main is the only integration branch, and the Site is published only from main | 2026-11-28 | Proposed |
| [2026-11-30](2026-11-30-file-imports-without-soniox.md) | Imported audio files never go to Soniox, and may be up to 4 hours long | 2026-11-30 | Proposed |
| [2026-11-30](2026-11-30-m5-first-on-the-tailnet.md) | The M5 is the default speech engine on any device on the tailnet | 2026-11-30 | Proposed |
| [2026-11-30](2026-11-30-pause-on-leave-and-resume.md) | Leaving a recording pauses it, and the same address resumes it | 2026-11-30 | Proposed |
| [2026-12-01](2026-12-01-reopen-keeps-edited-copy.md) | Opening a map again never replaces an edited copy without asking | 2026-12-01 | Proposed |
| [2026-12-18](2026-12-18-mlx-stt-bounded-windows.md) | mlx-stt processes long recordings in bounded windows | 2026-12-18 | Accepted |

> **Numbering gaps (ADR-041–055, ADR-057):** these numbers have no files on `main`. They were consumed by drafts in branches/PRs that never landed — ADR-057 (capability-token auth) is explicitly known: shelved when its PR #87 was closed as over-scoped (see ADR-056's status note). 041–055 were claimed by parallel sessions' drafts and cross-repo work (e.g. "ADR-055" in ADR-039's title refers to the TemporalCoordination repo's ADR-055) that never merged here. New ADRs should continue from the highest number in this index, not backfill the gaps.
> **⚠ ADR-021 number collision:** two ADRs shipped as 021 — *Browser-Local Draft Recovery* (2026-04-03) and *Authored Four-Level Conversation Hierarchy* (2026-04-13). ADRs are immutable, so renumbering is a human decision; both are listed above until it's resolved.
> **⚠ ADR-034 number collision (second occurrence, still open):** the first 034 collision was resolved 2026-06-01 by renumbering the inference-catalog ADR 034 → 037 (public-deployment keeps 034). But a *new* collision then shipped: `ADR-034-egress-chokepoint-proposal.md` (2026-06-05, a companion proposal to the public-deployment ADR's `LCT_LOCAL_ONLY` mode) also carries the 034 number. Both are listed above (⚠ marks the companion) until a human renumbers. Note ADR-037's "Decided (pending human review)" status still wants reconciliation with the index's standard vocabulary.

> **⚠ ADR-071 number collision.** Cite the filename for guest meeting capture or viewer search. Both records retain their original identifiers.

## Status Definitions

- **Proposed** — Under discussion, not yet committed to
- **Approved** — Accepted and implemented (or in implementation)
- **Accepted** — Synonym for Approved used by some later ADRs (e.g. ADR-032/033); decision is locked and built
- **Deprecated** — No longer relevant, superseded by another ADR
- **Superseded** — Replaced by a newer ADR (link to successor)
- **Withdrawn** — Retracted by its own author after the motivating diagnosis proved wrong (e.g. ADR-040); kept for the post-mortem value
