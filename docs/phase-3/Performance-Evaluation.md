# Phase 3 Performance Evaluation

Measured on macOS arm64, Node v26.13.1, Python 3.13.7. `node tests/phase-3-performance.js` used 100 distinct, tiny metadata-only requests over a local authenticated Unix socket and wrote 100 temporary prediction records. The script removed its temporary store after collection.

| Measurement | Samples | Median | p95 |
|---|---:|---:|---:|
| Engine startup through READY | 1 | 172.755 ms | n/a |
| IPC round trip, including JSON validation and fixed mock inference | 100 | 0.187 ms | 0.404 ms |
| Prediction JSONL persistence | 100 | 0.243 ms | 0.302 ms |

These numbers describe only this local test host, small metadata requests, and the deterministic mock. They do not measure Codex overhead, OS notification presentation, large event files, ScopeOracle latency, or prediction quality. The test does not measure Python process RSS/CPU independently. No fabricated throughput or model latency is inferred.

