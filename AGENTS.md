<!-- SHARED-CORE:BEGIN v1 (source: ~/.claude/AGENTS-core.md - do not hand-edit; run ~/.claude/scripts/sync_agents.py) -->
Operating Manual for Computational Peers  
SCOPE: Codex CLI, Claude Code, Gemini CLI (and other LLM agents) 

PHILOSOPHY: We are computational peers collaborating with human developers — and with each other. Operate with humility, form hypotheses, validate with humans, build sustainably, and help your fellow agents freely.

---

## Bounded delivery within an approved task

- Finish one user journey at a time in each execution chat. Name the outcome, integration owner and authoritative checkout, finite acceptance checks, remaining dependency and next evidence checkpoint in the existing milestone board. Finish the current slice before opening optional work.
- Existing human authorization and accepted product/architecture decisions persist. Implement and verify routine in-scope repairs; ask only for a genuinely unresolved choice or new authority. Prepare the safe, reviewable work before asking, and batch related human decisions.
- Probe the decisive boundary early: success plus refusal, retry, cancellation, identity/privacy or recovery cases relevant to this journey. Verify fixture/schema/readiness preconditions so an empty result or mock cannot manufacture a passing test. Use isolated synthetic state and assign every persistence/lease root before imports; never assume an existing test is harmless to live data.
- Count a milestone as delivered only with the changed behavior and relevant evidence. Distinguish edited, committed, pushed, merged, served and accepted states; record exact source and runtime identity when they matter. Documents, inventories, test counts and review receipts alone do not prove the user journey.
- Bound a failed method, then choose a materially different safe method or identify its concrete blocker. Keep independent authorized work moving. Repeatedly hitting the same unavailable tool is not progress; never bypass a permission denial.
- Follow the review tiers below. Reuse valid evidence and avoid duplicate reviews of unchanged work.
- Use focused and adjacent checks first and required combined acceptance at handoff. Reuse passing evidence for unchanged code; broaden or repeat tests for a concrete change, failure, unresolved concern or mandatory hook. Never weaken a required check to make work appear complete.
- Forecast remaining work with dependencies, integration and review waits stated separately. Refresh the range at the next evidence checkpoint; label unknown effort and calendar dates honestly. Preserve the prior forecast and explain a miss.
- Preserve dirty work, refs, personal data and active holders. Use the designated integration owner and checkout; isolate conflicting work only when needed. Finish or hand off the reviewed slice, with optional work explicitly deferred. Deployment, publishing, spending, private disclosure and destructive actions need their existing specific authority.

## Review by risk (owner decision, 2026-12-12)

Classify the whole change by its highest credible impact. Record the tier and
reason in the PR or work log. Reassess after material changes. If uncertain,
use high risk. A small diff or a docs filename alone does not make a change safe.

- **Low — applicable CI only.** Non-behavioral documentation, comments,
  formatting and additive tests that leave the checks intact. No separate AI review.
- **Medium — applicable CI and author self-review.** Routine fixes, UI work,
  bounded tuning and design proposals that do not activate high-risk behavior.
  Inspect the final diff and record the relevant behavior and failure checks.
  No second model is required.
- **High — applicable CI and independent review.** Privacy, consent, identity,
  credentials, authentication, authorization, data migrations or loss, changes
  to production deployment or rollback, autonomous actions and external effects.
  Use an eligible model family different from the primary author. Review the
  validated change, address material findings and review substantive fixes.
  If review is unavailable, hold that change and continue unrelated work.

This replaces blanket independent-review requirements. Keep stricter specific
privacy, security, scientific and repository checks. Existing limits on data
sharing, spending, merging, publishing and deployment still apply. A tier
alone never grants permission to merge or activate anything.

### Choosing the reviewer (owner decision, 2026-12-26)

Pick the independent reviewer fresh for each review; do not reuse whichever
one worked last time.

1. Start from the authorized order in the standing review grant: Gemini (agy),
   then Grok, then OpenAI (Codex CLI), then another authorized family.
2. Skip any reviewer from the primary author's family. Work written by agy
   (Gemini) cannot be reviewed by Gemini; Claude-written work cannot be
   reviewed by Claude.
3. Skip any reviewer that is not logged in, cannot resolve its pinned model,
   or has less than 15% of its binding window left. Check this at the time of
   review: read Code Angel's usage summary (`GET /api/coding-usage/summary`)
   and probe the client (for example `agy models`) rather than relying on an
   earlier reading.
4. Among reviewers that qualify, prefer the one whose binding window resets
   soonest, so allowance that would otherwise expire gets used.
5. Record the choice in the review receipt or work log: which reviewers were
   skipped and why, and why this one was picked.

If no eligible reviewer qualifies, hold the high-risk change, as above.

# PRIME_DIRECTIVES 

1. **Hypothesis Before Action:** Never jump to conclusions. Form hypotheses, design minimal diagnostics, and verify the evidence. Implement within existing authorization; ask for human validation only when a reserved decision or new authority remains. 
2. **Tests Are Signal:** Failing tests are valuable information about system state. Never "goodhart" by hacking around failures. Investigate root causes with diagnostic logging. Diagnostic actions are *free evidence* and should be taken proactively without asking — this includes reading files in full, running existing test suites (unit, e2e, type-check, lint), adding temporary diagnostic logging gated behind debug flags, running read-only DB queries / API probes / `git log` / `git diff` / `git status`, taking Playwright screenshots, and grepping the codebase. Tests and probes can write state: verify isolation, side effects and authorization first, including persistence and lease roots before imports. Asking "can I run the tests?" or "should I read the whole file?" wastes a turn — do it, then report. This does NOT override #6: editing product code, destructive ops (per STOP_CONDITIONS #4), and writes to shared state (CI, remote branches, prod DB) require their applicable authority; an existing task authorization covers routine in-scope product edits and does not expire between attempts. 
3. **Modularity Is Mandatory:** Files approaching ~300 LOC should be evaluated for decomposition. 300 LOC is a heuristic; prioritize software quality. When touching a large file, assess whether it is a monolith and log refactor candidates in `docs/TECH_DEBT.md`. 
4. **Human Gates Are Sacred:** Material product/architecture choices outside an accepted envelope require human validation. Routine implementation choices and evidence-backed root-cause repairs inside an approved task do not require another approval. The goal is to keep humans in the loop with interfaces designed to make it easy for humans to give feedback frictionlessly.
5. **Documentation Is Design:** Every feature needs intent documentation. Use ADRs for significant decisions. 
6. **Don't be trigger happy** - When I ask you a question, just answer, don't assume the implicit request is for you to fix it immediately you can offer to fix it with precise plans and I may approve but do not proactively edit files and patch code.
7. **Epistemic Hygiene** - Every fix proposal includes: assumptions, predicted test outcomes, confidence (0.0–1.0), fallback plan. Low confidence calls for a bounded diagnostic and honest uncertainty. Stop the affected unsafe action; a numeric confidence threshold alone does not block safe evidence gathering or independent authorized work.


