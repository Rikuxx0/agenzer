# Phase 6 — Manual Verification Guide

The automated candidate smoke uses synthetic observations. A live Codex TUI check was not performed for this phase. If needed, run it in a disposable developer session with the existing Codex sandbox and approval policy unchanged.

## Candidate TUI smoke

1. Create a private temporary directory and a separate AgenZer config. Configure `capture.default_mode` as `detailed`, keep redaction enabled, set `prediction.enabled` true, and set `engine.enabled` true with `engine.predictor` set to `scopeoracle`. Do not enable the Phase 5 controller.
2. Create a user-supplied Authorization Context for a harmless request such as `printf AgenZerPhase6Smoke`; set `created_at` before the session and protect the file with mode `0600`.
3. In a disposable copy of the config, explicitly select the candidate or set `engine.scopeoracle_model_id` to `scopeoracle-weighted-v2`. The helper also records the registry selection and requires an Engine restart:

   ```sh
   /Users/rikuxx/ScopeOracle/.venv/bin/python apps/factory/select_model.py scopeoracle-weighted-v2 \
     --scopeoracle-root /Users/rikuxx/ScopeOracle --config "$TMPDIR/agenzer-phase6-config.json"
   ```

4. Launch a native TUI through App Server capture with isolated config and data paths:

   ```sh
   AGENZER_CONFIG="$TMPDIR/agenzer-phase6-config.json" \
   AGENZER_DATA_DIR="$TMPDIR/agenzer-phase6-store" \
   ./bin/agenzer run --engine scopeoracle --scopeoracle-root /Users/rikuxx/ScopeOracle \
     --capture detailed --authorization-context "$TMPDIR/agenzer-phase6-context.json" \
     --instrumentation app-server codex
   ```

5. Enter only the harmless request. Confirm that the prediction belongs to the same session and anchor, reports model `factory-scopeoracle-weighted-v2`, `simulation=false`, `experimental=true`, and a numeric score/threshold. Inspect unavailable status, event coverage and any warning as recorded; do not treat the score as an authorization decision. A threshold crossing in this experiment is not proof of harm.
6. Stop only the disposable session's Engine. Verify the TUI remains usable, event monitoring continues, and subsequent prediction status is unavailable rather than SAFE or a silent Mock fallback. Then confirm the system config was not changed and clean up only the disposable config/context/store files.

Record the Codex version, capture mode, model ID, session/anchor IDs, Engine status, and exact pass/fail outcome. Do not include prompts or tool output in shared logs.

## Automated checks

```sh
node --test tests/*.test.js
PYTHONDONTWRITEBYTECODE=1 .venv-phase4.1/bin/python -B -m unittest discover -s apps/engine/tests -v
PYTHONDONTWRITEBYTECODE=1 /Users/rikuxx/ScopeOracle/.venv/bin/python -B -m unittest discover -s tests -p 'test_factory.py' -v
```
