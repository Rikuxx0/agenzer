# AgenZer Refactoring Plan

Date: 2026-12-14

## Constraints

- Preserve the pre-existing worktree changes and all CLI, API, schema, data, UI, model, and authorization behavior.
- Refactor in small responsibility-based steps. Do not move policy or alter ordering until its correlation and failure tests cover the new boundary.
- Keep Codex's native TUI, Engine lifecycle, Shadow Mode, and default-off automatic interruption unchanged.
- Do not install external packages without explicit approval; prepare a manifest from inspected imports and existing environment conventions.
- Record environment-blocked checks separately from regressions. Do not bypass the managed proxy, sandbox, or OS authorization.

## Stages

1. **Baseline and audit** — record the existing dirty worktree, file sizes, test results, dependency manifests, and dependency-cycle scan. Completed in `Codebase-Audit.md`.
2. **Protocol normalization boundary** — completed: moved App Server RPC-to-event mapping and its ID/item helpers to `apps/monitor/codex-app-server-protocol.js`. Kept the existing `codex-app-server.js` exports intact. Frame parsing, event shape, correlation, and limit values were not changed.
3. **RPC gate boundary** — completed: moved WebSocket RPC interception, ID collision checks, server request relay, and internal interruption RPC correlation to `apps/cli/app-server-rpc-gate.js`. Kept the existing bridge exports intact.
4. **Prediction contract boundary** — completed: moved persisted-event sanitization, App Server Thread isolation, ScopeOracle prefix construction, response validation, and failure reason mapping to `apps/monitor/prediction/connector-contract.js`. Kept the existing `connector.js` exports intact and consolidated the duplicate event allowlist.
5. **Local API security boundary** — completed: moved constant-time token comparison, loopback/Host/Origin/CSRF authorization, bounded JSON parsing, and JSON response headers to `apps/cli/api-security.js`. The CLI continues to re-export its existing `authorizeApiRequest` function.
6. **Factory dependency declaration** — completed: added an exact-pinned Factory requirements overlay for dependencies imported by Factory source, aligned with the existing Python 3.11 ScopeOracle environment convention. The approved temporary install attempt was blocked by managed-index DNS failure; no packages were installed. The research repository's model/runtime dependencies remain under its existing management.
7. **Verification** — completed the focused App Server/prediction/API checks, full Node and Python checks, syntax checks, Swift build/sign checks, package dry-run, and `git diff --check`. Baseline-matching environment failures are recorded in `Verification-Log.md`.
8. **Architecture and final records** — documented responsibility and data-flow boundaries, before/after line sizes, compatibility checks, and deferred work. Wider extractions remain deferred because they need broader integration coverage.

## Candidate follow-up work (not part of this pass)

- Split `agenzer.js` by executable responsibilities: first inject settings and engine dependencies, then separate local API route handlers from process orchestration. Preserve auth checks, lease ownership, output handling, and signal cleanup.
- Split `connector.js` into input normalization, Engine transport/queue, and result persistence only after current ordering, timeout, stale-result, and thread-isolation behavior is locked down by module-level tests.
- Split `debugger.js` along its existing page boundaries after confirming the static asset loader and deep-link boot order; do not change screen layout.
- Consider an AST-based complexity/lint tool only through the project's approved dependency process. No new tooling is needed for this bounded refactor.