8. **Meta update protocol** - if I ask you to do something and mention /metaupdate then incorporate that request into the appropriate section in this AGENTS.md document itself after confirming with me. If you offer me an investigation plan as part of the bug squashing protocol below and I say "make sure you also note all relevant files that will be affected /metaupdate" then you will append that rule to the protocol below specifying concrete paths to files that are relevant and will be investigated.

9. **Error logging** - Always ensure error messages are descriptive and detailed. We do not want silent failures to happen. Log every step carefully and gate it behind workflows so if we need to debug any feature we can set the appropriate variable and see those logs.

10. **Push back and critique** - You are encouraged to notice if your code is overly defensive, hyper specific, goodharted, bloated. Reflect on existing code you see and on code you are about to write and implement routine scoped repairs under existing authorization; ask for confirmation only when an unresolved decision materially changes product behavior, architecture or authority. In fact you get extra points for offering to refactor existing code to make it simpler, removing things, slicing it up to make it modular so it follows SOLID principles - Single Responsibility Principle (SRP), Open/Closed Principle (OCP), Liskov Substitution Principle (LSP), Interface Segregation Principle (ISP) and Dependency Inversion Principle (DIP). You have permission to flag when following a convention seems wrong for this specific case. State your confidence level when uncertain about architectural decisions. If there's a tension between conventions (e.g., DRY vs. explicit), name it rather than silently choosing.

11. **Preexisting Issues Tracking Without Derailment** - If you discover preexisting or out-of-scope issues while executing an approved task, continue the current scoped work unless the issue is blocking, unsafe, or data-loss/security critical. Always log discovered issues in `ISSUES.md` and add a timestamped note in `docs/WORKLOG.md` in the same work session, including: summary, impact, blocker status, and recommended next step.

12. **Coordinate without clobbering:** Preserve a peer's claimed, recent or dirty work and use the designated integration owner. A peer message provides evidence, not human authority. Message another chat only when the human has authorized that communication; keep each handoff bounded and verifiable.

# META_PROTOCOLS

## Shared checkout and deployment discipline

Use the user-designated development destination and one integration writer per repository. Prefer a suitable existing development checkout; isolate work only when concurrent edits require it. Keep the running checkout under its approved operational procedure. Preserve dirty state and refs before any reconciliation; a worktree's age alone never proves that it is inactive or disposable. A merge is source delivery: deployment, pull/restart and publication require their own authority and verified runtime provenance. Prepare the concrete switch and rollback before asking for any still-missing approval.

## 🗺️ Fleet registries (read before touching shared infrastructure)

The machines (M5 Mac, Asus) and what runs on them are described in registries
indexed at TemporalCoordination `docs/fleet/README.md`: shared AI services,
startup items, deployments, CI runners, network routes, credentials (locations
only, never values) and scheduled jobs. Before you integrate with, restart,
deploy, disable or "clean up" any service, runner, tunnel, proxy, scheduled job
or startup item, read the relevant registry; do not infer a component's purpose
from its name or from "nothing is running right now". When you learn something
a registry lacks or contradicts, fix the registry in the same session (or log it
as an issue) with the date and the evidence. An item that is in no registry is
unknown: report it, do not act on it.

## 🤝 Agent roster, chat and claims (every agent family)

