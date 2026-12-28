#!/bin/sh
# Reaches a stand-in machine (see stand-in.ts) with its home in $1/home. It takes what's piped to it as a shell would,
# but for the installer: the client is there already, and the real one would install a service on this machine.
home=$1/home
[ -d "$home" ] || { echo "no machine at $1" >&2; exit 255; }
IFS= read -r first
case $first in
  "exec "*) HOME=$home exec "$home/.local/bin/meatspace-client" attach ;;
  "find "*) { printf '%s\n' "$first"; cat; } | HOME=$home exec sh ;;
  *) cat >/dev/null; echo "client installed (stand-in)" ;;
esac
