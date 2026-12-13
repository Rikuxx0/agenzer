# Phase 7 — Local Release Checklist

| Item | Status |
| --- | --- |
| Local version | `0.1.0-alpha` |
| README centered on `agenzer codex` / `agenzer` | Done |
| Changelog | Added |
| MIT License | Present |
| Third-party notice | Added; Python packages are not bundled |
| Security policy | Added |
| Node package metadata | Added, `private: true`, no npm dependencies |
| Package dry-run | `npm pack --dry-run --json` listed 89 files; no bytecode, tests, `artifacts/`, virtualenv, session JSONL, or checkpoint weights |
| Python requirements | Existing ScopeOracle MLX pins retained; not installed by AgenZer |
| Install/uninstall scripts | Tested with a disposable symlink location |
| `.gitignore` | Ignores `artifacts/`, `.venv/`, local macOS/temp files |
| Model/data/session assets in package | Excluded |
| Regression | Node 102/102; Engine Python 18/18; Factory Python 7/7 |
| Candidate performance / promotion | No improvement claim; Legacy remains default |
| macOS notification click | Not verified; helper authorization denied |
| GitHub push, release, or package publish | Not performed |

**Disposition:** local `v0.1.0-alpha` research preview candidate. Before public source publication, scrub historical documentation for machine-specific paths and rerun the notification authorization/click check on a registered, authorized macOS app identity. Do not advertise generalized enforcement or useful predictive accuracy.