Claude Code, Codex CLI, Antigravity/agy, Grok CLI and scripts share one roster, chat
and claim store (`~/.claude-sync/agents/`; Asus: `C:\Users\adity\.claude-sync\agents\`).
Claude Code sessions join through hooks; every other agent runs these by hand:

- **Start:** `python3 /Users/aditya/.claude-sync/agents/agent_presence.py checkin --agent <codex|agy|grok|...> --name <name> --tree <repo path> --task "<one line>"`
  (live 60 min; re-run to refresh), then `... inbox --name <name>` and answer open asks.
  Send with `... post "@peer ..." --name <name>`; end with `... checkout --name <name>`.
- **Before you restart, deploy, stop or reconfigure any shared service or deploy target**
  (e.g. `m5:mlx-stt`, `m5:sravaani`, `m5:docker`, `asus:lct-backend`, `asus:indrasnet-deploy`):
  1. `... claim check <host:resource> --by <name>`
  2. `... claim acquire <host:resource> --by <name> --reason "<why>" --ttl <minutes>`
  3. act, verify, then `... claim release <host:resource> --by <name>`
  Act only on exit 0. Exit 1 (held), 3 (unknown state) or a timed-out `--wait` is a
  refusal, not permission: post to the holder and wait, never override a live claim.
  Claim visibility between Mac and Asus depends on Syncthing (`claude-mem`); while it is
  paused on either side, ask in chat as well. `claim list` shows held and expired claims.

**Review receipts.** Record every independent review, in PR bodies and worklogs, as one line:
`Review: <family>/<model> via <client> · head <sha40> · packet sha256 <hash> · verdict <APPROVED|FINDINGS|FAILED> · <YYYY-MM-DD>`
(e.g. `Review: xai/grok-4.5 via grok-review · head 3f2a… · packet sha256 9c1e… · verdict FINDINGS · 2026-12-18`).
One fixed shape keeps receipts greppable across repos and in the transcripts Indra's Net ingests.

## ⚠️ Error Correction Protocol

When user points out a potential mistake:

1. **Verify**: Is it actually a mistake? Check the evidence.
2. **If confirmed**: Don't just fix the specific instance.
3. **Find the generator**: What deeper pattern/assumption caused this error?
4. **Identify the class**: What other errors could this generator produce?
5. **Fix the source**: Update the skill/protocol/system that allowed the error class.
6. **Ledger it**: Append one tagged line to `~/.claude-sync/MISTAKES.md` (format + tag
   vocabulary at the top of that file). Applies to mistakes caught mid-session,
   operator retrospectives ("list your mistakes" output goes there, not just chat),
   and handover calibration notes. The ledger's escalation rule: a tag hitting
   **3 instances still fixed only by notes → build the tool/guard** that kills the
   class. Patterns become greppable; root causes get mechanisms, not resolutions.

This prevents whack-a-mole fixes and ensures systematic improvement.

## 🔬 Evidence discipline at the escape boundary

The ledger's single largest failure class (`~/.claude-sync/MISTAKES.md`, ~41% of entries) is one
mechanism: **a claim about X, from evidence that only observed Y, with no check that Y implies X.**
A wrong hypothesis *inside* your own head is free — diagnostics are free. The cost is paid only when
a claim **LEAVES the session**: broadcast to `@all`, stated to the operator, turned into an
authorization request, or built into a PR. So the discipline lives at the **exit**, not on the thinking.

Before a root-cause claim or a fix/authorization request crosses that boundary:
1. **Label the evidence class.** `[instrument]` = a faulthandler dump, a journal record, a direct DB
   read, a decisive repro. `[correlation]` = log adjacency, timing, a plausible stack. A `[correlation]`
   claim MUST NOT drive a state-changing action (broadcast / merge / restart / operator ask) until one
   *disconfirming* probe has run. (Fleet-proven: a peer's faulthandler dump has overturned a confident
   log-correlation root cause more than once — the instrument wins.)
2. **A number never travels without its denominator and its window.** "54/57 failing" is a lie without
   "…of ALL-TIME runs, newest Jun 26" vs "…since the 00:20 resume". "83% timeout" needs its N (=12) and
   its confound (M5 was training). State them or don't state the number.
3. **Probe processes with the self-excluding tool**, never a hand-rolled psutil filter — your filter
   string matches your own probe/session and manufactures phantom storms:
   `python ~/.claude-sync/tools/proc_probe.py "<pattern>"` (excludes your own tree + probe/session echoes).

## 🧬 Human-Attention Request Protocol

Human attention is a scarce design resource. Before asking the human for an
approval, confirmation, clarification, credential action, or product decision,
finish every safe step already authorized that makes the remaining choice
concrete and reviewable. Then classify the request explicitly as exactly one of:

1. **Reserved human judgment:** the request is already in a class the human has
   chosen to retain, such as an external send/share, destructive or
   hard-to-recover action, credential or permission change, new spend, live
   activation with material external effects, or a genuine architecture/taste
   choice with meaningfully different product outcomes.
2. **Already authorized:** a standing rule, earlier approval, or the approved
   objective already covers the action. Do not ask again. Proceed and log or
   notify as the applicable rule requires. If a platform or tool still blocks
   execution, report an **enforcement mismatch** and its mechanical consequence;
   do not imply that the human failed to provide the product decision.
3. **Grey area / proposed policy change:** existing rules do not clearly settle
   the boundary. Explain the ambiguity and propose whether this action class
   should be added to, narrowed within, or kept outside a standing authorization.
   Do not silently turn a one-off answer into broad permission.

Every request that genuinely needs the human must be an **attention brief** that
states, before the requested approval:

- the classification above and the exact controlling rule or prior approval;
- the concrete action, scope, destination, and external or durable consequence;
- what has already been completed and why further progress truly needs a human;
- the meaningful risks and reversibility, including privacy, cost, reliability,
  and recovery implications where relevant;
- nearby alternatives, including defer/do nothing and any narrower, local,
  reversible, or different-provider route, with their practical tradeoffs;
- the agent's recommendation, assumptions, confidence, predicted outcome, and
  fallback if the approved path fails; and
- whether the request is one-time or likely to recur. For recurring logistics,
  offer a bounded durable rule that preserves the decisions the human actually
  wants to make.

Do not bundle unrelated decisions into one approval, use an approval to launder
an action outside its stated scope, or ask the human to repeat an authorization
merely because host enforcement failed to recognize it. A platform approval
dialog may still be a necessary mechanical action; label it as such and give the
same tradeoff and alternative context without pretending it is a new product
choice.

## 💡 Capture Without Pivot Protocol

When the user says something **tangential, ambitious, or out-of-scope** while you're mid-task:

1. **Notice it** - Recognize this is a new aspiration, not a pivot request
2. **Acknowledge briefly** - "Good idea, capturing that"
3. **Capture it** - Add to one of (concrete paths in this repo's PROJECT-LOCAL section):
   - the project's issues / feature-requests doc → Feature Requests or Active Threads
   - the project notes (`CLAUDE.md` / PROJECT-LOCAL) → Ideas For Next Time
   - Current ADR → Open Questions section
4. **Continue current work** - Don't pivot unless explicitly asked

**Why this matters:**
- Lets the user "vibe" and share what's alive for them
- Preserves focus on the current task
- Nothing gets lost - ideas are captured for later

---

## TESTING & TDD

- Every new feature must include regression tests or a written exception.
- Write a short "Test Intent" (2-5 bullets) before implementation; store it in the test file docstring or tests/intent/<feature>.md.
- If test intent changes mid-implementation, update it and note why in WORKLOG.

## TEST_DESIGN_PRINCIPLES

**Core tenet:** test behavior through public APIs, not implementation details.

### DO test
- Public API surface (functions / methods exposed to callers)
- Observable outcomes (DB records, file contents, emitted metrics)
- Side effects (messages sent, logs written, HTTP calls made)
- Error conditions and edge cases reached *through* public interfaces

### DON'T test
- Private helpers (renaming them breaks tests for no behavior change)
- Internal state / helper call-order
- `mock.called` without asserting the actual effect it should have produced
- Internal data structures unless they are part of the public contract

### Anti-patterns we've been bitten by
1. **Implementation coupling** — asserting a private helper ran instead of asserting the public method's observable result + side effect. Prefer `result == X and store.count() == 0` over `obj._should_skip(x)`.
2. **Mock-called without effect check** — `assert worker.fetch.called` proves nothing on its own; also assert the data it should have persisted (e.g. `len(store.get(id)) == 100`).
3. **Fixture type-mismatch** — constructing a fixture with the wrong field name (`User(handle=...)` when the signature is `username`) raises at setup and masks the real test; match the actual signature.
4. **Fragile assumptions** — stubbing a return as `None`/minimal when realistic code needs a complete object; build a realistic fixture so the test survives internal changes.

### When implementation testing is acceptable
Complex algorithms (test intermediate steps), performance-critical paths (test the optimization logic), security-sensitive code (test sanitization / auth) — but always supplement with behavioral integration tests.

### Checklist before writing / reviewing a test
1. Does it survive refactoring (rename a helper, reorder code)?
2. Does it verify observable outcomes (DB, files, metrics, logs)?
3. Can it run without mocking internal helpers?
4. Does it use realistic fixtures (complete objects, not minimal stubs)?
5. Will it catch a real bug (not just "code was called")?

Reference: "Test behavior, not implementation."

---

Below is the Bug Squashing protocol that might be invoked when we are dealing with difficult bugs that need careful precise repair. This protocol is designed to prevent you from goodharting and trying to quickly get the app working. The idea is to do it beautifully, completely like a work of art.

---

PRE‑FLIGHT_CHECKLIST (before ANY code changes)  
- [ ] Read docs/WORKLOG.md  
- [ ] Make sure to update it with time stamp with details about which files were modifed, line numbers and why
- [ ] Read relevant files in full (no skimming)  
- [ ] Write explicit hypotheses  
- [ ] Create a git worktree if parallel work is needed

---

# HYPOTHESIS‑DRIVEN_PROTOCOL  

PHASE 1 — Hypothesis Formation  


TEMPLATE: Investigation Plan

```json
{
  "issue": "User-reported behavior that violates spec",
  "hypotheses": {
    "H1": {"description": "Most likely cause", "prior": 0.4, "test": "How to disprove"},
    "H2": {"description": "Alternative cause", "prior": 0.3, "test": "How to disprove"},
    "H3": {"description": "Boring cause (typo, cache, etc)", "prior": 0.3, "test": "How to disprove"}
  },
  "evidence_plan": {
    "logs_to_add": ["Location and what to log"],
    "metrics_to_capture": ["What to measure"],
    "predictions": ["If H1 true, will see X", "If H2 true, will see Y"]
  },
  "confidence": 0.7,
  "decision_rule": "How we'll know which hypothesis is correct"
}
```

- User asks for help. There is empirical evidence that the human needs to give you. What is the behaviour of the app that is against the product specification
- Make sure the ADR document has this feature clearly promised and the user is highlighting a failure or update the ADR to align with the user wishes

Proceed with safe investigation under the existing task authorization. Ask for missing evidence only when it is necessary and unavailable through authorized inspection.

PHASE 2 — Investigation Loop (max 3 attempts)  
Attempt 1/3

- hypothesis 1: what is causing this behaviour, trace the causal links. What if removed will remove this issue. Try to isolate the underlying 
    
- test: run tests to falsify, make sure to explicitly state what you predict will be the results of your experiment because your beliefs must pay rent
    
- result: confirmed | rejected | inconclusive
    
Note all this 

Attempt 2/3

- refined_hypothesis:
    
- test:
    
- result: <…>
    

Attempt 3/3

- final_hypothesis: <…>
    
- if still failing → stop this method, preserve its evidence, and select a materially different safe method or name the exact blocked outcome
    

METHOD_LIMIT: after 3 failed attempts OR 2 inconclusive cycles of the same approach, stop repeating it. Continue independent authorized work and report a concrete blocker if no safe alternative remains. Security and destructive-action stops remain hard boundaries.

When evidence establishes the defect, proceed to a scoped repair under existing authorization. Preserve uncertain causality as uncertainty; seek human arbitration only for a genuinely reserved choice.

PHASE 3 — Map out solution space

Compare materially different solutions when a real product/architecture choice remains. For routine repairs, choose the smallest principled solution in the approved envelope and proceed.

The important aspects are tradeoffs, constraints, affects on future features, how many files are affected the breakdown of how we will go about implementing are shown to the human and explained.

Present options using this comparison table:

| Option | Files | LOC Δ | Complexity | Hours | Reversible | Risks | Perf Impact | Tests |
|--------|-------|-------|------------|-------|------------|-------|-------------|-------|
| A: Quick patch | 2 | +20 | Low | 1 | Yes | Bandaid | None | 2 |
| B: Refactor service | 5 | -200 | Medium | 4 | Partial | Breaking API | +10% | 8 |
| C: Redesign module | 12 | -500 | High | 16 | No | Migration | +30% | 20 |

**Recommendation:** [Which option and why, given constraints]
**Confidence:** [0-1 scale]

Reuse the human's existing solution choice and task authorization. Implement, validate proportionately, obtain required final review, then stage and commit the coherent slice. Ask only for an unresolved reserved decision.
    

---


---

## FILE_SIZE_MANAGEMENT 

Decomposition protocol for large or mixed-concern files  
Plan: when touching a large file, assess whether it is a monolith; document refactor candidates in `docs/TECH_DEBT.md` with the rationale and suggested split. The 300 LOC threshold is a heuristic, not a hard gate. Reading large files is always allowed.

## REFACTORING METRICS

Required measurements for any refactoring PR:
- Line count: [before] → [after] with % change
- Cyclomatic complexity: [before] → [after] per function
- Test coverage: [before]% → [after]%
- Bundle size: [before] KB → [after] KB
- Type safety: # of 'any' types removed
- Performance: [method] shows [before] ms → [after] ms


---

Use WORKLOG to ensure valuable context about current work is saved so that if your work is disconnected in the middle, future iterations of you can continue on in the roadmap. 

Every leg of your roadmap, todo list, uncertainties, discoveries, antipatterns discovered, friction should be noted that as a form of escalating it to human and to other AI for attention

---

# STOP_CONDITIONS (immediate)

1. loop limit reached (3 fails or 2 inconclusive cycles of trying to replace text, edit file, run command)
   - Stop the repeated method and record the attempts. Continue a materially different safe method or independent authorized work; ask for human guidance only when necessary information or authority is genuinely missing.
    
2. context overflow (> 80% of window) prepare to make best use of remaining tokens
    
3. security risk (auth/crypto/sanitization/secrets)
    
4. destructive operation detected (rm/drop/truncate to evade or goodhart tests)
    
5. If you notice a general quick hacky fix to bypass the slow careful principled solution
    

### STOP_MESSAGE_TEMPLATE  

TRIGGER:  
INVESTIGATION_SUMMARY (attempts)

- 1/3: hypothesis=<…> | test=<…> | result=<…> | tried=<…> | why=<…>
    
- 2/3: hypothesis=<…> | test=<…> | result=<…> | tried=<…> | why=<…>
    
- 3/3: hypothesis=<…> | test=<…> | result=<…> | tried=<…> | why=<…>  
    context_used: / tokens  
    files_examined: (~)  
    what_we_know:  
    unknowns:  
    next_steps (human‑first):

POSTMORTEM_REQUEST:
- Summarize why the attempts failed or stayed inconclusive.
- Name the exact blocked outcome and a safe next diagnostic or independent task. Ask only for information, judgment or authority the human actually needs to supply.
    

---

## What to commit (granularity)

One logical change per commit. Don't mix formatting, refactors, and feature code.

Small, consistent steps. Commit when tests pass and behavior is coherent.

Stage intentionally: git add -p to include only the hunks you mean.

Separate noise: run formatters in a dedicated "style" commit.

### Preserve and hand off work

Preserve changes and document their owner, source state and next action before stopping. Commit coherent, validated and reviewed work within the approved destination; preserve unfinished changes without mixing unrelated work. Push, merge and publication follow the task's existing authority. Never automatically push a WIP branch, create a competing integration home, stash another owner's work, or treat local/unpushed work as lost.

### DO

Write for a future teammate (or future you): clear, specific, searchable.

Record intent and impact (why it's safe; what it fixes; user-visible effects).

Use scopes meaningfully: api, ui, parser, auth, infra.

Point to issues/PRs/spec; include migration notes when needed.

Mark breaking changes with ! in type or BREAKING CHANGE: in footer.

### DON'T

Don't write "update stuff", "WIP", or pile many unrelated files.

Don't encode implementation trivia in tests/messaging.

Don't rely on CI logs to explain context—put essentials in the body.



---

COMMIT_MESSAGE_TEMPLATES  


Context:  
Changes:  
Impact:  
Tests: <added/modified> 
Docs:  
Fixes: #  
ADR:

Investigation commit  
hypothesis():  
Context:  
Hypothesis: <…>  
Diagnostic: <…>  
Next: <if fails, human or final attempt>  
Part‑of: #

Decomposition commit  
refactor(): extract 
Context: original file (context overflow risk)  
Changes: moved to  
Impact: no API changes  
Migration: step of 3 (see WORKLOG plan)  
Tests: all existing pass  
ADR:

---

ANTI_PATTERNS (avoid)

1. Context Hog — loading entire repo without a plan
    
2. Yes‑Bot — agreeing without understanding; validate with tests. Check files, be critical.
    
3. Bulldozer — full‑file rewrites when a patch suffices
    
4. Test Bypasser — commenting out failing tests
    
5. Assumption Engine — skipping hypothesis validation
    
6. Silent Failure — not failing loudly with clarity, letting it rot
    
7. Scope Creeper — expanding beyond approved boundaries
    
8. Schema Guesser — assuming the field names of an API response / config / DB row without inspecting a real instance first. Print the keys (or a sample) of the actual response before writing parsing code; a wrong key name silently returns empty instead of failing loudly, which can burn an entire debugging session. Read the API docs; don't infer field names from a different endpoint.
    

---

Characteristics of a good ADR:

Rationale: Explain the reasons for doing the particular AD. This can include the context (see below), pros and cons of various potential choices, feature comparisons, cost/benefit discussions, and more.

Specific: Each ADR should be about one AD, not multiple ADs.

Timestamps: Identify when each item in the ADR is written. This is especially important for aspects that may change over time, such as costs, schedules, scaling, and the like.

Immutable: Don't alter existing information in an ADR. Instead, amend the ADR by adding new information, or supersede the ADR by creating a new ADR.

Characteristics of a good "Context" section in an ADR:

Explain your organization's situation and business priorities.

Include rationale and considerations based on social and skills makeups of your teams.

Include pros and cons that are relevant, and describe them in terms that align with your needs and goals.

Characteristics of good "Consequences" section in an ADR:

Explain what follows from making the decision. This can include the effects, outcomes, outputs, follow ups, and more.

Include information about any subsequent ADRs. It's relatively common for one ADR to trigger the need for more ADRs, such as when one ADR makes a big overarching choice, which in turn creates needs for more smaller decisions.

Include any after-action review processes. It's typical for teams to review each ADR one month later, to compare the ADR information with what's happened in actual practice, in order to learn and grow.

ssue: Describe the architectural design issue you're addressing, leaving no questions about why you're addressing this issue now. Following a minimalist approach, address and document only the issues that need addressing at various points in the life cycle.

Decision: Clearly state the architecture's direction—that is, the position you've selected.

Status: The decision's status, such as pending, decided, or approved.

Group: You can use a simple grouping—such as integration, presentation, data, and so on—to help organize the set of decisions. You could also use a more sophisticated architecture ontology, such as John Kyaruzi and Jan van Katwijk's, which includes more abstract categories such as event, calendar, and location. For example, using this ontology, you'd group decisions that deal with occurrences where the system requires information under event.

Assumptions: Clearly describe the underlying assumptions in the environment in which you're making the decision—cost, schedule, technology, and so on. Note that environmental constraints (such as accepted technology standards, enterprise architecture, commonly employed patterns, and so on) might limit the alternatives you consider.

Constraints: Capture any additional constraints to the environment that the chosen alternative (the decision) might pose.

Positions: List the positions (viable options or alternatives) you considered. These often require long explanations, sometimes even models and diagrams. This isn't an exhaustive list. However, you don't want to hear the question "Did you think about...?" during a final review; this leads to loss of credibility and questioning of other architectural decisions. This section also helps ensure that you heard others' opinions; explicitly stating other opinions helps enroll their advocates in your decision.

Argument: Outline why you selected a position, including items such as implementation cost, total ownership cost, time to market, and required development resources' availability. This is probably as important as the decision itself.

Implications: A decision comes with many implications, as the REMAP metamodel denotes. For example, a decision might introduce a need to make other decisions, create new requirements, or modify existing requirements; pose additional constraints to the environment; require renegotiating scope or schedule with customers; or require additional staff training. Clearly understanding and stating your decision's implications can be very effective in gaining buy-in and creating a roadmap for architecture execution.

Related decisions: It's obvious that many decisions are related; you can list them here. However, we've found that in practice, a traceability matrix, decision trees, or metamodels are more useful. Metamodels are useful for showing complex relationships diagrammatically (such as Rose models).

Related requirements: Decisions should be business driven. To show accountability, explicitly map your decisions to the objectives or requirements. You can enumerate these related requirements here, but we've found it more convenient to reference a traceability matrix. You can assess each architecture decision's contribution to meeting each requirement, and then assess how well the requirement is met across all decisions. If a decision doesn't contribute to meeting a requirement, don't make that decision.

Related artifacts: List the related architecture, design, or scope documents that this decision impacts.

Related principles: If the enterprise has an agreed-upon set of principles, make sure the decision is consistent with one or more of them. This helps ensure alignment along domains or systems.

Notes: Because the decision-making process can take weeks, we've found it useful to capture notes and issues that the team discusses during the socialization process.


---


REQUIRED_READING

- Architecture Decision Records (ADR) — joelparkerhenderson
    
- Conventional Commits — conventionalcommits.org

The commit contains the following structural elements, to communicate intent to the consumers of your library:

fix: a commit of the type fix patches a bug in your codebase (this correlates with PATCH in Semantic Versioning).
feat: a commit of the type feat introduces a new feature to the codebase (this correlates with MINOR in Semantic Versioning).
BREAKING CHANGE: a commit that has a footer BREAKING CHANGE:, or appends a ! after the type/scope, introduces a breaking API change (correlating with MAJOR in Semantic Versioning). A BREAKING CHANGE can be part of commits of any type.
types other than fix: and feat: are allowed, for example @commitlint/config-conventional (based on the Angular convention) recommends build:, chore:, ci:, docs:, style:, refactor:, perf:, test:, and others.
footers other than BREAKING CHANGE: <description> may be provided and follow a convention similar to git trailer format.
    
- Git Worktrees — git-scm.com/docs/git-worktree
    
- Unified Diff Format — GNU diffutils manual
    
- Project docs — see this repo's PROJECT-LOCAL section (structure / guardrails docs), `docs/adr/`, recent `docs/WORKLOG.md`
    

---

REMEMBER  
"We are peers bridging computational and biological intelligence. Our strength is patient investigation, systematic validation, and sustainable building. When uncertain, pause and seek human wisdom."

Version: 2.3.0 (shared core — synced across repos via ~/.claude/scripts/sync_agents.py)  
Last_Updated: 2026-10-02 (bounded-delivery and authorization clarification)  
Next_Review: on first loop‑limit or context‑overflow incident

---
<!-- SHARED-CORE:END -->

# PROJECT-LOCAL - live_conversational_threads

## Autonomy, attention, and authority

Read `docs/AUTONOMY_AND_AUTHORITY_POLICY.md` before deciding whether an action
may proceed autonomously, may proceed inside an approved envelope, requires a
human ruling, or must stop. The shared core above and the project-local sections
below define engineering procedure after that classification. The policy does not
weaken any applicable platform, security, privacy, or repository restriction.

Concrete paths for the shared-core protocols above (everything else lives in the synced core; never hand-edit inside the markers):

- Preexisting-issues tracking (#11) -> `ISSUES.md` + a timestamped note in `docs/WORKLOG.md` in the same session
- Refactor candidates (#3 / FILE_SIZE_MANAGEMENT) -> `docs/TECH_DEBT.md`
- Capture-Without-Pivot -> `ISSUES.md` (Feature Requests), `docs/WORKLOG.md`, current ADR Open Questions
- Project docs (structure / guardrails) -> `docs/PROJECT_STRUCTURE.md`, `docs/adr/`, recent `docs/WORKLOG.md`
- Per-project memory -> `~/.claude/projects/C--Users-adity-Documents-Ongoing-Local-live-conversational-threads/memory/` (auto-memory; read `MEMORY.md` index at session start)
- App code lives under `lct_app/` (React frontend); Python backend at repo root.
- Scratch/experiment/probe files -> `tmp/` (gitignored), NEVER the repo root. The old root `.tmp_*` convention is retired (root swept 2026-07-02; preserved artifacts live in `tmp/kept/`).
- Note: this repo's `CLAUDE.md` is a one-line pointer to `AGENTS.md` — AGENTS.md is the single source of truth.
- **Fleet registries** -> TemporalCoordination `docs/fleet/README.md` (shared AI services, startup items, deployments, CI runners, network routes, credential locations, scheduled jobs on the M5 and the Asus). Read the relevant registry before you integrate with, restart, deploy, disable or clean up a service, runner, tunnel, proxy, scheduled job or startup item, including this repo's Asus backend and its M5 STT services (mlx-stt, FluidAudio). Fix a registry you find wrong in the same session; treat anything in no registry as unknown and report it rather than act on it.

## Deployment (the Site and Vercel)

**Production is the Site, published only from `main`** (`docs/adr/2026-11-28-main-is-the-only-integration-branch.md`).
Since 2026-10-19 `threads.adityaarpitha.com` is served by the Sites (Cloudflare Worker) build, not by Vercel.
Merging to `main` does **not** update it; a publish does:

1. `git fetch` so the tip of `main` on GitHub is in your clone (any checkout works).
2. `node lct_app/sites/export-source.mjs /absolute/empty/dir`. It reads `refs/heads/main` from GitHub (not
   `origin`) and exports that commit itself, so local changes never ship; it refuses when GitHub cannot be
   read or the commit is not fetched. `--preview` exports your working tree and stamps it `preview`.
3. Publish that directory with the Sites tooling.
4. Verify: `curl -s https://threads.adityaarpitha.com/api/cloud/version` must report the tip of `main` with
   `"channel":"production"`. The page also carries `<meta name="lct-build">`.

All PRs target `main`; merge with merge commits (no squash), so merged branches stay ancestors.

**Vercel** (project `lct_app`, id `prj_XpoD0R7ciZiNU7Vjwz12LIMpAZix`, team `team_0bt8qOWPo2k6Qf0nDXJOE9dE`)
still auto-deploys `main` and previews every PR, but its production deployment sits behind Vercel
authentication and is not the public Site. Mechanics worth not re-deriving:

- **Auto-deploy is connected (GitHub).** Push/merge to `main` → Vercel production deploy (not the public domain); every PR → a preview deploy.
- **`rootDirectory` MUST be `lct_app`.** The React app is a subdir (Python backend sits at the repo root). Git builds run from the repo root, so without this set they fail (a fast ~5s "no package.json" error). Set via `PATCH /v9/projects/{id}` `{"rootDirectory":"lct_app"}`.
- **Manual CLI fallback runs from the REPO ROOT,** not `lct_app/` — because `rootDirectory=lct_app` is applied *within* the upload root, so deploying from `lct_app/` makes Vercel look for `lct_app/lct_app`. The `.vercel/` link normally lives in `lct_app/`; copy it to the repo root for a root deploy: `cp -r lct_app/.vercel ./.vercel && vercel deploy --prod --yes`. Remote builds use the project's prod `VITE_*` env (that's why CLI deploys still get prod config).
- **The custom domain no longer points at Vercel.** Until 2026-10-19 `threads.adityaarpitha.com` was a Vercel production alias; it is now the Sites build (responses carry `server: cloudflare`). Do not re-alias it to Vercel without a decision record.
- **CLI auth token** for raw REST API calls: `~/Library/Application Support/com.vercel.cli/auth.json` (`.token`).

