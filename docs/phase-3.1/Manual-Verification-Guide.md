# Phase 3.1 Manual Verification

Use a disposable store:

```sh
AGENZER_DATA_DIR=/private/tmp/agenzer-p31-manual \
  node tests/phase-3.1-notification-live.js
```

The script writes one synthetic session, prediction, and Alert, then submits a generic mock notification. It prints the delivery status, Alert UUID, session UUID, and store path. It never embeds prompt/tool data or an API token in the notification.

If the result is `SUBMITTED`, wait for the notification and click it or choose **詳細を確認**. The default browser should open an authenticated local Debugger. Verify that it selects the printed session, opens Trace, scrolls to the red Heartbeat/Anchor row, and shows the matching simulated warning, score, threshold, reason, delivery status, and suppression reason.

`UNAVAILABLE: authorization_denied` means macOS denied or has not granted notifications to the helper (`com.agenzer.local-notification-helper`, displayed as **AgenZer**). Review **System Settings → Notifications → AgenZer** if desired, then rerun the command. In the Phase 3.1 retry, the user reported enabling AgenZer, but macOS still returned `authorization_denied`. `UNCONFIRMED` means the authorization/submission request did not finish before the short helper timeout. Neither status is a successful display or click test; no AppleScript retry is used to override a denial.

Afterward, remove only the disposable directory you chose, for example:

```sh
rm -rf /private/tmp/agenzer-p31-manual
```

The helper app is built under that data directory and is not registered as a login item or persistent service. A locally ad-hoc-signed helper does not provide a Developer ID identity or notarization.
