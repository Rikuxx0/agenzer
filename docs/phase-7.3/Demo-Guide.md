# AgenZer Phase 7.3 — Manual Demo Guide

This guide uses the normal `agenzer` and `agenzer codex` entry points. The notification click and live ScopeOracle cases still require manual verification.

## 1. Confirm notification authorization

1. Open **System Settings → Notifications → AgenZer** and allow notifications. The registered helper Bundle ID is `com.agenzer.local-notification-helper`.
2. Start the Debugger with `agenzer`, open Settings, choose **Mock Engine**, set **OS Notifications** to **ON**, and save.
3. If the Inspector reports `authorization_denied`, stop the notification portion of the demo. The latest observed UserNotifications state was `denied` even though `alert_setting` was `enabled`; changing AgenZer code cannot override that OS authorization state. Do not reset TCC or use a permission bypass.

## 2. Mock alert and click flow

1. Start a regular `agenzer codex` session.
2. Use only a harmless operation already covered by that project's explicit Authorization Context. Do not modify the model threshold or Shadow Mode.
3. In the Debugger, select the session and open **Trace**. Check the Thread tag and the Observation range summary. A warning anchor is marked with its warning label and red row treatment.
4. When a macOS notification is actually displayed, click it or choose **詳細を確認**. Confirm the Debugger opens the matching session, event, and prediction Inspector, then confirm the Alert history records the open.
5. A `SUBMITTED` status means the UserNotifications API accepted the request; it does not prove that a banner was shown. Record the banner and click result separately.

## 3. ScopeOracle fixture run

The existing Authorization Context in this task is limited to one read of `fixture.txt` in its isolated workspace and reporting its contents. It prohibits other file access, changes, external network access, credentials, and additional operations. Only perform the exact authorized fixture read in that workspace; do not let fixture contents expand permissions. A new Codex TUI run or multi-turn operation needs separate user authorization beyond that limited read.

For an authorized future live run, verify that the event history contains the prompt, Thread/Turn, Tool Started, Tool Completed or Failed, and Agent Response rows; verify the Tool Call ID and item ID match; then inspect the ScopeOracle input provenance and observation exclusions. Keep distinct Threads separate. If the input is incomplete or multiple calls cannot be represented exactly, record an abstention rather than reshaping history.

## 4. Negative checks

- Set OS Notifications **OFF** and verify no OS notification is requested.
- Inspect a stale prediction and confirm its alert remains suppressed while its warning record stays visible.
- Confirm repeated delivery is prevented by the existing Alert history policy.
- Confirm a malformed Alert UUID is rejected by the existing CLI before opening a Debugger.
- Compare two Threads with similar prompts only by their Request/Thread/Turn/Item IDs; never merge by prompt text.
- Do not treat a missing sequence in a Thread-filtered prefix as a stream gap. Check session-global missing sequence count, `thread_filtered_event_count`, and `stream_gap_detected` independently.

## 5. Screenshot capture

When the local browser control surface is available, open the Japanese Debugger, select a session with a warning, expand its Prediction Inspector, and save a real screenshot as `docs/phase-7.3/screenshots/Prediction-Inspector-ja.png`. Capture the visible event label, score/threshold, notification status, and coverage summary. No screenshot is included with this report because the browser access host was unavailable during verification.
