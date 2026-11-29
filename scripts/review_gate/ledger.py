"""What Code Angel says about quota. Never an authority to send; only which reviewer to try first."""
from __future__ import annotations

import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen

CONFIG = Path.home() / ".config" / "review-gate" / "config.json"


def load_config() -> dict:
    path = Path(os.environ.get("REVIEW_GATE_CONFIG", CONFIG))
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def fetch_accounts(url):
    """(accounts, problem). The URL is machine-local config because this repository is public."""
    if not url:
        return [], "code_angel_url is not configured; relying on live probes"
    try:
        for last in (False, True):  # its first answer after a quiet spell can take over a minute, the next one is quick
            try:
                with urlopen(url, timeout=60) as reply:
                    accounts = json.load(reply)["data"]["accounts"]
                break
            except OSError:
                if last:
                    raise
        if not isinstance(accounts, list) or not all(isinstance(a, dict) for a in accounts):
            raise ValueError("accounts is not a list of objects")
        return accounts, None
    except Exception as error:  # an unreadable ledger must not stop a review; the probe decides
        return [], f"Code Angel unreadable ({type(error).__name__}); relying on live probes"


def _later(value, now) -> bool:
    try:
        when = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return when > now
    except (TypeError, ValueError):
        return False


def quota(accounts: list, reviewer: dict, policy: dict, now=None) -> dict:
    """state: ok | low | capped | unknown. The ledger cannot tell which account a client is signed in to,
    so a reviewer is capped only when every account it knows is at zero with its reset still ahead."""
    now = now or datetime.now(timezone.utc)
    rooms, resets = [], []
    for account in accounts:
        if not reviewer.get("ledger_tool") or account.get("tool") != reviewer["ledger_tool"]:
            continue
        pool, pools = reviewer.get("ledger_pool"), account.get("pools") or {}
        reading = account
        if pool and pools:
            reading = pools.get(pool)
        room = reading.get("headroom_percent") if isinstance(reading, dict) else None
        usable = isinstance(room, (int, float)) and not isinstance(room, bool) and math.isfinite(room)
        if usable and _later(reading.get("binding_resets_at"), now):
            rooms.append(float(room))
            resets.append(reading["binding_resets_at"])
        else:
            rooms.append(None)
    if not rooms or None in rooms:
        return {"state": "unknown", "headroom": None, "resets_at": None}
    best = max(rooms)
    state = "capped" if best <= 0 else "low" if best < policy["min_headroom_percent"] else "ok"
    return {"state": state, "headroom": best, "resets_at": min(resets)}
