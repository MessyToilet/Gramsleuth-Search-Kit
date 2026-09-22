# Testing — Layers

| Layer | Tool |
|---|---|
| Unit | GoogleTest |
| DB | GTest + temp SQLite |
| Graph | GTest + benchmarks |
| UI | Qt Test |
| E2E | ctest + mocked network |
| Perf | QBenchmark |

All `ctest` hermetic. Live Instagram/PG behind `LIVE_TESTS=1`.

Run all database contracts with:

```powershell
ctest --preset debug -R db
```

The suite creates disposable SQLite files and covers connection persistence,
migration idempotency/checksums, PostgreSQL locking through a mock concurrency
gate, asynchronous dispatch, and repository parity. No live database or
network access is required.
