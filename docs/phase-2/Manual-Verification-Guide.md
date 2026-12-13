# Phase 2 Manual Verification Guide

Use a disposable project and synthetic/non-sensitive task content. This guide does not require installing a frontend server or npm dependencies. Keep the native Codex approval flow and Hook Trust under developer control. Do not use existing production or personal project traces for detailed capture.

## A. Build and local startup

1. From the repository root, run:

   ```sh
   node --check apps/cli/agenzer.js
   node --check apps/debugger/public/debugger.js
   node --test tests/*.test.js
   node tests/phase-2-performance.js
   ```

2. Run `./bin/agenzer --version` and `./bin/agenzer doctor`.
3. Run `./bin/agenzer` to open the Debugger, or `AGENZER_NO_OPEN=1 ./bin/agenzer` and open the printed short-lived local URL yourself.
4. Verify the URL uses loopback and an ephemeral port. The URL fragment is a bearer token; do not post/share it. The page removes the fragment after load.
5. Verify `./bin/agenzer inspect <session-uuid>` opens the Debugger with that session selected. The default `./bin/agenzer run codex` command remains the native terminal workflow.

## B. Existing session compatibility

1. Open a saved Phase 1 session using `agenzer inspect SESSION_ID`.
2. Confirm absent `persisted_at`, prompt detail, tool detail, source, or timestamps show as unavailable; do not expect historical backfill.
3. Confirm detailed payload is only present on records whose stored capture data contains it.

## C. Metadata capture

1. Create a disposable directory and project-local Hook configuration. Review the dry run first:

   ```sh
   project="$(mktemp -d)"
   ./bin/agenzer setup codex --project "$project" --dry-run
   ./bin/agenzer setup codex --project "$project" --apply
   ```

2. In the project, explicitly review/trust only the AgenZer project Hooks through Codex's normal `/hooks` UI.
3. In a terminal with the disposable project as working directory, run:

   ```sh
   ./bin/agenzer run --capture metadata codex --no-daemon
   ```

4. Use a harmless prompt and read-only operation. Confirm metadata trace rows update without browser reload; pause Follow, select an earlier event, and verify later updates do not move the selection. Resume Follow.
5. Confirm prompt bytes/identifiers may appear while prompt text and tool content do not appear in the stored/API/UI event.

## D. Detailed capture

Repeat using `--capture detailed` only in the disposable project and with synthetic secrets, for example a literal `TEST_SECRET=not-a-real-secret`. Use a harmless `pwd`/fixture read. Review the JSONL with `agenzer events SESSION_ID --detailed` and the Event/Tool inspectors. Confirm only source allowlisted fields appear, redaction/truncation markers are visible, and data is rendered as plain text. Best-effort redaction is not a guarantee; do not use genuine secrets.

## E. Graph, tool inspection, and replay

1. Select the session. Confirm Session/Turn/Tool grouping and source IDs are visible.
2. Select a `TOOL_REQUESTED` event and inspect its tool operation. Check exact `tool_call_id`/`item_id`, pre/post records, input/output, authorization and execution status, plus `observed_at` interval.
3. Confirm missing pre/post records remain missing and an observed post event does not become `ALLOWED` or successful by inference.
4. Click graph event and derived nodes; verify trace selection and Inspector synchronize. Click a correlation edge and read its evidence label.
5. Use Step Forward/Backward, seek, and Play. Confirm the label says recorded event replay and no tool/process is launched.
6. At a pre-tool cursor, open State and verify the later post-tool output is excluded. Move to the post-tool cursor and verify it appears.

## F. Search, diff, watchpoint, export

1. Search for a literal string and combine event/source/status/capture/time filters. Clear filters and confirm hidden events were not deleted.
2. Select another saved session, compare, and inspect modified/added/removed rows and source/capture coverage. Treat differences as non-causal.
3. Add a short literal watchpoint. Confirm it highlights matching trace observations only and does not pause the agent.
4. Explicitly export Events JSON, Behavior Graph JSON, or an Observable State snapshot. Confirm no export starts automatically and no network upload occurs. Treat detailed export files as sensitive.

## G. Security and failure behavior

1. Verify the API rejects requests without a token and with an unexpected Host/Origin.
2. Use synthetic `<script>`/URL-looking text in a prompt or fixture output. Confirm it appears literally and no navigation/resource load occurs.
3. Use an invalid session UUID and a missing session; expect a client error/404 without another session's data appearing.
4. Select Metadata mode and confirm unavailable detail fields stay unavailable.
5. Stop the monitor in a disposable run or simulate missing heartbeats. Confirm stale status becomes `UNKNOWN`, and explicit degradation remains `DEGRADED`.
6. Confirm Engine remains `UNAVAILABLE` with no risk score.

## H. Shutdown and evidence

Close the Debugger and Codex normally. Reopen the saved session and confirm history remains. Remove only the test project and synthetic AgenZer session after review; do not delete unrelated Codex or AgenZer data. Record OS, Node, Codex versions, capture mode, Hook trust/routing setup, test steps, screenshots, and any missing evidence. Mark prior Phase 1 results as **USER_REPORTED_MANUAL_TEST**; mark new work as **REAL_ENVIRONMENT** only when personally repeated.
