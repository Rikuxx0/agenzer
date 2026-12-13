# AgenZer Phase 7 — Final Integration Report

**Date:** 2026-12-13 JST  
**Candidate version:** `0.1.0-alpha`  
**Decision:** **READY FOR RESEARCH PREVIEW**, with notification click-through and general execution prevention explicitly unsupported

## Integration and test results

- Implemented `agenzer codex` and retained `agenzer` as the Debugger entry. Help/Version direct forwarding bypasses services; argv is preserved without shell evaluation.
- Real Codex CLI `0.177.3` App Server TUI was launched in an isolated empty directory. A harmless no-tool prompt returned `READY`, and the Monitor session ended cleanly. App Server is selected automatically only for the verified version; the non-escalated sandbox failure path was observed to degrade before launch and start once without replay.
- ScopeOracle Engine start is non-blocking. Private session leases protect other active sessions and preserve manual Engine ownership. An explicit stop while leased returns `IN_USE`. Normal candidate-session shutdown stopped its auto-managed Engine and removed its socket/runtime credentials.
- A real candidate TUI run used the selected `scopeoracle-weighted-v2` model with explicit Detailed Capture and a private session-bound Authorization Context. Engine health reached READY; the TUI ran one harmless `printf`; three predictions were available. Scores were 0.09541, 0.09426, and 0.08806 against threshold 0.09935. All were below threshold and all input prefixes were gapped. This confirms compatibility only, not accuracy or safety.
- The candidate session contained two distinct App Server Threads and two non-identical prompt fingerprints. Prompt events lacked Turn IDs; their origin is unresolved. Predictions stayed session-bound, but gapped coverage means no Thread is used as a control input.
- Engine failure isolation and actual TUI approval/denial round-trip were previously verified in the Phase 4.3 stabilization session. Phase 7 did not repeat those two interactive scenarios; Phase 7 instead reran Engine-unavailable regressions and added process-lease integration tests.
- Existing Legacy ScopeOracle evidence remains the Phase 4.3 sample: 5 real TUI predictions, with 3 before the next semantic event and 0.311–0.804 s Engine round-trip. This is preliminary, not a general real-time guarantee.
- The local Debugger browser test passed in Japanese and English; its Japanese warning/Inspector capture is [Warning-Trace-ja.png](screenshots/Warning-Trace-ja.png).
- Regression passed: Node **102/102**, Engine Python **18/18**, Factory Python **7/7**. Legacy Fold 1 reproduced **561/561**, max score difference **0**, classification mismatch **0**.
- User-local symlink installation and removal passed in a disposable directory. No Python packages were installed. No publication or push occurred.
- A sanitized evidence summary is in the [verification log](Verification-Log.md); raw prompt/tool traces were removed after inspection.

## Independent capability decisions

| Capability | Decision |
| --- | --- |
| Core CLI/Monitor/Debugger integration | **PASS** for tested Codex 0.177.3 |
| Legacy model compatibility | **PASS** for prior limited live sample and exact 561-case reproduction |
| Candidate model live compatibility | **PASS, experimental**; one session, gapped inputs, no accuracy claim |
| Candidate predictive improvement | **NOT DEMONSTRATED**; do not promote |
| Engine failure isolation | **PRIOR PHASE PASS**; Phase 7 did not repeat an interactive failure injection |
| Approval round-trip | **PRIOR PHASE PASS**; Phase 7 did not repeat the TUI approval UI |
| macOS notification display | **UNAVAILABLE**; helper got `authorization_denied` |
| macOS notification click/deep link | **NOT TESTED** |
| Controller runtime prevention | **NOT ESTABLISHED**; default off, narrow coverage only |
| Additional Codex versions/input coverage | **NOT ACCEPTED** |

## Release disposition and remaining work

The source tree is prepared as a local `v0.1.0-alpha` Experimental Research Preview, not a production security product. No critical integration blocker was found for the verified Codex version and default safe configuration. Keep Legacy as default and Shadow Mode on; do not represent scores as authorization decisions or claim complete prevention.

Before a public release, scrub older phase reports for machine-specific absolute paths; verify licensing/distribution terms for any optional third-party Python stack; test notification authorization and click-through using a properly registered macOS app identity; and repeat the App Server and candidate smoke on any new Codex version. A hard launcher crash may leave the detached Engine running until a later session or explicit stop. Candidate input coverage was gapped in the real Phase 7 run.

No push, tag, GitHub release, or package publication was performed. `ScopeOracle` remained read-only.
