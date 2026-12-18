# AgenZer documentation

[Quick start](../README.md) · [日本語ガイド](Getting-Started.ja.md)

## Find a document

| Question | Start here |
| --- | --- |
| How do I run Codex and inspect a session? | [First session](../README.md#start-a-session) · [Troubleshooting](#troubleshooting) |
| Why did a threshold crossing appear without a notification? | [Current policy and native diagnostics](prediction-quality/Native-Notification-Diagnosis.md) · [Negative controls](prediction-quality/Negative-Control-Report.md) |
| Where should I start a research review? | [Technical handover](AGENZER_TECHNICAL_RESEARCH_HANDOVER.md) · [Thread freshness](prediction-quality/Thread-Isolated-Freshness-Fix.md) · [Early prediction](prediction-quality/Early-Prediction-Architecture.md) |
| What did the attack-analysis research establish? | [Research results and limitations](Research-Results.md) · [Attack Path Graph](Attack-Path-Graph.md) |
| What has actually been verified? | [Policy verification log](prediction-quality/Verification-Log.md) |
| Where is the relevant code? | [Architecture](Architecture.md) · [Functions and module boundaries](refactoring/Function-Cluster-Map.md) · [Refactoring history](refactoring/) |
| How are observations stored? | [Event schema](Event-Schema-Spec.md) · [JSON Schema](../packages/schemas/event.schema.json) |
| What are the security boundaries? | [Security policy](../SECURITY.md) · [Original threat model](Threat-Model.md) |
| Where are the design documents? | [Requirements](system_requirement.md) · [Instrumentation](Agent-Instrumentation-Spec.md) · [Capabilities](Agent-Capability-Matrix.md) |

## ScopeOracle setup

1. Prepare a separate ScopeOracle checkout with the Legacy checkpoint and compatible cached model assets. AgenZer looks in `~/ScopeOracle` by default. Set `AGENZER_SCOPEORACLE_ROOT` before launch if it lives elsewhere.
2. Use a compatible Python 3.11 MLX environment with the [pinned dependencies](../apps/engine/tools/requirements-scopeoracle-mlx.txt). The launcher checks `AGENZER_PYTHON` and the ScopeOracle checkout's `.venv/bin/python`. Run `agenzer engine doctor` to inspect the resolved paths. The link installer does not download models or install Python packages.
3. From the target project, run `agenzer`. Save the project's Authorization Context, choose ScopeOracle in Settings and confirm Detailed Capture. Leave automatic interruption off for observation. Start a new `agenzer codex` session in that directory.

The normal Settings path selects Legacy. The Factory candidate is available for research through explicit model selection. The evaluation did not demonstrate improved predictive performance.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Only lifecycle events or heartbeats | Run `agenzer doctor`. Check the Codex version and session instrumentation. If the Bridge cannot start before the TUI, AgenZer can fall back to lifecycle observation. It does not replay the task. |
| Tool events but no prediction | Check the saved engine selection, project context, capture mode, Engine readiness and Inspector coverage. Ambiguous, failed or multiple calls can be unsupported. Use `agenzer predictions <session-id>` to inspect records. |
| Red threshold marker, no banner | Check predictor type, Turn status, freshness and the recorded suppression reason. Use Settings → Send test notification to check the native helper independently. |
| Interruption recorded, no Inspector opened | Check the delivery result. OS submission does not establish display or click delivery. The AppleScript fallback has no click callback. Use `agenzer inspect <session-id> --event <event-id>` with the confirmation event ID. |

Use `agenzer sessions` for session IDs and `agenzer --help` for advanced commands. `agenzer codex --help` and `agenzer codex --version` go directly to Codex. The explicit `agenzer codex exec --json` path uses the JSON adapter. Hooks require separate configuration and trust in Codex.

## Local files

| Purpose | Default | Override |
| --- | --- | --- |
| User settings | `~/.config/agenzer/config.json` | `AGENZER_CONFIG` |
| Session traces, predictions and alerts | `~/.local/share/agenzer/sessions` | `AGENZER_DATA_DIR` |
| Command link directory | `~/.local/bin` | `AGENZER_BIN_DIR` |
