#!/usr/bin/env bash
# Optional: speech recognition for conversation mode, on this machine (no audio leaves it). Puts
# sherpa-onnx and NVIDIA's Parakeet TDT 0.6b v2 model (CC-BY-4.0, English) in MEATSPACE_SPEECH_DIR
# (default ~/.local/share/meatspace/speech): about 700 MB on disk, about 1 GB of memory while in use.
# Needs node, npm, curl and tar (with bzip2); no root. Meatspace finds it without a restart.
#   scripts/install-speech.sh          install (does nothing if it's there)
#   scripts/install-speech.sh check    0 installed, 1 not
set -euo pipefail

DIR=${MEATSPACE_SPEECH_DIR:-$HOME/.local/share/meatspace/speech}
ENGINE=2.0.4
MODEL=sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8
URL=https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/$MODEL.tar.bz2
SHA=a9f4d77966a4e739464084347424dbaf284f905534cf9864b76bdeb684de4bcc

installed() {
  [[ -f $DIR/model/tokens.txt ]] &&
    grep -q "\"version\": \"$ENGINE\"" "$DIR/node_modules/sherpa-onnx-node/package.json" 2>/dev/null
}

case "${1:-}" in
  check) installed && echo "speech recognition is in $DIR" || { echo "not installed in $DIR"; exit 1; } ;;
  "")
    installed && { echo "already installed in $DIR"; exit 0; }
    mkdir -p "$DIR"
    [[ -f $DIR/package.json ]] || echo '{"private":true}' >"$DIR/package.json"
    (cd "$DIR" && npm install --no-audit --no-fund "sherpa-onnx-node@$ENGINE")
    if [[ ! -f $DIR/model/tokens.txt ]]; then
      tmp=$(mktemp -d "$DIR/download.XXXXXX")
      trap 'rm -rf "$tmp"' EXIT
      curl -fL -o "$tmp/model.tar.bz2" "$URL"
      echo "$SHA  $tmp/model.tar.bz2" | sha256sum -c -
      tar -xjf "$tmp/model.tar.bz2" -C "$tmp"
      rm -rf "$DIR/model"
      mv "$tmp/$MODEL" "$DIR/model"
    fi
    installed && echo "speech recognition is in $DIR"
    ;;
  *) echo "usage: $0 [check]" >&2; exit 2 ;;
esac
