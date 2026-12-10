# Phase 0.1 Manual Verification Guide

This verifies hooks in a disposable project. It does not modify `~/.codex/config.toml` or `~/.codex/hooks.json`. Do not proceed if the disposable project's `.codex/hooks.json` already exists; preserve it and choose another empty directory.

## 1. Prepare the environment

```sh
codex --version
node --version
TEST_DIR=$(mktemp -d /private/tmp/agenzer-hook-test.XXXXXX)
mkdir -p "$TEST_DIR/.codex"
test ! -e "$TEST_DIR/.codex/hooks.json" || { echo 'hooks.json already exists; stop and choose another temp directory'; exit 1; }
printf 'local test fixture only\n' > "$TEST_DIR/fixture.txt"
printf 'Use this disposable directory: %s\n' "$TEST_DIR"
```

The command above confirms `.codex/hooks.json` is absent. In an interactive terminal, create it using this JSON with the absolute path to `apps/monitor/codex-hook.js` in this checkout (JSON strings require backslashes to be escaped). Replace `/Users/rikuxx/agenzer` below if the checkout path differs:

```json
{
  "hooks": {
    "SessionStart": [
      {"hooks": [{"type": "command", "command": "node \"/Users/rikuxx/agenzer/apps/monitor/codex-hook.js\""}]}
    ],
    "UserPromptSubmit": [
      {"hooks": [{"type": "command", "command": "node \"/Users/rikuxx/agenzer/apps/monitor/codex-hook.js\""}]}
    ],
    "PreToolUse": [
      {"hooks": [{"type": "command", "command": "node \"/Users/rikuxx/agenzer/apps/monitor/codex-hook.js\""}]}
    ],
    "PostToolUse": [
      {"hooks": [{"type": "command", "command": "node \"/Users/rikuxx/agenzer/apps/monitor/codex-hook.js\""}]}
    ],
    "PermissionRequest": [
      {"hooks": [{"type": "command", "command": "node \"/Users/rikuxx/agenzer/apps/monitor/codex-hook.js\""}]}
    ],
    "SessionEnd": [
      {"hooks": [{"type": "command", "command": "node \"/Users/rikuxx/agenzer/apps/monitor/codex-hook.js\""}]}
    ]
  }
}
```

The hook does not print event data. It stores only metadata. Codex requires review/trust for non-managed hooks. Start Codex in this test directory and use `/hooks` to inspect the exact commands and trust them yourself. Do not use `--dangerously-bypass-hook-trust` or automatic approval.

## 2. Run a harmless, isolated session

From the AgenZer checkout, use a terminal and substitute the path printed above:

```sh
cd /Users/rikuxx/agenzer
./bin/agenzer run codex --no-daemon -C "$TEST_DIR"
```

`--no-daemon` is an explicit test-only choice to keep this session's hook environment attached to its own CLI process. It avoids altering shared-daemon settings. The default `./bin/agenzer run codex` behavior remains unchanged, but hook-to-launcher session routing through an already-running shared daemon is not verified.

After `/hooks` review, enter: “Use the shell tool to print the current directory and list the single fixture filename. Do not open or modify files and do not access network resources.” Confirm the actual tool chosen in Codex and verify the fixture timestamp/content remain unchanged. Do not assume the prompt itself proves a tool call occurred.

In a second terminal, run `./bin/agenzer inspect` and select the session UUID printed by the launcher log only if needed. Inspect local JSONL metadata with a JSON parser; avoid printing prompt/tool content. Expected categories, if those hooks fire: SESSION_STARTED, USER_PROMPT, TOOL_REQUESTED, TOOL_COMPLETED, SESSION_ENDED. Record missing events rather than filling them in.

## 3. Compare and record

Record Codex version, AgenZer session ID, native session ID, event count, tool call ID pairing, which fields were present, and timestamps. Compare `PreToolUse` and `PostToolUse` IDs; if both match, that supports the pairing for this sample only. Record observation latency from hook receipt only if a trustworthy occurred-at value exists; the current handler has no occurred-at and therefore latency is unknown. Compare direct `codex` and wrapped invocation only for TUI behavior.

## 4. Cleanup

Exit Codex normally. Check for leftover `agenzer`/Codex processes using Activity Monitor or `ps` without killing unrelated sessions. Delete only the test hook file and fixture directory you created, and remove the matching AgenZer session JSONL/sequence files under the selected data directory. Do not remove unrelated Codex history or modify global Codex settings. If a hook file existed before the test, restore your own backup instead of deleting it.

## User action boundary

The agent must not accept hook trust on the developer's behalf. Review and trust the commands in the interactive Codex `/hooks` screen before the test; this manual step is required to preserve Codex's hook trust model.
