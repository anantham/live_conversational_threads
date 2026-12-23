# ADR-013: Intent Signals (Prayers) Schema and Layer 1→2 Formalization Bridge

**Date:** 2026-03-05
**Status:** Approved
**Group:** data + interaction
**Supersedes:** Gap identified in ADR-010 Amendment (2026-03-05)

---

## Issue

The schema has no first-class primitive for a **prayer** — a pre-formal intention
gestured at in conversation before it is nameable as a claim or a thread.

Current workarounds:
- Forcing prayers into `threads` (with low salience) prematurely names them, losing
  the specificity of their pre-formal context.
- Forcing prayers into `claims` imposes structure (factual/normative/worldview) before
  the speaker has any such structure in mind.
- Both approaches contradict the core principle: **preserve specificity, resist abstraction**.

Without a first-class primitive, the system cannot:
1. Track how a pre-formal intention accumulates context across sessions.
2. Surface prayers at lulls with their full conversational surroundings intact.
3. Offer formalization at the right moment without forcing it prematurely.

---

## Context

VISION.md defines the mission as "preserve the pre-formal layer of human intellectual
work." Prayers are the central primitive of that layer:

> A theory-building mathematician saying "I keep noticing this pattern across three
> examples, I don't know what it is yet" is not wasting time — that gesture is the
> actual creative work. The formalization comes later; the insight comes here.

The four-layer architecture assigns Threads ownership of Layers 1–2:

```
Layer 0  CONVERSATION     Pre-formal, gestural. Prayers emerge here.
         ↕
Layer 1  THREADS          Captures intent signals with context.
                          Tracks accumulation across sessions.
         ↕
Layer 2  JUST-IN-TIME     When an intent signal is ready, offers a candidate
         FORMALISM        formal statement for human review.
```

This ADR specifies:
1. The `intent_signals` table (the prayer primitive).
2. The `intent_signal_sightings` join table (cross-session accumulation).
3. The LLM detection contract (what the model outputs; how it maps to DB columns).
4. The Layer 1→2 formalization bridge (lifecycle and human review mechanism).

---

## Decision

### 1. Naming

The primitive is called **intent signal** in the database (`intent_signals`,
`intent_signal_sightings`) and **prayer** in user-facing language (UI, docs, vision).
This separates domain language from technical identifiers while preserving the
expressiveness of the prayer concept in product communication.

### 2. Schema: `intent_signals`

```sql
intent_signals
├── id                        UUID PRIMARY KEY
├── conversation_id           UUID FK → conversations  -- first emergence
│
-- The prayer itself (immutable after detection; preserves specificity)
├── raw_text                  TEXT NOT NULL   -- exact words from transcript
├── context_window            TEXT NOT NULL   -- surrounding utterances verbatim
├── speaker_id                TEXT NOT NULL   -- who voiced it
│
-- Fact-layer anchors (immutable)
├── source_utterance_ids      UUID[]          -- utterances containing the signal
├── source_node_id            UUID FK → nodes (nullable) -- active node at emergence
│
-- Lifecycle
├── status                    TEXT NOT NULL
│     -- 'active'       : detected, tracking
│     -- 'accumulating' : reappeared in ≥1 further sessions
│     -- 'ready'        : human has marked it ready for formalization
│     -- 'formalized'   : graduated to a claim or thread
│     -- 'abandoned'    : human explicitly dropped it
├── emerged_at                TIMESTAMPTZ NOT NULL
│
-- Accumulation summary (denormalized for fast display; source of truth is sightings)
├── sighting_count            INTEGER DEFAULT 1
├── last_sighted_at           TIMESTAMPTZ
├── last_sighted_conversation_id  UUID FK → conversations (nullable)
│
-- Detection metadata
├── detection_confidence      FLOAT           -- LLM confidence (0–1)
├── detection_model           TEXT            -- model that produced the detection
│
-- Formalization bridge (Layer 1→2)
├── candidate_formal_statement  TEXT          -- populated when status='ready'
├── formalization_offered_at    TIMESTAMPTZ
├── human_reviewed              BOOLEAN DEFAULT FALSE
├── human_review_note           TEXT
├── formalized_claim_id         UUID FK → claims (nullable)
├── formalized_node_id          UUID FK → nodes  (nullable)
│
-- Display
├── salience                  FLOAT           -- surfacing priority (0–1)
├── tags                      TEXT[]
│
├── created_at                TIMESTAMPTZ DEFAULT now()
└── updated_at                TIMESTAMPTZ DEFAULT now()

CONSTRAINTS:
  status IN ('active', 'accumulating', 'ready', 'formalized', 'abandoned')
  detection_confidence BETWEEN 0.0 AND 1.0
  salience BETWEEN 0.0 AND 1.0

INDEXES:
  (conversation_id, status)           -- surfacing active prayers per session
  (status, salience DESC)             -- priority queue for resume cards
  (last_sighted_conversation_id)      -- "what was alive in this session?"
  (formalized_claim_id)               -- reverse-lookup from claim to origin prayer
```

