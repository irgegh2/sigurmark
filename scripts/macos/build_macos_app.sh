#!/usr/bin/env bash
set -e

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
source "$ROOT/scripts/setup_python.sh"
prepare_python build
exec "$SIGURMARK_PYTHON" "$ROOT/scripts/build.py" --dmg "$@"
