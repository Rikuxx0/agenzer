# Capture Policy

## Modes

`metadata` is the default. It stores event/source/session/native identifiers, tool name, prompt byte count where supplied, timestamps and limited execution metadata. Prompt, arguments, results, command and message content are omitted.

`detailed` must be selected per launch (`run --capture detailed`) or in explicit AgenZer config. Hook mode only stores prompt for UserPromptSubmit, input for PreToolUse, response for PostToolUse, and SessionEnd reason. Exec JSON stores an allowlist of observable command/output/text/content/exit fields. Arbitrary environment variables, files, transcripts and credentials are not collected.

Before persistence, detailed values are recursively checked for secret-like keys and common token/assignment patterns and bounded to 64 KiB. `data_capture.redacted` and `truncated` report transformations. This is best-effort masking and cannot guarantee secret removal. Use a disposable project with dummy secrets for testing.

Capture mode is recorded per event and at session start. Unknown/unavailable fields remain absent; `occurred_at` stays null without source evidence. `observed_at` is local receipt time, not action duration. `persisted_at` is added after successful append.

Detailed traces remain local and are exposed only through explicit `events --detailed`, export, or the authenticated local Inspector. No Engine/Factory transport exists. Deletion targets only the matching AgenZer UUID JSONL and sequence files. Automated retention pruning is not yet implemented.