### 3. Schema: `intent_signal_sightings`

One row per (intent signal, conversation) it reappears in. Enables the query
"what intent signals were active in session X?" without JSONB containment searches.

```sql
intent_signal_sightings
├── id                        UUID PRIMARY KEY
├── intent_signal_id          UUID FK → intent_signals ON DELETE CASCADE
├── conversation_id           UUID FK → conversations
│
-- Evidence for this sighting
├── utterance_ids             UUID[]          -- utterances in this session that reference it
├── context_note              TEXT            -- how it was re-raised (verbatim or summary)
├── sighting_confidence       FLOAT           -- LLM confidence this is the same signal
│
├── sighted_at                TIMESTAMPTZ DEFAULT now()

INDEXES:
  (intent_signal_id)          -- all sightings for a given signal
  (conversation_id)           -- all signals active in a given session
  UNIQUE (intent_signal_id, conversation_id)  -- one sighting per signal per session
```

### 4. LLM Detection Contract

The detection pass runs after the accumulation gate, over the completed segment.
It is a separate LLM call with its own contract (Contract C), independent of
the thread graph delta (Contract B defined in ADR-010).

#### Contract C: Intent Signal Detection

**Input context provided to model:**
- Completed segment text (utterances with speaker labels)
- Active threads at time of segment (names only, for disambiguation)
- Previously detected intent signals for this conversation (names/summaries, to
  avoid duplicates)

**Required JSON output — array of objects:**

```json
[
  {
    "raw_text": "string — verbatim quote from transcript",
    "context_summary": "string — 1–2 sentence description of surrounding discussion",
    "speaker_id": "string — speaker label as it appears in transcript",
    "source_utterance_refs": ["string — utterance identifiers or sequence numbers"],
    "detection_confidence": 0.0,
    "is_new": true,
    "existing_signal_match": null
  }
]
```

**Field rules:**
- `raw_text` — must be a direct quote, not a paraphrase. If no verbatim quote is
  extractable, omit the item.
- `context_summary` — what was being discussed around this gesture. Preserves
  specificity; must not over-abstract.
- `detection_confidence` — 0.0–1.0. Threshold for persistence: ≥ 0.6.
- `is_new` — false if this appears to be a re-surfacing of a previously detected
  signal; in that case populate `existing_signal_match` with the signal's id.
- Empty array is valid (no prayers detected in this segment).

**Validation rules (same pattern as ADR-010 Contract B):**
- Unknown keys ignored.
- Missing required fields drop that item, not the batch.
- Parse/contract failures recorded in `analysis_events` with stage, model, error,
  and attempt index. Never block transcript persistence.
- Items below confidence threshold (< 0.6) are discarded, not persisted.

**Mapping to `intent_signals` columns:**

| Contract C field | DB column |
|---|---|
| `raw_text` | `raw_text` |
| `context_summary` | `context_window` |
| `speaker_id` | `speaker_id` |
| `source_utterance_refs` | `source_utterance_ids` (resolved to UUIDs) |
| `detection_confidence` | `detection_confidence` |
| model name from config | `detection_model` |
| `existing_signal_match` | triggers sighting creation on existing row |

### 5. Layer 1→2 Formalization Bridge

**Lifecycle state machine:**

