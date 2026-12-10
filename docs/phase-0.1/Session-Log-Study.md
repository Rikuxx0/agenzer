# Session Log Study

## Findings

Codex documentation exposes `transcript_path` to lifecycle hooks but identifies transcript serialization as an unstable interface. The Phase 0 test avoided reading user history. Phase 0.1 did not find or create an AgenZer-owned real Codex rollout or inspect a transcript. An initial sandboxed CLI attempt produced no events because Codex could not write its local state database; a later noninteractive `exec --json` run succeeded and is documented in [Test Results](Test-Results.md).

The installed CLI's `exec --json` option is an officially exposed JSONL event stream for noninteractive execution. One run was collected and normalized through AgenZer; see [Test Results](Test-Results.md). It changes the interaction mode and is not suitable for transparent native TUI monitoring. App-server also exposes structured events but is an alternative hosted-client integration, not an invisible tap on an existing CLI TUI.

## Adapter status

No reader/parser for the private rollout format is enabled. The format, entry types, partial-write rules, compression/rotation and stable identification were not verified against a fresh 0.175.0 session. The hook adapter currently captures supported hook metadata only and does not open `transcript_path`.

## Isolation and privacy decision

Do not scan all of `~/.codex/sessions`, choose a target by newest mtime, or read historical sessions. A future adapter should accept only the `transcript_path` supplied by a trusted hook for the active AgenZer session, canonicalize it under the configured Codex session root, capture the initial offset, and read only appended bytes. Raw content should remain transient unless detailed capture is explicitly enabled. Session-log ingestion is **NOT TESTED** and is not part of the Phase 0.1 PoC implementation.
