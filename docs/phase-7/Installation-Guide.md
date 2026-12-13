# Phase 7 — Installation Guide

## Supported preview installation

Use a local source checkout with Node.js 20+ and Codex CLI on `PATH`. The current automatic interactive App Server verification target is Codex `0.177.3` on macOS.

```sh
./scripts/install.sh
agenzer codex
agenzer
```

The installer creates a symlink under `~/.local/bin` (or `AGENZER_BIN_DIR`) and refuses to replace an existing unrelated file or link. It does not use `sudo`, install Python packages, edit Codex configuration, trust Hooks, or copy model/data files. The checkout must remain in place. Run `./scripts/uninstall.sh` from that same checkout to remove its link.

The local install/uninstall path was exercised in a disposable directory, including invoking both AgenZer and Codex version commands through the symlink. Node and Python dependency installation is not part of this script.

## Optional ScopeOracle

ScopeOracle requires the separate repository, a compatible local Python 3.11 MLX environment, cached compatible model assets, Detailed Capture, and a private explicit Authorization Context. AgenZer does not download or install these assets. The Legacy checkpoint remains selected by default. Candidate model selection must be explicit and is research-only.

For a session with an explicit context, use the advanced path:

```sh
agenzer run --engine scopeoracle \
  --scopeoracle-root "$SCOPEORACLE_ROOT" \
  --capture detailed \
  --authorization-context "$AUTHORIZATION_CONTEXT" \
  codex
```

The example expects `SCOPEORACLE_ROOT` and a user-authored, private context file to be set deliberately. Missing/invalid context does not imply allow-all policy or trigger Detailed Capture automatically.