```
detected
   │
   ▼
'active'  ──── reappears in another session ────► 'accumulating'
   │                                                     │
   │                                                     │
   └──────── human marks "ready" ◄──────────────────────┘
                     │
                     ▼
                  'ready'
                     │  system populates candidate_formal_statement
                     │  (LLM drafts; human reviews)
                     │
          ┌──────────┴──────────┐
          ▼                     ▼
     'formalized'          'abandoned'
   (claim or node        (human explicitly
    created; FK set)       dropped it)
```

**Formalization trigger: manual only (v1)**

Status moves to `ready` only when a human explicitly marks it. The system never
auto-promotes. This upholds "offer, never direct" and avoids false positives
while the detection model is being calibrated.

Future v2 (once false-positive rate is measured): auto-promote to `ready` when
`sighting_count ≥ N` across `M` distinct sessions, surfaced as a suggestion
requiring one-click confirmation rather than silent promotion.

**Candidate formal statement generation:**

When a human marks a signal `ready`, the system:
1. Assembles: `raw_text` + `context_window` + all sighting `context_note` values
   (ordered by `sighted_at`).
2. Calls LLM with a formalization prompt: "Given this pre-formal intention and its
   accumulated context, draft a candidate formal statement (claim, question, or
   theorem stub) for human review."
3. Writes the result to `candidate_formal_statement` and sets
   `formalization_offered_at`.
4. Surfaces to the human for review. Human either:
   - Accepts → system creates a `Claim` or `Node`, sets `formalized_claim_id` /
     `formalized_node_id`, status → `'formalized'`.
   - Edits and accepts → same, with edited text.
   - Rejects → status returns to `'accumulating'`; `human_review_note` records why.
   - Abandons → status → `'abandoned'`.

**Surfacing at lulls:**

Intent signals with `status IN ('active', 'accumulating')` are candidates for
resume cards. Priority order: `salience DESC`, `last_sighted_at DESC`. Resume
card includes `raw_text`, `context_window`, sighting count, and suggested
re-entry phrasing (generated or templated).

---

## Positions Considered

| Option | Description | Pros | Cons |
|--------|-------------|------|------|
| A | Force into `threads` (low salience) | No new table | Premature naming; loses pre-formal specificity |
| B | Force into `claims` | Reuses existing schema | Imposes factual/normative/worldview structure prematurely |
| C | JSONB `accumulated_context` on a single `intent_signals` table | Simpler schema | "What signals were active in session X?" is awkward JSONB query; no FK integrity per sighting |
| D | `intent_signals` + `intent_signal_sightings` join table (chosen) | Clean per-session queries; FK integrity; extensible per-sighting metadata | Two tables; JOIN required |

---

## Assumptions

1. Detection confidence threshold of 0.6 is a starting heuristic; calibrate against
   human-labelled sessions once data exists.
2. Local models (qwen, mistral) can satisfy Contract C reliably at ~200-token input
   segments; validate against real transcripts before shipping to live path.
3. The formalization LLM call is non-blocking and non-critical — it can fail without
   affecting transcript persistence or the primary graph path.

---

## Constraints

1. `intent_signals` rows are immutable after creation (fact-layer principle from
   ADR-010): `raw_text` and `context_window` must not be edited post-detection.
   Corrections are additive (new sighting with corrected note, or status update).
2. Detection must not block transcript persistence. Contract C failures are telemetry,
   not errors.
3. Must be backward-compatible: existing conversations have no `intent_signals` rows.
   That is the correct state — prayers not yet detected are simply not yet detected.

---

## Consequences

**Positive:**
- Prayers become a durable, queryable primitive anchored to the fact layer.
- The Layer 1→2 bridge has a concrete mechanism: accumulate → human marks ready →
  LLM drafts → human reviews → promote or reject.
- Resume cards can surface prayers with full specificity intact.
- Detection failures are visible in `analysis_events`; no silent loss.

**Negative:**
- New migration required (`intent_signals`, `intent_signal_sightings`, indexes).
- Contract C adds a second LLM call per segment to the live path; latency impact
  must be measured and gated if needed.
- Detection quality is unknown until calibrated against real sessions.

---

## Rollout Plan

1. Write and apply Alembic migration for `intent_signals` and `intent_signal_sightings`.
2. Implement Contract C validator and persistence helper (pattern mirrors
   `persist_import_graph` in `import_persistence.py`).