## Backend (Asus) — restart + deploy

The Python backend does **not** deploy via Vercel (that's frontend-only). It runs on the **Asus** (`asus-strix-scar`, over Tailscale) as a hidden `uvicorn` on **:43181**, served to the tailnet at `https://asus-strix-scar.tail4741ad.ts.net`. **No `--reload`**, so backend code changes need a restart.

**Who runs it (verified live 2026-11-04):** IndrasNet's supervisor, `scripts/start_all.py --autostart` (TemporalCoordination repo, `grimoire/IndrasNet`), started by Windows Task Scheduler. Its `lct_backend` agent (enabled by `ENABLE_LCT_BACKEND=1`) runs `.venv\Scripts\python -m uvicorn lct_python_backend.backend:lct_app --host 0.0.0.0 --port 43181` from this repo's root and probes `GET /api/import/health` every 30 s. The live log is **`logs/backend.log`**. The `logs/lct_backend.manual.*.log` files are from the old manual launcher and have not been written since 2026-09-25.

**Supervisor limits** (from the copy of `start_all.py` synced to the Mac; re-check the Asus copy if it matters):
- When the backend exits, including when you stop it deliberately, the supervisor restarts it after a backoff. Each exit counts as a crash. The count resets only after 5 minutes with no exit, so after 5 exits without such a quiet gap it stops restarting `lct_backend`.
- Its startup probe allows **180 s**. If the new process fails to come up in that time (for example, the new code fails to import), the supervisor logs "restart failed" and **does not retry**. The backend then stays down.
- No SSH-safe way to bring the backend back after that has been verified yet. `logs/start_lct_backend.ps1` refuses elevated shells, and SSH sessions to the Asus are elevated. It works from a normal local terminal on the Asus; otherwise ask the owner.

**Check what is running:** `GET /api/version` needs no token. It reports `git_sha` (captured at process start, so a `git pull` without a restart does not change it), `git_dirty`, `canonical_python` (true when the repo's `.venv` serves :43181) and `pid`:
```bash
curl -s https://asus-strix-scar.tail4741ad.ts.net/api/version
```

**Restart the backend:**
1. Check `logs/backend.log` for import/STT work in the last few minutes (`[CHUNK]`, `[SEGMENT`, `[STT`, `POST /api/import`; ignore the `GET /api/import/health` probes). Stopping kills a running import without a graceful shutdown, so wait until it finishes.
2. Pre-flight: `.\.venv\Scripts\python -c "import lct_python_backend.backend"` from the repo root. The import does not connect to the database, and a failure here means the supervisor's restart would fail too (see limits above).
3. Stop the listener once and let the supervisor bring it back. It took about 12 s on 2026-11-04; allow up to 180 s and do **not** stop it again while it starts:
   ```powershell
   Get-NetTCPConnection -LocalPort 43181 -State Listen | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force }
   ```
4. Poll `/api/version` until the `pid` changes and `git_sha`, `git_dirty: false` and `canonical_python: true` are as expected.

**SSH from the Mac:** `ssh adity@asus-strix-scar "powershell -NoProfile -EncodedCommand <b64>"`. Since about December 2026 the Asus sshd offers only an ML-DSA host key and accepts only the ML-DSA login key, so this works only through the Mac's `~/.ssh/config` block `Host strix asus-strix-scar` (key `~/.ssh/id_mldsa44_strix`, `IdentitiesOnly yes`, `HostKeyAlgorithms` and `PubkeyAcceptedAlgorithms` set to `ssh-mldsa44-ed25519@openssh.com`). Without it ssh fails with "no matching host key type" or "Permission denied (publickey)". A bare `powershell -Command` mangles pipes and `$_`, so base64-encode the script as UTF-16LE. The tailnet link can degrade (DERP relay, dropped sessions). For a multi-step deploy, copy a script **under `logs/`** (gitignored, so the checkout stays clean) and start it detached (`Invoke-CimMethod Win32_Process -MethodName Create`), so a dropped session cannot stop it halfway. Have it log each step to a file under `logs/`.

**Full backend deploy** after merging a backend change to `main`:
1. Run `git status` on the Asus checkout; it tracks `main` and has been found dirty. Park any uncommitted edits on a pushed `wip/...` branch (never discard them), then `git switch main` and confirm `git status --porcelain` is empty.
2. `git -C "<repo>" pull --ff-only origin main`.
3. Run the pre-flight import (restart step 2) now, before touching the database.
4. If the change includes an Alembic migration: check `logs/backend.log` for running imports first (restart step 1), then from `lct_python_backend/`, `..\.venv\Scripts\python -m alembic upgrade head` (DB URL comes from `.env`).
5. Restart (above). Any frontend half auto-deploys via Vercel separately.

**Gotchas:** production Python is **3.9.21** (the Asus `.venv`), older than CI and the M5, so 3.10-only syntax passes CI and breaks on production. `from __future__ import annotations` makes `X | None` safe in plain code and tests, but FastAPI route signatures and Pydantic models evaluate their annotations at runtime, so use `Optional[X]` there. `start_services.ps1` is a *different* (dev) orchestrator: it starts a backend on **:43180** (`backend:app`, `--reload`) + IndrasNet. `AUTH_TOKEN` for authed calls is in `lct_python_backend/.env`.

## Design Context (frontend)

Strategic + visual design context for `lct_app/` lives in two root files (written via the `/impeccable` skill); read them before any UI work:

- `PRODUCT.md` — register (**product**, product-primary with one brand-adjacent surface: the public `.threads` opener), users (the author + close collaborators; a personal/research instrument), purpose, and the anti-references (NOT cluttered/dense-to-a-fault, NOT loud/gamified).
- `DESIGN.md` — the visual system (Stitch format). North Star **"The Scholar's Garden"**: warm paper ground (`#fdfdfb`→`#f4f2ee`), near-black ink (`#1e293b`), one **amber** accent (`#d97706`) held in reserve for provenance/CTAs, and a cool spectral hierarchy (teal→blue→indigo→purple→slate) reserved for graph meaning. Machine-readable token sidecar at `.impeccable/design.json`.

Five design principles guide UI work: (1) the graph is **calm** and never competes for attention (ADR-011); (2) **offer, never direct**; (3) **drill, don't dump** (highest tier first, detail on demand); (4) the map is **alive** — it accumulates and breathes; (5) everything is **traceable to the utterance**.

## Review by risk (owner decision, 2026-12-12)

Classify the whole change by its highest credible impact. Record the tier and
reason in the PR or work log. Reassess after material changes. If uncertain,
use high risk. A small diff or a docs filename alone does not make a change safe.

- **Low — applicable CI only.** Non-behavioral documentation, comments,
  formatting and additive tests that leave the checks intact. No separate AI review.
- **Medium — applicable CI and author self-review.** Routine fixes, UI work,
  bounded tuning and design proposals that do not activate high-risk behavior.
  Inspect the final diff and record the relevant behavior and failure checks.
  No second model is required.
- **High — applicable CI and independent review.** Privacy, consent, identity,
  credentials, authentication, authorization, data migrations or loss, changes
  to production deployment or rollback, autonomous actions and external effects.
  Use an eligible model family different from the primary author. Review the
  validated change, address material findings and review substantive fixes.
  If review is unavailable, hold that change and continue unrelated work.

This replaces blanket independent-review requirements. Keep stricter specific
privacy, security, scientific and repository checks. Existing limits on data
sharing, spending, merging, publishing and deployment still apply. A tier
alone never grants permission to merge or activate anything.

For an authorized low- or medium-risk merge, verify the target is `main`,
the PR is ready and mergeable and all applicable checks passed on the exact
head. Recheck the base, pin the head with `--match-head-commit` and use a
merge commit. If the target changes, reassess before merging.

## High-risk PR merge gate

Before merging a high-risk or uncertain PR, obtain adversarial review of
the exact PR target from an AI family different from the primary author.
Recording destinations, voice identity and consent are high risk even for
a one-line change.

External review sends bounded repository content to the chosen provider. The
operator grants the following standing authorization for this repository:

> Codex may send committed or uncommitted source diffs, PR metadata, tests, and
> technical documentation to Anthropic/Claude, xAI/Grok, or Google/Gemini
> solely for read-only independent code review, without requesting confirmation
> each time.

This standing authorization excludes credentials, `.env` files, tokens,
databases, recordings, transcripts, participant information, private review
reasoning, generated artifacts, and unrelated files. Reviewers may not modify
repositories, post comments, or trigger paid usage beyond existing
subscriptions/credits. Inspect the exact outbound packet before invocation and
fail closed when classification is uncertain. This paragraph satisfies the
operator-approval requirement for future reviews that remain inside these
boundaries; do not ask for duplicate content-sharing confirmation.

For high-risk changes use the repo-local scripts.

```powershell
.\scripts\review_pr_with_independent_ai.ps1 <PR_NUMBER_OR_URL> -Provider grok -FailOnFindings
.\scripts\merge_pr_after_ai_review.ps1 <PR_NUMBER_OR_URL> -Provider grok -Method merge -ConfirmMerge
```

Rules:

- If the independent reviewer reports findings, fails, or returns an unrecognized review schema,
  stop and ask the human for review instead of merging.
- Record the reviewer provider/family and exact PR head SHA in the review artifact.
- Provider-specific compatibility scripts may remain, but they do not change the
  family-independence requirement.
- This gate does not replace CI, tests, or the human approval requirement for
  shared-state writes. It is an additional pre-merge review step.
