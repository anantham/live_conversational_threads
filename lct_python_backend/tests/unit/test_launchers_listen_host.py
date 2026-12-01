"""start.command, start.sh and scripts/dev.js: who can connect to what they start.

Test intent:
- Started the normal way, the backend and the web page listen on 127.0.0.1 only, in all three launchers.
- LCT_LISTEN_ON_NETWORK=1 listens on every interface, and only with AUTH_TOKEN and AUDIO_DOWNLOAD_TOKEN set
  (recordings bypass AUTH_TOKEN). Otherwise nothing is started and nothing that runs is stopped.
- The tokens that count are the ones the backend will see: its .env beats the environment, also with an empty value.
- A page that carries the token (VITE_AUTH_TOKEN) on the network is a loud warning.
- The refusal tells nobody a token.

The launchers run for real, on a copy in a temporary folder, with every program they start replaced by a stand-in
that writes down how it was called. No server, database, port or owner data is involved.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path
from typing import Optional

import pytest

ROOT = Path(__file__).resolve().parents[3]
TOKENS = "AUTH_TOKEN=secret-a\nAUDIO_DOWNLOAD_TOKEN=secret-b\n"
LAUNCHERS = ["start.command", "start.sh", "scripts/dev.js"]
SERVER = "uvicorn|run dev|npx vite"

pytestmark = pytest.mark.skipif(os.name == "nt", reason="the launchers are run by bash and node")


def _stub(path: Path, body: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/bash\n" + textwrap.dedent(body))
    path.chmod(0o755)


@pytest.fixture
def copy(tmp_path):
    root = tmp_path / "lct"
    for name in [*LAUNCHERS, "scripts/listen_host.py"]:
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / name, root / name)
    # The real PostgreSQL must not come before the stand-in on PATH.
    launcher = root / "start.command"
    text = launcher.read_text()
    for prefix in ("/opt/homebrew/opt/postgresql@15/bin", "/usr/local/opt/postgresql@15/bin"):
        assert prefix in text
        text = text.replace(prefix, "/nonexistent")
    launcher.write_text(text)
    (root / ".postgres_data").mkdir()
    (root / "lct_app" / "node_modules").mkdir(parents=True)
    (root / "lct_python_backend").mkdir()
    (root / "lct_python_backend" / ".env").write_text("AUTH_TOKEN=\nAUDIO_DOWNLOAD_TOKEN=\n")

    calls = root / "calls.txt"
    calls.touch()
    # A server stays up until the other one was started too: the launchers stop one when the other ends.
    stay = f"""
        for _ in $(seq 100); do [ "$(grep -cE '{SERVER}' "{calls}")" -ge 2 ] && break; sleep 0.05; done
        exit 0
    """
    # The helper runs for real; uvicorn and alembic are only written down.
    _stub(root / ".venv/bin/python3", f"""
        case "$1" in *listen_host.py) exec "{sys.executable}" "$@" ;; esac
        echo "python $*" >> "{calls}"
        case "$*" in *uvicorn*) ;; *) exit 0 ;; esac
    """ + stay)
    stubs = root / "stubs"
    for name in ("npm", "npx"):
        _stub(stubs / name, f'\n        echo "{name} $*" >> "{calls}"' + stay)
    _stub(stubs / "pg_ctl", "exit 0\n")
    _stub(stubs / "curl", "exit 0\n")
    _stub(stubs / "lsof", "exit 1\n")  # nothing listens anywhere
    _stub(stubs / "docker", "exit 1\n")
    return root


def run(root: Path, launcher: str, env_file: Optional[str] = None, **env: str):
    if env_file is not None:
        (root / "lct_python_backend" / ".env").write_text(env_file)
    keep = {key: os.environ[key] for key in ("HOME", "TMPDIR", "LANG") if key in os.environ}
    node = shutil.which("node")
    path = os.pathsep.join([str(root / "stubs"), *([str(Path(node).parent)] if node else []), "/usr/bin", "/bin", "/usr/sbin"])
    # Ports nothing of the owner's uses; the stand-ins never open them anyway.
    settings = {"PATH": path, "BACKEND_PORT": "48181", "FRONTEND_PORT": "48173", "PG_PORT": "48433",
                "LOCAL_STT_PORT": "48095", "LOCAL_STT_AUTOSTART": "0", "STT_AUTOSTART": "0"}
    if launcher.endswith(".js"):
        assert node, "node is needed to test scripts/dev.js"
        command = [node, launcher]
    else:
        command = ["/bin/bash", launcher]
    done = subprocess.run(command, cwd=root, env={**keep, **settings, **env}, capture_output=True, text=True, timeout=90)
    servers = [line for line in (root / "calls.txt").read_text().splitlines()
               if any(part in line for part in SERVER.split("|"))]
    return done, servers


def hosts(servers):
    return sorted(line.split("--host ")[1].split()[0] for line in servers)


@pytest.mark.parametrize("launcher", LAUNCHERS)
@pytest.mark.parametrize("env", [{}, {"LCT_LISTEN_ON_NETWORK": ""}, {"LCT_LISTEN_ON_NETWORK": "0"}, {"LCT_LISTEN_ON_NETWORK": "no"}])
def test_only_this_computer_can_connect_by_default(copy, launcher, env):
    done, servers = run(copy, launcher, **env)
    assert hosts(servers) == ["127.0.0.1", "127.0.0.1"], done.stdout + done.stderr


@pytest.mark.parametrize("launcher", LAUNCHERS)
def test_tokens_alone_do_not_open_the_network(copy, launcher):
    _, servers = run(copy, launcher, TOKENS)
    assert hosts(servers) == ["127.0.0.1", "127.0.0.1"]


@pytest.mark.parametrize("launcher", LAUNCHERS)
@pytest.mark.parametrize("value", ["1", "true", "YES"])
def test_the_network_is_opened_when_asked_for_and_both_tokens_are_set(copy, launcher, value):
    done, servers = run(copy, launcher, TOKENS, LCT_LISTEN_ON_NETWORK=value)
    assert hosts(servers) == ["0.0.0.0", "0.0.0.0"], done.stdout + done.stderr
    assert "Every device that can reach this computer can connect" in done.stderr
    assert "the web page carries the token" not in done.stderr
    assert "secret" not in done.stdout + done.stderr


@pytest.mark.parametrize("launcher", LAUNCHERS)
def test_the_setting_can_be_kept_in_the_backend_env_file(copy, launcher):
    _, servers = run(copy, launcher, TOKENS + "LCT_LISTEN_ON_NETWORK=1\n")
    assert hosts(servers) == ["0.0.0.0", "0.0.0.0"]


@pytest.mark.parametrize("launcher", LAUNCHERS)
@pytest.mark.parametrize("env_file, missing", [
    ("", "AUTH_TOKEN and AUDIO_DOWNLOAD_TOKEN are"),
    ("AUTH_TOKEN=secret-a\n", "AUDIO_DOWNLOAD_TOKEN is"),
    ("AUDIO_DOWNLOAD_TOKEN=secret-b\n", "AUTH_TOKEN is"),
    ("AUTH_TOKEN='  '\nAUDIO_DOWNLOAD_TOKEN=secret-b\n", "AUTH_TOKEN is"),
    ("ADMIN_AUTH_TOKEN=secret-a\nAUDIO_DOWNLOAD_TOKEN=secret-b\n", "AUTH_TOKEN is"),
])
def test_without_both_tokens_it_refuses_and_starts_nothing(copy, launcher, env_file, missing):
    done, servers = run(copy, launcher, env_file, LCT_LISTEN_ON_NETWORK="1")
    assert done.returncode != 0
    assert servers == []
    assert missing in done.stderr
    assert "secret" not in done.stdout + done.stderr


@pytest.mark.parametrize("launcher", LAUNCHERS)
def test_an_empty_line_in_the_backend_env_file_beats_a_token_on_the_command_line(copy, launcher):
    """The backend loads its .env over the environment, so it would run with no login."""
    done, servers = run(copy, launcher, LCT_LISTEN_ON_NETWORK="1", AUTH_TOKEN="secret-a", AUDIO_DOWNLOAD_TOKEN="secret-b")
    assert done.returncode != 0
    assert servers == []


@pytest.mark.parametrize("launcher", LAUNCHERS)
def test_a_value_it_does_not_know_is_refused(copy, launcher):
    done, servers = run(copy, launcher, TOKENS, LCT_LISTEN_ON_NETWORK="192.168.1.5")
    assert done.returncode != 0
    assert servers == []
    assert "is not understood" in done.stderr


@pytest.mark.parametrize("launcher", LAUNCHERS)
@pytest.mark.parametrize("name", [".env", ".env.local", ".env.development", ".env.development.local", None])
def test_a_page_that_carries_the_token_is_warned_about(copy, launcher, name):
    env = {} if name else {"VITE_AUTH_TOKEN": "secret-a"}
    if name:
        (copy / "lct_app" / name).write_text("VITE_AUTH_TOKEN=secret-a\n")
    done, servers = run(copy, launcher, TOKENS, LCT_LISTEN_ON_NETWORK="1", **env)
    assert hosts(servers) == ["0.0.0.0", "0.0.0.0"]
    assert "the web page carries the token" in done.stderr
    assert "secret" not in done.stdout + done.stderr


@pytest.mark.parametrize("launcher", LAUNCHERS)
@pytest.mark.parametrize("name", ["LISTEN_HOST", "HOST", "UVICORN_HOST"])
def test_an_address_in_the_environment_or_the_env_file_changes_nothing(copy, launcher, name):
    """start.command sources that file, so a variable of its own must not be decided before."""
    _, servers = run(copy, launcher, f"AUTH_TOKEN=\n{name}=0.0.0.0\n", **{name: "0.0.0.0"})
    assert hosts(servers) == ["127.0.0.1", "127.0.0.1"]


def test_a_page_token_written_as_a_reference_to_another_file_is_warned_about(copy):
    """Vite merges its files before it fills references in, so each file alone looks empty."""
    (copy / "lct_app" / ".env").write_text("VITE_AUTH_TOKEN=${TOKEN}\n")
    (copy / "lct_app" / ".env.local").write_text("TOKEN=secret-a\n")
    done, _ = run(copy, "scripts/dev.js", TOKENS, LCT_LISTEN_ON_NETWORK="1")
    assert "the web page carries the token" in done.stderr


def test_a_refused_start_leaves_what_is_running_alone(copy):
    """start.command stops its earlier run before it starts again; a refusal comes before that."""
    running = subprocess.Popen(["/bin/sleep", "60"])
    try:
        (copy / ".run").mkdir()
        (copy / ".run" / "backend.pid").write_text(str(running.pid))
        done, _ = run(copy, "start.command", LCT_LISTEN_ON_NETWORK="1")
        assert done.returncode != 0
        assert running.poll() is None
        assert (copy / ".run" / "backend.pid").exists()
    finally:
        running.kill()
        running.wait()


@pytest.mark.parametrize("launcher", LAUNCHERS)
@pytest.mark.parametrize("helper", ["raise SystemExit(3)\n", ""])
def test_a_helper_that_fails_or_says_nothing_starts_nothing(copy, launcher, helper):
    (copy / "scripts" / "listen_host.py").write_text(helper)
    done, servers = run(copy, launcher)
    assert done.returncode != 0
    assert servers == []
