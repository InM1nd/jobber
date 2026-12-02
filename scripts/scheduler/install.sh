#!/usr/bin/env bash
# Installs the local scheduler for the current user. Does NOT enable or start any timer.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
install -d -m 700 "$HOME/.config/jobber" "$HOME/.local/bin" "$HOME/.config/systemd/user"
install -m 755 "$here/jobber-cron.sh" "$HOME/.local/bin/jobber-cron"
install -m 644 "$here"/systemd/jobber-cron@.service "$here"/systemd/jobber-*.timer "$HOME/.config/systemd/user/"
env_file="$HOME/.config/jobber/cron.env"
if [[ ! -e "$env_file" ]]; then
  umask 077
  printf 'JOBBER_URL=https://your-app.vercel.app\nCRON_SECRET=replace-me\n' > "$env_file"
fi
chmod 600 "$env_file"
systemctl --user daemon-reload
echo "Installed. Put JOBBER_URL and CRON_SECRET in $env_file, then enable the timers (README, 'Local scheduler')."
