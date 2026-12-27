#!/bin/sh
# Installs the Meatspace client on another machine, as you and not as root. `npm run build` puts the client itself in it
# (scripts/pack-client.ts), which makes server/dist/meatspace-client.sh. Run that from the machine Meatspace is on:
#
#   ssh <machine> sh -s -- [--folder <folder>]... [--terminals | --no-terminals] [--claude-accounts] < server/dist/meatspace-client.sh
#
# Running it again updates the client, and without a folder keeps what's set there. It asks nothing. Everything goes in
# ~/.local/share/meatspace-client, with its own Node, but for the command in ~/.local/bin, the settings in
# ~/.config/meatspace-client and the service.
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

# The client, as scripts/pack-client.ts packs it.
packed() {
  cat <<'END_OF_CLIENT'
@CLIENT@
END_OF_CLIENT
}

install_client() {
  mkdir "$NEW/client"
  packed > "$NEW/client.b64"
  # macOS called it -D for a long time.
  { base64 -d < "$NEW/client.b64" 2>/dev/null || base64 -D < "$NEW/client.b64"; } > "$NEW/client.tar.gz"
  tar -xzf "$NEW/client.tar.gz" -C "$NEW/client"
  BUILD=$(cat "$NEW/client/build")
  case $BUILD in '' | *[!0-9a-f]*) fail "There's no client in this script: it has to be the one npm run build makes." ;; esac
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
  ln -s "versions/$BUILD" "$NEW/current"
  # In one step, so there's always one to start; mv would put it in the folder the old link leads to.
  "$DATA/node-$NODE/bin/node" -e 'fs.renameSync(process.argv[1], process.argv[2])' "$NEW/current" "$DATA/current"
  mkdir -p "$BIN"
  # With the folders used here, as Meatspace starts it without the user's own settings.
  cat > "$NEW/command" <<END
#!/bin/sh
export MEATSPACE_CLIENT_DIR="\${MEATSPACE_CLIENT_DIR:-$CONFIG}" XDG_DATA_HOME="${DATA%/meatspace-client}"
exec "$DATA/current/bin/node" "$DATA/current/client/main.js" "\$@"
END
  chmod 755 "$NEW/command"
  mv "$NEW/command" "$BIN/meatspace-client"
}

# What an install that was cut off left behind. Older versions go when the client starts.
remove_leftovers() {
  for old in "$DATA"/new.*; do [ "$old" = "$NEW" ] || rm -rf "$old"; done
}

main() {
  [ "$(id -u)" != 0 ] || fail "Run this as yourself, not as root: the client can do what the account it runs as can."
  # Now rather than after the downloads.
  flag=
  # Taken from the front and put back at the end, with a ~/ that no shell on the way expanded.
  for arg in "$@"; do
    shift
    if [ "$flag" = --folder ]; then
      case $arg in "~") arg=$HOME ;; "~/"*) arg=$HOME/${arg#??} ;; esac
      [ -d "$arg" ] || fail "There's no folder $arg here: make it first, or give another."
    fi
    set -- "$@" "$arg"
    flag=$arg
  done
  for tool in curl tar base64; do command -v $tool >/dev/null || fail "This needs $tool."; done
  PLATFORM=$(platform)
  DATA=${XDG_DATA_HOME:-$HOME/.local/share}/meatspace-client
  BIN=$HOME/.local/bin
  CONFIG=${MEATSPACE_CLIENT_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/meatspace-client}

  mkdir -p "$DATA"
  NEW=$(mktemp -d "$DATA/new.XXXXXX")
  trap 'rm -rf "$NEW"' EXIT
  trap 'exit 1' HUP INT TERM
  remove_leftovers
  install_node
  install_client
  if [ $# != 0 ] || [ ! -f "$CONFIG/config.json" ]; then "$BIN/meatspace-client" setup "$@"; fi
  "$BIN/meatspace-client" service install
  say ""
  "$BIN/meatspace-client" status
  say ""
  say "Agents here can be put in any permission mode up to the loosest one above; $BIN/meatspace-client changes that and the rest."
}

# Last, so nothing runs until all of it is here; and what runs can't take this script's own rest for its input.
main "$@" </dev/null
