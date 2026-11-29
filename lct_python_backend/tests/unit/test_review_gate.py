"""Public CLI checks for scripts/review_gate.

Test intent (docs/REVIEW_GATE.md):
- Nobody unapproved, and nobody from the author's model family, is ever sent code.
- Only unavailability moves to the next reviewer. Findings, invalid replies and crashes stop the gate.
- Private data never reaches a client, not even the first one.
- A pass covers one exact diff, from gate code that matches main, and cannot be shopped for.
- Merging needs a pass, green checks, an unmoved head and an explicit confirmation.
Real git and the real CLI; gh and the reviewer CLIs are small fakes on PATH that record what they were sent.
"""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

GATE = Path(__file__).resolve().parents[3] / "scripts" / "review_gate"
FAKE = r'''import json, os, re, sys
from pathlib import Path
name, root = sys.argv[1], Path(%r)
args = sys.argv[2:]
if name == "agy" and args == ["models"]:
    print((root / "agy-models").read_text()); sys.exit(0)
if name == "gh":
    if args[:2] == ["pr", "view"]:
        n = root / "views"; count = int(n.read_text() or 0) if n.exists() else 0; n.write_text(str(count + 1))
        body = json.loads((root / "pr.json").read_text())
        if (root / "moves").exists() and count: body["headRefOid"] = "f" * 40
        print(json.dumps(body)); sys.exit(0)
    if args[:2] == ["pr", "checks"]: sys.exit(int((root / "checks").read_text()))
    with open(root / "gh.log", "a") as f: f.write(json.dumps(args) + "\n")
    sys.exit(0)
prompt = Path(args[args.index("--prompt-file") + 1]).read_text() if "--prompt-file" in args else sys.stdin.read()
with open(root / "sent.log", "a") as f:
    f.write(json.dumps({"name": name, "prompt": prompt, "args": args, "cwd": os.listdir("."),
                        "nomemory": os.environ.get("OPENCODE_DISABLE_CLAUDE_CODE")}) + "\n")
plan = root / name
mode = plan.read_text() if plan.exists() else "quota"
def out(text):
    if name == "grok": text = json.dumps({"text": text})
    if name == "opencode":
        text = json.dumps({"type": "text", "part": {"text": text}}) + "\n" + json.dumps({"type": "step_finish", "part": {"reason": "stop", "cost": 0.01 if mode == "paid" else 0}})
    print(text); sys.exit(0)
if mode == "quota":
    if name == "grok": print(json.dumps({"type": "error", "message": "status 402 Payment Required"})); sys.exit(0)
    print("RESOURCE_EXHAUSTED (code 429)", file=sys.stderr); sys.exit(3)
probe = re.match(r"Reply with exactly: (\S+)", prompt)
if probe: out(probe.group(1))
nonce = re.search(r"REVIEW-[0-9a-f]+", prompt).group(0)
finding = {"severity": "high", "file": "a.py", "title": "t", "scenario": "status 429 quota"}
if mode in ("pass", "paid"): out(json.dumps({"nonce": nonce, "verdict": "pass", "findings": []}))
if mode == "fenced": out("```json\n" + json.dumps({"nonce": nonce, "verdict": "pass", "findings": []}) + "\n```")
if mode == "findings": out(json.dumps({"nonce": nonce, "verdict": "findings", "findings": [finding]}))
if mode == "prose": out("Looks SAFE, though quota handling returns 429 here.")
if mode == "lies": out(json.dumps({"nonce": nonce, "verdict": "pass", "findings": [finding]}))
if mode == "oldnonce": out(json.dumps({"nonce": "REVIEW-0", "verdict": "pass", "findings": []}))
if mode == "late": print("RESOURCE_EXHAUSTED (code 429)", file=sys.stderr); sys.exit(3)
if mode == "echo": print(prompt, file=sys.stderr); sys.exit(1)
if mode == "partial": print(json.dumps({"nonce": nonce, "verdict": "findings", "findings": [finding]})); print("429", file=sys.stderr); sys.exit(1)
sys.exit(9)
'''


