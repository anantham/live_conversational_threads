"""Independent review gate for pull requests into main. See docs/REVIEW_GATE.md.

  python3 scripts/review_gate plan   --author claude
  python3 scripts/review_gate review 293 --author claude
  python3 scripts/review_gate check  293 --author claude
  python3 scripts/review_gate merge  293 --author claude --confirm-merge
Exit: 0 passed, 2 refused or stale, 3 invalid review, 4 findings, 5 no reviewer available.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import secrets
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import clients  # noqa: E402
import ledger  # noqa: E402
import packet as packets  # noqa: E402
import policy as policies  # noqa: E402

REFUSED, INVALID, FINDINGS, NOBODY = 2, 3, 4, 5
HERE = Path(__file__).resolve().parent


class Stop(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code


def sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def gh(*args: str) -> str:
    done = subprocess.run(["gh", *args], capture_output=True, text=True)
    if done.returncode != 0:
        raise Stop(REFUSED, f"gh {' '.join(args[:2])} failed (exit {done.returncode}): {(done.stderr or done.stdout).strip()[:300]}")
    return done.stdout


def identity(number: int) -> dict:
    pr = json.loads(gh("pr", "view", str(number), "--json", "number,state,baseRefName,headRefOid"))
    if pr["number"] != number or pr["state"] != "OPEN" or pr["baseRefName"] != "main":
        raise Stop(REFUSED, "the gate only covers open pull requests into main")
    return pr


def receipts_dir() -> Path:
    # In the shared git folder, so another worktree cannot start with a clean record of this commit.
    return Path(packets.git("rev-parse", "--path-format=absolute", "--git-common-dir").strip()) / "review-gate"


def require_gate_from_main(main: str) -> None:
    """A PR must not be judged by gate code or a reviewer list that it changed itself."""
    prefix = "scripts/review_gate/"
    wanted = {name for name in packets.git("ls-tree", "--name-only", main, prefix).split("\n") if name}
    mine = {prefix + p.name for p in HERE.iterdir() if p.suffix in (".py", ".json")}
    if not wanted or wanted != mine or any(
            packets.git("show", f"{main}:{name}") != (HERE / Path(name).name).read_bytes().decode("utf-8") for name in wanted):
        raise Stop(REFUSED, "run the gate from a checkout whose scripts/review_gate matches origin/main")


def prepare(number: int, author: str, settings: dict, config: dict):
    pr = identity(number)
    packets.git("fetch", "-q", "origin", "refs/heads/main")
    pr["main"] = packets.git("rev-parse", "FETCH_HEAD").strip()  # GitHub's baseRefOid can lag behind main
    require_gate_from_main(pr["main"])
    packets.git("fetch", "-q", "origin", f"refs/pull/{number}/head")
    if packets.git("rev-parse", "FETCH_HEAD").strip() != pr["headRefOid"]:
        raise Stop(REFUSED, "the PR moved while it was being read; run it again")
    packet = packets.build_packet(pr["main"], pr["headRefOid"], config.get("private_terms", []),
                                  settings["max_packet_bytes"])
    trailers = packets.git("log", "--format=%(trailers:key=Co-Authored-By)", f"{packet['merge_base']}..{pr['headRefOid']}")
    families = {policies.AUTHOR_FAMILIES[author]} | policies.families_in_trailers(trailers)
    return pr, packet, families


def ranked(settings: dict, config: dict, families: set):
    """Every reviewer with the reason it is skipped, in the order they would be tried."""
    accounts, problem = ledger.fetch_accounts(config.get("code_angel_url"))
    rows = []
    for reviewer in settings["reviewers"]:
        state = ledger.quota(accounts, reviewer, settings)
        skip = policies.refusal(reviewer, families)
        if not skip and state["state"] == "capped":
            skip = f"no quota until {state['resets_at']}"
        rows.append((reviewer, state, skip))
    rows.sort(key=lambda row: (row[0]["role"] != "gate", row[1]["state"] == "low"))  # stable: file order otherwise
    return rows, problem


def describe(rows, problem) -> str:
    lines = [problem] if problem else []
    for reviewer, state, skip in rows:
        room = "quota unknown" if state["headroom"] is None else f"{state['headroom']:.0f}% left"
        lines.append(f"  {reviewer['id']:<14} {reviewer['model']:<26} {reviewer['role']:<9} {room:<14} {'skip: ' + skip if skip else 'try'}")
    return "\n".join(lines)


def receipts(number: int, head: str):
    found = []
    for path in sorted(receipts_dir().glob(f"{number}-{head}-*.json")):
        try:
            found.append((path, json.loads(path.read_text(encoding="utf-8"))))
        except ValueError:
            raise Stop(REFUSED, f"unreadable receipt {path}; a person must look at it")
    return found


def review(args, settings, config) -> int:
    pr, packet, families = prepare(args.pr, args.author, settings, config)
    head = pr["headRefOid"]
    for path, old in receipts(args.pr, head):
        if old["role"] == "gate" and old["outcome"] != "pass":
            # Asking again until somebody approves would make the gate meaningless.
            raise Stop(FINDINGS if old["outcome"] == "findings" else INVALID,
                       f"this commit already has a {old['outcome']} review: {path}. Fix it, or ask the owner.")
        if old["role"] == "gate" and not args.advisory:
            print(f"This commit already passed: {path}. Use check.")
            return 0
    rows, problem = ranked(settings, config, families)
    print(describe(rows, problem))
    wanted = "advisory" if args.advisory else "gate"
    tried = []
    for reviewer, _, skip in rows:
        if skip or reviewer["role"] != wanted:
            continue
        why = clients.probe(reviewer, "ok-" + secrets.token_hex(6))
        if why:
            tried.append(f"{reviewer['id']}: {why}")
            continue
        nonce = "REVIEW-" + secrets.token_hex(12)
        prompt = packets.prompt_for(packet["diff"], args.pr, head, nonce)
        print(f"Asking {reviewer['id']} ({reviewer['model']}), {len(prompt.encode())} bytes, sha256 {sha(prompt)[:12]}...")
        reply = clients.ask(reviewer, prompt, args.timeout * 60)
        if reply["status"] == "unavailable":  # it gave no verdict, so nothing is hidden by asking the next one
            tried.append(f"{reviewer['id']}: {reply['detail']}")
            continue
        verdict = clients.parse_verdict(reply["text"], nonce) if reply["status"] == "answered" else None
        outcome = verdict["verdict"] if verdict else "invalid"
        path = write_receipt(args.pr, pr, packet, families, reviewer, outcome, prompt, nonce, reply, verdict)
        print(f"{outcome.upper()}: {path}")
        for item in (verdict or {}).get("findings", []):
            print(f"  - {json.dumps(item, ensure_ascii=False)}")
        if wanted == "advisory":
            print("Advisory only: this does not pass the gate.")
        return {"pass": 0, "findings": FINDINGS, "invalid": INVALID}[outcome]
    resets = [f"{r['id']} {s['resets_at']}" for r, s, skip in rows
              if s["state"] == "capped" and not policies.refusal(r, families)]
    raise Stop(NOBODY, "no reviewer is available. " + "; ".join(tried + (["resets: " + ", ".join(resets)] if resets else [])))


def write_receipt(number, pr, packet, families, reviewer, outcome, prompt, nonce, reply, verdict) -> Path:
    folder = receipts_dir()
    folder.mkdir(parents=True, exist_ok=True)
    now = datetime.now(timezone.utc)
    stem = f"{number}-{pr['headRefOid']}-{now:%Y%m%dT%H%M%S}-{secrets.token_hex(3)}"
    (folder / f"{stem}.prompt.md").write_text(prompt, encoding="utf-8")
    (folder / f"{stem}.reply.txt").write_text(reply["text"] or reply["detail"], encoding="utf-8")
    body = {"schema": 1, "pr": number, "head": pr["headRefOid"], "base": pr["main"],
            "merge_base": packet["merge_base"], "reviewer": reviewer["id"], "family": reviewer["family"],
            "client": reviewer["client"], "model": reviewer["model"], "role": reviewer["role"],
            "author_families": sorted(families), "files": packet["files"], "excluded": packet["excluded"],
            "diff_sha256": sha(packet["diff"]), "prompt_sha256": sha(prompt), "nonce": nonce,
            "reviewed_at": now.isoformat(), "outcome": outcome, "findings": (verdict or {}).get("findings")}
    path = folder / f"{stem}.json"
    # Write then rename: an interrupted write must not leave half a receipt.
    part = path.with_suffix(".part")
    part.write_text(json.dumps(body, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(part, path)
    return path


def check(args, settings, config):
    """The PR as it is now has a passing gate review of exactly this diff, by a reviewer still allowed today."""
    pr, packet, families = prepare(args.pr, args.author, settings, config)
    found = [(p, r) for p, r in receipts(args.pr, pr["headRefOid"]) if r["role"] == "gate"]
    if not found:
        raise Stop(REFUSED, f"no gate review of {pr['headRefOid'][:12]}")
    for path, old in found:
        if old["outcome"] != "pass":
            raise Stop(FINDINGS if old["outcome"] == "findings" else INVALID, f"{path} is {old['outcome']}")
        reviewer = next((r for r in settings["reviewers"] if r["id"] == old["reviewer"]), None)
        if not reviewer or reviewer["role"] != "gate" or any(reviewer[k] != old[k] for k in ("family", "client", "model")):
            raise Stop(REFUSED, f"{path}: that reviewer is no longer configured")
        why = policies.refusal(reviewer, families)
        if why:
            raise Stop(REFUSED, f"{path}: {why}")
        if old["pr"] != args.pr or old["head"] != pr["headRefOid"]:
            raise Stop(REFUSED, f"{path} is for another commit")
        prompt = packets.prompt_for(packet["diff"], args.pr, pr["headRefOid"], old["nonce"])
        reply = path.with_name(path.stem + ".reply.txt")
        answer = clients.parse_verdict(reply.read_text(encoding="utf-8"), old["nonce"]) if reply.exists() else None
        if old["prompt_sha256"] != sha(prompt) or not answer or answer["verdict"] != "pass":
            raise Stop(REFUSED, f"{path} no longer matches this diff, its prompt or its reply; a person must look")
    print(f"PASSED: {found[-1][0]} ({found[-1][1]['model']}) at {pr['headRefOid']}")
    return pr


def merge(args, settings, config) -> int:
    if not args.confirm_merge:
        raise Stop(REFUSED, "merging main ships production: the owner must say so, then pass --confirm-merge")
    before = check(args, settings, config)
    gh("pr", "checks", str(args.pr))  # exits non-zero for failed, pending or missing checks
    after = identity(args.pr)
    if after["headRefOid"] != before["headRefOid"]:
        raise Stop(REFUSED, "the PR moved while checking; run it again")
    gh("pr", "merge", str(args.pr), "--merge", "--match-head-commit", before["headRefOid"])
    print(f"Merged {args.pr} at {before['headRefOid']}")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="review_gate", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=["plan", "review", "check", "merge"])
    parser.add_argument("pr", nargs="?", type=int)
    parser.add_argument("--author", required=True, choices=sorted(policies.AUTHOR_FAMILIES),
                        help="who wrote the change; families named in commit trailers are added")
    parser.add_argument("--advisory", action="store_true", help="ask an advisory reviewer; never passes the gate")
    parser.add_argument("--timeout", type=int, default=15, help="minutes")
    parser.add_argument("--confirm-merge", action="store_true")
    args = parser.parse_args(argv)
    try:
        os.chdir(packets.git("rev-parse", "--show-toplevel").strip())
        settings, config = policies.load_policy(), ledger.load_config()
        if args.action == "plan":
            rows, problem = ranked(settings, config, {policies.AUTHOR_FAMILIES[args.author]})
            print(describe(rows, problem))
            return 0
        if not args.pr:
            raise Stop(REFUSED, "a pull request number is required")
        if args.action == "check":
            check(args, settings, config)
            return 0
        return {"review": review, "merge": merge}[args.action](args, settings, config)
    except Stop as stop:
        print(f"BLOCKED: {stop}", file=sys.stderr)
        return stop.code
    except (packets.PacketRefused, policies.PolicyError, KeyError, TypeError, ValueError, OSError) as error:
        print(f"BLOCKED: {type(error).__name__}: {error}", file=sys.stderr)
        return REFUSED


if __name__ == "__main__":
    sys.exit(main())
