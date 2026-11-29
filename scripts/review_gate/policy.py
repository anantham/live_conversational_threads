"""Who may review: approved recipients, gate or advisory, never the author's own model family."""
from __future__ import annotations

import json
from pathlib import Path

# The model name must prove the family, so a Claude model cannot sit behind another family's entry.
MODEL_PREFIX = {"google": "gemini-", "xai": "grok-", "openai": "gpt-", "deepseek": "deepseek-", "tencent": "hy"}
CLIENT_FAMILIES = {"agy": {"google"}, "grok": {"xai"}, "codex": {"openai"}, "opencode": {"deepseek", "tencent"}}
AUTHOR_FAMILIES = {"claude": "anthropic", "codex": "openai", "gemini": "google", "grok": "xai",
                   "deepseek": "deepseek", "hy": "tencent", "human": "human"}
# Names as they appear in Co-Authored-By trailers.
TRAILER_WORDS = {"claude": "anthropic", "codex": "openai", "gpt": "openai", "chatgpt": "openai", "openai": "openai",
                 "gemini": "google", "antigravity": "google", "grok": "xai", "deepseek": "deepseek", "hunyuan": "tencent"}


class PolicyError(Exception):
    pass


def load_policy(path: Path = Path(__file__).with_name("reviewers.json")) -> dict:
    policy = json.loads(path.read_text(encoding="utf-8"))
    ids = [r["id"] for r in policy["reviewers"]]
    if len(ids) != len(set(ids)):
        raise PolicyError("reviewer ids must be unique")
    for r in policy["reviewers"]:
        if r["family"] not in CLIENT_FAMILIES.get(r["client"], ()):
            raise PolicyError(f"{r['id']}: client {r['client']} cannot serve family {r['family']}")
        if not r["model"].startswith(MODEL_PREFIX[r["family"]]):
            raise PolicyError(f"{r['id']}: model {r['model']} does not name family {r['family']}")
        if r["client"] == "opencode" and not r["model"].endswith("-free"):
            raise PolicyError(f"{r['id']}: only free OpenCode models are allowed")
        if r["approved"] not in (True, False) or r["role"] not in ("gate", "advisory"):
            raise PolicyError(f"{r['id']}: approved must be true/false and role gate/advisory")
    return policy


def families_in_trailers(trailers: str) -> set:
    found = set()
    for line in trailers.lower().splitlines():
        name = line.split("<", 1)[0]
        found |= {family for word, family in TRAILER_WORDS.items() if word in name}
    return found


def refusal(reviewer: dict, author_families: set):
    """Why this reviewer may not be sent the code, or None."""
    if reviewer["approved"] is not True:
        return "recipient not approved by the owner"
    if reviewer["family"] in author_families:
        return "same model family as the author"
    return None
