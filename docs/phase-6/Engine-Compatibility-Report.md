# Phase 6 — Engine Compatibility Report

## Result

The corrected `scopeoracle-weighted-v2` artifact loaded through the supported Engine path and produced an authenticated local API prediction from a benign synthetic detailed Exec JSON prefix.

| Check | Result |
| --- | --- |
| Registry and checkpoint verification | PASS; manifest, metadata, checkpoint digest and runtime contract matched |
| Observer and candidate checkpoint initialization | PASS; model loaded, `experimental=true`, `simulation=false`, Shadow Mode true |
| Engine API prediction | PASS; HTTP 200, status `available`, model ID `scopeoracle-weighted-v2` |
| Synthetic smoke score / threshold | 0.0884921 / 0.0993452; no threshold crossing |
| Engine cleanup | PASS; isolated Engine stopped and its temporary store removed |
| Actual Codex TUI / CLI live session | NOT RUN |

The first Engine load exposed two compatibility defects which were fixed: a Python `os.stat_result.is_file()` call was replaced by the regular-file mode check, and Factory metadata now uses the `metadata.json` filename expected by ScopeOracle's existing checkpoint loader. The Node resolver checks that same filename. A regression test covers the runtime registry path; another covers installed metadata naming and private file modes.

The local execution sandbox initially denied AF_UNIX socket creation. The smoke used a private workspace socket outside that sandbox after authorization review; this did not change OS security settings. The observed synthetic smoke is an Engine/model integration check, not evidence from a live Codex interaction. See [Manual Verification Guide](Manual-Verification-Guide.md) for the remaining live check.
