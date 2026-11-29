# main is the only integration branch, and the Site is published only from main

- **Date:** 2026-11-28
- **Status:** Proposed. Accepted when the consolidation PR that adds this record merges (the owner asked
  for the consolidation on 2026-11-28).
- **Group:** delivery

## Issue

On 2026-10-19 the public domain `threads.adityaarpitha.com` moved from the Vercel build of `main` to a
Sites (Cloudflare Worker) build that is published by hand from an export of whatever working tree the
publishing session has. The written rule ("merging to `main` ships to production", AGENTS.md) silently
stopped being true, and no git ref decided what shipped. Each agent lane then treated its own branch as
the integration home: `codex/lct-sites-serverless`, then `codex/lct-inference-choice`, then
`integ/sites-combined` and `codex/anthropic-sites` at the same time.

Measured on 2026-11-28:

- 82 remote branches. Many carry no unmerged work, but the count depends on the definition (the
  2026-11-28 reviews got 29 to 57 under different definitions), so it is re-derived before any prune.
- Two lines called "latest": `integ/sites-combined` (110 commits ahead of `main`) and
  `codex/anthropic-sites` (merged nowhere), plus about 600 lines of tested work never committed.
- The live Site's client JS was byte-identical to a build of `158e0ca2` (27 Nov), 41 commits behind its
  branch. Nothing recorded which commit was published; finding it took rebuilding bundles.
- PRs #264 (YouTube import) and #267 (recording screen) were merged into a branch that had already been
  merged, so their code reached neither `main` nor the Site.
- A one-off consolidation (PR #238, 2026-11-09, "one canonical source branch") fixed the split once. It
  came back within two weeks because nothing structural changed.
- 36 of 37 conflicting trial merges conflicted on `docs/WORKLOG.md` or `ISSUES.md`.

## Decision

1. `main` is the only integration branch. Every PR targets `main`. No `integ/*` or lane branch is an
   integration home; a long-lived feature line merges into `main` through review.
2. The production Site is built only from the tip of `main` as GitHub has it, through
   `node lct_app/sites/export-source.mjs <absolute empty directory>`. The export reads `refs/heads/main`
   from `https://github.com/anantham/live_conversational_threads.git` (not `origin`, and only that exact
   ref), requires that commit in the local clone, and builds the export from the commit itself
   (`git archive`), whatever is checked out. Uncommitted, untracked or ignored files cannot reach
   production, and the stamp matches the content by construction. It refuses when GitHub cannot be read
   or the commit has not been fetched. `--preview` exports the working tree and stamps it `preview`.
3. Every Site build carries its commit. `GET /api/cloud/version` returns `{ sha, branch, channel, dirty,
   exportedAt }`, and the page carries `<meta name="lct-build" content="<sha> <channel>">`. After a
   publish, the publisher checks that `/api/cloud/version` reports the tip of `main` with channel
   `production`. "What is live" is that one read.
4. Merge with merge commits, not squash or rebase, so a merged branch stays an ancestor of `main` and
   cannot look unmerged later. Delete head branches after merge.
5. The append-only work log (`docs/WORKLOG.md`) uses git's built-in `union` merge driver until a
   one-file-per-entry design is chosen (TemporalCoordination's ADR-101, PR #555, is the candidate).
   `ISSUES.md` does not: its entries get status lines edited in place, and union would silently keep two
   contradictory copies of one entry.
6. CI flags it: Sites CI runs on `main`, and `pr-base.yml` fails a PR whose base is not `main`. That check
   runs only for PRs whose branches contain it and does not by itself block a merge, so the enforcement is
   a GitHub ruleset (owner action below) plus retiring the lane branches.

## Positions considered

- **Keep an integration branch and merge it into `main` periodically.** Rejected: `main` never received
  the work (the umbrella PR #261 sat in draft while its reviewed head went stale), and the split recurred.
- **Publish the Site from the integration branch instead of `main`.** Rejected: two sources of truth
  remain; `main` is the default branch and the target of CI, Vercel and the scheduled workflows.
- **Publish from CI on every push to `main`.** Preferred eventually. Not chosen now because it is unknown
  whether the Sites deployment can run without an interactive session. The export guard gives the same
  invariant for a manual publish.
- **Chosen:** `main` plus a guarded export plus a build stamp, so the invariant is checked by the tool and
  observable on the live Site, not remembered by each session.

## Implications and owner actions

These need the owner because they change GitHub settings or shared state:

- Repository settings: allow merge commits only (turn off squash and rebase merging), delete head branches
  automatically, and require the Sites CI and PR-base checks on `main`.
- After the consolidation merges: retarget open PRs to `main`, retire `integ/sites-combined` and the
  `codex/*` Sites lines, and prune only branches with no commits outside `main`
  (`git rev-list --count origin/<branch> --not origin/main` is 0), from a list with tip SHAs re-derived at
  that time. A PR shown as merged is not evidence: #264 and #267 were "merged" and never reached `main`.
- Vercel production (built from `main`; on 2026-11-28 an unauthenticated request to its production URL
  answered 302 to `vercel.com/sso-api`) is no longer the public Site:
  keep it as a private preview or retire it. `post-deploy-smoke.yml` currently tests `main`'s spec
  against a build it did not produce.
- `#267` (start recording directly, no consent dialog) conflicts with work that changes that dialog. It
  is a product decision, left out of the consolidation.

## Consequences

- A Site published through the export reports its commit and channel at `/api/cloud/version`, and a
  production export can only contain the tip of `main`. A publish that bypasses the export (hand-edited
  files, another tool) is not covered; the version endpoint then still shows what was claimed.
- `/api/cloud/version` gives every session and every check the same answer about what is live.
- Review in one month (2026-12-28): count branches with unique work, compare `/api/cloud/version` with the
  tip of `main`, and check whether any PR targeted a non-`main` base.

## Related

- PR #238 (2026-11-09 consolidation), PR #261 (`integ/sites-combined` into `main`), PR #264, PR #267.
- `docs/plans/2026-08-30-inactive-branch-consolidation.md`.
- `lct_app/tests/intent/site-release-provenance.md`.
