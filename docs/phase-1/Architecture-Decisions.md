# Phase 1 Architecture Decisions

## ADR-P1-01: Retain dependency-free CommonJS and JSONL

The current runtime is small, working JavaScript. Keep it and introduce narrow module boundaries instead of a TypeScript rewrite or database dependency. Locked per-session JSONL remains the storage backend; future storage interface functions isolate migration.

## ADR-P1-02: Project-only explicit Hook setup

Dry-run is default; `--apply` is a deliberate write. Merge existing project hooks and create backup; never edit global config or Codex trust state. Native `/hooks` review and trust remain user actions.

## ADR-P1-03: Explicit capture modes

Metadata remains default. Detailed capture is opt-in per session, allowlisted, best-effort redacted and bounded. No captured content is uploaded.

## ADR-P1-04: Inspector HTTP read API

Reuse the existing web Inspector and JSONL store. Use authenticated loopback GETs with a fragment bearer and one-second refresh for minimal independent UI. SSE/UDS push is deferred; no socket service is claimed as verified in this sandbox.

## ADR-P1-05: Evidence and lifecycle distinction

Keep legacy `SESSION_STARTED` for AgenZer and use `NATIVE_SESSION_STARTED` for Codex Hook lifecycle. Exact native IDs drive correlation; timestamp or tool-name matching is prohibited. Phase 0.1 interactive results supplied in the Phase 1 request are labeled USER_REPORTED_MANUAL_TEST.