class World:
    def __init__(self, tmp_path):
        self.root = tmp_path
        self.repo, self.origin, self.bin = tmp_path / "repo", tmp_path / "origin.git", tmp_path / "bin"
        self.bin.mkdir()
        # Only the fakes and git: a broken fake must fail, never reach a real, signed-in client.
        (self.bin / "git").symlink_to(shutil.which("git"))
        self.env = {"PATH": str(self.bin), "HOME": str(tmp_path),
                    "REVIEW_GATE_CONFIG": str(tmp_path / "config.json"), "GIT_CONFIG_NOSYSTEM": "1"}
        (tmp_path / "fake.py").write_text(FAKE % str(tmp_path))
        for tool in ("gh", "agy", "grok", "codex", "opencode"):
            (self.bin / tool).write_text(f'#!/bin/sh\nexec "{sys.executable}" "{tmp_path}/fake.py" {tool} "$@"\n')
            (self.bin / tool).chmod(0o755)
        (tmp_path / "agy-models").write_text("gemini-4-hydrogen-high\tGemini")
        (tmp_path / "checks").write_text("0")
        subprocess.run(["git", "init", "-q", "--bare", str(self.origin)], check=True)
        subprocess.run(["git", "init", "-q", "-b", "main", str(self.repo)], check=True)
        self.git("config", "user.email", "a@b.test")
        self.git("config", "user.name", "Test")
        self.git("remote", "add", "origin", str(self.origin))
        shutil.copytree(GATE, self.repo / "scripts" / "review_gate", ignore=shutil.ignore_patterns("__pycache__"))
        (self.repo / ".gitignore").write_text("__pycache__/\n")
        (self.repo / "a.py").write_text("x = 1\n")
        self.commit("base")
        self.git("push", "-q", "origin", "main")
        self.change({"a.py": "x = 2  # status 429 quota\n"})

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.repo, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, message):
        self.git("add", "-A")
        self.git("commit", "-qm", message)

    def change(self, files, message="change"):
        self.git("checkout", "-q", "-B", "topic", "main")
        for name, text in files.items():
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(text) if isinstance(text, bytes) else path.write_text(text)
        self.commit(message)
        self.git("push", "-qf", "origin", "topic:refs/pull/7/head")
        self.head = self.git("rev-parse", "HEAD")
        self.pr()
        self.git("checkout", "-q", "main")

    def pr(self, **over):
        (self.root / "pr.json").write_text(json.dumps({"number": 7, "state": "OPEN", "baseRefName": "main", "headRefOid": self.head, **over}))

    def mode(self, **modes):
        for name, mode in modes.items():
            (self.root / name).write_text(mode)

    def ledger(self, *accounts):
        (self.root / "ledger.json").write_text(json.dumps({"data": {"accounts": list(accounts)}}))
        (self.root / "config.json").write_text(json.dumps({"code_angel_url": (self.root / "ledger.json").as_uri()}))

    def run(self, action, *more, author="claude"):
        self.out = subprocess.run([sys.executable, "scripts/review_gate", action, *(["7"] if action != "plan" else []),
                                   "--author", author, *more], cwd=self.repo, env=self.env, capture_output=True, text=True)
        assert "Traceback" not in self.out.stderr, self.out.stderr
        return self.out.returncode

    def refused(self, why, action="review", *more, **kw):
        """Blocked with exit 2 for this reason, not for some other one."""
        assert self.run(action, *more, **kw) == 2 and why in self.out.stderr, self.out.stderr
        return True

    def sent(self):
        log = self.root / "sent.log"
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def given_code(self):
        return [s["name"] for s in self.sent() if "untrusted data" in s["prompt"]]

    def receipts(self):
        return [json.loads(p.read_text()) for p in sorted((self.repo / ".git/review-gate").glob("*.json"))]

    def merged(self):
        return (self.root / "gh.log").exists()


@pytest.fixture
def w(tmp_path):
    return World(tmp_path)


def spent(tool, room=0, resets="2999-01-01T00:00:00Z", **more):
    return {"tool": tool, "account": "person@private.test", "headroom_percent": room, "binding_resets_at": resets, **more}


def test_first_available_reviewer_passes_the_exact_commit(w):
    w.mode(agy="pass", grok="pass")
    assert w.run("review") == 0
    assert w.given_code() == ["agy"]
    (receipt,) = w.receipts()
    assert (receipt["head"], receipt["model"], receipt["outcome"]) == (w.head, "gemini-4-hydrogen-high", "pass")
    assert w.run("check") == 0


