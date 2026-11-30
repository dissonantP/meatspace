#!/usr/bin/env bash
# Example deployment (the author's Pi): deploys the latest main: pull, install dependencies, build, then reinstall and restart
# the service (which kills running agents; they resume from their transcripts).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
git pull --ff-only
./install.sh apply build
./install.sh apply service
./install.sh check smoke

