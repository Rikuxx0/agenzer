# Phase 2 Performance Evaluation

## Method

Command: `node tests/phase-2-performance.js` on macOS arm64, Node.js v26.13.1. The script builds a bounded synthetic event fixture, writes temporary JSONL under `/private/tmp`, deletes it after each size, and reports medians. Session load is the median of three full `readSession` parses; analysis operations use the median of five in-process runs. Event-selection measurement is repeated array indexing, not browser interaction. The heap number is a single process-wide snapshot and is not attributable to one trace.

## Measurements

| Events | Session load ms | Trace model ms | Graph build ms (max 1,000 events) | State at midpoint ms | Literal search ms | Replay next step ms | Array selection mean µs |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 0.40 | 0.04 | 0.19 | 0.06 | 0.06 | 0.04 | 0.01 |
| 1,000 | 1.63 | 0.33 | 1.06 | 0.35 | 0.37 | 0.30 | 0.01 |
| 10,000 | 16.87 | 3.23 | 3.97 | 2.93 | 3.85 | 2.81 | 0.01 |

Process heap snapshot after the run: 53 MiB. These are synthetic local timings, not real Codex overhead or browser rendering figures. Results depend on the fixture size, host load, filesystem cache, and runtime.

## Coverage and limits

- API/session load and Analysis Core CPU paths were measured.
- The benchmark does not measure a real HTTP poll, browser SVG paint, browser memory, pointer/selection latency, or live event ingestion overhead.
- The UI graph cap is 1,000 events and its trace list renders a 300-row window.
- The storage/API implementation rereads the whole JSONL file for session summary and every event poll. At 10,000 fixture events a single load took a median 16.34 ms; multiple active sessions multiply this work. Incremental file offsets or a monitor-owned read cache are follow-up work.
- Diff alignment is capped at 400 events per side and was functionally tested, not included in the 100/1,000/10,000 benchmark because larger traces intentionally return unavailable.
