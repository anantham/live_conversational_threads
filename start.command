#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")"
ROOT_DIR="$PWD"
RUN_DIR="$ROOT_DIR/.run"
mkdir -p "$RUN_DIR"

PID_BACKEND="$RUN_DIR/backend.pid"
PID_FRONTEND="$RUN_DIR/frontend.pid"
PID_LOCAL_STT="$RUN_DIR/local_stt.pid"

VENV_PY="$ROOT_DIR/.venv/bin/python3"
ENV_FILE="$ROOT_DIR/lct_python_backend/.env"

PG_DATA="$ROOT_DIR/.postgres_data"
PG_LOG="$ROOT_DIR/.postgres.log"
PG_PORT="${PG_PORT:-5433}"
BACKEND_PORT="${BACKEND_PORT:-43180}"
FRONTEND_PORT="${FRONTEND_PORT:-43173}"
DB_URL_DEFAULT="postgresql://lct_user:lct_password@localhost:${PG_PORT}/lct_dev"

POSTGRES_BIN_ARM="/opt/homebrew/opt/postgresql@15/bin"
POSTGRES_BIN_INTEL="/usr/local/opt/postgresql@15/bin"

BACKEND_HEALTH_URL="http://localhost:${BACKEND_PORT}/api/import/health"
FRONTEND_HEALTH_URL="http://localhost:${FRONTEND_PORT}"
PARAKEET_HEALTH_URL="${PARAKEET_HEALTH_URL:-http://localhost:5092/health}"
WHISPER_HTTP_HEALTH_URL="${WHISPER_HTTP_HEALTH_URL:-}"
WHISPERX_HTTP_HEALTH_URL="${WHISPERX_HTTP_HEALTH_URL:-}"

STT_AUTOSTART="${STT_AUTOSTART:-1}"
STT_AUTOSTART_PROVIDER="${STT_AUTOSTART_PROVIDER:-parakeet}"
SHARED_PARAKEET_DIR="${SHARED_PARAKEET_DIR:-$ROOT_DIR/../parakeet-tdt-0.6b-v3-fastapi-openai}"
STT_START_TIMEOUT_S="${STT_START_TIMEOUT_S:-120}"

# On-device local STT server (lct_python_backend/local_stt, mlx-whisper). One
# command brings it up alongside backend/frontend. Set LOCAL_STT_AUTOSTART=0 to
# skip it (e.g. when using a remote/cloud STT provider configured in Settings).
LOCAL_STT_AUTOSTART="${LOCAL_STT_AUTOSTART:-1}"
LOCAL_STT_PORT="${LOCAL_STT_PORT:-5095}"
LOCAL_STT_DIR="$ROOT_DIR/lct_python_backend/local_stt"
LOCAL_STT_PY="$LOCAL_STT_DIR/.venv/bin/python"
LOCAL_STT_HEALTH_URL="http://127.0.0.1:${LOCAL_STT_PORT}/health"

BACKEND_PID=""
FRONTEND_PID=""
LOCAL_STT_PID=""
CLEANED_UP=0

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

fail() {
  log "ERROR: $*"
  exit 1
}

write_port_files() {
  printf '%s\n' "$BACKEND_PORT" > "$ROOT_DIR/.backend-port"
  printf '%s\n' "$FRONTEND_PORT" > "$ROOT_DIR/.frontend-port"
  log "Resolved local ports: backend=${BACKEND_PORT}, frontend=${FRONTEND_PORT}"
}

ensure_postgres_path() {
  if [ -d "$POSTGRES_BIN_ARM" ]; then
    export PATH="$POSTGRES_BIN_ARM:$PATH"
  elif [ -d "$POSTGRES_BIN_INTEL" ]; then
    export PATH="$POSTGRES_BIN_INTEL:$PATH"
  fi

  command -v pg_ctl >/dev/null 2>&1 || fail "pg_ctl not found. Run ./setup-once.command first."
}

kill_pid_gracefully() {
  local pid="$1"
  local label="$2"

  if ! kill -0 "$pid" >/dev/null 2>&1; then
    return
  fi

  log "Stopping ${label} (pid ${pid})..."
  kill "$pid" >/dev/null 2>&1 || true

  for _ in $(seq 1 20); do
    if ! kill -0 "$pid" >/dev/null 2>&1; then
      return
    fi
    sleep 0.2
  done

  if kill -0 "$pid" >/dev/null 2>&1; then
    log "Force stopping ${label} (pid ${pid})..."
    kill -9 "$pid" >/dev/null 2>&1 || true
  fi
}