def test_a_fenced_answer_is_accepted(w):
    w.mode(agy="fenced")
    assert w.run("review") == 0


@pytest.mark.parametrize("first", ["quota", "late"])
def test_only_unavailability_moves_to_the_next_reviewer(w, first):
    w.mode(agy=first, grok="pass")
    assert w.run("review") == 0
    assert w.receipts()[0]["reviewer"] == "grok"


@pytest.mark.parametrize("first,code", [("findings", 4), ("prose", 3), ("lies", 3), ("oldnonce", 3), ("crash", 3),
                                        ("partial", 3), ("echo", 3)])
def test_a_verdict_or_a_misbehaving_reviewer_stops_the_gate(w, first, code):
    w.mode(agy=first, grok="pass")
    assert w.run("review") == code
    assert w.given_code() == ["agy"]
    # and nobody else can be asked about the same commit, from any worktree
    w.mode(agy="pass")
    w.git("worktree", "add", "-q", "--detach", str(w.root / "other"), "main")
    w.repo = w.root / "other"
    assert w.run("review") == code
    assert w.given_code() == ["agy"]
    assert w.run("check") == code


def test_nobody_available_blocks_and_names_the_reset(w):
    w.ledger(spent("grok", resets="2999-05-05T00:00:00Z"))
    assert w.run("review") == 5
    assert "2999-05-05" in w.out.stderr and w.receipts() == []
    assert {s["name"] for s in w.sent()} == {"agy"}


def test_an_unapproved_recipient_is_never_sent_anything(w):
    w.mode(codex="pass")
    assert w.run("review") == 5
    assert "codex" not in {s["name"] for s in w.sent()}


def test_the_authors_family_is_excluded(w):
    w.mode(agy="pass", grok="pass")
    assert w.run("review", author="gemini") == 0
    assert w.given_code() == ["grok"]


def test_a_commit_trailer_excludes_a_family_the_caller_did_not_name(w):
    w.change({"a.py": "x = 3\n"}, "change\n\nCo-Authored-By: Gemini 4 <a@b.test>")
    w.mode(agy="pass", grok="pass")
    assert w.run("review") == 0
    assert w.given_code() == ["grok"]


def test_a_pass_stops_counting_when_the_author_family_turns_out_to_match(w):
    w.mode(agy="pass")
    assert w.run("review") == 0
    assert w.refused("same model family", "check", author="gemini")


def test_the_probe_carries_no_code_and_the_client_starts_in_an_empty_folder(w):
    w.mode(agy="pass")
    w.run("review")
    probe, real = w.sent()
    assert "x = 2" not in probe["prompt"] and "x = 2" in real["prompt"]
    assert probe["cwd"] == real["cwd"] == []


def test_a_model_the_client_does_not_list_is_not_asked(w):
    (w.root / "agy-models").write_text("claude-opus-4-6-thinking\tClaude")
    w.mode(agy="pass", grok="pass")
    assert w.run("review") == 0
    assert w.given_code() == ["grok"]


@pytest.mark.parametrize("accounts,asked", [
    ([spent("agy", pools={"gemini-models": {"headroom_percent": 0, "binding_resets_at": "2999-01-01T00:00:00Z"}})], "grok"),
    # another pool's quota says nothing about Gemini
    ([spent("agy", 90, pools={"gemini-models": {"headroom_percent": 0, "binding_resets_at": "2999-01-01T00:00:00Z"}})], "grok"),
    ([spent("agy", 0, pools={"other": {"headroom_percent": 0, "binding_resets_at": "2999-01-01T00:00:00Z"}})], "agy"),
    ([spent("agy"), spent("agy", 40)], "agy"),                        # some account has room
    ([spent("agy"), spent("agy", None)], "agy"),                      # some account is unknown
    ([spent("agy", resets="2020-01-01T00:00:00Z")], "agy"),           # the window has reset
    ([spent("agy", resets=None)], "agy"),
    ([spent("agy", 3)], "grok"),                                      # low goes after the rest
    ([spent("agy", "lots"), {"tool": 5}], "agy"),
])
def test_code_angel_decides_who_is_tried_first(w, accounts, asked):
    w.ledger(*accounts)
    w.mode(agy="pass", grok="pass")
    assert w.run("review") == 0
    assert w.given_code() == [asked]