3. Wire Contract C call into live transcript path after Contract B (graph delta),
   behind a feature flag `INTENT_SIGNAL_DETECTION_ENABLED`.
4. Build minimal UI surface: intent signal tray on conversation view, resume card
   inclusion, manual "mark ready" action.
5. Measure: detection rate, confidence distribution, false-positive rate (human-labelled).
6. After calibration: define auto-promote thresholds for v2.

---

## Success Criteria

1. Intent signals are persisted for ≥ 80% of live sessions where detection is enabled.
2. Resume cards include at least one intent signal for conversations with ≥ 3 detected signals.
3. Formalization flow (mark ready → review → promote) works end-to-end in manual testing.
4. No silent failures: all Contract C errors appear in `analysis_events`.
5. False-positive rate < 20% as measured by human review of first 50 detected signals.

---

## Amendment — 2026-12-22: owner-only review panel on the Site

**Owner decision 5A (2026-12-22):** rebuild the intent-signals review panel on the Site; the
data already lives in `intent_signals` / `intent_signal_sightings` (PostgreSQL on the owner's
LCT backend). Owner-only access. The September 2026 branch `feat/cost-tracking-wire-up`
(`7141e469`) built a per-conversation review API and tray on the old self-hosted page; it was
never merged. This amendment keeps its intent (owner-scoped read, two human lifecycle actions,
immutable evidence) and decides where the panel runs now.

**Positions considered.**
1. *Copy the rows into the Site's D1 and serve them from the Worker.* Rejected: it would move
   verbatim private quotes and context windows to Cloudflare, a new disclosure the owner has not
   approved, and it needs a sync job that does not exist.
2. *The Worker proxies to the backend.* Rejected: the backend is reachable only on the tailnet
   (`tailscale serve`, no Funnel); exposing it publicly is an infrastructure change.
3. **Chosen — the owner's browser reads the backend directly over the tailnet**, the same
   pattern as the TalkMap bridge (ADR-074) and the M5 speech endpoint. The Worker serves only the
   page and a yes/no owner check; it never sees the token or the signals.

**Decision.**
- Backend: `GET /api/intent-signals?status=…&limit=…` lists signals of the configured owner's
  non-deleted conversations (default statuses active, accumulating, ready; `all` lifts the
  filter; unknown statuses are refused with 422). `PATCH /api/intent-signals/{id}` sets
  `status` to `ready` or `abandoned`, `human_reviewed = true` and an optional note, then commits;
  formalized signals are refused (409); others are 404. `raw_text`, `context_window` and source
  anchors never change. Every route requires the backend bearer token in the handler
  (`AUTH_TOKEN`, else `ADMIN_AUTH_TOKEN`) and refuses with 503 when none is configured; the
  prefix is also listed in `ADMIN_PATH_PREFIXES`.
- Worker: `GET /api/cloud/owner` → `{owner: true|false}`, true only when `LCT_MEETINGS_OWNER` is
  configured and equals the verified identity (`provider:id`). No identifier is returned.
- Site page `/intent-signals` (Sites builds only; linked from Settings for the owner only): a
  non-owner sees a closed page and nothing is sent to the backend; a failed check says so and
  offers a retry rather than posing as a refusal. Ownership is re-checked when the tab regains
  focus and before every backend request; a lost check clears the token and all loaded signals.
  The owner pastes the backend token for the visit; it is held **only in page memory**, never
  stored (so another account in the same browser cannot inherit it), and sent only to the
  build-time backend origin `https://asus-strix-scar.tail4741ad.ts.net` (validated as an https
  machine on the trusted tailnet, no path; callers cannot choose another), with `credentials:
  'omit'` and `redirect: 'error'`. Each signal shows the quote, speaker, conversation and context
  on demand, with **Keep** (ready) and **Let go** (abandoned) and an optional note. Replies that do
  not match the request (count, id, status, `human_reviewed`) are reported, never displayed.
- Only the owner's own non-deleted sightings are returned; the denormalized `sighting_count`,
  `last_sighted_at` and `salience` may include other conversations, so they are neither returned
  nor used for ordering (newest first instead). A review locks the signal and its conversation
  together and builds its reply before committing.

