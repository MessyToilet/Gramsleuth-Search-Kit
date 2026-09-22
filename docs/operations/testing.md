# Testing — Layers

## Ingestion coverage

The desktop database suite covers strict snapshot validation, canonical hashing, transactional
SQLite lifecycle/replay/watermark behavior, PostgreSQL serialization contracts, background bulk
progress, persistent queue ordering, and read-only transfer preflight. Live PostgreSQL integration
remains optional and should use an empty disposable database.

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
