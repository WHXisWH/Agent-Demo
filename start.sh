#!/usr/bin/env bash
# ER Agent — quick start for macOS / Linux, after setup.sh has been run once.
# Skips environment checks and installs; just binds config and launches.
set -uo pipefail
cd "$(cd "$(dirname "$0")" && pwd)"
DIR="$(pwd)"
mkdir -p logs workspace

if [ ! -d node_modules ]; then
  echo "Dependencies are not installed yet. Run ./setup.sh first."
  exit 1
fi

# Model config from .env
ENDPOINT=""; MODEL_NAME=""; MODEL_AUTH="bearer"; MODEL_KEY=""
if [ -f .env ]; then
  while IFS='=' read -r key val; do
    key="$(printf '%s' "$key" | tr -d '[:space:]')"
    val="${val%$'\r'}"
    case "$key" in
      ER_AGENT_MODEL_ENDPOINT) ENDPOINT="$val" ;;
      ER_AGENT_MODEL_NAME) MODEL_NAME="$val" ;;
      ER_AGENT_MODEL_AUTH) MODEL_AUTH="${val:-bearer}" ;;
      ER_AGENT_MODEL_API_KEY) MODEL_KEY="$val" ;;
    esac
  done < <(grep -E '^[[:space:]]*ER_AGENT_MODEL_' .env)
fi
if [ -n "$ENDPOINT" ] && [ -n "$MODEL_NAME" ] && { [ "$MODEL_AUTH" != "bearer" ] || [ -n "$MODEL_KEY" ]; }; then
  export ER_AGENT_MODEL_ENDPOINT="$ENDPOINT"
  export ER_AGENT_MODEL_NAME="$MODEL_NAME"
  export ER_AGENT_MODEL_AUTH="$MODEL_AUTH"
  export ER_AGENT_MODEL_API_KEY="$MODEL_KEY"
  export ER_AGENT_PROVIDER_CONFIGURATION_ID="pvd_er_agent_local_001"
  export ER_AGENT_MODEL_PROFILE_ID="mdl_er_agent_local_001"
else
  echo "[note] Model not set in .env — the UI opens, but chat and analysis need a model."
fi

# Path bindings
export ER_AGENT_PROJECT_ROOT="$DIR/workspace"
export ER_AGENT_PROJECT_ID="prj_er_agent_local_001"
export ER_AGENT_AZ_ROOT="$DIR/external_repos/WHXisWH__AZ"
export ER_AGENT_AZ_PACK_ROOT="$DIR/external_repos/WHXisWH__AZ"
export ER_AGENT_DATASETS_ROOT="$DIR/datasets"
for cand in Rscript /opt/homebrew/bin/Rscript /usr/local/bin/Rscript /usr/bin/Rscript; do
  if command -v "$cand" >/dev/null 2>&1; then export ER_AGENT_RSCRIPT="$(command -v "$cand")"; break; fi
done

echo "Starting the ER Agent server and web UI..."
npm run server:dev >logs/server.log 2>&1 &
SERVER_PID=$!
npm run web:dev >logs/web.log 2>&1 &
WEB_PID=$!
cleanup() { kill "$SERVER_PID" "$WEB_PID" >/dev/null 2>&1; }
trap cleanup INT TERM EXIT

WEB_URL="http://127.0.0.1:5173"
echo "[..] Waiting for the web UI at $WEB_URL"
for _ in $(seq 1 60); do
  if node -e "fetch('$WEB_URL').then(()=>process.exit(0)).catch(()=>process.exit(1))" >/dev/null 2>&1; then break; fi
  sleep 1
done
case "$(uname -s)" in
  Darwin) open "$WEB_URL" >/dev/null 2>&1 || true ;;
  *) command -v xdg-open >/dev/null 2>&1 && xdg-open "$WEB_URL" >/dev/null 2>&1 || true ;;
esac

echo "ER Agent is running.  Web UI: $WEB_URL  (press Ctrl+C to stop)"
wait
