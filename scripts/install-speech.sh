#!/usr/bin/env bash
# Optional: speech recognition for conversation mode, on this machine (no audio leaves it). Puts
# sherpa-onnx and NVIDIA's Parakeet TDT 0.6b v2 model (CC-BY-4.0, English) in MEATSPACE_SPEECH_DIR
# (default ~/.local/share/meatspace/speech): about 700 MB on disk, about 1 GB of memory while in use.
# Needs node, npm and curl; no root. Meatspace finds it without a restart.
#   scripts/install-speech.sh          install (does nothing if it's there)
#   scripts/install-speech.sh check    0 installed, 1 not
set -euo pipefail

DIR=${MEATSPACE_SPEECH_DIR:-$HOME/.local/share/meatspace/speech}
ENGINE=2.0.4
# A fixed revision, so the files can't change at their source; these are the ones server/speech-worker.mjs loads.
MODEL=https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/c71fb9dd741f3f98f5149db796c59affd29341f3
FILES="928beda4b0aeebed5f577a60d7047a798228073fc3d32782ed3e7526f5760353  encoder.int8.onnx
4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41  decoder.int8.onnx
77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428  joiner.int8.onnx
ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d  tokens.txt"

installed() {
  [[ -f $DIR/model/tokens.txt ]] &&
    grep -q "\"version\": \"$ENGINE\"" "$DIR/node_modules/sherpa-onnx-node/package.json" 2>/dev/null
}

case "${1:-}" in
  check) installed && echo "speech recognition is in $DIR" || { echo "not installed in $DIR"; exit 1; } ;;
  "")
    installed && { echo "already installed in $DIR"; exit 0; }
    mkdir -p "$DIR"
    # The model first: if a download fails or is the wrong file, no engine is left behind without it.
    if [[ ! -f $DIR/model/tokens.txt ]]; then
      tmp=$(mktemp -d "$DIR/download.XXXXXX")
      trap 'rm -rf "$tmp"' EXIT
      mkdir "$tmp/model"
      while read -r _ file; do
        curl -fL --retry 3 -o "$tmp/model/$file" "$MODEL/$file"
      done <<<"$FILES"
      (cd "$tmp/model" && sha256sum -c - <<<"$FILES")
      rm -rf "$DIR/model"
      mv "$tmp/model" "$DIR/model"
    fi
    [[ -f $DIR/package.json ]] || echo '{"private":true}' >"$DIR/package.json"
    (cd "$DIR" && npm install --no-audit --no-fund "sherpa-onnx-node@$ENGINE")
    installed && echo "speech recognition is in $DIR"
    ;;
  *) echo "usage: $0 [check]" >&2; exit 2 ;;
esac
