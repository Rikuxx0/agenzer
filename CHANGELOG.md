# Changelog

## 0.1.0-alpha — 2026-12-13

- Added `agenzer codex` as the simple Codex launcher alias while preserving the existing advanced CLI.
- Added exact argv forwarding and direct Codex help/version handling.
- Automatically selects the verified Codex 0.177.3 App Server path and Exec JSON for `codex exec --json`; other command/version combinations report reduced lifecycle observation.
- Made configured Engine startup non-blocking and added per-session ownership leases so shared and manually started Engines are preserved.
- Added a user-local symlink installer, release metadata, and Phase 7 verification documents.
- Kept metadata capture, Shadow Mode, Controller, external notifications, training, and model promotion at their existing safe defaults.

This alpha release does not claim practical ScopeOracle predictive quality, complete operation mediation, or verified macOS notification click-through.