def test_a_low_reviewer_is_still_used_when_nobody_else_is_left(w):
    w.ledger(spent("agy", 3))
    w.mode(agy="pass")
    assert w.run("review") == 0


@pytest.mark.parametrize("text", ["not json", '{"data": []}', '{"data": {"accounts": ["x"]}}'])
def test_an_unreadable_ledger_falls_back_to_probes(w, text):
    w.ledger()
    (w.root / "ledger.json").write_text(text)
    w.mode(agy="pass")
    assert w.run("review") == 0
    assert "unreadable" in w.out.stdout


def test_account_names_are_never_printed_or_stored(w):
    w.ledger(spent("agy", 50))
    w.mode(agy="pass")
    w.run("review")
    w.run("plan")
    assert "person@private" not in w.out.stdout + json.dumps(w.receipts()) + json.dumps(w.sent())


def test_advisory_reviewers_never_pass_the_gate(w):
    w.mode(opencode="pass")
    assert w.run("review") == 5
    assert w.run("review", "--advisory") == 0
    assert w.sent()[-1]["nomemory"] == "1" and w.sent()[-1]["cwd"] == []
    assert w.refused("no gate review", "check")
    assert w.refused("no gate review", "merge", "--confirm-merge") and not w.merged()


def test_a_free_reviewer_that_reports_a_cost_is_not_used(w):
    w.mode(opencode="paid")
    assert w.run("review", "--advisory") != 0
    assert w.given_code() == []


@pytest.mark.parametrize("why,files", [
    ("email address", {"a.py": "to = 'person@" + "gmail.com'\n"}),
    ("API key", {"a.py": "k = 'sk-" + "abcdefghij0123456789'\n"}),
    ("API key", {"a.py": "k = 'ghp_" + "a" * 36 + "'\n"}),
    ("home folder", {"a.py": "p = '/Users/" + "somebody/x'\n"}),
    ("private key", {"a.py": "-----BEGIN RSA " + "PRIVATE KEY-----\n"}),
    ("bearer token", {"a.py": "h = 'Bearer " + "q" * 30 + "'\n"}),
    ("private list", {"a.py": "x = 'Private Person'\n"}),
    ("may hold private data", {".env": "A=1\n"}),
    ("may hold private data", {"app/.env.local": "A=1\n"}),
    ("may hold private data", {"talk.wav": "x"}),
    ("may hold private data", {"x.sqlite": "x"}),
    ("is binary", {"blob.bin": b"\0\1\2"}),
    ("nothing reviewable", {"docs/WORKLOG.md": "only notes\n"}),
    ("over the", {"big.py": "x = 1\n" * 80000}),
])
def test_a_packet_that_may_be_private_or_unreadable_is_sent_to_nobody(w, why, files):
    (w.root / "config.json").write_text(json.dumps({"private_terms": ["private person"]}))
    w.change(files)
    w.mode(agy="pass", grok="pass")
    assert w.refused(why)
    assert w.sent() == []
    for value in ("gmail.com", "abcdefghij", "somebody", "Private Person"):
        assert value not in w.out.stdout + w.out.stderr


def test_private_text_being_removed_is_still_private(w):
    (w.repo / "b.py").write_text("to = 'person@" + "gmail.com'\n")
    w.commit("old")
    w.git("push", "-q", "origin", "main")
    w.change({"b.py": "to = ''\n"})
    assert w.refused("email address") and w.sent() == []


def test_working_notes_are_left_out_and_listed(w):
    w.change({"a.py": "x = 9\n", "docs/WORKLOG.md": "secret thought\n"})
    w.mode(agy="pass")
    assert w.run("review") == 0
    assert "secret thought" not in json.dumps(w.sent())
    assert w.receipts()[0]["excluded"] == ["docs/WORKLOG.md"]


def test_a_file_name_that_git_could_read_as_a_pattern_is_still_sent(w):
    w.change({"a.py": "seen = 1\n", ":(exclude)a.py": "odd = 1\n"})
    w.mode(agy="pass")
    assert w.run("review") == 0
    assert all(t in w.sent()[-1]["prompt"] for t in ("seen = 1", "odd = 1"))


