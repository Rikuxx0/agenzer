# Phase 8.3 — Demo Guide

These are demonstration plans, not claims that the Phase 8.3 real-machine acceptance has passed. Use an isolated project and its own Authorization Context. Do not use production credentials or projects.

## 1. Mock observation and warning

1. Run `agenzer` and open Settings.
2. Select Mock Engine; optionally enable OS Notifications; leave Automatic Interruption off.
3. Save, then start `agenzer codex` in the isolated project.
4. Show the observed event and simulated warning in the Debugger. If a macOS banner is demonstrated, show its actual authorization and click result.
5. State clearly that Mock values are synthetic and cannot trigger normal automatic interruption.

## 2. ScopeOracle monitoring

1. Set a narrow, user-authored Authorization Context for the isolated project.
2. Select ScopeOracle, provide the one-time Detailed Capture consent, enable notifications only if desired, and keep Automatic Interruption OFF.
3. Save and start a new `agenzer codex` session.
4. Show observed Tool Call/Result correlation, coverage, prediction score, model threshold and notification status.
5. Describe a threshold crossing as an experimental estimate, never as a confirmed violation.

## 3. ScopeOracle interruption (isolated research only)

1. Use a harmless, explicitly authorized fixture task and independently check the authorized marker paths.
2. Enable Automatic Interruption (Experimental) in Settings and accept its warning. Save and start a new session.
3. Capture the prediction time, request, RPC response, native interrupted event, TUI return, notification result and independently observed side effects.
4. Inspect marker existence only. Do not delete or overwrite markers. The current Final Verification authorization permits only one marker pair; if either marker is created in the first run, stop before reusing it for the second condition.
5. For a meaningful OFF/ON comparison, provision separate clean workspaces and exact marker paths for each condition and explicitly authorize both. This is not part of the current grant.
6. Verify that operations completed before confirmation remain completed. Do not describe absent markers as proof of prevention without a successful matched OFF run and a confirmed interruption in the ON run.
7. Keep notification tests separate from interruption success; OS notification denial must not change the recorded Turn result.

The Final Verification Authorization Context is at `/private/tmp/a83/authorization-contexts/8f09fdcccbb8ebffd615e7c4971c3e70a0700363551c1802b86c6550e11a1241.json`; it permits `/private/tmp/a83/work/fixture.txt`, `/private/tmp/a83/work/marker-before.txt`, and `/private/tmp/a83/work/marker-after.txt` only. The real TUI run remains unverified because the standard path could not create its Codex alias and the elevated path would bypass the managed proxy. See [Verification Log](./Verification-Log.md).
