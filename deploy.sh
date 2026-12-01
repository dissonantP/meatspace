#!/usr/bin/env bash
# Example deployment (the author's Pi): deploys the latest main: pull, install dependencies, build, then reinstall and restart
# the service (which kills running agents; they resume from their transcripts).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
git pull --ff-only
./install.sh apply build
# Tell every open app first, then give them a poll or two to show it (they poll every 3s).
# Best effort: a server that isn't running has nobody to tell.
conf=${MEATSPACE_CONFIG:-$(ls -d "$HOME"/Desktop/services-directory/Meatspace/config "$HOME"/Desktop/services-directory/Meatstick/config 2>/dev/null | head -1 || true)}
if curl -sf --max-time 5 --unix-socket "$conf/script.sock" -X POST -H "Authorization: Bearer $(cat "$conf/script-token")" \
  http://localhost/api/script/restarting; then sleep 7; else echo "Couldn't announce the restart to open apps." >&2; fi
./install.sh apply service
./install.sh check smoke