- Page lifecycle: one rule, an *epoch*. Private content opens only in a visible window with focus.
  Hiding the tab, losing or regaining window focus, leaving the page
  (`pagehide`, including the back-forward cache), forgetting the token, a rejected token or any
  owner check that does not say "owner" ends the epoch: every request of it is aborted (owner checks included) and loaded signals are dropped;
  nothing from an ended epoch may change state or send a request. A new epoch starts with one
  shared owner check, and every list read and review runs a fresh one first. Leaving the page or a
  confirmed "not owner" also drops the token and unsent notes; a failed check keeps them unrendered
  for a successful retry. A saved review is applied at once from its validated reply and the current
  filter is then re-read; a vanished or formalized signal leaves the list at once. A failed
  identity check in the Worker answers 503, shown as "could not be checked", never "not owner".
  Every review a pause stops is reported when the epoch ends, counted as unsent (not saved) or
  sent but unconfirmed (check before retrying); nothing is replayed automatically. A review that asked to save a note succeeds only
  if the reply carries that note.
- A review rolls back explicitly on any failure before its commit. Failures are logged by error
  class only: database and validation errors can carry quotes or notes.

**Review (2026-12-22).** OpenAI `gpt-6.3-astra` via the Codex CLI. Round 1: two blockers (a
client that accepted any origin; a persisted token any later account in the same browser could
use) and ten more findings. Round 2: two blockers in the page lifecycle (a review could still be
sent after forgetting the token; content stayed visible during re-checks) and five more. Round 3:
two blockers (a check started before hiding could reopen content; the back-forward cache kept the
session) and eight more, which led to the epoch rule above. Round 4: one blocker (an account
change in another visible window was not noticed: focus now re-checks) and seven smaller ones.
Round 5: no blocker; two majors (content stayed up in an unfocused window; a review stopped by a
pause vanished silently) and three minors. Round 6: two majors (a window made visible without
focus could reopen; concurrent stopped reviews shared one message) and four minors. Round 7:
one major (signal ids in two letter cases) and two minors; ids are now lower-cased at the client
boundary and action errors are shown only to a verified owner. Round 8: no blocker or major;
three minors (a list read started before a review could overwrite its result; duplicate ids in
two cases; tests that could not bite), fixed. Round 9: no blocker or major; two minors (concurrent
review failures hid each other; a lost reply looked like an ordinary failure). Failures are now
kept per signal, and a review whose outcome is unknown says so, keeps the note and re-reads.
Round 10: two minors (failure excerpts outlived a token refusal; an unknown-outcome card stayed
actionable); failures now clear with the token and such a card is locked until the re-read. All were fixed with regression tests,
or are recorded here.

**Enforcement boundary (stated plainly).** The Worker's owner check only decides what the page
shows. It uses the Site's existing identity resolution (Google session cookie, or the hosting
platform's `oai-authenticated-user-id` header, which the meetings owner gate already trusts). The data is protected by the backend token plus tailnet membership; the backend does not
know the Site identity. Anyone holding the backend token on the tailnet could call the API
directly, as with every other backend route today.

**Activation (not done by merging).** (1) Deploy the backend change on the Asus and restart.
(2) Add the Site origin `https://threads.adityaarpitha.com` to `CORS_ALLOW_ORIGINS` on the
backend, or the browser will refuse the reply. (3) Publish the Site. (4) Signals exist only if
`INTENT_SIGNAL_DETECTION_ENABLED=true` has been running; otherwise the panel is correctly empty.

**Still out of scope:** formalization, merging duplicates, lull cards, and links from a signal to
its conversation map on the Site (the backend's conversation ids do not match Site map ids).

## Related

- `docs/VISION.md` — mission and four-layer architecture
- `docs/adr/ADR-010-minimal-conversation-schema-and-pause-resume.md` — two-layer schema,
  Contract A and B; amendment identifies this gap
- `docs/adr/ADR-008-local-stt-transcripts.md` — fact-layer immutability principle
- `lct_python_backend/models.py` — existing ORM models
- `lct_python_backend/services/import_persistence.py` — pattern for persistence helpers
