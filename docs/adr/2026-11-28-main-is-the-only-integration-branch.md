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

- 82 remote branches; 57 of them carry no unmerged work.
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
2. The production Site is published only from a clean checkout of the current tip of `main`, through
   `node lct_app/sites/export-source.mjs <absolute empty directory>`. The export refuses a dirty tree
   (changes under `lct_app/`), any commit other than the tip of `main` read live from GitHub, and an
   unreachable remote. `--preview` exports any commit but stamps it `preview`.
3. Every Site build carries its commit. `GET /api/cloud/version` returns `{ sha, branch, channel, dirty,
   exportedAt }`, and the page carries `<meta name="lct-build" content="<sha> <channel>">`. After a
   publish, the publisher checks that `/api/cloud/version` reports the tip of `main` with channel
   `production`. "What is live" is that one read.
4. Merge with merge commits, not squash or rebase, so a merged branch stays an ancestor of `main` and
   cannot look unmerged later. Delete head branches after merge.
5. The append-only ledgers (`docs/WORKLOG.md`, `ISSUES.md`) use git's built-in `union` merge driver until
   a one-file-per-entry design is chosen (TemporalCoordination's ADR-101, PR #555, is the candidate).
6. CI enforces it: Sites CI runs on `main`, and a check fails any PR whose base is not `main`.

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
  `codex/*` Sites lines, and prune the branches with no unmerged work.
- Vercel production (built from `main`, behind Vercel authentication) is no longer the public Site:
  keep it as a private preview or retire it. `post-deploy-smoke.yml` currently tests `main`'s spec
  against a build it did not produce.
- `#267` (start recording directly, no consent dialog) conflicts with work that changes that dialog. It
  is a product decision, left out of the consolidation.

## Consequences

- A Site can no longer go live from an unmerged branch without saying so: a preview export is stamped.
- `/api/cloud/version` gives every session and every check the same answer about what is live.
- Review in one month (2026-12-28): count branches with unique work, compare `/api/cloud/version` with the
  tip of `main`, and check whether any PR targeted a non-`main` base.

## Related

- PR #238 (2026-11-09 consolidation), PR #261 (`integ/sites-combined` into `main`), PR #264, PR #267.
- `docs/plans/2026-08-30-inactive-branch-consolidation.md`.
- `lct_app/tests/intent/site-release-provenance.md`.
