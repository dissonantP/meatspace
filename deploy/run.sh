#!/usr/bin/env bash
# Starts the server with a node that survives nvm upgrades: it is looked up here on every start
# instead of being baked into the unit. Order: $MEATSPACE_NODE (or the old name, $MEATSTICK_NODE), then nvm's default alias (the
# newest installed version it names), then node on PATH. `run.sh --print` prints the choice.
# `run.sh run-agents <folder>`, in the folder of the copy scripts/pack-holder.ts makes, starts what runs the agents
# instead. They are its children, or the server's where that runs them itself, so node's folder and ~/.local/bin (where
# the Claude CLI lives) go on PATH for them.
# `run.sh link …` serves a link between Meatspaces to who dials it (below).
# Any other arguments go to the server.
set -eu

resolve() {
  local pinned=${MEATSPACE_NODE:-${MEATSTICK_NODE:-}}
  if [[ -n $pinned ]]; then echo "$pinned"; return; fi
  local nvm=${NVM_DIR:-$HOME/.nvm} alias="" v hops=0
  if [[ -r $nvm/alias/default ]]; then
    alias=$(<"$nvm/alias/default")
    while [[ -r $nvm/alias/$alias && $hops -lt 5 ]]; do alias=$(<"$nvm/alias/$alias"); hops=$((hops + 1)); done
    alias=${alias#v}
  fi
  # An alias that names no installed version (node, stable, lts/*, empty) means the newest one.
  case $alias in node|stable|system|lts/*|"") alias="" ;; esac
  local versions; versions=$(ls -1 "$nvm/versions/node" 2>/dev/null | sed 's/^v//' || true)
  v=$(grep -E "^${alias//./\\.}(\.|\$)" <<<"$versions" | sort -V | tail -1 || true)
  [[ -n $v ]] || v=$(sort -V <<<"$versions" | tail -1)
  if [[ -n $v && -x $nvm/versions/node/v$v/bin/node ]]; then echo "$nvm/versions/node/v$v/bin/node"; return; fi
  command -v node
}

node=$(resolve) || { echo "meatspace: no node found (set MEATSPACE_NODE)" >&2; exit 1; }
[[ -x $node ]] || { echo "meatspace: $node is not executable" >&2; exit 1; }
if [[ ${1:-} == --print ]]; then echo "$node"; exit 0; fi
# `run.sh link <socket> <link>`: what the SSH key of a link between Meatspaces is limited to (server/src/linked/serve.ts).
# Its stdin and stdout are the link, so nothing may be printed before it.
if [[ ${1:-} == link ]]; then
  shift
  exec "$node" "$(dirname "${BASH_SOURCE[0]}")/../server/dist/linked/serve.js" "$@"
fi
export PATH="$(dirname "$node"):$HOME/.local/bin:$PATH"
# Its name, like the server's below, is what tools like earlyoom know it by. It's the adapters' (holder/adapters.ts).
if [[ ${1:-} == run-agents ]]; then
  shift
  # Where install.sh sees which version runs.
  cd "$(dirname "${BASH_SOURCE[0]}")"
  exec "$node" --title=meatspace-agent main.js "$@"
fi
# Terminals need herdr-core, and nothing else starts it after a boot. It runs in its own units, so it
# outlives the server; best-effort, Terminals just report an error if it can't start.
"$HOME/.local/bin/hc" server start >/dev/null 2>&1 || true
cd "$(dirname "${BASH_SOURCE[0]}")/.."
# The name is what tools like earlyoom know a process by; only the deployed server has it, not one run for a test.
exec "$node" --title=meatspace --enable-source-maps server/dist/main.js "$@"
