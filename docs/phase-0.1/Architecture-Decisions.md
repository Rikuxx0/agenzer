# Phase 0.1 Architecture Decisions

## ADR-0.1-01: Hook metadata adapter

- **Context:** Observe Codex while preserving native CLI/TUI.
- **Options:** hooks; transcript tail; app-server client; `exec --json` stream.
- **Decision:** Add an opt-in-compatible command hook handler; do not install configuration. Keep `run codex` as native process launch. Support `exec --json` as a structured event stream for noninteractive sessions only; app-server is an alternative client protocol.
- **Evidence:** Local CLI v0.175.0 help, tag-pinned hook schema, official hook docs, and one real `exec --json` run through AgenZer. The later user-reported Hook result is recorded in the Phase 0.1 report addendum; this agent's runtime Hook test remained pending.
- **Security:** Metadata-only; no trust bypass.
- **Consequence:** Developer must manually add project-scoped test config and review/trust via `/hooks` to validate real hooks.

## ADR-0.1-02: Event identity and storage

- **Decision:** Extend common schema to 0.2.0 for native session, occurred/observed times, tool/turn correlation, adapter version and capture classification. Use one per-AgenZer-session JSONL with locked sequence allocation for process and hook records.
- **Evidence:** Hook schema source exposes identifiers; implementation tests verify normalization/sequence behavior with fixtures only.
- **Limits:** Native thread and item identifiers were observed in the noninteractive stream, but no Hook payloads. No fuzzy correlation or transcript log adapter.

## ADR-0.1-03: Data minimization

- **Decision:** Default metadata capture; drop prompt body, tool input and tool response. No detailed capture CLI flag yet.
- **Evidence:** Code inspection and synthetic unit tests.
- **Limits:** This reduces utility for ScopeOracle and detailed review; obtain separate explicit opt-in before detailed content capture.

## ADR-0.1-04: Live inspector

- **Decision:** Reuse existing local inspector, auto-refreshing every three seconds; use existing JSONL as read source. No separate event subscription channel.
- **Evidence:** Code path only; no real events/HTTP run by this agent. Developer separately reported the HTTP page works.
- **Limits:** Live refresh timing and event throughput unmeasured.
