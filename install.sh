#!/usr/bin/env bash
# Example deployment: installs meatspace as a systemd user service on the author's Raspberry Pi,
# behind a private Traefik. The addresses below are that Pi's; override them elsewhere (docs/INSTALL.md). Self-contained:
# the Pi installer calls it one step at a time (Installer/README.md, "Project install scripts"),
# and it also runs on its own:
#   ./install.sh steps          list steps: id<TAB>user|root<TAB>title
#   ./install.sh check <id>     0 done, 1 not done, 75 cannot tell, 2 usage error
#   ./install.sh apply <id>     do one step (idempotent)
#   ./install.sh show <id>      print what a step runs
#   ./install.sh apply          every step that is not done yet, in order
# Traefik's route, Authelia, meatstick-net and the host firewall are shared infrastructure, set
# up by the Pi installer's 'traefik', 'hostfirewall' and 'meatspace' modules.
# Env (each also under its old MEATSTICK_* name): MEATSPACE_HOST (default 10.200.252.1, meatstick-net's gateway), MEATSPACE_PORT (default
#      8095), MEATSPACE_ALLOWED_SOURCE (the one peer served, default 10.200.252.2, private
#      Traefik), MEATSPACE_CONFIG (default $SERVICES_DIR/Meatspace/config, or an existing
#      $SERVICES_DIR/Meatstick/config), MEATSPACE_NODE (see
#      deploy/run.sh), MEATSPACE_UNIT_DIR (default ~/.config/systemd/user; when set, systemctl
#      is not touched, for tests).
set -euo pipefail

# Each MEATSPACE_* setting falls back to its MEATSTICK_* name, the one before the rename.
env_of() { local new=MEATSPACE_$1 old=MEATSTICK_$1; echo "${!new:-${!old:-}}"; }

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
UNIT_DIR=$(env_of UNIT_DIR); UNIT_DIR=${UNIT_DIR:-$HOME/.config/systemd/user}
UNIT="$UNIT_DIR/meatspace.service"
HOST=$(env_of HOST); HOST=${HOST:-10.200.252.1}
PORT=$(env_of PORT); PORT=${PORT:-8095}
ALLOWED=$(env_of ALLOWED_SOURCE); ALLOWED=${ALLOWED:-10.200.252.2}
# The config folder is still the one named Meatstick until it is moved (see the cutover steps in
# docs/DEPLOY.md): an existing one is kept, a fresh install gets Meatspace/config.
SERVICES=${SERVICES_DIR:-$HOME/Desktop/services-directory}
CONFIG=$(env_of CONFIG)
[[ -n $CONFIG ]] || { CONFIG=$SERVICES/Meatspace/config; [[ -d $CONFIG || ! -d $SERVICES/Meatstick/config ]] || CONFIG=$SERVICES/Meatstick/config; }
NODE=$(env_of NODE)
# The user service before the rename: replaced by meatspace.service when this one is installed.
LEGACY_UNIT="$UNIT_DIR/meatstick.service"

STEPS=(
  "build	user	Install dependencies and build the UI"
  "config	user	Make the config folder private (0700)"
  "password	user	Set the login password (prompts)"
  "service	user	Install, enable and start the meatspace user service"
  "smoke	user	Smoke test: the server accepts connections"
  "bind	user	Verify the server listens only on meatstick-net's gateway"
)

use_systemd() { [[ -z $(env_of UNIT_DIR) ]]; }
node_bin() { "$ROOT/deploy/run.sh" --print; }
with_node() { PATH="$(dirname "$(node_bin)"):$PATH" "$@"; }
render_unit() {
  sed -e "s|@ROOT@|$ROOT|g" -e "s|@CONFIG@|$CONFIG|g" -e "s|@ADDR@|$HOST:$PORT|g" -e "s|@ALLOWED@|$ALLOWED|g" \
      ${NODE:+-e "/^Environment=MEATSPACE_CONFIG=/a Environment=MEATSPACE_NODE=$NODE"} \
      "$ROOT/deploy/meatspace.service"
}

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
  (cd "$stage" && with_node npm ci)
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
# roles. It lives outside the repo, where the Pi's ServiceBackup picks it up.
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

# The unit is rewritten every time (it depends on this checkout). Linger keeps the user manager,
# and so the service, running without a login and across reboots. Restarting kills running
# agents; they resume from their transcripts.
# Stops, disables and removes meatstick.service, which holds the same port; a no-op once gone.
retire_legacy_unit() {
  [[ -f $LEGACY_UNIT ]] || return 0
  systemctl --user disable --now meatstick.service || true
  rm -f "$LEGACY_UNIT"
}
apply_service() {
  node_bin >/dev/null || { echo "node not found (set MEATSPACE_NODE)" >&2; return 1; }
  install -d "$UNIT_DIR"
  render_unit > "$UNIT.tmp"
  mv "$UNIT.tmp" "$UNIT"
  if use_systemd; then
    retire_legacy_unit
    systemctl --user daemon-reload
    systemctl --user enable meatspace.service
    systemctl --user restart meatspace.service
    loginctl enable-linger "$USER" || echo "could not enable linger; the service stops when you log out" >&2
  fi
}
check_service() {
  [[ -f $UNIT ]] || { echo "$UNIT missing"; return 1; }
  [[ "$(render_unit)" == "$(cat "$UNIT")" ]] || { echo "$UNIT differs from deploy/meatspace.service for this checkout"; return 1; }
  use_systemd || { echo "$UNIT is current (systemctl skipped)"; return 0; }
  [[ ! -f $LEGACY_UNIT ]] || { echo "$LEGACY_UNIT still installed"; return 1; }
  local s e
  s=$(systemctl --user is-active meatspace.service 2>&1) || true
  e=$(systemctl --user is-enabled meatspace.service 2>&1) || true
  echo "meatspace.service: $s, $e"
  [[ $s == active && $e == enabled ]]
}

# Only "is it up": this host connects from the gateway address itself, not the allowed source, so
# the server accepts the connection and then drops it by design. The app is checked through
# Traefik by the Pi installer (the Authelia redirect).
apply_smoke() { check_smoke; }
check_smoke() {
  use_systemd || { echo "systemctl skipped"; return 0; }
  # Only probe a local address; otherwise the connect would go out to the default gateway.
  ip -4 -o addr show 2>/dev/null | grep -wF "$HOST" >/dev/null || { echo "$HOST is not a local address yet (meatstick-net missing?)"; return 75; }
  local i
  # A normal start on the Pi can take a minute (a deploy restarts the service just before this).
  for ((i = 0; i < 120; i++)); do
    if (exec 3<>"/dev/tcp/$HOST/$PORT") 2>/dev/null; then echo "server accepts connections on $HOST:$PORT"; return 0; fi
    sleep 1
  done
  echo "nothing answers on $HOST:$PORT"; return 1
}

# The firewall half needs root: `sudo nft list table inet host_fw | grep 8095`. Loopback
# listeners are left out: a dev server (`npm run dev`) on the same port only listens there.
apply_bind() { check_bind; }
check_bind() {
  local listeners
  listeners=$(ss -Hltn "sport = :$PORT" | awk '{print $4}' | grep -vE '^(127\.|\[::1\]:)' || true)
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
  check) [[ $# == 2 ]] && known "$2" || usage; rc=0; run_check "$2" || rc=$?; exit $rc ;;
  show)  [[ $# == 2 ]] && known "$2" || usage; declare -f "apply_$2" "check_$2" ;;
  apply) if [[ $# == 1 ]]; then apply_all; else [[ $# == 2 ]] && known "$2" || usage; apply_one "$2"; fi ;;
  *) usage ;;
esac
