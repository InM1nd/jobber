#!/usr/bin/env bash
# Calls one Jobber cron endpoint, the way Vercel Cron does (Authorization: Bearer $CRON_SECRET).
# Usage: jobber-cron <fetch|owner-score|match|follow-ups|agent-drafts|discover>
# Reads JOBBER_URL and CRON_SECRET from ~/.config/jobber/cron.env (chmod 600; never commit it).
# The endpoints guard themselves (locks, daily counters, per-source freshness), so extra calls are safe.
set -euo pipefail

ENV_FILE="${JOBBER_CRON_ENV:-$HOME/.config/jobber/cron.env}"
if [[ ! -r "$ENV_FILE" ]]; then
  echo "jobber-cron: $ENV_FILE is missing (see README, 'Local scheduler')" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
if [[ -z "${CRON_SECRET:-}" || "$CRON_SECRET" == "replace-me" || -z "${JOBBER_URL:-}" ]]; then
  echo "jobber-cron: set JOBBER_URL and CRON_SECRET in $ENV_FILE" >&2
  exit 1
fi

case "${1:-}" in
  fetch)        path="/api/cron/fetch-jobs?due=2";   max=75 ;;  # every 3 h: refetch what is 2 h+ old
  owner-score)  path="/api/cron/owner-score";        max=320 ;;
  match)        path="/api/cron/match-jobs";         max=75 ;;
  follow-ups)   path="/api/cron/follow-ups";         max=75 ;;
  agent-drafts) path="/api/cron/agent-drafts";       max=320 ;;
  discover)     path="/api/cron/discover-companies"; max=320 ;;
  *) echo "usage: jobber-cron <fetch|owner-score|match|follow-ups|agent-drafts|discover>" >&2; exit 2 ;;
esac

# The header comes from a file descriptor, so the secret never shows up in `ps`.
code=$(curl -sS -o /dev/stderr -w '%{http_code}' --max-time "$max" \
  -H @<(printf 'Authorization: Bearer %s\n' "$CRON_SECRET") \
  "${JOBBER_URL%/}${path}") || { echo "jobber-cron: $1 request failed" >&2; exit 1; }
echo
echo "jobber-cron: $1 -> HTTP $code"
[[ "$code" == 2* ]]
