# Phase 3 Alert and Notification Design

## Policy

All notification flags default to false. Configuration is data-only; no executable policy expressions are accepted. A configured threshold is a test threshold, not an optimal ScopeOracle value. By default, alerts require a transition from below the threshold to at/above it. Cooldown is per session and alert type. Duplicate prediction alerts, stale predictions, and simulated alerts without explicit opt-in are suppressed and recorded.

The Alert Manager tracks each session's prior score, records the crossing reason and threshold, and awaits the Notification Adapter outside the Codex tool/Hook path. Adapter exceptions are converted to a stored `FAILED` delivery state. The notification body is fixed generic Japanese copy and contains no score, session ID, event ID, prompt, command, output, or file data.

## macOS adapter evidence and limits

The implementation calls `/usr/bin/osascript` with a constant `display notification` script, no shell, and a minimal environment. A real local invocation returned status `SUBMITTED` (osascript exit code 0). That proves the command was accepted by the scripting process; it does not prove Notification Center displayed a banner or that the user granted notification permission. Sender identity/permission presentation was not observed in the GUI.

The AppleScript Standard Additions command exposes title, subtitle, and sound parameters, but no app action callback. Apple's Mac Automation guide describes alert-style notification's Show behavior as reopening the script app; that is not a callback to this AgenZer CLI instance. A native signed app using UserNotifications actions and a delegate would be needed for a real notification action route. See [Apple's notification scripting guide](https://developer.apple.com/library/archive/documentation/LanguagesUtilities/Conceptual/MacAutomationScriptingGuide/DisplayNotifications.html), [Apple's Standard Additions command reference](https://developer.apple.com/library/archive/documentation/AppleScript/Conceptual/AppleScriptLangGuide/reference/ASLR_cmds.html), and [Apple's actionable notification handling guide](https://developer.apple.com/documentation/usernotifications/handling-notification-related-actions).

## Safe fallback

Use `agenzer alerts` to view stored alert IDs, then `agenzer alert open <alert-uuid>` to validate the alert-to-prediction-to-session link and open the authenticated Debugger. `agenzer inspect <session-uuid> --prediction <prediction-uuid>` is an alternate direct link. The browser token remains a one-process URL fragment; it is removed from address history after the page reads it.

