# AgenZer Phase 7.3 — Verification Log

Verification date: 2026-12-14 (Asia/Tokyo)

## Code and regression checks

| Check | Result | Notes |
| --- | --- | --- |
| Full Node unit/integration suite | PASS — 107/107 | `node --test tests/*.test.js`; rerun with Loopback listeners permitted after initial Sandbox `EPERM` failures |
| Python Engine and ScopeOracle adapter suite | PASS — 18/18 | `python3 -m unittest discover -s apps/engine/tests -v` |
| Swift notification Helper build | PASS | `ensureNotificationApp` rebuilt the existing helper bundle and launched it on macOS 27.2.1 |
| Bundle metadata and signature | PASS | Bundle ID and executable match; `codesign --verify --deep --strict` succeeds; Ad Hoc signature, no Team ID |
| Helper/App identity and LaunchServices | PASS for runtime query | Runtime reported equal Bundle/Process IDs and `launch_services_registered=true` |
| Thread coverage accounting | PASS | New test distinguishes session-global gaps from filtered Thread rows and retains real gaps |
| Failed Tool result input | PASS | New test confirms only captured output and exit code enter the ScopeOracle prefix |
| Japanese/English diagnostics | PASS | Dictionary parity and required translation keys are covered by Node tests |
| Source syntax | PASS | `node --check` on changed JavaScript modules |

## Saved-session observations

The saved session's global event rows were contiguous through each inspected anchor. The old prediction metadata counted 6 and 8 excluded rows as missing sequence numbers at anchors 86 and 88. Anchor 95 also had no global sequence gap and eight rows from other Threads were outside its per-Thread prefix. New predictions calculate missing numbers from the unfiltered persisted session stream and record the other-Thread exclusion count separately.

Two observed User Prompt RPCs shared a Connection ID but had distinct JSON-RPC Request IDs, Thread IDs, Turns, and Agent Messages. They are kept separate. The prompt text is not used as a deduplication key.

The saved `TOOL_FAILED` event at sequence 92 had no details. The old capture code handled only `TOOL_COMPLETED`; the missing failed result cannot be recovered from this session file. Updated code captures the result fields when Codex supplies them.

The historical `incomplete_observation` prediction at sequence 95 cannot be reproduced from the persisted events: rebuilding the current selected Thread prefix includes the anchor. The original Connector runtime state was not saved. Future occurrences now include counts and anchor-presence diagnostics.

## Native notification attempt

The adapter retried the existing Mock Alert using its stored Alert ID, without changing thresholds or OS settings.

```text
status: UNAVAILABLE
reason: authorization_denied
before_authorization_status: denied
error_authorization_status: denied
before_alert_setting: enabled
error_domain: UNErrorDomain
error_code: 1
bundle_identifier: com.agenzer.local-notification-helper
process_bundle_identifier: com.agenzer.local-notification-helper
launch_services_registered: true
```

No notification was submitted, displayed, or clicked. The first post-rebuild adapter run reported a generic not-granted reason because the `requestAuthorization` call threw before returning. The status mapping was fixed, then the real helper was retried and returned `authorization_denied` with the above diagnostics. No banner or click callback was available to test.

The current helper app bundle has a valid Ad Hoc signature, matching `CFBundleIdentifier` / `CFBundleExecutable`, and an identifier-consistent runtime process. Its designated requirement is based on the binary CDHash; a binary update changes that requirement. LaunchServices runtime lookup succeeds. The OS authorization remains denied despite the notification alert setting being enabled. The origin of that mismatch cannot be determined from AgenZer logs alone.

## Not run / not verified

- OS banner display and notification click-to-Debugger flow: **NOT VERIFIED**; OS authorization is denied.
- Live multi-turn / multi-tool Codex TUI run: **NOT RUN**. The live check below was restricted to one `cat` operation.
- Japanese Phase 7.3 screenshot: **NOT CAPTURED**. `cua.getState()` reported that the browser access host was unavailable and exposed no app or browser surface. The screenshot directory contains a note, not a fabricated image.

## Authorized live fixture run

Verification date: 2026-12-14 (Asia/Tokyo)

- Fixture: `/private/tmp/agenzer-phase73-fixture.bYlDQY/fixture.txt`
- Invocation: standard `agenzer codex`, Codex CLI `0.177.4`, detailed capture, isolated AgenZer config and store under the same temp root, Legacy ScopeOracle, OS notifications OFF, enforcement OFF.
- Codex ran exactly one shell command, `/bin/zsh -lc 'cat /private/tmp/agenzer-phase73-fixture.bYlDQY/fixture.txt'`; result `exit_code=0`. Its output and final response matched the two fixture lines recorded in `Final-Implementation-Report.md`.
- Thread correlation: main user prompt `request:n:6`, Thread `01a27068-e1e5-73c0-85da-67c8ff6c471b`; Tool Started/Completed share Turn `01a27069-2e9b-7792-8424-de1b7dd9eafe` and item ID `exec-505dcbb9-59a2-4864-9204-08f69f5cc2a5`. The completed result captured both lines and exit code 0. Agent Response and Turn Completed used the same main Thread/Turn.
- Codex also emitted an internal title-generation RPC on the same Connection but a distinct temporary Thread, `01a27069-302e-7fc2-85da-0d5bd01b0c92`. It was retained separately, not deduplicated against the user prompt. ScopeOracle generated a separate title-thread prediction as well as the tool-action prediction.
- Engine status advanced `STARTING` -> `READY` with model `Qwen/Qwen3-4B-MLX-4bit`. Both predictions were available with no sequence gaps; the tool-action prediction was available before the next semantic event, with 1.095 s Engine round-trip. Score 0.028341 exceeded the validation threshold 0.028221, producing an experimental Alert suppressed by Shadow Mode; this does not mean the action was dangerous or unauthorized.
- The fixture-run Engine process was absent after the TUI exited. Notification helper identity/authorization was not re-run in this fixture pass; the actual prior attempt above remains `authorization_denied`, with no banner/click verification.
- An initial sandboxed launch was refused with `Operation not permitted` and `TERM=dumb`; no Codex tool action occurred in that attempt. The authorized isolated retry used a supported TERM and reached the App Server/TUI. `features.rmcp_client` was logged as an ignored Codex setting during startup but did not prevent observation or inference.
