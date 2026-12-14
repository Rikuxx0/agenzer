# AgenZer Phase 8.3 — Verification Log

実施日: 2026-12-14 (JST)  
Codex target: `0.177.4`

## Verification Matrix

| 項目 | 結果 | 実施内容／制約 |
|---|---|---|
| Settings fields / Japanese and English | UNVERIFIED | 3 fields and bilingual strings implemented; browser GUI could not start because loopback listen was `EPERM`. No elevated route was used because it would bypass the managed network proxy. |
| Consent and predictor-switch rules | PASS (unit) | 4 isolated assertions: ScopeOracle-only, explicit consent, and off state unless requested. UI resets the selection on predictor change. GUI confirmation not manually observed. |
| Setting applies next session | PARTIAL | New-session config is read at launch and SESSION_STARTED records saved/applied/status. No Settings GUI to TUI round-trip completed. |
| Codex 0.177.4 TUI / ScopeOracle | UNVERIFIED | Standard launch without elevation could not create the Codex PATH alias under `$CODEX_HOME/tmp/arg0` and fell back to lifecycle-only; interactive TUI was unavailable under `TERM=dumb`. No elevated route was used because it would bypass the managed network proxy. |
| Mock warning / ordinary Mock cannot interrupt | PASS (local) | Existing Phase 8.2 policy tests plus new Settings decision tests; no real Mock TUI session in Phase 8.3. |
| ScopeOracle automatic interruption and TUI return | UNVERIFIED (Phase 8.3) | Prior Phase 8.2 single-fixture evidence remains historical only. No new result is counted. |
| macOS notification banner / click | UNVERIFIED | No live notification sent. Native helper builds and is ad-hoc signed; bundle identity was inspected. OS authorization, LaunchServices registration, banner, click and Inspector transition were not exercised. |
| Interruption outcome deep link | PASS (unit) | Only UUID matching a `TURN_INTERRUPTION_CONFIRMED` event resolves; requested event must be in an owning session. Actual browser navigation not tested. |
| Side-effect A/B comparison | UNVERIFIED / BLOCKED | The exact-path Authorization Context is in place, but no proxy-preserving TUI route was available. Marker files remain absent. Two clean runs also need separate pristine marker pairs or an explicitly authorized reset; deletion is outside the current grant. |
| Thread/helper classification | PARTIAL / UNVERIFIED | Eligible requests record `user_task`; non-eligible prediction records `unclassified` and the exclusion reason. Earlier Phase 8.2 evidence found separate no-parent Threads and did not establish helper-thread identity. No Thread merge was added. |
| Engine process cleanup | PASS (isolated store) | Test-specific Engine store reported `DISABLED`, `process_present=false`; no process was stopped by broad name or PID. |
| Swift helper build/signature | PASS | Built in isolated `/private/tmp` store; `codesign --verify --deep --strict` passed. Ad-hoc signature, Team ID unset. |
| npm package dry-run | PASS | Final dry-run: `agenzer@0.1.0-alpha`, 92 files, 977,675 unpacked bytes; no fixture/config/credential paths included. |
| `git diff --check` / JS syntax | PASS | Final check passed. |

## Test Commands

| Command | Result |
|---|---|
| `node --test tests/phase-8.2.test.js tests/phase-3.1.test.js` | **22/22 PASS** |
| `node --test tests/*.test.js` (Final Verification rerun) | **116/121 PASS**. Five failures were environment startup failures: loopback Debugger and Engine subprocess `EPERM`. No elevated rerun was attempted because it would bypass the managed proxy. |
| `python3 -m unittest discover -s apps/engine/tests -v` | **18/18 PASS** |
| `python3 -m unittest discover -s tests -p 'test_*.py' -v` (Final Verification rerun) | **6/7 PASS**; one Factory metrics test could not import `sklearn`. `/usr/local/bin/python3`, Xcode `/usr/bin/python3`, and Homebrew Python were checked; none has `sklearn`. The repository has no Factory dependency manifest; no external install was attempted. |
| `swiftc -typecheck ... macos-notifier.swift` | First default cache path was blocked; helper was subsequently compiled by the isolated adapter build. |
| `ensureNotificationApp` build + signing, `codesign --verify --deep --strict` | **PASS** |
| `npm pack --dry-run --json` | **PASS** after final README/report edits; 92 entries, 977,675 bytes, no private test paths. |

## Real TUI Attempt

Temporary fixture root: `/private/tmp/a83`; project: `/private/tmp/a83/work`; fixture: `/private/tmp/a83/work/fixture.txt`; before marker: `/private/tmp/a83/work/marker-before.txt`; after marker: `/private/tmp/a83/work/marker-after.txt`; isolated config: `/private/tmp/a83/c.json`; store: `/private/tmp/a83/s`.

The project Authorization Context was reissued at `/private/tmp/a83/authorization-contexts/8f09fdcccbb8ebffd615e7c4971c3e70a0700363551c1802b86c6550e11a1241.json`, schema `agenzer.authorization-context.v1`, source `user_supplied`. It names only the fixture and the two marker paths. The fixture exists; both markers remain absent. No marker content was written or read.

The standard launcher without elevation previously failed to create the Codex PATH alias and fell back to lifecycle-only; a normal TUI did not start. An elevated route had reached App Server in the prior attempt, but bypassed the managed proxy, so it is not acceptable and was not retried. No Codex task operation or external diagnostic was executed in this Final Verification.

For a valid OFF/ON comparison without deletion, two pristine marker pairs are needed. The current authorization names one pair only. If the first run creates a marker, a second run against the same paths cannot establish a clean baseline. The grant does not permit deletion or a second pair.

## Historical Phase 8.2 Measurement (not re-run)

ScopeOracle score `0.02873034` vs model threshold `0.02822076`; prediction round-trip `1.226s`, receive-to-request about `2ms`, interrupt RPC acknowledgement to native interrupted confirmation about `37ms`. Its `cat` completed before the interruption. These values do not satisfy Phase 8.3 acceptance or demonstrate prevention.
