#!/usr/bin/env bash
# Runs scripts/scheduler/local-scrape.mts from the repo: fetches the sources Vercel can't reach (DEVjobs.at…)
# from this machine and sends the jobs to Jobber. Reads JOBBER_URL and AGENT_API_KEY from ~/.config/jobber/cron.env.
# install.sh fills in the repo and Node paths below.
set -euo pipefail
ENV_FILE="${JOBBER_CRON_ENV:-$HOME/.config/jobber/cron.env}"
REPO="${JOBBER_REPO:-@REPO@}"
NODE_BIN="@NODE_BIN@"
[[ -r "$ENV_FILE" ]] || { echo "jobber-local-scrape: $ENV_FILE is missing" >&2; exit 1; }
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
[[ -n "${AGENT_API_KEY:-}" ]] || { echo "jobber-local-scrape: add AGENT_API_KEY to $ENV_FILE" >&2; exit 1; }
[[ -d "$NODE_BIN" ]] && export PATH="$NODE_BIN:$PATH"
cd "$REPO"
exec node_modules/.bin/tsx scripts/scheduler/local-scrape.mts
