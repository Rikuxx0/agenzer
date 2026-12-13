# AgenZer Phase 3.1 — UX Report

## Assessment

**CONDITIONAL PASS — Trace, Graph, Inspector, and deep-link UX verified. macOS notification click remains unverified because UserNotifications still reported authorization denied after the user enabled AgenZer notifications and requested a retry.** The implementation returns `UNAVAILABLE` or `UNCONFIRMED` and does not fall back to AppleScript after an authorization denial or unresolved authorization request.

## Delivered

- Trace marks the exact Anchor Event with a red border, muted red background, warning icon, and text label. Mock results say **模擬警告**. The session count uses unique event IDs, so repeated Alerts for one event count once.
- Warning-only and monitor-event toggles were added. Launcher and Monitor Heartbeat rows are hidden by default. Warning filtering and alert deep links can surface a Heartbeat Anchor. Event data, sequence numbers, and storage are unchanged.
- Behavior Graph includes a warning Anchor even when the default graph filter would hide it. Only the event node whose `event_id` exactly matches the prediction Anchor is marked. Related turn/session/tool nodes do not inherit the warning style. Selecting a marked node opens its Prediction Inspector.
- Prediction Inspector presents the warning condition, target event, score, threshold, reason, notification delivery status, suppression reason, observation time, and input coverage. Static Japanese/English templates distinguish warning policy from notification delivery and state that missing warnings do not establish safety.
- Alert deep links clear conflicting trace filters, select the linked session, load all event pages, show and scroll to the Anchor row, mark it, and open the Prediction Inspector. Deleted or cross-linked records show a persistent Japanese error instead of being overwritten by the initial session list refresh. The link carries UUIDs only; the short-lived API token remains in the fragment and is removed by the page.
- A compact Swift `UNUserNotificationCenter` helper is built as an AgenZer-named `.app` under the selected data store, signed locally with an ad-hoc signature, and launched only to submit or handle a notification action. Notification `userInfo` carries only the validated Alert UUID. The handler runs the fixed Node/CLI executable with argument-array invocation and the same store path; it does not interpret notification text or launch an arbitrary URL. No LaunchAgent or login item is created.
- The `osascript` adapter and `agenzer alert open <ALERT_ID>` fallback remain available. Manual/CLI opening starts a local authenticated Debugger and forces the default browser open unless `AGENZER_NO_OPEN=1` is explicitly set for tests.

## Verification

- Baseline before Phase 3.1: 57 Node tests and 5 Python Engine tests passed.
- Current Node regression suite: **66 passed, 0 failed**. Python Engine suite: **5 passed**.
- Phase 3.1 Chrome E2E passed for Japanese/English warning rows, unique event count, suppressed/Cooldown Alert explanation, warning-only filter, default-hidden Heartbeats, Heartbeat visibility via deep link, exact Graph node styling, Anchor auto-scroll, Inspector focus, deleted Alert message, and session isolation. Existing Phase 3 Chrome E2E passed.
- Japanese screenshot: [Warning-Trace-ja.png](screenshots/Warning-Trace-ja.png). English screenshot: [Warning-Trace-en.png](screenshots/Warning-Trace-en.png).
- Swift helper compiled against macOS 27.2.1 SDK. `codesign --verify --deep --strict` passed; signature is **ad hoc** and has no Team ID or notarization.
- A real `UNUserNotificationCenter` send was attempted with a synthetic Alert. After the user reported enabling AgenZer notifications and requested a retry, the helper still returned `UNAVAILABLE: authorization_denied` (mapped from `UNErrorDomain` code 1). An earlier request timed out as `UNCONFIRMED`. No banner or click action was observed, so OS delivery and click-to-browser remain **IMPLEMENTED_NOT_VERIFIED**, not PASS.
- `node --check`, Swift compilation, and `git diff --check` passed.

## Notification limits and manual check

The callback implementation uses `UNUserNotificationCenterDelegate` for the default click and a **詳細を確認** action. Apple documents that the notification center launches the app and calls the delegate for selected actions, and that notification permission must be requested and can be denied: [notification action handling](https://developer.apple.com/documentation/UserNotifications/handling-notifications-and-notification-related-actions), [requesting notification permission](https://developer.apple.com/documentation/UserNotifications/asking-permission-to-use-notifications), [notifications-not-allowed error](https://developer.apple.com/documentation/usernotifications/unerror/code/notificationsnotallowed).

The helper uses a per-store bundle with identifier `com.agenzer.local-notification-helper` and an ad-hoc signature (`TeamIdentifier=not set`). It cannot claim a trusted Developer ID identity or branded sender approval. Apple defines `notificationsNotAllowed` as an app that is not authorized to schedule notifications ([Apple error reference](https://developer.apple.com/documentation/usernotifications/unerror/code/notificationsnotallowed)). The implementation respects this denial; AppleScript is not used to work around it. The helper limits unresolved authorization waits to 11 seconds and exits afterward.

Use [Manual-Verification-Guide.md](Manual-Verification-Guide.md) on the target Mac. The OS click criterion remains **IMPLEMENTED_NOT_VERIFIED** until a permitted notification is clicked and the browser is observed opening the matching session, Anchor, and warning explanation.
