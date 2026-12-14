# AgenZer v0.1.0-alpha — Release Checklist

## Code and local package

- [x] Version remains `0.1.0-alpha`; no Git tag, push or npm publish performed.
- [x] Automatic interruption defaults OFF and requires explicit ScopeOracle consent.
- [x] Mock cannot enable normal automatic interruption.
- [x] Codex Sandbox and Approval Policy are not changed.
- [x] Swift Helper ad-hoc build and signature verification passed locally.
- [x] Focused Node tests: 22/22; Engine Python tests: 18/18.
- [ ] Full Node suite: 116/121; five integration cases were blocked by loopback/Engine `EPERM`. Elevated execution was not used because it bypasses the managed network proxy.
- [ ] Factory Python suite: 6/7; one test requires `scikit-learn`, absent from all three available Python interpreters. No Factory dependency manifest exists in the repo.
- [x] Repeat npm package dry-run after final README/report edits; no fixture, config, or credential files in the path inventory.
- [x] No verification fixture or credential files were included in the package dry-run inventory.

## Human / machine acceptance — UNVERIFIED

- [ ] Settings GUI shows exactly three controls and single Save action in Japanese and English.
- [ ] ScopeOracle opt-in prompt and predictor-switch reset are seen in the actual GUI.
- [ ] Real 0.177.4 ScopeOracle turn is interrupted, and pure TUI remains usable; no proxy-preserving TUI path available in this test environment.
- [ ] macOS banner is visible after official OS authorization.
- [ ] Clicking the interruption banner opens the exact confirmation Inspector.
- [ ] OS notification denied/OFF behavior is seen on the target Mac.
- [ ] Side-effect comparison documents completed, running, and not-started harmless operations; only one marker pair is authorized and marker deletion is not authorized.
- [ ] Ambiguous/helper Threads are excluded in a real session.
- [ ] Installed CLI launches without leaving an Engine process.
- [ ] Japanese Debugger screenshot captured.
- [ ] Follow the [manual final verification procedure](./Manual-Final-Verification.md) from a proxy-preserving user terminal.

## Release decision

**HOLD for Research Preview distribution/demo sign-off.** The repository contains a local alpha candidate, but the unchecked UI, TUI, notification, and intervention-effectiveness criteria are required for release acceptance. Keep automatic interruption OFF unless it is used deliberately in an isolated research session.