stop_pidfile_process() {
  local pid_file="$1"
  local label="$2"

  if [ ! -f "$pid_file" ]; then
    return 0
  fi

  local pid
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  if [ -n "$pid" ]; then
    kill_pid_gracefully "$pid" "$label"
  fi
  rm -f "$pid_file"
}

cleanup_port() {
  local port="$1"
  local label="$2"

  local pid
  pid="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)"
  if [ -z "$pid" ]; then
    return 0
  fi

  local cmd
  cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  local cwd
  cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1 || true)"

  # Treat listeners started from this repo as safe to clean up even when
  # the command line does not include $ROOT_DIR (common with uvicorn --reload).
  if [[ "$cmd" == *"$ROOT_DIR"* ]] || [[ "$cwd" == "$ROOT_DIR"* ]]; then
    kill_pid_gracefully "$pid" "$label on :$port"
  else
    fail "Port $port is already in use by an external process: ${cmd:-unknown}"
  fi
}

load_env_file() {
  if [ ! -f "$ENV_FILE" ]; then
    fail "Missing $ENV_FILE. Run ./setup-once.command first."
  fi

  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a

  export DATABASE_URL="${DATABASE_URL:-$DB_URL_DEFAULT}"
  export LOCAL_LLM_BASE_URL="${LOCAL_LLM_BASE_URL:-http://100.81.65.74:1234}"
  export DEFAULT_LLM_MODE="${DEFAULT_LLM_MODE:-local}"
}

ensure_prereqs() {
  [ -x "$VENV_PY" ] || fail "Missing Python venv at .venv. Run ./setup-once.command first."
  [ -d "$PG_DATA" ] || fail "Missing .postgres_data. Run ./setup-once.command first."
  [ -d "$ROOT_DIR/lct_app/node_modules" ] || fail "Missing frontend dependencies. Run ./setup-once.command first."

  command -v npm >/dev/null 2>&1 || fail "npm is required but not installed."
  command -v curl >/dev/null 2>&1 || fail "curl is required but not installed."
  command -v lsof >/dev/null 2>&1 || fail "lsof is required but not installed."
}

start_postgres() {
  if ! pg_ctl -D "$PG_DATA" status >/dev/null 2>&1; then
    log "Starting local PostgreSQL on port ${PG_PORT}..."
    pg_ctl -D "$PG_DATA" -l "$PG_LOG" -o "-p ${PG_PORT}" start >/dev/null
    sleep 2
  fi

  pg_ctl -D "$PG_DATA" status >/dev/null 2>&1 || fail "PostgreSQL failed to start. Check $PG_LOG"
}

run_migrations() {
  if [ "${SKIP_MIGRATIONS:-0}" = "1" ]; then
    log "Skipping migrations (SKIP_MIGRATIONS=1)."
    return 0
  fi

  log "Running migrations (alembic upgrade head)..."
  if (
    cd "$ROOT_DIR/lct_python_backend"
    DATABASE_URL="$DATABASE_URL" "$VENV_PY" -m alembic upgrade head
  ); then
    return 0
  fi

  fail "Migration failed. If schema is already initialized, run with SKIP_MIGRATIONS=1."
}

wait_for_http() {
  local name="$1"
  local url="$2"
  local timeout_s="$3"

  for _ in $(seq 1 "$timeout_s"); do
    if curl -fsS --max-time 2 "$url" >/dev/null 2>&1; then
      log "$name is ready: $url"
      return 0
    fi
    sleep 1
  done

  return 1
}

