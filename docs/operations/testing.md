# Testing — Layers

> Stub — updated each milestone.

| Layer | Tool |
|---|---|
| Unit | GoogleTest |
| DB | GTest + temp SQLite |
| Graph | GTest + benchmarks |
| UI | Qt Test |
| E2E | ctest + mocked network |
| Perf | QBenchmark |

All `ctest` hermetic. Live Instagram/PG behind `LIVE_TESTS=1`.
