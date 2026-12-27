#!/usr/bin/env bash
# Whether what runs the agents (meatspace-agents.service) goes on with this checkout's server until its next version, if
# there is one, takes over at a quiet moment. Not if it isn't running, if the server can't talk to a version that old, or
# if the copy or the node it starts agents with was removed. Exits 0 if it does.
set -euo pipefail
here=$(dirname "${BASH_SOURCE[0]}")
pid=$(systemctl --user show -p MainPID --value meatspace-agents.service)
[ "${pid:-0}" != 0 ]
[ -e "$(readlink "/proc/$pid/exe")" ]
"$("$here/run.sh" --print)" "$here/../scripts/pack-holder.ts" speaks "/proc/$pid/cwd"
