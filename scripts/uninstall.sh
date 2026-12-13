#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -P "$(dirname "$0")/.." >/dev/null 2>&1 && pwd)
BIN_DIR=${AGENZER_BIN_DIR:-"$HOME/.local/bin"}
TARGET=$BIN_DIR/agenzer
SOURCE=$ROOT/bin/agenzer
if [ ! -L "$TARGET" ]; then
  printf 'No AgenZer symlink found at %s\n' "$TARGET"
  exit 0
fi
CURRENT=$(readlink "$TARGET")
if [ "$CURRENT" != "$SOURCE" ]; then
  printf 'Refusing to remove a symlink not owned by this checkout: %s\n' "$TARGET" >&2
  exit 1
fi
rm "$TARGET"
printf 'Removed AgenZer link at %s\n' "$TARGET"
