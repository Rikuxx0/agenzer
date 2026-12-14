# Verification Log

Date: 2026-12-14 (Asia/Tokyo)

## Targeted tests

Command:

```sh
node --test tests/phase-3.1.test.js tests/phase-4.2.test.js tests/phase-4.3.test.js tests/phase-8.2.test.js
```

Result: **45 passed, 0 failed**.

Coverage includes persistent threshold records without notification delivery, the saved greeting-result replay, late versus running Turn timing, exact Thread isolation, Agent Message `item_id` mapping, strict interruption-confirmation correlation, notification copy, and bilingual Debugger labels.

## Full Node regression

Command:

```sh
node --test tests/*.test.js
```

Result: **125 passed, 6 failed of 131**. Failures observed:

1. `tests/phase-2.test.js`: the comparison test expected 3,001 events to be `UNAVAILABLE`, but the current comparison returned `AVAILABLE`. No comparison implementation was changed in this task.
2. `tests/phase-3.test.js` and `tests/phase-7.test.js`: isolated Engine startup exited before readiness. These failures do not reach the notification policy assertions.
3. `tests/phase-7.1.test.js` (two cases) and `tests/phase-7.test.js`: local Debugger startup returned `EPERM` before the test assertions could run.

No sandbox or OS permission bypass was attempted. The full suite did not pass; these failures are reported as observed, not waived as baseline, because a pre-change full-suite run was not captured in this task.

## Static checks

- `node --check` on modified JavaScript modules: **PASS**.
- `git diff --check`: **PASS**.
- Targeted UI locale key parity assertion: **PASS**.

## Not run / not verified

- Python tests: no Python implementation changed; not run.
- Real macOS notification authorization and OS banner display: **UNVERIFIED**.
- Clicking the interruption notification and opening the correct Inspector: **UNVERIFIED**.
- Live Codex TUI run with ScopeOracle, confirmed automatic interruption, and OS Notifications toggled both ways: **UNVERIFIED**.
- A manual-stop race after AgenZer has sent an interrupt request: **UNVERIFIED**. Codex's terminal event does not include an interruption-cause field; see the correlation limit in [Policy-Correction-Report.md](Policy-Correction-Report.md).
