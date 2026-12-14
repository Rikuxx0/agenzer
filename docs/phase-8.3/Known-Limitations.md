# Phase 8.3 — Known Limitations

- ScopeOracle predicts from completed observed events. A Turn may finish one or more operations before a prediction is received and the interrupt takes effect.
- `turn/interrupt` cancels a Turn; it cannot undo completed operations or roll back partial side effects. This release does not establish broad intervention effectiveness.
- The current model and threshold are experimental. A threshold crossing is neither a confirmed authorization violation nor proof of danger.
- Only fresh, available, fully observed, compatible same-session/connection/thread/turn predictions with matching user-supplied Authorization Context are eligible. Missing evidence abstains.
- The Adapter marks only explicitly user-initiated foreground Turns as eligible. Earlier live traces showed separate no-parent Threads that could not be conclusively classified as internal helper Threads. No fuzzy Thread merging is performed.
- Automatic interruption is off by default, ScopeOracle-only, and applies to a new session after explicit confirmation. Predictor changes clear the opt-in. Mock cannot interrupt a normal session.
- The Settings GUI, actual interruption banner, notification click navigation, and a Phase 8.3 live interruption were not verified in this run.
- The Native Notification Helper uses an ad-hoc signature with no Apple Developer Team ID. Build and signature verification passed, but authorization, LaunchServices registration, display, click behavior and app identity acceptance by macOS remain unverified.
- OS notification authorization is controlled by macOS. A denied or disabled notification does not negate an interruption already confirmed by Codex.
- Full Node integration tests were restricted by loopback/Engine `EPERM`; required-permission retries expired in automatic review. Factory tests need `scikit-learn`, absent in this environment.
- Installation through a package manager and post-install process cleanup have not been exercised in Phase 8.3.
