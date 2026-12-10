# Phase 1 Manual Verification Guide

Use a disposable project, a local AgenZer data directory, and harmless fixtures only. Do not use real credentials or disable approvals/sandboxing. Review Hook content through Codex `/hooks`; do not automate trust.

```sh
TEST_DIR=$(mktemp -d /private/tmp/agenzer-p1.XXXXXX)
DATA_DIR=$(mktemp -d /private/tmp/agenzer-data.XXXXXX)
mkdir -p "$TEST_DIR/.codex"
printf 'fixture only\n' > "$TEST_DIR/fixture.txt"
export AGENZER_DATA_DIR="$DATA_DIR"
./bin/agenzer doctor --project "$TEST_DIR"
./bin/agenzer setup codex --project "$TEST_DIR" --dry-run
./bin/agenzer setup codex --project "$TEST_DIR" --apply
```

1. Start `./bin/agenzer run --capture metadata codex --no-daemon -C "$TEST_DIR"`. In `/hooks`, inspect the six project Hook commands and trust them only if expected. Run a harmless directory listing.
2. In another terminal run `./bin/agenzer sessions`, `./bin/agenzer status <uuid>`, and `./bin/agenzer inspect <uuid>`. Verify events update without manual browser refresh and match the same session. Confirm metadata JSONL does not contain prompt text, command arguments, or results.
3. Repeat only with disposable non-sensitive content using `--capture detailed`. Verify only observed allowlisted fields are stored, dummy test tokens are masked, and `data_capture` reports mode/redaction/truncation. Compare `events <uuid>` and `events <uuid> --detailed`.
4. Open a separate `./bin/agenzer run codex exec --json ...` session and verify stdout remains unchanged and JSON events are recorded.
5. Run two separate no-daemon sessions and confirm distinct AgenZer/native IDs. Test `SessionEnd` and `PermissionRequest` only if Codex invokes them naturally; do not force a permission decision.
6. Run ordinary shared-daemon `./bin/agenzer run codex` separately. Record routing as degraded if the Hook context is absent. Do not change or restart the shared daemon.
7. Test normal exit and Ctrl+C; confirm forwarded exit status and no AgenZer monitor child remains. Do not kill unrelated Codex processes.
8. Inspect/delete only the AgenZer UUID session files and the disposable project hook file. Retain or remove the timestamped backup intentionally. Codex history and global configuration are outside cleanup scope.

Listener startup may fail where loopback sockets are blocked. In that case record Inspector as unavailable and use CLI session/event commands; do not mark live UI verified.