def test_an_attribute_cannot_hide_a_file(w):
    (w.repo / ".gitattributes").write_text("*.py -diff\n")
    w.commit("attributes")
    w.git("push", "-q", "origin", "main")
    w.change({"a.py": "hidden = 1\n"})
    w.mode(agy="pass")
    assert w.run("review") in (0, 2)
    assert (w.out.returncode == 2 and w.sent() == []) or "hidden = 1" in w.sent()[-1]["prompt"]


def test_a_review_stops_counting_when_the_same_commit_has_a_different_diff(w):
    w.git("checkout", "-q", "topic")
    (w.repo / "a.py").write_text("x = 3\n")
    w.commit("second")
    w.git("push", "-q", "origin", "topic:refs/pull/7/head")
    w.head = w.git("rev-parse", "HEAD")
    w.pr()
    w.git("checkout", "-q", "main")
    w.mode(agy="pass")
    assert w.run("review") == 0
    w.git("merge", "-q", "--ff-only", "topic~1")
    w.git("push", "-q", "origin", "main")
    assert w.refused("no longer matches", "check")


def test_a_changed_head_needs_a_new_review(w):
    w.mode(agy="pass")
    assert w.run("review") == 0
    w.change({"a.py": "x = 4\n"})
    assert w.refused("no gate review", "check")


def test_main_moving_elsewhere_keeps_the_review(w):
    w.mode(agy="pass")
    assert w.run("review") == 0
    (w.repo / "c.py").write_text("c = 1\n")
    w.commit("elsewhere")
    w.git("push", "-q", "origin", "main")
    assert w.run("check") == 0


def test_a_gate_that_differs_from_main_refuses_to_run(w):
    path = w.repo / "scripts/review_gate/reviewers.json"
    path.write_text(path.read_text().replace('"approved": false', '"approved": true'))
    w.mode(agy="pass", codex="pass")
    assert w.refused("matches origin/main") and w.sent() == []
    assert w.refused("matches origin/main", "check")


@pytest.mark.parametrize("tamper", ["outcome", "reply"])
def test_a_findings_receipt_edited_into_a_pass_is_refused(w, tamper):
    w.mode(agy="findings")
    w.run("review")
    (path,) = (w.repo / ".git/review-gate").glob("*.json")
    path.write_text(path.read_text().replace('"outcome": "findings"', '"outcome": "pass"'))
    if tamper == "reply":
        path.with_name(path.stem + ".reply.txt").unlink()
    assert w.refused("no longer matches", "check")


@pytest.mark.parametrize("over", [{"state": "MERGED"}, {"baseRefName": "other"}, {"number": 8}])
def test_only_open_pull_requests_into_main(w, over):
    w.pr(**over)
    assert w.refused("only covers open") and w.sent() == []


def test_merge_needs_confirmation_a_review_and_green_checks(w):
    w.mode(agy="pass")
    assert w.refused("no gate review", "merge", "--confirm-merge")
    w.run("review")
    assert w.refused("owner must say so", "merge")
    (w.root / "checks").write_text("8")
    assert w.refused("pr checks failed", "merge", "--confirm-merge")
    assert not w.merged()
    (w.root / "checks").write_text("0")
    assert w.run("merge", "--confirm-merge") == 0
    assert json.loads((w.root / "gh.log").read_text())[-2:] == ["--match-head-commit", w.head]


def test_merge_refuses_a_head_that_moved_after_the_check(w):
    w.mode(agy="pass")
    w.run("review")
    (w.root / "views").unlink()
    (w.root / "moves").write_text("")
    assert w.refused("moved while checking", "merge", "--confirm-merge")
    assert not w.merged()


@pytest.mark.parametrize("bad", [
    {"family": "google", "client": "agy", "model": "claude-opus-5-5"},
    {"family": "google", "client": "opencode", "model": "gemini-4-neon"},
    {"family": "deepseek", "client": "opencode", "model": "deepseek-v4-pro"},
    {"family": "openai", "client": "agy", "model": "gpt-oss-120b"},
    {"approved": "false"}, {"role": "boss"}, {"id": "grok"},
])
def test_a_reviewer_list_that_hides_a_family_or_a_paid_model_is_refused(w, bad):
    path = w.repo / "scripts/review_gate/reviewers.json"
    body = json.loads(path.read_text())
    body["reviewers"][0].update(bad)
    path.write_text(json.dumps(body))
    assert w.refused("PolicyError", "plan")
