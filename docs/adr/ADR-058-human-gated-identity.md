# ADR-058: Human-Gated Identity — voice→person attribution + contact-identity curation

**Date:** 2026-06-24
**Status:** Proposed (scoping; interim picker curation shipped in PR #97)
**Group:** integration + identity
**Related:** ADR-012 (realtime diarization sidecar), ADR-023 (orchestrated WS + async diarization), ADR-026 (two-phase live flush), ADR-033 (consumption-prayer / IndrasNet contacts), ADR-038 (engine-agnostic privacy boundary)
**Supersedes/absorbs:** the design sketches captured in session tasks #2, #3, #4, #13, #14.

## Context

Two pipelines **auto-form identities** that are never human-reviewed:

1. **Diarization** clusters speech into `SPEAKER_00/01…` per utterance (ADR-012/023). Per-chunk clusters are *unstable* across chunks; the slower **post-flush refinement** pass (ADR-026) is where stable, accumulated-audio diarization belongs. We are standardizing on **FluidAudio** as the unified engine for this, replacing fragmented pyannote/whisper setups.
2. **IndrasNet contacts** are auto-ingested from beeper/telegram/email/call-recording. The `/api/contacts` schema has **no `reviewed`/`confirmed` field** — so the list carries false positives (e.g. `aditya`+`Aditya`, `Vishnu GT`×2 → should **merge**) and false negatives (one auto-cluster that's actually two people → should **split**), mixed with low-signal noise (bare phone numbers, 1-item imports).

The owner's directive (verbatim intent, 2026-06-24): *don't auto-add to contacts; accumulate confidence that a voice/cluster is Person A and let a human gate the final confirmation.* The same gate the prayers system already uses (`user_verdict='Confirmed'`).

## Decision

**One human-gated identity model, three surfaces.** The system *suggests* with accumulating confidence; a *human confirms*; confirmations are protected and feed back to strengthen future confidence. **Never auto-mutate contacts or auto-assign a name.**

### 1. Voice → person (task #13)
- Cross-app identity uses the **192-dimensional SpeechBrain ECAPA-TDNN embedding space** already stored by Indra’s Net. FluidAudio keeps the speaker labels within each recording.
- Diarization runs on the **slower post-flush refinement loop** over accumulated audio (per the owner's correct intuition + ADR-026), standardizing on **FluidAudio** rather than fragmented backend pyannote pipelines.
- Each refined cluster → cosine-match its embedding against a per-person **voice library** (`speaker_audio_references`, which already stores per-speaker audio; enroll embeddings alongside) → emit a ranked **suggestion** `{name, confidence, evidence_count}`. Confidence accumulates with similarity × corroborating clips.
- The suggestion is **never auto-applied**. A human confirms in the speaker panel ("Likely Aditya · 87% · 4 clips" → Confirm / Someone-else / Dismiss). Confirm writes a **human-confirmed (protected) label** and enrolls the clip, strengthening future confidence.

### 2. Contact-identity curation (task #14)
- **Reuse IndrasNet's existing tooling** (`grimoire/IndrasNet/agents/routes/contacts/`): `merge_contacts`, link-identity, **attribution with a confidence model** (`confidence="confirmed"`, "weaker signal should be reviewed", clusters "individually confirmed by the user"), and `aliases[]` as the merge target. The merge/split/confirm machinery largely exists.
- **The gap is surfacing it:** the flat `/api/contacts` summary LCT consumes omits the confirmed/confidence status, so LCT can't distinguish reviewed from auto-formed. **Surface a `confirmed`/confidence field** on the contacts list endpoint (IndrasNet-side, small).
- Before building any review UI, **check `indrajala` (the IndrasNet frontend)** for an existing merge/split/review surface and extend it.

### 3. The picker (task #4) — interim, SHIPPED
- Until the confirmed signal is surfaced, the LCT picker (`/api/consumption-prayer/known-contacts`) **dedups by normalized name + ranks by signal** (item_count, recency tiebreak; bare phone numbers sink). Shipped in **PR #97**. This is an explicit **proxy** (notes "Auto-imported…", `privacy_tier` T3-vs-T2) — replaced by the real `confirmed` signal once #14 lands.

### Cross-cutting
- **Source-priority** (already modeled in `participant_speaker_inference.py`): human-confirmed `_PROTECTED_SOURCES` > inferred `participant_inferred` > raw cluster ids. A voice-match suggestion is a new low-priority source a human confirmation overrides/locks.
- **Privacy:** identity confirmation stays on owned hardware (LCT + IndrasNet); never auto-pushed externally. Honors ADR-038 (`external_llm_ok` gating); the forbidden-name list should eventually auto-derive from IndrasNet contacts (ADR-038 remaining work) — this ADR's confirmed-contact surface is a natural source for it.

## Consequences

- This is a **feature chain**, deliberately sequenced (foundation → up): (a) surface IndrasNet confirmed signal + audit its existing review UI (#14); (b) turn on the FluidAudio refinement loop (#3); (c) voice-match + confirm UI (#13); (d) the picker (#4) and voice-ID consume the confirmed set. (a)-interim is the shipped #97 proxy.
- Reuses, rather than rebuilds: IndrasNet's merge/attribution, the `speaker_audio_references` library, the ECAPA space, the prayers-style confirm gate, the `participant_speaker_inference` source-priority.
- **Deferred / not in this ADR's first cut:** the full cross-recording voice-match accuracy tuning; the split UX (merge is well-supported, split less so); auto-deriving ADR-038's forbidden list from confirmed contacts.

## Open questions

- Confidence threshold + UX for "enough evidence to suggest" (show raw similarity + clip count; let the human judge).
- `bhishma` (and other frequent speakers) must exist as confirmed contacts for voice-match to have a target.

## Shared voice embedding contract (2026-12-06)

For a contact with voice evidence, the shared profile vector is the unit-length centroid in the `ecapa-tdnn-192` space. Both apps use `speechbrain/spkrec-ecapa-voxceleb` with 16 kHz mono audio. The public contract uses the model ID and an array of 192 finite JSON numbers. Indra’s Net reads its existing ECAPA centroids and combines them with the explicitly saved, unrevoked samples in that space. Profiles without qualifying voice evidence have no vector.

LCT requests `voice_sample_model=ecapa-tdnn-192` only after recording-level opt-in. FluidAudio screens for at least two non-overlapping 2.5-second solo windows and checks their consistency in its own WeSpeaker space. The M5 sends only those windows over loopback to its Python speech service, which encodes each window with ECAPA and averages the normalized results. Only the resulting ECAPA embedding is available to LCT for an explicit Tailnet match or enrollment action. If the local encoder is unavailable, transcription and speaker labels continue and the ECAPA sample is omitted. Existing callers of the Swift service can still request WeSpeaker output independently.

The existing contact API supports this model and its revocable enrollment format. This update requires compatible M5 Python and Swift services before publishing the LCT client. The existing contact profiles are used in place. Match scores remain suggestions, and saving a sample requires explicit confirmation.

## Independent speaker evidence · 2026-12-12

Each encoder measures consistency on its own vectors. Accumulate solo
frames within the upload, excluding overlap. Form two to four disjoint
windows of 2.5 seconds or, when at least ten seconds are available, five
seconds. Accept the largest strict majority whose every pair scores at
least 0.70, breaking ties by the weakest pair. Keep exact source ranges.
A split between two incompatible pairs yields no sample. Enrollment
requires five seconds of real speech and human confirmation.

With explicit opt-in, ECAPA may return a separate match-only suggestion
at cohesion 0.50 to below 0.70. Indra's Net still applies its own contact
similarity threshold. Preserve the legacy loopback response unless the
caller requests per-window encoding. Upgrade Python before Swift.

## 2026-12-17 · Optional voice source

For each selected speaker in Voice profiles, the operator can label the
capture path, including direct call audio, loudspeaker playback picked up
by a mic, in-person speech and phone recordings. Changing source clears
candidate and mismatch state. The default omits capture. Selecting a source
makes no request. Checking or explicitly saving sends that source, app
and recording UUID to the existing Indra’s Net endpoint. As before, saving
includes the UUID in the source reference.

Roll out the Indra’s Net ADR-104 request contract first. Clients never
silently retry a rejected tagged save as an untagged save. The server
controls the experimental hybrid scoring separately. No new automatic
identity, calendar, model or device access is granted here.
