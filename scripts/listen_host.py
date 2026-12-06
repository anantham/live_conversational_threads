"""Print the address the local launchers listen on, or refuse to say one.

Used by start.command, start.sh and scripts/dev.js. Without a setting it is 127.0.0.1, this computer only.
LCT_LISTEN_ON_NETWORK=1 opens the backend and the web page to every device that can reach this computer, and
is refused unless the backend will ask for a token. What counts is what the backend will see: it loads
lct_python_backend/.env over the environment, so an empty AUTH_TOKEN= there beats one given on the command line.

stdout: the address, only when it is safe to use. stderr: why not, or a warning. Exit 1 = do not start.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import List, Mapping, Optional, Tuple

from dotenv import dotenv_values, load_dotenv

SETTING = "LCT_LISTEN_ON_NETWORK"
THIS_COMPUTER = "127.0.0.1"
EVERY_DEVICE = "0.0.0.0"
ON, OFF = {"1", "true", "yes", "on"}, {"", "0", "false", "no", "off"}


def page_token(root: Path, env: Mapping[str, str]) -> bool:
    """Whether Vite's dev server may put a token into the page it serves. A reference counts as one: Vite fills it
    in from all its files together, so what it stands for cannot be told from one file."""
    files = [".env", ".env.local", ".env.development", ".env.development.local"]
    given = [dotenv_values(root / "lct_app" / name, interpolate=False).get("VITE_AUTH_TOKEN") for name in files]
    return any(str(value or "").strip() for value in [env.get("VITE_AUTH_TOKEN"), *given])


def decide(root: Path, env: Mapping[str, str]) -> Tuple[Optional[str], List[str]]:
    """(address or None, what to tell the person)."""
    setting = env.get(SETTING, "").strip().lower()
    if setting in OFF:
        return THIS_COMPUTER, []
    if setting not in ON:
        return None, [f"{SETTING}={env[SETTING]!r} is not understood. Use 1 to open the app to other devices, or leave it out."]

    missing = [name for name in ("AUTH_TOKEN", "AUDIO_DOWNLOAD_TOKEN") if not env.get(name, "").strip()]
    if missing:
        return None, [
            f"{SETTING} is on, but {' and '.join(missing)} {'is' if len(missing) == 1 else 'are'} empty. Not starting: "
            "anyone on this network could read, play, change or delete every conversation.",
            "Set both in lct_python_backend/.env (an empty line there beats the command line; AUTH_TOKEN alone leaves "
            f"the recordings open), or leave {SETTING} out.",
        ]
    told = [f"WARNING: {SETTING} is on. Every device that can reach this computer can connect, over plain HTTP."]
    if page_token(root, env):
        told.append("WARNING: VITE_AUTH_TOKEN is set, so the web page carries the token. Anyone who can open the page "
                    "has the token: the password protects nothing on this network.")
    return EVERY_DEVICE, told


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    # The same call as lct_python_backend/backend.py, so both see the same values.
    load_dotenv(root / "lct_python_backend" / ".env", override=True)
    address, told = decide(root, os.environ)
    for line in told:
        print(f"[listen-host] {line}", file=sys.stderr)
    if address is None:
        return 1
    print(address)
    return 0


if __name__ == "__main__":
    sys.exit(main())
