#!/usr/bin/env bash
# Installs meatspace as systemd user services for this checkout (docs/INSTALL.md). Self-contained: it
# runs on its own, and another installer can call it one step at a time.
#   ./install.sh steps          list steps: id<TAB>user|root<TAB>title
#   ./install.sh check <id>     0 done, 1 not done, 75 cannot tell, 2 usage error
#   ./install.sh apply <id>     do one step (idempotent)
#   ./install.sh show <id>      print what a step runs
#   ./install.sh apply          every step that is not done yet, in order
#   ./install.sh config-dir     print the installed service's config folder
# Settings, from the environment (each also under its old MEATSTICK_* name). Once installed they're kept in
# meatspace.service, so an update needs none of them:
#   MEATSPACE_HOST            address to listen on (default 127.0.0.1)
#   MEATSPACE_PORT            (default 8095)
#   MEATSPACE_ALLOWED_SOURCE  the only peer served, e.g. a reverse proxy (default none; "none" removes it)
#   MEATSPACE_CONFIG          config folder (default ~/.config/meatspace, or ./config if that already holds one)
#   MEATSPACE_PROJECTS        a folder agents may work in, besides the spaces folder (default ~/Projects)
#   MEATSPACE_NODE            see deploy/run.sh
# Not kept: MEATSPACE_UNIT_DIR (default ~/.config/systemd/user; when set, systemctl is not touched, for tests),
# MEATSPACE_AGENTS_DIR (where what runs the agents is installed, default ~/.local/share/meatspace-agents),
# MEATSPACE_AGENTS_NOW (when set, a new version of that ends the agents at once, rather than waiting until none is
# at anything).
set -euo pipefail

# Each MEATSPACE_* setting falls back to its MEATSTICK_* name, the one before the rename.
env_of() { local new=MEATSPACE_$1 old=MEATSTICK_$1; echo "${!new:-${!old:-}}"; }

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
UNIT_DIR=$(env_of UNIT_DIR); UNIT_DIR=${UNIT_DIR:-$HOME/.config/systemd/user}
UNIT="$UNIT_DIR/meatspace.service"
# What runs the agents: a copy of its own for each version, so a build never touches the one that runs.
AGENTS_UNIT="$UNIT_DIR/meatspace-agents.service"
# Tells the server that a new one waits to take over (server/src/agents/holder-update.ts). It's in the running one's
# folder, so it goes with it.
AGENTS_WAIT="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/meatspace-agents/update-waits"
AGENTS_DIR=$(env_of AGENTS_DIR)
[[ -n $AGENTS_DIR ]] || { if [[ -n $(env_of UNIT_DIR) ]]; then AGENTS_DIR=$UNIT_DIR/meatspace-agents; else AGENTS_DIR=${XDG_DATA_HOME:-$HOME/.local/share}/meatspace-agents; fi; }
# The user service before the rename: replaced by meatspace.service when this one is installed.
LEGACY_UNIT="$UNIT_DIR/meatstick.service"

# ---- settings ----

# What an update has to keep is read from the unit that's installed. What can't be read for sure stops it.
INSTALLED=$UNIT; [[ -f $INSTALLED || ! -f $LEGACY_UNIT ]] || INSTALLED=$LEGACY_UNIT

