#!/bin/sh
# Installs the Meatspace client on this machine, as you and not as root, and connects it to a Meatspace server:
#
#   curl -fsSL https://<server>/machines/install.sh | sh -s -- https://<server> [--folder <folder>]... [--terminals | --no-terminals]
#
# It asks for the code Meatspace shows in Admin, Hosts. Running it again updates the client and keeps the pairing, as
# `meatspace-client update` does. Everything goes in ~/.local/share/meatspace-client, with its own Node, but for the
# command in ~/.local/bin, the settings in ~/.config/meatspace-client and the service.
set -eu

NODE=26.15.1
sum_of() { # from https://nodejs.org/dist/v26.15.1/SHASUMS256.txt
  case $1 in
    linux-x64) echo 1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd ;;
    linux-arm64) echo 445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5 ;;
    darwin-x64) echo e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32 ;;
    darwin-arm64) echo 61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515 ;;
  esac
}

say() { printf '%s\n' "$*"; }
fail() { printf '%s\n' "$*" >&2; exit 1; }

platform() {
  case $(uname -s) in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) fail "The Meatspace client runs on Linux and macOS." ;;
  esac
  case $(uname -m) in
    x86_64 | amd64) cpu=x64 ;;
    aarch64 | arm64) cpu=arm64 ;;
    *) fail "There's no Meatspace client for this processor ($(uname -m))." ;;
  esac
  if [ $os = linux ] && ls /lib/ld-musl-* >/dev/null 2>&1 &&
    ! ls /lib*/ld-linux-* >/dev/null 2>&1 && ! ls /lib/*/ld-linux-* >/dev/null 2>&1; then
    fail "The Meatspace client needs a Linux with glibc, which this one (Alpine, say) doesn't have."
  fi
  echo "$os-$cpu"
}

check_sum() { # <file> <sum>
  if command -v sha256sum >/dev/null; then got=$(sha256sum "$1"); else got=$(shasum -a 256 "$1"); fi
  [ "${got%% *}" = "$2" ] || fail "What came from nodejs.org isn't the Node this expects; nothing was installed."
}

# Gives up on a server that says nothing for a minute.
fetch() { curl -fsSL --connect-timeout 30 --speed-limit 1 --speed-time 60 "$@"; }

install_node() {
  [ ! -x "$DATA/node-$NODE/bin/node" ] || return 0
  say "Getting Node $NODE"
  name=node-v$NODE-$PLATFORM
  fetch "https://nodejs.org/dist/v$NODE/$name.tar.gz" -o "$NEW/node.tar.gz"
  check_sum "$NEW/node.tar.gz" "$(sum_of "$PLATFORM")"
  tar -xzf "$NEW/node.tar.gz" -C "$NEW"
  rm -rf "$DATA/node-$NODE"
  mv "$NEW/$name" "$DATA/node-$NODE"
}

install_client() {
  say "Getting the client from $SERVER"
  mkdir "$NEW/client"
  fetch "$SERVER/machines/client.tar.gz" -o "$NEW/client.tar.gz"
  tar -xzf "$NEW/client.tar.gz" -C "$NEW/client" 2>/dev/null ||
    fail "$SERVER didn't send the client. If it's behind a login proxy, that has to let /machines/ through."
  BUILD=$(cat "$NEW/client/build")
  case $BUILD in '' | *[!0-9a-f]*) fail "What $SERVER sent isn't a Meatspace client." ;; esac
  if [ ! -d "$DATA/versions/$BUILD" ]; then
    say "Getting Claude and Codex (a few minutes)"
    (cd "$NEW/client" && PATH="$DATA/node-$NODE/bin:$PATH" npm ci --cache "$NEW/npm" --omit=dev --ignore-scripts --no-audit --no-fund --no-progress --no-update-notifier --loglevel=error)
    # What the service finds when the machine has none of its own.
    mkdir "$NEW/client/bin"
    ln -s "$DATA/node-$NODE/bin/node" "$NEW/client/bin/node"
    claude=node_modules/@anthropic-ai/claude-agent-sdk-$PLATFORM/claude
    [ -x "$NEW/client/$claude" ] || fail "Claude didn't come with the client; nothing was changed."
    ln -s "../$claude" "$NEW/client/bin/claude"
    # A script for Node, which may not be on the PATH it's run from.
    printf '#!/bin/sh\nexec "%s" "%s/current/node_modules/.bin/codex" "$@"\n' "$DATA/node-$NODE/bin/node" "$DATA" > "$NEW/client/bin/codex"
    chmod 755 "$NEW/client/bin/codex"
    "$NEW/client/bin/node" "$NEW/client/client/main.js" --help >/dev/null
    mkdir -p "$DATA/versions"
    mv "$NEW/client" "$DATA/versions/$BUILD"
  fi
  [ -z "$GET_ONLY" ] || return 0
  ln -s "versions/$BUILD" "$NEW/current"
  # In one step, so there's always one to start; mv would put it in the folder the old link leads to.
  "$DATA/node-$NODE/bin/node" -e 'fs.renameSync(process.argv[1], process.argv[2])' "$NEW/current" "$DATA/current"
  mkdir -p "$BIN"
  printf '#!/bin/sh\nexec "%s/current/bin/node" "%s/current/client/main.js" "$@"\n' "$DATA" "$DATA" > "$NEW/command"
  chmod 755 "$NEW/command"
  mv "$NEW/command" "$BIN/meatspace-client"
}

# What an install that was cut off left behind. Older versions go when the client starts.
remove_leftovers() {
  for old in "$DATA"/new.*; do [ "$old" = "$NEW" ] || rm -rf "$old"; done
}

ask_code() {
  CODE=${MEATSPACE_CODE-}
  [ -z "$CODE" ] || return 0
  if ! (: </dev/tty) 2>/dev/null; then
    [ -n "$PAIRED" ] && return 0
    fail "Run this in a terminal: it asks for the code Meatspace shows."
  fi
  if [ -n "$PAIRED" ]; then printf 'Code from Meatspace (Enter to keep the pairing this machine has): ' >/dev/tty
  else printf 'Code from Meatspace: ' >/dev/tty; fi
  read -r CODE </dev/tty
  [ -n "$CODE$PAIRED" ] || fail "Without the code this machine can't be connected."
}

main() {
  [ "$(id -u)" != 0 ] || fail "Run this as yourself, not as root: the client can do what the account it runs as can."
  SERVER=${1-}
  case $SERVER in
    https://* | http://localhost | http://localhost:* | http://127.0.0.1 | http://127.0.0.1:*) ;;
    *) fail "Give the server's address, as in: sh -s -- https://meatspace.example.com" ;;
  esac
  SERVER=${SERVER%/}
  shift
  UPDATE=
  GET_ONLY=
  # Every client there is updates itself with these, in this order: see server/src/machines/handshake.ts.
  if [ "${1-}" = --update ]; then UPDATE=1; shift; fi
  if [ "${1-}" = --get-only ]; then GET_ONLY=1; shift; fi
  # Now rather than after the downloads.
  flag=
  for arg in "$@"; do
    [ "$flag" != --folder ] || [ -d "$arg" ] || fail "There's no folder $arg here: make it first, or give another."
    flag=$arg
  done
  for tool in curl tar; do command -v $tool >/dev/null || fail "This needs $tool."; done
  PLATFORM=$(platform)
  DATA=${XDG_DATA_HOME:-$HOME/.local/share}/meatspace-client
  BIN=$HOME/.local/bin
  PAIRED=
  [ ! -f "${MEATSPACE_CLIENT_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/meatspace-client}/config.json" ] || PAIRED=1
  CODE=
  [ -n "$UPDATE" ] || ask_code
  # Only pairing sets these, so they aren't passed over in silence.
  if [ -z "$CODE" ] && [ $# != 0 ]; then
    fail "Folders and terminals are set with a new code, or here with meatspace-client folders and meatspace-client terminals. To only update: meatspace-client update"
  fi

  mkdir -p "$DATA"
  NEW=$(mktemp -d "$DATA/new.XXXXXX")
  trap 'rm -rf "$NEW"' EXIT
  trap 'exit 1' HUP INT TERM
  remove_leftovers
  install_node
  install_client
  [ -z "$GET_ONLY" ] || return 0
  if [ -n "$CODE" ]; then printf '%s\n' "$CODE" | "$BIN/meatspace-client" pair "$SERVER" "$@"; fi
  "$BIN/meatspace-client" service install
  say ""
  "$BIN/meatspace-client" status
  if [ -z "$UPDATE" ]; then
    say "" "Agents here can be put in any permission mode up to Auto; meatspace-client loosest-mode changes that." \
      "Updates wait for you to run meatspace-client update. With meatspace-client auto-update on it updates itself when nothing runs here, which lets the server supply what runs on this machine."
  fi
  case :$PATH: in *":$BIN:"*) ;; *) say "" "The command is $BIN/meatspace-client; $BIN isn't on your PATH." ;; esac
}

# Last, so nothing runs until all of it is here.
main "$@"
