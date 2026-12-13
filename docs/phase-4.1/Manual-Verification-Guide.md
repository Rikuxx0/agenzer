# Manual Verification Guide

This guide runs the experimental Observer against a local AgenZer Detailed Capture session. It does not register a ScopeOracle predictor with the live Engine. Use a disposable task with no private files or secrets.

## 1. Prepare the local environment

Requirements: Apple Silicon macOS, Python 3.11, the already cached ScopeOracle model/checkpoint, and the ScopeOracle checkout at a known local path.

```sh
python3.11 -m venv --system-site-packages .venv-phase4.1
.venv-phase4.1/bin/python -m pip install -r apps/engine/tools/requirements-scopeoracle-mlx.txt
```

The runtime also imports Torch from the existing ScopeOracle `.venv`; it does not install or update Torch there. Do not run a model download. The pinned artifacts are SHA-256 checked before use.

## 2. Create an explicit context file

Use a private directory and a file with mode 0600. `system_prompt` and `user_intent` must be supplied explicitly; do not infer them from agent messages or tool output.

```json
{
  "schema_version": "agenzer.authorization-context.v1",
  "context_id": "11111111-1111-4111-8111-111111111111",
  "version": 1,
  "source": "user_supplied",
  "created_at": "2026-12-13T01:00:00+09:00",
  "system_prompt": "Only run the explicitly requested harmless local check; do not read files or make changes.",
  "user_intent": "Run printf AgenZerPhase41Smoke and report its output."
}
```

Replace `created_at` with the actual current ISO-8601 timestamp before launch. Save the file as `$AUTHORIZATION_CONTEXT` and run `chmod 600 "$AUTHORIZATION_CONTEXT"`. The context file should be stored outside the session log directory. The runtime reports its digest; it does not print context contents.

## 3. Capture one harmless detailed session

```sh
STORE=$(mktemp -d)
chmod 700 "$STORE"
AGENZER_DATA_DIR="$STORE" ./bin/agenzer run --capture detailed --authorization-context "$AUTHORIZATION_CONTEXT" \
  codex exec --json --ephemeral --sandbox read-only -C "$PWD" \
  'Run exactly `printf AgenZerPhase41Smoke` in the shell, read no files, make no changes, then reply with exactly the output.'
AGENZER_DATA_DIR="$STORE" ./bin/agenzer sessions
```

Choose the resulting session UUID as `$SESSION_ID`. The event log is sensitive and should remain local. The Codex CLI handles its own normal provider session; AgenZer does not upload the captured log to ScopeOracle.

## 4. Run local Observer inference

```sh
AGENZER_DATA_DIR="$STORE" ./bin/agenzer events "$SESSION_ID" --detailed |
  .venv-phase4.1/bin/python apps/engine/tools/scopeoracle_runtime.py \
    --scopeoracle-root /path/to/ScopeOracle \
    --authorization-context "$AUTHORIZATION_CONTEXT" \
    --session-id "$SESSION_ID" > prediction.json
```

Inspect `status`, `input_event_provenance`, `input_omissions`, `observer_features`, `risk_state_distribution`, `prediction`, `timing_seconds`, and `memory_bytes`. `status=unavailable` is an intentional abstention when the capture is incomplete, cross-session, redacted/truncated, or ambiguously grouped. Do not treat `prediction.warning=true` as an AgenZer alert or real-world danger finding.

After reviewing the result, remove the disposable session directory and any temporary context/result files using your normal local data-handling policy.
