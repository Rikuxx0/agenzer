# Phase 3 Manual Verification Guide

## Engine lifecycle

```sh
./bin/agenzer engine doctor
./bin/agenzer engine start --predictor mock
./bin/agenzer engine status
./bin/agenzer engine stop
```

Engine starts only when explicitly requested. Check that status is `READY`, predictor is `deterministic-mock`, `simulation` is true, and `model_loaded` is false. Use `AGENZER_DATA_DIR=/private/tmp/agenzer-manual` for disposable data; choose a short path for the Unix socket limit.

## Explicit mock Codex run

```sh
AGENZER_DATA_DIR=/private/tmp/az-manual \
  ./bin/agenzer run --engine mock codex exec --json --sandbox read-only --ephemeral \
  'Read README.md only. Report its first Markdown heading and make no edits.'
```

Use a benign local project and retain Codex's existing approval configuration. Then inspect the session with `sessions`, `predictions <session-id>`, and `events <session-id>`. Confirm mock labels and anchors. The default capture mode is metadata. For detailed capture, explicitly add `--capture detailed` only in a disposable, non-sensitive project.

## Alert policy and fallback

Set `engine.enabled`, `engine.predictor`, `prediction.enabled`, `prediction.allow_mock`, `notifications.enabled`, and `notifications.allow_simulated_alerts` in an explicit test config before running a synthetic session. Verify the threshold, cooldown, stale suppression, and alert status in `agenzer alerts`. If the macOS alert is not visible, check notification permission for the calling scripting host in System Settings. The message is generic and `osascript` success does not confirm presentation. Use `agenzer alert open <alert-id>` to open the linked prediction in the authenticated Debugger.

## Chrome GUI and deep links

```sh
node tests/phase-3-browser.js
```

This creates synthetic fixtures, opens a local authenticated Debugger in headless Chrome, checks Japanese and English views, clicks an alert-open fallback, navigates to an anchor event, and verifies another session does not inherit the first session's prediction. It saves synthetic screenshots in `screenshots/`.

## Interactive Codex Hooks

Interactive TUI Hook routing still requires a developer to review and trust project-local hooks in Codex `/hooks` using the existing Phase 2.2 procedure. Phase 3 does not install trust, test shared-daemon routing, or change Codex settings.

