# Security policy

AgenZer is an experimental research preview. It runs with the same operating-system user permissions as Codex and is not a security boundary against another process running as that user. The App Server Bridge does not necessarily mediate every operation, and the Runtime Security Controller is narrow and opt-in.

Please do not attach session logs, prompts, authorization contexts, tokens, model files, or raw tool output to an issue. For a suspected secret exposure, unauthorized action, or bypass, first contact the project maintainers through a private channel available to you and share a minimized reproduction. If no private channel is available, ask for one before disclosing operational details publicly.

Security reports should include the AgenZer version, Node.js and Codex versions, operating system, relevant safe configuration fields, and whether the issue reproduces with metadata-only capture. Remove local paths and identifiers where they are not needed.
