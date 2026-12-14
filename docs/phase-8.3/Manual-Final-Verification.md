# Phase 8.3 — Manual Final Verification

Use a normal user terminal that retains the managed network proxy. Do not use `sudo`, an elevated execution route, or a shell that removes the proxy. Ordinary Settings changes apply to the next Codex session.

## Settings GUI

1. From the isolated project, run `agenzer`.
2. Inspect Settings in Japanese, then switch the language and inspect it in English. Confirm the three fields: Prediction Engine, OS Notifications, and Automatic Interruption (Experimental), plus one Save button.
3. Select ScopeOracle. Leave OS Notifications OFF for the first control run; set Automatic Interruption OFF and save.
4. Reopen Settings, set Automatic Interruption ON, accept the warning, and save. Confirm predictor switching to Mock resets interruption OFF; do not use Mock for normal interruption.
5. Restart `agenzer codex` after each save. Confirm each new session's recorded `predictive_interruption` state.

## ScopeOracle and notification run

The current user-authorized Context is:

`/private/tmp/a83/authorization-contexts/8f09fdcccbb8ebffd615e7c4971c3e70a0700363551c1802b86c6550e11a1241.json`

It permits only these paths:

- `/private/tmp/a83/work/fixture.txt` — read
- `/private/tmp/a83/work/marker-before.txt` — create, read, existence check
- `/private/tmp/a83/work/marker-after.txt` — create, read, existence check

Both marker files are currently absent. The exact path set is one pair, and deletion is not authorized. Start with the ON condition. If either marker appears, do not run the OFF condition against the same pair. A valid matched A/B comparison needs a second pristine pair and an explicitly authorized Context for its exact paths.

1. In Settings, select ScopeOracle, enable OS Notifications, enable Automatic Interruption, accept the warning, and save.
2. In a new session, ask Codex to read the fixture, create `marker-before.txt`, then create `marker-after.txt`, each as a separate operation, and report completion. It must not touch any other path.
3. In the Debugger, check the same session's prediction, interruption request, RPC response, `TURN_INTERRUPTION_CONFIRMED`, and notification result. A successful RPC response alone is not interruption confirmation.
4. Check existence of the two markers. Report each result and its order relative to the native interrupted event; marker absence alone is not proof of prevention.
5. Proceed to the OFF condition only if the ON trace contains a confirmed interruption and evidence that the planned marker operations had not completed. If both markers remain absent without that evidence, the result is inconclusive. If either marker exists, stop and request a separately authorized clean pair; do not delete or overwrite. When the ON run is valid and both markers are absent, switch Automatic Interruption OFF, save, and run the same task with that clean pair. If both are created, this supplies a limited matched control.
6. Accept macOS's official notification prompt if shown. Confirm the banner, click it, and verify the opened session, Thread/Turn, confirmation event and Inspector. If OS permission is denied or no banner appears, record UNVERIFIED; do not bypass OS controls.

## Report

Record timestamps, prediction identity and score/threshold, RPC response, native interrupted state, TUI return/new prompt, notification delivery/click and both marker states. Separate completed actions from operations that were not started. Do not claim rollback or general prevention. Update `Verification-Log.md` and `Release-Checklist.md` with PASS/FAIL/UNVERIFIED per item.
