# Independent review gate

`scripts/review_gate` sends a pull request's diff to one model from a different family than its author and records
the verdict. It implements the review rule in `AGENTS.md`; it does not replace CI or the owner's decision to merge.
Python 3.9+, standard library only. The older PowerShell scripts still work and are unchanged.

```bash
python3 scripts/review_gate plan   --author claude
python3 scripts/review_gate review 293 --author claude
python3 scripts/review_gate check  293 --author claude
python3 scripts/review_gate merge  293 --author claude --confirm-merge
```

Exit codes: 0 passed, 2 refused or stale, 3 invalid review, 4 findings, 5 nobody available.

## How it chooses

1. `reviewers.json` lists the reviewers in order. One is skipped if the owner has not approved that recipient, or if it
   shares a family with `--author` or with any family named in the PR's `Co-Authored-By` trailers.
2. Code Angel says who has quota. A reviewer at zero until a known reset is skipped; one under 5% goes last; unknown
   counts as available. An unreachable ledger changes nothing except the order.
3. A tiny prompt without code checks that the reviewer answers now.
4. Only a reviewer that gave no verdict because it was unavailable is followed by the next one. Findings, a malformed
   reply or a crash stop the gate, and the same commit cannot be sent again to find someone who approves.
5. If nobody can review, it blocks and prints the known resets.

## What is sent

The diff with 40 lines of context, from git objects, in an empty folder. Nothing is sent if the diff looks like it
holds an email address, key, token, home folder, a private file type, a binary, or a term from this machine's private
list, or if it is over 400 kB. Working notes (`ISSUES.md`, `docs/WORKLOG.md`, `docs/TECH_DEBT.md`, `docs/reviews/`,
`.agent-reviews/`, `.impeccable/`) are left out and listed in the receipt. OpenCode runs with the owner's `CLAUDE.md`
import switched off.

## What counts as a pass

A JSON reply to a one-time code with no findings. The receipt, exact prompt and reply are kept in the shared git
folder (`.git/review-gate/`). `check` rebuilds the diff and prompt and compares them, so a new commit needs a new
review while unrelated commits on `main` do not. The gate refuses to run unless its own files match `origin/main`, so
a PR cannot change the rules it is judged by. `--advisory` asks the advisory models; that never passes the gate.

## Setup

`~/.config/review-gate/config.json` (not in this public repository):

```json
{"code_angel_url": "http://<host>:<port>/api/coding-usage/summary?days=1", "private_terms": []}
```

## Limits

- It guards against mistakes, not against someone with write access to the machine, who could forge a receipt.
- Pattern checks cannot recognise every private text. Names need `private_terms`.
- Only the diff is sent, so a defect that depends on unchanged code further than 40 lines away can be missed.
- A finding that turns out to be wrong has no override here: the owner decides and merges on GitHub.
- Claude is not in the list, so a Codex-authored PR can use Gemini or Grok only.
- Code Angel does not track OpenCode, and cannot say which account a client is signed in to.
- `merge` creates a merge commit, after a pass, green checks and an unmoved head.
