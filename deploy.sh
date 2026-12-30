#!/usr/bin/env bash
# Deploys the latest main to the service install.sh set up: pull, install dependencies, build, then reinstall and
# restart the service. The agents go on meanwhile; a new version of what runs them (meatspace-agents.service) takes over
# by itself later, once none is at anything. Only if the new server may not be able to talk to the one that runs, this
# first waits until no agent is working, as the restart ends them (they resume from their transcripts). It always waits
# for what the server runs itself: scheduled commands, agents that are just starting and agents of hosts without a
# client, or with one from before release 9.
#   ./deploy.sh                 waits, 30 minutes at most; does nothing if a deploy already waits
#   ./deploy.sh --now           doesn't wait, not for a new version of what runs the agents either, and takes over
#                               from a deploy that does
#   ./deploy.sh --wait MINUTES  another limit
#   ./deploy.sh --from SPACE    the space it's started from, whose own work isn't waited for (default: the id in
#                               <config>/publish-alert-space, the project's own space)
# From an agent, start it outside the service (systemd-run --user), or the restart kills it too.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
# Before anything changes: it stops here if the installed settings can't be kept.
conf=$(./install.sh config-dir)
from=$(cat "$conf/publish-alert-space" 2>/dev/null || true)
minutes=30
while [ $# -gt 0 ]; do
  case $1 in
    --now) minutes=0; export MEATSPACE_AGENTS_NOW=yes; shift ;;
    --wait) minutes=${2:?--wait needs minutes}; shift 2 ;;
    --from) from=${2:?--from needs a space id}; shift 2 ;;
    *) sed -n '7,13p' "$0" >&2; exit 2 ;;
  esac
done
[[ $minutes =~ ^[0-9]+$ ]] || { echo "--wait takes whole minutes" >&2; exit 2; }
minutes=$((10#$minutes))

# The server's script route, on its socket: script_api METHOD PATH [JSON] sets $status (000: no answer) and $body.
script_api() {
  local out rc=0
  # The token goes in by a file descriptor: a command line can be read by any account here.
  out=$(curl -s --max-time 5 --unix-socket "$conf/script.sock" -X "$1" -w '\n%{http_code}' \
    -H @<(printf 'Authorization: Bearer %s' "$(cat "$conf/script-token")") \
    -H 'Content-Type: application/json' ${3:+-d "$3"} "http://localhost/api/script/$2") || rc=$?
  status=${out##*$'\n'} body=${out%$'\n'*}
  [ "$rc" = 0 ] || return "$rc"
  [[ $status = 2* ]] || return 22
}

# One deploy at a time. Until it restarts the server, the file names the one that has the lock and says whether it has
# still to pull ("waiting") or not ("built"): --now takes over from either, and any other deploy leaves it to the first.
# The lock's file stays, and tells the server that this install is updated by this script, not by its Update button
# (server/src/updates).
mine=$conf/deploy-waiting
exec 9>>"$conf/deploy.lock"
told=''
until flock -n 9; do
  other='' phase=''
  read -r other phase 2>/dev/null <"$mine" || true
  if [ "$minutes" != 0 ] && [ "$phase" = waiting ]; then
    echo "A deploy is already waiting for the agents (pid $other); it takes main as it is by then. --now deploys at once."
    exit 0
  elif [ "$minutes" = 0 ] && [[ $other =~ ^[1-9][0-9]*$ ]] && grep -qa deploy.sh "/proc/$other/cmdline" 2>/dev/null; then
    [ "$told" = "$other" ] || echo "Taking over from the deploy that waits (pid $other)."
    told=$other
    kill -USR1 "$other" || true
  elif [ -z "$told" ]; then
    echo "Another deploy is finishing; this one follows it."
    told=yes
  fi
  sleep 1
done
# However this ends without a restart, what the server holds back goes on; unless another deploy takes over the wait.
trap 'rm -f "$mine"; script_api DELETE restart-wait || true' EXIT
trap 'exit 143' TERM INT HUP
trap 'trap - EXIT; exit 143' USR1
echo "$$ waiting" >"$mine"

# Whether this machine's agents go on over the restart to what's on main, whose server may not know how to talk to what runs them.
keeps_agents() { [ "$elsewhere" = true ] && deploy/agents-go-on.sh >/dev/null 2>&1; }
# Whether it can talk to what runs the agents of other machines as today's does. The restart doesn't touch those.
elsewhere=false
speaks_as_before() { git fetch -q 9>&- && git diff --quiet HEAD '@{upstream}' -- server/src/agents/holder/versions.ts; }

# Asks the server until it says to go ahead: nothing the restart would end is working, or it's $1 (seconds since 1970).
# $2: whether this machine's agents go on over it (true or false).
wait_for_agents() {
  local ask now said='' down=0 rc
  ask=$(jq -nc --arg from "$from" --argjson until "$(($1 * 1000))" --argjson keepsAgents "$2" --argjson keepsElsewhere "$elsewhere" \
    '{$until, $keepsAgents, $keepsElsewhere} + if $from == "" then {} else {$from} end')
  while :; do
    rc=0
    script_api POST restart-wait "$ask" || rc=$?
    if [ "$rc" = 0 ]; then
      down=0
      now=$(jq -r '[.working[] | "\(.name) (\(.doing))"] | unique | join(", ")' <<<"$body")
      if [ "$(jq .ready <<<"$body")" = true ]; then
        [ -z "$now" ] || echo "Not waiting any longer for: $now"
        return
      fi
      [ "$now" = "$said" ] || echo "$(date +%T) waiting for: $now"
      said=$now
    elif [ "$status" = 404 ]; then
      echo "The server that's running can't say whether agents are working; going ahead." >&2
      return
    elif [[ $status = 4* ]]; then
      echo "The server refused to say whether agents are working ($status): $body" >&2
      exit 1
    elif [ "$rc" != 28 ] && [ "$status" = 000 ]; then
      # Not there at all, for half a minute (it may be starting): nobody to wait for. One that's only slow is asked on.
      if [ $((down += 1)) = 6 ]; then
        echo "The server isn't running; going ahead." >&2
        return
      fi
    fi
    if [ "$(date +%s)" -ge "$1" ]; then
      echo "Not waiting any longer." >&2
      return
    fi
    sleep 5
  done
}

until=$(($(date +%s) + minutes * 60))
if [ "$minutes" != 0 ]; then
  if speaks_as_before; then elsewhere=true; fi
  if keeps_agents; then keeps=true; else keeps=false; fi
  wait_for_agents "$until" "$keeps"
fi
echo "$$ built" >"$mine"
# Without the lock: they may leave a process running.
git pull --ff-only 9>&-
./install.sh apply build 9>&-
# A message from the user may have started a turn during the build. Not for long: pages opened now are the new build's.
# Unless only the build showed that the agents won't go on: they haven't been waited for yet.
if [ "$minutes" != 0 ]; then
  soon=$(($(date +%s) + 300))
  if deploy/agents-go-on.sh >/dev/null 2>&1; then keeps=true; elif [ "$keeps" = true ]; then keeps=false soon=$until; fi
  wait_for_agents "$((soon < until ? soon : until))" "$keeps"
fi
rm -f "$mine"
# Tell every open app first, then give them a poll or two to show it (they poll every 3s).
# Best effort: a server that isn't running has nobody to tell.
if script_api POST restarting; then sleep 7; else echo "Couldn't announce the restart to open apps." >&2; fi
./install.sh apply service
trap - EXIT
./install.sh check smoke