start_local_stt_server() {
  if [ "$LOCAL_STT_AUTOSTART" != "1" ]; then
    log "On-device STT autostart disabled (LOCAL_STT_AUTOSTART=$LOCAL_STT_AUTOSTART)."
    return 0
  fi

  if curl -fsS --max-time 2 "$LOCAL_STT_HEALTH_URL" >/dev/null 2>&1; then
    log "On-device STT server already healthy: $LOCAL_STT_HEALTH_URL"
    return 0
  fi

  if [ ! -x "$LOCAL_STT_PY" ]; then
    log "NOTE: on-device STT venv missing at $LOCAL_STT_DIR/.venv."
    log "      One-time setup: (cd $LOCAL_STT_DIR && uv venv .venv --python 3.12 && uv pip install --python .venv/bin/python -r requirements.txt)"
    log "      Skipping local STT autostart; the app will use whatever STT provider is configured in Settings."
    return 0
  fi

  log "Starting on-device STT server (mlx-whisper) on port ${LOCAL_STT_PORT}..."
  (
    cd "$LOCAL_STT_DIR"
    export LOCAL_STT_PORT="$LOCAL_STT_PORT"
    exec "$LOCAL_STT_PY" server.py
  ) > >(sed -u 's/^/[stt] /') 2>&1 &

  LOCAL_STT_PID="$!"
  echo "$LOCAL_STT_PID" > "$PID_LOCAL_STT"

  if wait_for_http "On-device STT" "$LOCAL_STT_HEALTH_URL" "$STT_START_TIMEOUT_S"; then
    log "On-device STT (mlx-whisper) is ready at $LOCAL_STT_HEALTH_URL"
  else
    log "NOTE: on-device STT server started but health check failed at $LOCAL_STT_HEALTH_URL"
  fi
}

start_shared_parakeet_if_needed() {
  if curl -fsS --max-time 2 "$PARAKEET_HEALTH_URL" >/dev/null 2>&1; then
    log "Shared Parakeet STT already healthy: $PARAKEET_HEALTH_URL"
    return 0
  fi

  if ! command -v docker >/dev/null 2>&1; then
    log "NOTE: docker is unavailable; skipping shared Parakeet autostart."
    return 0
  fi

  if ! docker info >/dev/null 2>&1; then
    log "NOTE: Docker daemon is not reachable; skipping shared Parakeet autostart."
    return 0
  fi

  if [ ! -f "$SHARED_PARAKEET_DIR/docker-compose.yml" ]; then
    log "NOTE: Shared Parakeet repo missing at $SHARED_PARAKEET_DIR; skipping autostart."
    return 0
  fi

  log "Starting shared Parakeet STT (parakeet-cpu) from $SHARED_PARAKEET_DIR..."
  if ! (
    cd "$SHARED_PARAKEET_DIR"
    docker compose up -d parakeet-cpu >/dev/null
  ); then
    log "NOTE: Failed to start Parakeet container."
    return 0
  fi

  if wait_for_http "Parakeet STT" "$PARAKEET_HEALTH_URL" "$STT_START_TIMEOUT_S"; then
    log "Parakeet STT is ready and reuses Docker volume 'parakeet-models' (shared cache)."
  else
    log "NOTE: Parakeet container started but health check failed at $PARAKEET_HEALTH_URL"
  fi
}

start_optional_stt_services() {
  if [ "$STT_AUTOSTART" != "1" ]; then
    return 0
  fi

  case "$STT_AUTOSTART_PROVIDER" in
    parakeet)
      start_shared_parakeet_if_needed
      ;;
    none)
      log "STT autostart requested with provider=none; skipping."
      ;;
    *)
      log "NOTE: Unknown STT_AUTOSTART_PROVIDER='$STT_AUTOSTART_PROVIDER'; skipping STT autostart."
      ;;
  esac
}

resolve_stt_urls_from_backend() {
  # Read provider URLs from the backend's live settings so health checks
  # match what the app will actually use (instead of hardcoded defaults).
  local settings_url="http://localhost:${BACKEND_PORT}/api/settings/stt"
  local json
  json="$(curl -fsS --max-time 3 "$settings_url" 2>/dev/null || true)"
  if [ -z "$json" ]; then
    return 0
  fi

  # Extract provider_http_urls using Python (always available via venv)
  eval "$("$VENV_PY" -c "
import json, sys
try:
    d = json.loads(sys.argv[1])
    urls = d.get('provider_http_urls', {})
    for name in ('parakeet', 'whisper', 'whisperx'):
        url = urls.get(name, '')
        if url:
            # Derive health URL: strip path, append /health
            from urllib.parse import urlparse
            p = urlparse(url)
            print(f'{name.upper()}_URL={p.scheme}://{p.netloc}/health')
except Exception:
    pass
" "$json" 2>/dev/null || true)"

  if [ -n "${PARAKEET_URL:-}" ]; then
    PARAKEET_HEALTH_URL="$PARAKEET_URL"
  fi
  if [ -n "${WHISPER_URL:-}" ]; then
    WHISPER_HTTP_HEALTH_URL="$WHISPER_URL"
  fi
  if [ -n "${WHISPERX_URL:-}" ]; then
    WHISPERX_HTTP_HEALTH_URL="$WHISPERX_URL"
  fi

  return 0
}

