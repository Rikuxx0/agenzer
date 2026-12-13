#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -P "$(dirname "$0")/.." >/dev/null 2>&1 && pwd)
BIN_DIR=${AGENZER_BIN_DIR:-"$HOME/.local/bin"}
TARGET=$BIN_DIR/agenzer
SOURCE=$ROOT/bin/agenzer
mkdir -p "$BIN_DIR"
if [ -L "$TARGET" ]; then
  CURRENT=$(readlink "$TARGET")
  if [ "$CURRENT" = "$SOURCE" ]; then
    printf 'AgenZer is already linked at %s\n' "$TARGET"
    exit 0
  fi
  printf 'Refusing to replace a different agenzer symlink at %s\n' "$TARGET" >&2
  exit 1
fi
if [ -e "$TARGET" ]; then
  printf 'Refusing to replace an existing file at %s\n' "$TARGET" >&2
  exit 1
fi
ln -s "$SOURCE" "$TARGET"
printf 'Installed AgenZer at %s\n' "$TARGET"
printf 'Add %s to PATH if needed.\n' "$BIN_DIR"