cannot_keep() { echo "install.sh: can't tell what $1 is in $INSTALLED. Set it in the environment and run this again." >&2; return 1; }
# The value of MEATSPACE_$1 in the installed unit, if it has one.
installed() {
  [[ -f $INSTALLED ]] || return 0
  local lines
  lines=$(sed -E '/^[[:space:]]*[#;]/d' "$INSTALLED" | grep -E "MEAT(SPACE|STICK)_$1([^A-Z_]|$)") || return 0
  ! grep -qvE "^Environment=MEAT(SPACE|STICK)_$1=[^][:space:]\"'%&|\\]*$" <<<"$lines" || cannot_keep "MEATSPACE_$1" || return
  # As the server does, the new name goes before the one from before the rename.
  { grep "^Environment=MEATSPACE_" <<<"$lines" || echo "$lines"; } | tail -1 | cut -d= -f3-
}
# From the environment, else what's installed.
kept() {
  local v; v=$(env_of "$1")
  [[ -n $v ]] || v=$(installed "$1") || return
  echo "$v"
}
# A unit from before it named the projects folder: the server then had this one, unless the user manager said otherwise.
unnamed_projects() {
  local all=''
  ! use_systemd || all=$(systemctl --user show-environment) || cannot_keep MEATSPACE_PROJECTS || return
  all=$(sed -nE 's/^MEAT(SPACE|STICK)_PROJECTS=//p' <<<"$all" | head -1)
  echo "${all:-$HOME/Desktop/Projects}"
}
load_settings() {
  local unit
  # One that's there but isn't a file (a broken link, a masked unit) would pass for none.
  for unit in "$UNIT" "$LEGACY_UNIT"; do
    [[ -f $unit || (! -e $unit && ! -L $unit) ]] || { echo "install.sh: $unit isn't a file it can read settings from." >&2; return 1; }
  done
  local addr host='' port='' config=$HOME/.config/meatspace
  [[ -z ${XDG_CONFIG_HOME:-} ]] || config=$XDG_CONFIG_HOME/meatspace
  # One made by running the server from this checkout goes on being used.
  [[ ! -f $ROOT/config/auth.json ]] || config=$ROOT/config
  if [[ -f $INSTALLED ]]; then
    [[ -r $INSTALLED ]] || { echo "install.sh: can't read $INSTALLED." >&2; return 1; }
    # Writing the unit anew would lose what it gets from elsewhere.
    ! grep -qE '^[[:space:]]*(EnvironmentFile|PassEnvironment|UnsetEnvironment)=' "$INSTALLED" &&
      [[ $INSTALLED != "$LEGACY_UNIT" || ! -d $LEGACY_UNIT.d ]] ||
      { echo "install.sh: $INSTALLED takes settings from elsewhere, which an update would lose. Move them to a drop-in of meatspace.service (systemctl --user edit meatspace)." >&2; return 1; }
    HOST=$(env_of HOST); PORT=$(env_of PORT)
    if [[ -z $HOST || -z $PORT ]]; then
      addr=$(installed ADDR) || return
      [[ $addr =~ ^(.+):([0-9]+)$ ]] || cannot_keep "MEATSPACE_HOST and MEATSPACE_PORT" || return
      host=${BASH_REMATCH[1]} port=${BASH_REMATCH[2]}
    fi
    HOST=${HOST:-$host} PORT=${PORT:-$port}
    CONFIG=$(kept CONFIG) || return
    [[ -n $CONFIG ]] || cannot_keep MEATSPACE_CONFIG || return
    PROJECTS=$(kept PROJECTS) || return
    [[ -n $PROJECTS ]] || PROJECTS=$(unnamed_projects) || return
  else
    HOST=$(env_of HOST); HOST=${HOST:-127.0.0.1}
    PORT=$(env_of PORT); PORT=${PORT:-8095}
    CONFIG=$(env_of CONFIG); CONFIG=${CONFIG:-$config}
    PROJECTS=$(env_of PROJECTS); PROJECTS=${PROJECTS:-$HOME/Projects}
  fi
  # `none` removes these; empty is as if it weren't set.
  ALLOWED=$(kept ALLOWED_SOURCE) || return
  NODE=$(kept NODE) || return
  [[ $ALLOWED != none ]] || ALLOWED=''
  [[ $NODE != none ]] || NODE=''
  [[ ! "$HOST$PORT$ALLOWED$CONFIG$PROJECTS$NODE" =~ [[:space:]\"\'%\\\&\|] ]] ||
    { echo "install.sh: a setting has a space, quote, %, &, | or backslash, which the unit can't hold." >&2; return 1; }
  [[ -z $NODE ]] || export MEATSPACE_NODE=$NODE
}

STEPS=(
  "build	user	Install dependencies and build the UI"
  "config	user	Make the config folder private (0700)"
  "password	user	Set the login password (prompts)"
  "agents	user	Install, enable and start what runs the agents"
  "service	user	Install, enable and start the meatspace user service"
  "smoke	user	Smoke test: the server accepts connections"
  "bind	user	Verify the server listens only on its configured address"
)

use_systemd() { [[ -z $(env_of UNIT_DIR) ]]; }
node_bin() { "$ROOT/deploy/run.sh" --print; }
with_node() { PATH="$(dirname "$(node_bin)"):$PATH" "$@"; }
render_unit() {   # of the service $1
  sed -e "s|@AGENTS@|$AGENTS_DIR/${agents_id:-}|g" -e "s|@ROOT@|$ROOT|g" -e "s|@CONFIG@|$CONFIG|g" -e "s|@ADDR@|$HOST:$PORT|g" -e "s|@ALLOWED@|$ALLOWED|g" -e "s|@PROJECTS@|$PROJECTS|g" \
      -e '/^Environment=MEATSPACE_ALLOWED_SOURCE=$/d' \
      ${NODE:+-e "/^ExecStart=/a Environment=MEATSPACE_NODE=$NODE"} \
      "$ROOT/deploy/$1"
}
write_unit() { install -d "$UNIT_DIR"; render_unit "$1" > "$UNIT_DIR/$1.tmp"; mv "$UNIT_DIR/$1.tmp" "$UNIT_DIR/$1"; }

# ---- steps ----

# The running service loads the Claude CLI and the adapter from node_modules, so the live folder is
# never installed into: dependencies go into a staging folder and are swapped in, and only when the
# manifests changed.
install_deps() {
  local want stage=$ROOT/.deps-stage f
  want=$(cat package.json package-lock.json */package.json | sha256sum)
  [[ -d node_modules && $(cat node_modules/.manifest-sha 2>/dev/null) == "$want" ]] && return
  rm -rf "$stage" && mkdir "$stage"
  for f in package.json package-lock.json */package.json; do cp --parents "$f" "$stage"; done
  # A dependency (@openuidev/lang-core) reports its installs unless told not to.
  (cd "$stage" && OPENUI_TELEMETRY_DISABLED=1 with_node npm ci)
  echo "$want" > "$stage/node_modules/.manifest-sha"
  rm -rf node_modules.old
  [[ ! -e node_modules ]] || mv node_modules node_modules.old
  mv "$stage/node_modules" node_modules
  rm -rf node_modules.old "$stage"
}
apply_build() {
  cd "$ROOT"
  install_deps
  with_node npm run build
}
check_build() {
  [[ -d $ROOT/node_modules && -f $ROOT/web/dist/index.html && -f $ROOT/server/dist/main.js ]] || { echo "node_modules, web/dist or server/dist missing"; return 1; }
  echo "dependencies installed, UI built in web/dist, server bundled in server/dist"
}

# The config folder holds the password hash and the session secret (auth.json) and the agent
# roles.
apply_config() { mkdir -p "$CONFIG" && chmod 700 "$CONFIG"; }
check_config() {
  [[ -d $CONFIG ]] || { echo "$CONFIG missing"; return 1; }
  local mode; mode=$(stat -c %a "$CONFIG")
  [[ $mode == 700 ]] || { echo "$CONFIG has mode $mode (want 700)"; return 1; }
  echo "$CONFIG is 0700"
}

# Prompts twice on the terminal. Re-running it changes the password and, after a restart of the
# service, logs out every browser.
apply_password() {
  [[ -t 0 ]] || { echo "the password step prompts: run it in a terminal (./install.sh apply password)" >&2; return 1; }
  cd "$ROOT"
  MEATSPACE_CONFIG=$CONFIG with_node npm run --silent set-password
}
check_password() {
  local f=$CONFIG/auth.json
  [[ -f $f ]] || { echo "$f missing"; return 1; }
  local mode; mode=$(stat -c %a "$f")
  [[ $mode == 600 ]] || { echo "$f has mode $mode (want 600)"; return 1; }
  echo "password set in $f"
}

# Its version goes by what it's made of (scripts/pack-holder.ts), so most builds leave the one that runs current. A new one
# is put beside it and takes over once no agent is at anything, which the server sees to.
check_agents() {
  local agents_id
  agents_installed || return
  use_systemd || { echo "$AGENTS_UNIT is current (systemctl skipped)"; return 0; }
  if agents_current; then echo "meatspace-agents.service runs this version ($agents_id)"; return 0; fi
  [[ -n $(agents_pid) && -e $AGENTS_WAIT ]] || { echo "meatspace-agents.service doesn't run this version, or not on $(node_bin)"; return 1; }
  echo "this version ($agents_id) takes over once no agent is at anything (at once: ./deploy.sh --now)"
}
# Sets $agents_id too.
agents_installed() {
  agents_id=$(with_node node "$ROOT/scripts/pack-holder.ts" id 2>/dev/null) || { echo "it isn't built"; return 1; }
  [[ -f $AGENTS_UNIT ]] || { echo "$AGENTS_UNIT missing"; return 1; }
  [[ "$(render_unit meatspace-agents.service)" == "$(cat "$AGENTS_UNIT")" ]] || { echo "$AGENTS_UNIT is for another version, or differs from deploy/meatspace-agents.service"; return 1; }
  [[ -d $AGENTS_DIR/$agents_id ]] || { echo "$AGENTS_DIR/$agents_id missing"; return 1; }
  ! use_systemd || systemctl --user is-enabled -q meatspace-agents.service || { echo "meatspace-agents.service isn't enabled"; return 1; }
}
agents_pid() { local pid; pid=$(systemctl --user show -p MainPID --value meatspace-agents.service); [[ ${pid:-0} == 0 ]] || echo "$pid"; }
# Whether the one that runs is this version, on the node it would be started with now.
agents_current() {
  local pid; pid=$(agents_pid)
  [[ -n $pid && $(readlink "/proc/$pid/cwd") == "$(readlink -f "$AGENTS_DIR/$agents_id")" && $(readlink "/proc/$pid/exe") == "$(readlink -f "$(node_bin)")" ]]
}
# Puts this version in place, and says in $agents_next what the one that runs needs: nothing, "wait" for a quiet moment,
# or a restart "now".
prepare_agents() {
  local agents_id
  agents_next=''
  if ! agents_installed >/dev/null; then install_agents; agents_next=wait
  elif use_systemd && { ! agents_current || [[ -e $AGENTS_WAIT ]]; }; then agents_next=wait; fi
  use_systemd || agents_next=''
  [[ -z $agents_next ]] || { [[ -z $(env_of AGENTS_NOW) ]] && "$ROOT/deploy/agents-go-on.sh"; } || agents_next=now
}
apply_agents() {
  local agents_next
  prepare_agents
  case $agents_next in
    now) if systemctl --user is-active -q meatspace.service; then restart_with_agents
         else systemctl --user restart meatspace-agents.service; fi ;;
    wait) agents_wait ;;
  esac
  drop_old_agents
}
# How long it has waited goes by the file's age.
agents_wait() {
  [[ -e $AGENTS_WAIT ]] || : >"$AGENTS_WAIT"
  echo "What runs the agents has a new version, which takes over once none is at anything."
}
# The server stops first, or it would take its agents' end for a crash. systemd runs this, not this script: that may have
# been started by an agent, and end with it, which would leave the server stopped. (One restart of both doesn't wait for
# the server's stop.)
restart_with_agents() {
  systemd-run --user --quiet --collect --wait /bin/sh -c 'systemctl --user stop meatspace.service
    systemctl --user restart meatspace-agents.service; agents=$?
    systemctl --user start meatspace.service && exit $agents'
}
install_agents() {
  with_node node "$ROOT/scripts/pack-holder.ts" install "$AGENTS_DIR" >/dev/null
  local agents_id; agents_id=$(with_node node "$ROOT/scripts/pack-holder.ts" id)
  write_unit meatspace-agents.service
  if use_systemd; then
    systemctl --user daemon-reload
    systemctl --user enable meatspace-agents.service
  fi
}
# The copies that are neither this version nor the one that still runs, and nothing else that may be in there.
drop_old_agents() {
  local old runs='' agents_id
  agents_installed >/dev/null || return 0
  if use_systemd; then
    runs=$(running_copy) || { sleep 2; runs=$(running_copy); } || return 0
  fi
  for old in "$AGENTS_DIR"/*; do
    [[ ! -d $old || ! ${old##*/} =~ ^[0-9a-f]{12}(\.new)?$ || ${old##*/} == "$agents_id" || ${old##*/} == "$runs" ]] || rm -rf "$old"
  done
}
# The name of its folder. Just restarted, it may not have got there yet.
running_copy() {
  local pid cwd
  pid=$(agents_pid) && [[ -n $pid ]] && cwd=$(readlink "/proc/$pid/cwd") || return 1
  [[ ${cwd##*/} =~ ^[0-9a-f]{12}$ ]] && echo "${cwd##*/}"
}

# The unit is rewritten every time (it depends on this checkout). Linger keeps the user manager,
# and so the services, running without a login and across reboots. The agents go on over a restart.
# Stops, disables and removes meatstick.service, which holds the same port; a no-op once gone.
retire_legacy_unit() {
  [[ -f $LEGACY_UNIT ]] || return 0
  systemctl --user disable --now meatstick.service || true
  rm -f "$LEGACY_UNIT"
}
# What an SSH login runs to reach this Meatspace: the key of a link is limited to its own command, and another
# Meatspace asks here for one (server/src/linked/ssh.ts), wherever this checkout and config folder are.
link_launcher() { if [[ -n $(env_of UNIT_DIR) ]]; then echo "$UNIT_DIR/meatspace-link"; else echo "$HOME/.meatspace/link"; fi; }
render_launcher() {
  [[ "$ROOT$CONFIG$NODE" != *\'* ]] || { echo "install.sh: a path with a quote can't go into the link launcher" >&2; return 1; }
  printf '#!/bin/sh\n# Written by install.sh: reaches this Meatspace over SSH.\n'
  [[ -z $NODE ]] || printf "MEATSPACE_NODE='%s'; export MEATSPACE_NODE\n" "$NODE"
  printf "exec '%s' link '%s' \"\$@\"\n" "$ROOT/deploy/run.sh" "$CONFIG/peer.sock"
}
write_launcher() {
  local file; file=$(link_launcher)
  mkdir -p "$(dirname "$file")"
  render_launcher >"$file.tmp"
  chmod 700 "$file.tmp"
  mv "$file.tmp" "$file"
}
apply_service() {
  node_bin >/dev/null || { echo "node not found (set MEATSPACE_NODE)" >&2; return 1; }
  [[ -n $ALLOWED || $HOST == 127.* || $HOST == localhost ]] ||
    echo "Note: anyone who can reach $HOST:$PORT gets the login page. MEATSPACE_ALLOWED_SOURCE limits it to one peer." >&2
  local agents_next
  prepare_agents
  write_unit meatspace.service
  write_launcher
  if use_systemd; then
    retire_legacy_unit
    systemctl --user daemon-reload
    systemctl --user enable meatspace.service
    if [[ $agents_next == now ]]; then restart_with_agents; else systemctl --user restart meatspace.service; fi
    # Only now, for the new server to see to.
    [[ $agents_next != wait ]] || agents_wait
    loginctl enable-linger "$USER" || echo "could not enable linger; the service stops when you log out" >&2
  fi
  drop_old_agents
}
check_service() {
  [[ -f $UNIT ]] || { echo "$UNIT missing"; return 1; }
  [[ "$(render_unit meatspace.service)" == "$(cat "$UNIT")" ]] || { echo "$UNIT differs from deploy/meatspace.service for this checkout"; return 1; }
  [[ "$(render_launcher)" == "$(cat "$(link_launcher)" 2>/dev/null)" ]] || { echo "$(link_launcher) is missing or out of date"; return 1; }
  use_systemd || { echo "$UNIT is current (systemctl skipped)"; return 0; }
  [[ ! -f $LEGACY_UNIT ]] || { echo "$LEGACY_UNIT still installed"; return 1; }
  local s e
  s=$(systemctl --user is-active meatspace.service 2>&1) || true
  e=$(systemctl --user is-enabled meatspace.service 2>&1) || true
  echo "meatspace.service: $s, $e"
  [[ $s == active && $e == enabled ]]
}

# Only "is it up": with an allowed source that isn't this machine, the server accepts the connection
# and then drops it by design.
apply_smoke() { check_smoke; }
check_smoke() {
  use_systemd || { echo "systemctl skipped"; return 0; }
  # Only probe a local address; otherwise the connect would go out to the default gateway.
  ip -4 -o addr show 2>/dev/null | grep -wF "$HOST" >/dev/null || { echo "$HOST is not a local address yet (is its network up?)"; return 75; }
  local i
  # A start on a small machine can take a minute (a deploy restarts the service just before this).
  for ((i = 0; i < 120; i++)); do
    if (exec 3<>"/dev/tcp/$HOST/$PORT") 2>/dev/null; then echo "server accepts connections on $HOST:$PORT"; return 0; fi
    sleep 1
  done
  echo "nothing answers on $HOST:$PORT"; return 1
}

# Loopback listeners are left out unless it's meant to listen there: a dev server (`npm run dev`) on
# the same port only listens there.
apply_bind() { check_bind; }
check_bind() {
  local listeners
  listeners=$(ss -Hltn "sport = :$PORT" | awk '{print $4}')
  [[ $HOST == 127.* ]] || listeners=$(grep -vE '^(127\.|\[::1\]:)' <<<"$listeners" || true)
  [[ -n $listeners ]] || { echo "nothing listens on port $PORT"; return 1; }
  [[ $listeners == "$HOST:$PORT" ]] || { echo "port $PORT listens on: $listeners (want only $HOST:$PORT)"; return 1; }
  echo "server listens only on $HOST:$PORT"
}

# ---- dispatcher (the same in every project's install.sh) ----

usage() { sed -n '/^#   \.\/install/p' "$0" >&2; exit 2; }
step_ids() { local s; for s in "${STEPS[@]}"; do echo "${s%%$'\t'*}"; done; }
known() { step_ids | grep -x -- "$1" >/dev/null; }   # not -q: an early exit SIGPIPEs step_ids, which pipefail makes a miss
is_root_step() { local s; for s in "${STEPS[@]}"; do [[ $s == "$1"$'\t'root$'\t'* ]] && return 0; done; return 1; }
run_check() {   # normalises a check's result to 0 / 1 / 75
  local rc=0; "check_$1" || rc=$?
  case $rc in 0) return 0 ;; 75) return 75 ;; *) return 1 ;; esac
}
apply_one() {
  if is_root_step "$1" && [[ $EUID != 0 ]]; then echo "$1 needs root: sudo $0 apply $1" >&2; exit 1; fi
  "apply_$1"
}
apply_all() {
  local id rc root_left=()
  for id in $(step_ids); do
    rc=0; run_check "$id" >/dev/null || rc=$?
    if [[ $rc == 0 ]]; then echo "✓ $id: already done"; continue; fi
    if is_root_step "$id" && [[ $EUID != 0 ]]; then root_left+=("$id"); echo "… $id: needs root, skipped"; continue; fi
    echo "▶ $id"; "apply_$id"
    rc=0; run_check "$id" || rc=$?
    if [[ $rc == 1 ]]; then echo "✗ $id: still not done after apply"; exit 1; fi
  done
  for id in "${root_left[@]}"; do echo "Run as root: sudo $0 apply $id"; done
}

case "${1:-}" in
  steps) [[ $# == 1 ]] || usage; printf '%s\n' "${STEPS[@]}" ;;
  check) [[ $# == 2 ]] && known "$2" || usage; load_settings || exit 75; rc=0; run_check "$2" || rc=$?; exit $rc ;;
  show)  [[ $# == 2 ]] && known "$2" || usage; declare -f "apply_$2" "check_$2" ;;
  config-dir) [[ $# == 1 ]] || usage; load_settings
    [[ -f $INSTALLED ]] || { echo "install.sh: no service is installed ($UNIT). Install it with ./install.sh apply." >&2; exit 1; }
    echo "$CONFIG" ;;
  apply) load_settings; if [[ $# == 1 ]]; then apply_all; else [[ $# == 2 ]] && known "$2" || usage; apply_one "$2"; fi ;;
  *) usage ;;
esac
