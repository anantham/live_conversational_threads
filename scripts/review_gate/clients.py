"""Runs one reviewer, read-only, in an empty folder, and says whether it answered, refused for quota, or misbehaved."""
from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

# Read only from error channels, never from a review: a reviewer may quote "429" or "quota" from the code.
UNAVAILABLE = re.compile(r"\b(402|429|503)\b|quota|usage limit|usage balance|rate.?limit|RESOURCE_EXHAUSTED|free-limit|"
                         r"not logged in|unauthori[sz]ed|sign in|overloaded|ENOTFOUND|ECONNREFUSED|timed out", re.I)
OPENCODE_CONFIG = {"share": "disabled", "autoupdate": False, "permission": {"*": "deny"},
                   "agent": {"review": {"mode": "primary", "permission": {"*": "deny"}, "tools": {"*": False},
                                        "prompt": "You are a code reviewer. Answer from the supplied text only."}}}


def _command(reviewer: dict, work: Path, side: Path, prompt: str):
    model, env, stdin = reviewer["model"], dict(os.environ), prompt
    if reviewer["client"] == "agy":
        argv = ["agy", "--mode", "plan", "--model", model]
    elif reviewer["client"] == "grok":
        (side / "prompt.md").write_text(prompt, encoding="utf-8")
        argv = ["grok", "--cwd", str(work), "-m", model, "--permission-mode", "plan", "--disable-web-search",
                "--no-subagents", "--no-memory", "--max-turns", "30", "--output-format", "json",
                "--prompt-file", str(side / "prompt.md")]
        stdin = ""
    elif reviewer["client"] == "codex":
        argv = ["codex", "exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "-m", model,
                "-o", str(side / "answer.md"), "-"]
    else:
        # OpenCode loads ~/.claude/CLAUDE.md, which holds personal notes. These settings keep it out.
        (side / "opencode").mkdir()
        (side / "opencode" / "opencode.json").write_text(json.dumps(OPENCODE_CONFIG), encoding="utf-8")
        env = {k: v for k, v in env.items() if not k.startswith("OPENCODE") and k != "PWD"}
        env.update(XDG_CONFIG_HOME=str(side), OPENCODE_DISABLE_CLAUDE_CODE="1", OPENCODE_DISABLE_AUTOUPDATE="1",
                   USER="reviewer")
        argv = ["opencode", "run", "--standalone", "--archived", "--agent", "review", "--format", "json",
                "--title", "review", "-m", "opencode/" + model]
    return argv, env, stdin


def _read(reviewer: dict, stdout: str, side: Path):
    """(answer text, error text) from the client's own envelope."""
    if reviewer["client"] == "codex":
        answer = side / "answer.md"
        return (answer.read_text(encoding="utf-8") if answer.exists() else ""), ""
    if reviewer["client"] == "grok":
        try:
            body = json.loads(stdout)
        except ValueError:
            return "", stdout
        if not isinstance(body, dict):
            return "", stdout
        answer = body.get("text") or body.get("result") or ""
        return (answer if isinstance(answer, str) else ""), json.dumps(body.get("error") or body.get("message") or "")
    if reviewer["client"] == "opencode":
        answer, errors, finished = [], [], False
        for line in stdout.splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                errors.append(line)
                continue
            part = event.get("part") or {}
            if event.get("type") == "text":
                answer.append(part.get("text", ""))
            elif event.get("type") == "error":
                errors.append(json.dumps(event.get("error")))
            elif event.get("type") == "step_finish":
                finished = part.get("reason") == "stop"
                if part.get("cost"):
                    return "", "spent money: a free model reported a cost"
        return ("".join(answer) if finished and not errors else ""), "\n".join(errors)
    return stdout, ""


def ask(reviewer: dict, prompt: str, timeout: int) -> dict:
    """{'status': 'answered'|'unavailable'|'failed', 'text', 'detail'}"""
    with tempfile.TemporaryDirectory(prefix="review-") as root:
        work, side = Path(root, "work"), Path(root, "side")
        work.mkdir()
        side.mkdir()
        argv, env, stdin = _command(reviewer, work, side, prompt)
        try:
            done = subprocess.run(argv, cwd=work, env=env, input=stdin, capture_output=True, text=True, timeout=timeout)
        except FileNotFoundError:
            return {"status": "unavailable", "text": "", "detail": f"{argv[0]} is not installed"}
        except subprocess.TimeoutExpired as late:
            # Text before the deadline could hold findings, so it is not a reason to ask someone else.
            partial = bool((late.stdout or b"").strip())
            return {"status": "failed" if partial else "unavailable", "text": "", "detail": f"no answer in {timeout} s"}
        answer, errors = _read(reviewer, done.stdout, side)
        # Some clients echo the prompt on stderr. The code under review may say "429"; that is not the client's error.
        echoed = {line.strip() for line in prompt.splitlines()}
        errors = "\n".join(line for line in (errors + "\n" + done.stderr).splitlines() if line.strip() not in echoed)
        if answer.strip() and done.returncode == 0:
            return {"status": "answered", "text": answer, "detail": ""}
        if not answer.strip() and UNAVAILABLE.search(errors):
            return {"status": "unavailable", "text": "", "detail": "the client reported a quota or access limit"}
        return {"status": "failed", "text": answer, "detail": f"exit {done.returncode}, no usable answer"}


def listed(reviewer: dict) -> bool:
    """agy may answer with a different model than the one asked for, so the exact name must be on its list."""
    if reviewer["client"] != "agy":
        return True
    try:
        out = subprocess.run(["agy", "models"], capture_output=True, text=True, timeout=90).stdout
    except (OSError, subprocess.TimeoutExpired):
        return False
    return reviewer["model"] in {line.split("\t")[0].strip() for line in out.splitlines()}


def probe(reviewer: dict, nonce: str) -> str:
    """Empty when the reviewer answers right now, else why not. Sends no code."""
    if not listed(reviewer):
        return f"{reviewer['model']} is not offered right now"
    reply = ask(reviewer, f"Reply with exactly: {nonce}", 180)
    if reply["status"] != "answered":
        return reply["detail"]
    return "" if nonce in reply["text"] else "did not answer the test prompt"


def parse_verdict(text: str, nonce: str):
    """The single answer object, or None if it is not exactly what was asked for."""
    body = text.strip()
    fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", body, re.S)
    try:
        answer = json.loads(fenced.group(1) if fenced else body)
    except ValueError:
        return None
    if not isinstance(answer, dict) or answer.get("nonce") != nonce or not isinstance(answer.get("findings"), list):
        return None
    if answer.get("verdict") not in ("pass", "findings") or (answer["verdict"] == "pass") != (not answer["findings"]):
        return None
    return answer
