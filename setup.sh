#!/usr/bin/env bash
# ER Agent — one-shot local setup + launch for macOS / Linux.
# Non-blocking: missing pieces (API key, R, packages) are collected and shown
# at the end as remaining steps instead of stopping the run.
set -uo pipefail
cd "$(cd "$(dirname "$0")" && pwd)"
DIR="$(pwd)"
mkdir -p logs workspace

REMAINING=()
add_remaining() { REMAINING+=("$1"); }
hr() { printf '%s\n' "------------------------------------------------------------"; }

hr; echo "ER Agent — local setup"; echo "Folder: $DIR"; hr

# ---------------------------------------------------------------- Node + npm
if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
  NODE_OK=1
  echo "[ok] Node $(node -v), npm $(npm -v)"
else
  NODE_OK=0
  echo "[missing] Node.js / npm"
  add_remaining "Install Node.js 20+ from https://nodejs.org , then re-run ./setup.sh (required to run anything)."
fi

# ---------------------------------------------------------------- R / Rscript
RSCRIPT=""
for cand in Rscript /opt/homebrew/bin/Rscript /usr/local/bin/Rscript /usr/bin/Rscript; do
  if command -v "$cand" >/dev/null 2>&1; then RSCRIPT="$(command -v "$cand")"; break; fi
done
if [ -n "$RSCRIPT" ]; then
  echo "[ok] R found: $RSCRIPT"
else
  echo "[missing] R / Rscript"
  add_remaining "Install R from https://cran.r-project.org (needed for Core 1-6 analysis; chat and data search work without it)."
fi

# ---------------------------------------------------------------- Git
# The app verifies the pinned AZ pack with git, so git must be available.
if command -v git >/dev/null 2>&1; then
  echo "[ok] git found"
else
  echo "[missing] git"
  add_remaining "Install git (the app uses it to verify the pinned AZ analysis pack)."
fi

# ---------------------------------------------------------------- npm install
if [ "$NODE_OK" = 1 ]; then
  echo "[..] Installing Node dependencies (npm install)"
  if npm install >logs/npm-install.log 2>&1; then
    echo "[ok] Node dependencies installed"
  else
    echo "[warn] npm install reported problems (see logs/npm-install.log)"
    add_remaining "Run 'npm install' manually and check logs/npm-install.log."
  fi
fi

# ---------------------------------------------------------------- R packages
if [ -n "$RSCRIPT" ]; then
  echo "[..] Checking / installing required R packages (may take a while)"
  "$RSCRIPT" -e '
    req <- c("tidyverse","haven","binom","patchwork","ggh4x","survival",
             "survminer","flextable","officer","table1","ggpubr","broom")
    miss <- req[!req %in% rownames(installed.packages())]
    if (length(miss)) {
      install.packages(miss, repos="https://cloud.r-project.org")
    }
    still <- req[!req %in% rownames(installed.packages())]
    if (length(still)) { cat("MISSING_R_PACKAGES:", paste(still, collapse=","), "\n"); quit(status=3) }
    cat("ALL_REQUIRED_R_PACKAGES_PRESENT\n")
  ' >logs/r-packages.log 2>&1
  if [ $? -eq 0 ]; then
    echo "[ok] Required R packages present"
  else
    echo "[warn] Some R packages are missing (see logs/r-packages.log)"
    add_remaining "Install missing R packages (see logs/r-packages.log). In R: install.packages(c('tidyverse','haven','binom','patchwork','ggh4x','survival','survminer','flextable','officer','table1','ggpubr','broom'))."
  fi
fi

# ---------------------------------------------------------------- Model config
ENDPOINT=""; MODEL_NAME=""; MODEL_AUTH="bearer"; MODEL_KEY=""
if [ -f .env ]; then
  # Read only the keys we expect; ignore comments and anything else.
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

MODEL_OK=0
if [ -n "$ENDPOINT" ] && [ -n "$MODEL_NAME" ] && { [ "$MODEL_AUTH" != "bearer" ] || [ -n "$MODEL_KEY" ]; }; then
  export ER_AGENT_MODEL_ENDPOINT="$ENDPOINT"
  export ER_AGENT_MODEL_NAME="$MODEL_NAME"
  export ER_AGENT_MODEL_AUTH="$MODEL_AUTH"
  export ER_AGENT_MODEL_API_KEY="$MODEL_KEY"
  export ER_AGENT_PROVIDER_CONFIGURATION_ID="pvd_er_agent_local_001"
  export ER_AGENT_MODEL_PROFILE_ID="mdl_er_agent_local_001"
  MODEL_OK=1
  echo "[ok] Model configured: $MODEL_NAME"
else
  echo "[pending] Model not fully configured in .env"
  add_remaining "Edit .env and set ER_AGENT_MODEL_ENDPOINT, ER_AGENT_MODEL_NAME and ER_AGENT_MODEL_API_KEY, then re-run ./setup.sh. The UI opens without them, but chat and analysis need a model."
fi

# ---------------------------------------------------------------- Path bindings
export ER_AGENT_PROJECT_ROOT="$DIR/workspace"
export ER_AGENT_PROJECT_ID="prj_er_agent_local_001"
export ER_AGENT_AZ_ROOT="$DIR/external_repos/WHXisWH__AZ"
export ER_AGENT_AZ_PACK_ROOT="$DIR/external_repos/WHXisWH__AZ"
export ER_AGENT_DATASETS_ROOT="$DIR/datasets"
[ -n "$RSCRIPT" ] && export ER_AGENT_RSCRIPT="$RSCRIPT"

# ---------------------------------------------------------------- Report
echo; hr; echo "Setup summary"; hr
if [ ${#REMAINING[@]} -eq 0 ]; then
  echo "Everything is ready. Nothing left to do."
else
  echo "Remaining steps (${#REMAINING[@]}):"
  i=1; for item in "${REMAINING[@]}"; do echo "  $i. $item"; i=$((i+1)); done
fi
hr; echo

# ---------------------------------------------------------------- Launch
if [ "$NODE_OK" != 1 ]; then
  echo "Cannot start the app until Node.js is installed. Re-run ./setup.sh afterwards."
  exit 0
fi

echo "Starting the ER Agent server and web UI..."
npm run server:dev >logs/server.log 2>&1 &
SERVER_PID=$!
npm run web:dev >logs/web.log 2>&1 &
WEB_PID=$!
cleanup() { kill "$SERVER_PID" "$WEB_PID" >/dev/null 2>&1; }
trap cleanup INT TERM EXIT

WEB_URL="http://127.0.0.1:5173"
echo "[..] Waiting for the web UI at $WEB_URL"
READY=0
for _ in $(seq 1 60); do
  if node -e "fetch('$WEB_URL').then(()=>process.exit(0)).catch(()=>process.exit(1))" >/dev/null 2>&1; then READY=1; break; fi
  sleep 1
done

if [ "$READY" = 1 ]; then
  echo "[ok] Web UI is up."
  case "$(uname -s)" in
    Darwin) open "$WEB_URL" >/dev/null 2>&1 || true ;;
    *) command -v xdg-open >/dev/null 2>&1 && xdg-open "$WEB_URL" >/dev/null 2>&1 || true ;;
  esac
else
  echo "[warn] Web UI did not respond yet; check logs/web.log and open $WEB_URL manually."
fi

hr
echo "ER Agent is running."
echo "  Web UI : $WEB_URL"
echo "  Logs   : logs/server.log , logs/web.log"
echo "  Stop   : press Ctrl+C in this window."
hr
wait
