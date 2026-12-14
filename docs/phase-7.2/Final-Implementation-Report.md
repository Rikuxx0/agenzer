# AgenZer Phase 7.2 — Final Implementation Report

Date: 2026-12-14 (JST)

## Changes

- The normal Settings page now has only **Prediction Engine** (ScopeOracle or Mock Engine), **OS Notifications** (ON or OFF), and Save. Japanese/English switching and the project-specific Authorization Context page are in the header.
- A dedicated authenticated Settings API maps those two choices to the existing config schema. It enables Engine and Prediction, selects Legacy for ScopeOracle, permits Mock only when selected, manages capture and predictor-specific notification flags, keeps redaction on, raw retention off, and disables enforcement for normal saves. Existing research settings and the advanced config API remain available internally.
- ScopeOracle's Detailed Capture consent is required once. A private `0600` marker tied to the active config path records that consent. Mock sessions use Metadata Capture; switching back to ScopeOracle reuses the recorded consent.
- Automatic Engine runtimes are separated by predictor/model identity under the configured local data directory. The Connector uses the matching runtime while predictions and alerts remain in the session store. A different active Engine is not reused or stopped by a predictor switch; leases stop only their own auto-managed Engine when its sessions end.
- The App Server Bridge now pauses a new client until its upstream connection and pipes are ready. Codex `0.177.4` had sent its WebSocket upgrade before that point, causing a lost first request and handshake timeout. After a real TUI prompt and tool observation succeeded, `0.177.4` was added to the verified auto-instrumentation versions. Unknown versions still use lifecycle-only observation.
- The Settings page shows missing Authorization Context, observation limits, and the last recorded macOS notification authorization/delivery state. A loaded Engine whose health request temporarily times out is shown as degraded, without claiming it is ready.

## Verification

| Acceptance item | Result | Evidence and limits |
| --- | --- | --- |
| `agenzer` opens Debugger; Settings has two fields and one Save action | **PASS** | Headless Chrome against the real loopback Inspector; Japanese and English checked. |
| Mock selection and save | **PASS** | Browser save read back `engine.enabled=true`, `prediction.enabled=true`, `allow_mock=true`, Metadata Capture. |
| Normal `agenzer codex` with Mock | **PASS** | Real Codex `0.177.4` TUI in an isolated fixture directory; 39 available Mock prediction records, all marked `simulation=true`. Engine was started and stopped automatically. |
| Real behavior observations and GUI warnings | **PASS** | TUI recorded User Prompt, Tool Started, Tool Completed. The isolated Mock session recorded 7 warning anchors. Chrome displayed warning rows and the Inspector's `模擬警告` label. |
| ScopeOracle selection and save | **PASS** | Browser saved Legacy, Detailed Capture and first-use consent; API check verified reuse after switching Mock → ScopeOracle again. |
| Normal `agenzer codex` with ScopeOracle | **PASS** | Real Codex `0.177.4` TUI with the user-provided project Authorization Context. The observed command was `/bin/zsh -lc 'cat fixture.txt'`. Three available ScopeOracle predictions were recorded with Legacy model identity and `simulation=false`. |
| Configured and actual Engine identity | **PASS for sequential sessions** | The Mock session used the Mock runtime; the later ScopeOracle session used a separate ScopeOracle/Legacy runtime. No manual Engine start/stop was used. Concurrent sessions with different predictors were not exercised on the real model. |
| Codex `0.177.4` instrumentation | **PASS** | Direct native App Server TUI worked; pre-fix bridge timed out; post-fix bridge delivered Prompt, Tool Call and prediction events. Version allowlist was changed only after this run. |
| Node regression | **PASS — 104/104** | `node --test tests/*.test.js`. |
| Engine Python regression | **PASS — 18/18** | Engine unittest discovery. |
| Factory Python regression | **PASS — 7/7** | Existing ScopeOracle virtual environment; ScopeOracle checkout unchanged. |
| macOS notification presentation/click | **UNCONFIRMED** | The API and GUI expose the last recorded status. OS display and click were not manually observed in this phase. |

The isolated test workspace and its raw traces, including the test Authorization Context, were removed after these counts were recorded. The screenshots use a separate disposable browser fixture.

## Screenshots

![Simplified Settings in Japanese](screenshots/Settings-ja.png)

![Simplified Settings in English](screenshots/Settings-en.png)

## Remaining limits

- The ScopeOracle result is a research prediction, not an authorization decision. Shadow Mode and the separate deterministic Controller policy remain in effect.
- A loaded ScopeOracle Engine can be temporarily unresponsive to the short health probe during inference. The GUI reports that state as degraded. The live run still produced three prediction records.
- The real model run tested sequential Mock and ScopeOracle sessions. Simultaneous different-model sessions were not exercised.
- OS notification delivery, display and click are controlled by macOS and remain unconfirmed here.
- Observation remains version-specific; versions other than the verified `0.177.3` and `0.177.4` are not automatically promoted.
