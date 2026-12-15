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

## Thread-isolated freshness correction

Date: 2026-12-15 (Asia/Tokyo)

### Focused regression

Command:

```sh
node --test tests/thread-isolated-freshness.test.js tests/phase-4.2.test.js tests/phase-4.3.test.js tests/phase-8.2.test.js
```

Result: **44 passed, 0 failed**.

The cases below are implemented in `tests/thread-isolated-freshness.test.js`. They use synthetic event records and a reduced, sanitized replay of the saved P19 ordering. They do not contact an Engine or Codex App Server.

| Case | Check | Result |
|---|---|---|
| A | Thread B's later Agent Response does not stale Thread A. Separate Connections and Thread prefixes remain isolated. ScopeOracle requests remain distinct FIFO items. | PASS |
| B | A later Agent Response in the same Connection and Thread stales the older prediction. | PASS |
| C | A completed target Turn is not intervention eligible. | PASS |
| D | A later Turn on the same Thread invalidates the older Turn prediction, and the old prediction does not match the new Turn. | PASS |
| E | A Thread A prediction cannot be applied to Thread B. | PASS |
| F | An unknown Turn, missing Thread identity, auxiliary non-user-initiated Turn, and App Server anchor without a Connection ID are ineligible. The missing Connection case records incomplete observation and is not queued. | PASS |
| G | An RPC acknowledgement alone does not satisfy the notification-confirmation predicate; only the existing correlated interruption confirmation does. | PASS |
| H | The reduced P19 ordering (Thread A anchor at sequence 19, Thread B response at sequence 21) keeps Thread A's prediction fresh while retaining the session-global sequence 21. | PASS for unit replay; no live interruption claim |

The focused suite also verifies that a changed authorization-context digest is rejected. Session sequence gaps are still measured using the session-wide event stream; intentional Thread/Connection filtering does not create synthetic missing-sequence gaps.

### Full Node suite

Command:

```sh
node --test tests/*.test.js
```

Result: **134 passed, 6 failed of 140**. The same six environment or pre-existing failures recorded in the earlier full-suite run remain:

1. `tests/phase-2.test.js`: expects the 3,001-event comparison to be `UNAVAILABLE`; current code returns `AVAILABLE`.
2. `tests/phase-3.test.js`: isolated Engine exits during startup.
3. `tests/phase-7.1.test.js`: local Debugger startup returns `EPERM` (two cases).
4. `tests/phase-7.test.js`: local Debugger startup returns `EPERM`.
5. `tests/phase-7.test.js`: isolated Engine exits during startup.

The prior recorded run had **125 passed, 6 failed of 131**. The current run adds nine passing freshness subtests, with the same six failure categories and no new failing test. No sandbox, permission, or proxy bypass was attempted.

### Static checks

- `node --check` on `apps/cli/agenzer.js`, `apps/monitor/prediction/connector.js`, `apps/monitor/prediction/connector-contract.js`, `apps/monitor/prediction/thread-freshness.js`, and `tests/thread-isolated-freshness.test.js`: **PASS**.
- `git diff --check`: **PASS**.
- Python tests: **NOT RUN**. No Python or model code changed.

### Historical saved-log replay

The saved Session event JSONL and matching Prediction JSONL (session ID ending `a5ec`) were read-only replayed through the corrected `ThreadFreshnessTracker` and existing `evaluatePredictionInterruption()`.

- Anchor sequence: 19. Session-global latest semantic sequence at prediction receipt: 21. The old global comparison therefore produced `stale=true`.
- Corrected `(Session, Connection, Thread, Authorization Context)` freshness: current, latest same-Thread semantic sequence 19, `availableBeforeNextSemanticEvent=true`.
- Target Turn at receipt: RUNNING and user-initiated. No Tool Call had started in that Turn before the prediction arrived.
- Previously recorded skip reason: `prediction_stale_or_late`.
- Replayed Controller result with the recorded score and unchanged model threshold: **eligible**.

This verifies the stale-rejection root cause and corrected eligibility decision from the saved records. It does not mean an interrupt was actually sent or that a future Tool Call would have been prevented.

### Live checks not performed

- Real ScopeOracle inference with a live Codex TUI: **UNVERIFIED**.
- A live prediction causing `turn/interrupt` before a subsequent Tool Call: **UNVERIFIED**.
- Actual interruption confirmation notification and click-through: **UNVERIFIED**.
- Independent side-effect evidence that a later operation did not execute: **UNVERIFIED**.

The H regression test uses a reduced sequence pattern. The separate read-only replay above used the actual saved P19 records and also verifies eligibility only. Neither establishes that a live Codex Turn was interrupted. See [Thread-Isolated-Freshness-Fix.md](Thread-Isolated-Freshness-Fix.md).

## 2026-12-16 JST — Dual notifications and native diagnostics

Recorded against the working tree based on `91274e1`. Earlier entries describe the policy in effect at each run. See [current behavior and manual checks](Native-Notification-Diagnosis.md).

| Evidence | Result |
|---|---|
| Session `47311124-cde3-47ce-9f33-15bb2451a11a` | 70 Mock predictions, zero ScopeOracle predictions. 11 alerts suppressed for `prediction_threshold_only`, one for `stale_prediction`. No delivery attempted. |
| `node --test tests/phase-3.1.test.js tests/dual-notification-policy.test.js` | PASS 18/18. Helper responses were simulated. The click routing check inspects Swift source. |
| `node --test tests/phase-7.1.test.js` | Both tests failed at Debugger startup with `EPERM`. Settings HTTP behavior remains UNVERIFIED. |
| JavaScript syntax, Swift type checking with a writable module cache, Git whitespace check | PASS. Signature verification covered the existing bundle only. |
| Live Settings request, updated Helper launch, macOS permission, OS submission, banner, click and Debugger navigation | UNVERIFIED individually. No live diagnostic notification was sent. |