report_known_stt_endpoints() {
  if lsof -nP -iTCP:43001 -sTCP:LISTEN >/dev/null 2>&1; then
    log "STT WS status (legacy optional): listener detected on ws://localhost:43001/stream"
  else
    log "STT WS status (legacy optional): no listener on ws://localhost:43001/stream"
  fi

  if curl -fsS --max-time 2 "$PARAKEET_HEALTH_URL" >/dev/null 2>&1; then
    log "STT HTTP status: Parakeet healthy at $PARAKEET_HEALTH_URL"
  else
    log "STT HTTP status: Parakeet unreachable at $PARAKEET_HEALTH_URL"
  fi

  if [ -n "$WHISPER_HTTP_HEALTH_URL" ]; then
    if curl -fsS --max-time 2 "$WHISPER_HTTP_HEALTH_URL" >/dev/null 2>&1; then
      log "STT HTTP status: Whisper healthy at $WHISPER_HTTP_HEALTH_URL"
    else
      log "STT HTTP status: Whisper unreachable at $WHISPER_HTTP_HEALTH_URL"
    fi
  fi

  if [ -n "$WHISPERX_HTTP_HEALTH_URL" ]; then
    if curl -fsS --max-time 2 "$WHISPERX_HTTP_HEALTH_URL" >/dev/null 2>&1; then
      log "STT HTTP status: WhisperX healthy at $WHISPERX_HTTP_HEALTH_URL"
    else
      log "STT HTTP status: WhisperX unreachable at $WHISPERX_HTTP_HEALTH_URL"
    fi
  fi
}

report_llm_endpoint() {
  local models_url="${LOCAL_LLM_BASE_URL%/}/v1/models"
  if curl -fsS --max-time 3 "$models_url" >/dev/null 2>&1; then
    log "LLM endpoint status: reachable at $models_url (mode=${DEFAULT_LLM_MODE})"
  else
    log "LLM endpoint status: unreachable at $models_url (mode=${DEFAULT_LLM_MODE})"
  fi
}

start_backend() {
  log "Starting backend on port ${BACKEND_PORT}..."
  (
    export DATABASE_URL="$DATABASE_URL"
    export BACKEND_PORT="$BACKEND_PORT"
    export FRONTEND_PORT="$FRONTEND_PORT"
    export FRONTEND_URL="${FRONTEND_URL:-http://localhost:${FRONTEND_PORT}}"
    export PYTHONPATH="$ROOT_DIR:${PYTHONPATH:-}"
    exec "$VENV_PY" -m uvicorn lct_python_backend.backend:lct_app --host "$LISTEN_HOST" --port "$BACKEND_PORT" --reload
  ) > >(sed -u 's/^/[backend] /') 2>&1 &

  BACKEND_PID="$!"
  echo "$BACKEND_PID" > "$PID_BACKEND"

  wait_for_http "Backend" "$BACKEND_HEALTH_URL" 60 || fail "Backend failed health check at $BACKEND_HEALTH_URL"
}

start_frontend() {
  log "Starting frontend on port ${FRONTEND_PORT}..."
  (
    cd "$ROOT_DIR/lct_app"
    export VITE_BACKEND_API_URL="http://localhost:${BACKEND_PORT}"
    export VITE_BACKEND_PORT="$BACKEND_PORT"
    exec npm run dev -- --host "$LISTEN_HOST" --port "$FRONTEND_PORT" --strictPort
  ) > >(sed -u 's/^/[frontend] /') 2>&1 &

  FRONTEND_PID="$!"
  echo "$FRONTEND_PID" > "$PID_FRONTEND"

  wait_for_http "Frontend" "$FRONTEND_HEALTH_URL" 60 || fail "Frontend failed health check at $FRONTEND_HEALTH_URL"
}

