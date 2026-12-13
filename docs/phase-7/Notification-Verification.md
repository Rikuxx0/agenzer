# Phase 7 — Notification Verification

## Result: UNAVAILABLE; click unverified

The explicit live macOS test used the fixed, non-sensitive Mock alert copy and an isolated AgenZer store. The Swift `UserNotifications` helper returned `UNAVAILABLE` with `authorization_denied`. The helper reported the expected `com.agenzer.local-notification-helper` bundle ID and `AgenZerNotifier` executable, but the current authorization status and alert setting were both `notDetermined`.

No OS notification was delivered. Therefore, click delivery, browser opening, and deep-link focus were **not tested** and are not PASS. The adapter did not fall back to an alternate notification path after authorization denial. CLI `agenzer alert open <alert-id>` and the Debugger deep-link integration remain available.

This result does not justify bypassing macOS notification authorization, editing TCC databases, or changing bundle identifiers. The helper is built under the selected AgenZer data directory; a temporary data directory may not have the same LaunchServices/TCC identity or registration state as a packaged app. A user-installed signed/bundled macOS app may be needed for reliable authorization and click callbacks. No full desktop app was added in Phase 7.

## Manual follow-up

On a developer Mac, use the normal persistent AgenZer data directory, run the harmless fixed-copy test, inspect **System Settings → Notifications**, and test a user click only after macOS has granted authorization to the exact helper identity. Verify that only the corresponding validated Alert ID opens the default browser and that the target event/Inspector appears. Do not infer click success from helper submission output.
