# Local Setup and Daily Startup

## One-Time Setup

Run this once after cloning the repository:

```bash
./setup-once.command
```

What it does:
- Ensures PostgreSQL 15 binaries are available (`Homebrew` install if needed).
- Creates `.venv` and installs Python dependencies.
- Installs frontend npm dependencies.
- Initializes project-local PostgreSQL data in `.postgres_data` on port `5433`.
- Creates `lct_python_backend/.env` from `.env.example` if missing.
- Runs database migrations.

## Daily Startup

Run this for day-to-day development:

```bash
./start.command
```

What it does:
- Loads `lct_python_backend/.env`.
- Cleans up stale backend/frontend processes from this repo.
- Validates required local dependencies are present.
- Starts local PostgreSQL if needed.
- Runs `alembic upgrade head`.
- Starts backend (`uvicorn`) and frontend (`vite`) with prefixed terminal logs.
- Keeps both processes attached until `Ctrl+C`, then shuts both down.
- Prints a quick STT endpoint status summary (legacy WS + known HTTP services).
- Prints local LLM endpoint status (`$LOCAL_LLM_BASE_URL/v1/models`) and active mode.
- Uses stable local defaults `FRONTEND_PORT=43173` and `BACKEND_PORT=43180`, with env overrides when needed.

If migrations are already applied and Alembic history is temporarily inconsistent, skip migration execution for that run:

```bash
SKIP_MIGRATIONS=1 ./start.command
```

Override ports explicitly for one run:

```bash
FRONTEND_PORT=44173 BACKEND_PORT=44180 ./start.command
```

## Other Devices

`start.command`, `start.sh` and `npm run dev` listen on `127.0.0.1`: only this computer can connect. The app has no login
unless you set one, and whoever can connect can read, play, change and delete every conversation.

**From another computer**, keep the app on `127.0.0.1` and use an SSH tunnel for both ports, because the page that
`start.command` and `npm run dev` serve calls the backend at `http://localhost:43180`:

```bash
ssh -L 43173:localhost:43173 -L 43180:localhost:43180 <this computer>
```

Then open `http://localhost:43173` there. The microphone works, because the browser sees `localhost`. With other ports
(`FRONTEND_PORT`, `BACKEND_PORT`), use those. The page of `start.sh` sends its calls through itself, so one port is
enough: `ssh -L 5173:localhost:5173 <this computer>`, then `http://localhost:5173`.

**For programs on other devices**, the app can listen on every network. In `lct_python_backend/.env`:

```text
LCT_LISTEN_ON_NETWORK=1
AUTH_TOKEN=<long random text>
AUDIO_DOWNLOAD_TOKEN=<another one>
```

Without both tokens the launcher refuses to start: `AUTH_TOKEN` alone leaves the recordings open. Set them in that file,
because an empty line there beats a value given on the command line. The connection is plain HTTP, so anyone who can
watch the network can read the token.

This does not make the web page usable from another device. Its calls go to `localhost`, which there is the other device,
and it has no place to type the token. `VITE_AUTH_TOKEN` would put the token into the page and so hand it to everyone who
can open it (the launcher warns).

These settings do not change `start_services.ps1` (Windows), which still listens on every network, nor a backend that is
started by other means.

## Shared STT Autostart

`./start.command` enables shared Parakeet autostart by default (`STT_AUTOSTART=1`) to support backend-owned STT routing.

Manual equivalent:

```bash
STT_AUTOSTART=1 STT_AUTOSTART_PROVIDER=parakeet ./start.command
```

Notes:
- This reuses the sibling repository at `../parakeet-tdt-0.6b-v3-fastapi-openai`.
- The Parakeet container uses Docker volume `parakeet-models`, so model cache stays shared across projects.
- If Docker/daemon/repo is unavailable, startup continues and logs a clear note.
- To skip STT autostart for one run: `STT_AUTOSTART=0 ./start.command`.

## Local STT Reminder

Live audio transcription now runs through backend-owned STT routing.
You need a reachable provider HTTP transcription URL in Settings (for example Parakeet `http://localhost:5092/v1/audio/transcriptions`).
The legacy WS endpoint (`:43001`) is optional and no longer required for the default path.

## Local LLM Reminder

Default local LLM endpoint is Tailscale LM Studio:

```text
LOCAL_LLM_BASE_URL=http://100.81.65.74:1234
```

If an older config still points to `localhost:1234`, backend config merge rewrites it to the Tailscale base URL.

## Logs and API Trace

- Persistent backend log file: `logs/backend.log`
- Terminal stream from `start.command` already prefixes backend/frontend logs.
- Outbound STT + LLM call trace logging is enabled by default:
  - `TRACE_API_CALLS=true`
  - `API_LOG_PREVIEW_CHARS=280`
- Frontend diagnostic logging is OFF by default (privacy-first). Opt in per
  namespace with `VITE_LCT_DEBUG=api` at build time, or at runtime via
  `window.__lctDebug.enable("api")` (sticky) / `localStorage["lct:debug"]`.
  Namespaces: `api`, `graph`, `audio`, `stt`, `upload`, `import`, `dualview`
  (comma-separate several, or `*` for all). See `lct_app/src/utils/debug.js`.