stt_readiness_hint() {
  if curl -fsS --max-time 2 "$LOCAL_STT_HEALTH_URL" >/dev/null 2>&1; then
    log "Detected on-device STT server (mlx-whisper) at $LOCAL_STT_HEALTH_URL"
    return
  fi

  if curl -fsS --max-time 2 "$PARAKEET_HEALTH_URL" >/dev/null 2>&1; then
    log "Detected local STT HTTP provider (Parakeet) at $PARAKEET_HEALTH_URL"
    return
  fi

  if [ -n "$WHISPER_HTTP_HEALTH_URL" ] && curl -fsS --max-time 2 "$WHISPER_HTTP_HEALTH_URL" >/dev/null 2>&1; then
    log "Detected local STT HTTP provider (Whisper) at $WHISPER_HTTP_HEALTH_URL"
    return
  fi

  if [ -n "$WHISPERX_HTTP_HEALTH_URL" ] && curl -fsS --max-time 2 "$WHISPERX_HTTP_HEALTH_URL" >/dev/null 2>&1; then
    log "Detected local STT HTTP provider (WhisperX) at $WHISPERX_HTTP_HEALTH_URL"
    return
  fi

  log "NOTE: No reachable local STT HTTP provider detected."
  log "      Backend-owned transcription expects a reachable provider HTTP URL in Settings."
}

cleanup_on_exit() {
  if [ "$CLEANED_UP" -eq 1 ]; then
    return
  fi
  CLEANED_UP=1

  local code="$?"
  log "Shutting down local services started by start.command..."

  if [ -n "$FRONTEND_PID" ]; then
    kill_pid_gracefully "$FRONTEND_PID" "frontend"
  fi
  stop_pidfile_process "$PID_FRONTEND" "frontend"

  if [ -n "$BACKEND_PID" ]; then
    kill_pid_gracefully "$BACKEND_PID" "backend"
  fi
  stop_pidfile_process "$PID_BACKEND" "backend"

  if [ -n "$LOCAL_STT_PID" ]; then
    kill_pid_gracefully "$LOCAL_STT_PID" "on-device STT"
  fi
  stop_pidfile_process "$PID_LOCAL_STT" "on-device STT"

  log "Shutdown complete."
  exit "$code"
}

# Who may connect: this computer only, unless LCT_LISTEN_ON_NETWORK=1 and tokens are set (scripts/listen_host.py).
# Asked before the trap, so a refusal leaves an earlier run alone, and after the .env was sourced, so that it cannot
# overwrite the answer.
load_env_file
[ -x "$VENV_PY" ] || fail "Missing Python venv at .venv. Run ./setup-once.command first."
LISTEN_HOST="$("$VENV_PY" "$ROOT_DIR/scripts/listen_host.py")" && [ -n "$LISTEN_HOST" ] || fail "Not starting: no address to listen on (see above)."

trap cleanup_on_exit INT TERM EXIT

log "Preparing clean start for Live Conversational Threads..."
ensure_postgres_path
ensure_prereqs

stop_pidfile_process "$PID_BACKEND" "backend"
stop_pidfile_process "$PID_FRONTEND" "frontend"
stop_pidfile_process "$PID_LOCAL_STT" "on-device STT"
cleanup_port "$BACKEND_PORT" "backend"
cleanup_port "$FRONTEND_PORT" "frontend"
cleanup_port "$LOCAL_STT_PORT" "on-device STT"
write_port_files

start_postgres
run_migrations
start_local_stt_server
start_backend
start_frontend
start_optional_stt_services
resolve_stt_urls_from_backend
report_known_stt_endpoints
report_llm_endpoint
stt_readiness_hint

log "All services are up."
log "Backend:  http://localhost:${BACKEND_PORT}"
log "Frontend: http://localhost:${FRONTEND_PORT}"
if [ "$LISTEN_HOST" = "127.0.0.1" ]; then
  log "Only this computer can connect. Other devices: see docs/LOCAL_SETUP.md."
else
  log "Listening on every network this computer is on (LCT_LISTEN_ON_NETWORK)."
fi
log "On-device STT: http://127.0.0.1:${LOCAL_STT_PORT} (set LOCAL_STT_AUTOSTART=0 to use a remote/cloud STT instead)"
log "Press Ctrl+C to stop all services."

wait "$BACKEND_PID" "$FRONTEND_PID" ${LOCAL_STT_PID:+"$LOCAL_STT_PID"}
