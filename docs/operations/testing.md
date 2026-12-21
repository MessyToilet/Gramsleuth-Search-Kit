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

## Rust desktop checks

[Search Kit CI](../../.github/workflows/rust-search-kit.yml) runs on Windows 2025 and Ubuntu 24.04 for pull requests touching the workspace or its workflow, and for matching pushes to main or refactor/rust-search-kit. The Qt workflow remains independent. Tests run headlessly. Interactive graphics still need a manual smoke test.

Install Rust through rustup and follow the [desktop quickstart](../getting-started/rust-desktop.md). On Ubuntu install pkg-config, libwayland-dev, libxkbcommon-dev, libx11-dev and libgl1-mesa-dev. In a shell without toolchain overrides, rustup selects [the pinned compiler and components](../../search-kit/rust-toolchain.toml) from the workspace directory.

~~~sh
cd search-kit
rustc --version
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --locked
~~~

Commit search-kit/Cargo.lock with intentional dependency changes. A stale or missing lockfile fails CI.

The workflow also runs for backend changes. After building the [local backend](../getting-started/rust-desktop.md#connect-sqlite-locally), run the live test separately from search-kit.

~~~sh
cargo test --locked --lib local_lifecycle -- --ignored
~~~

This test starts isolated loopback processes against temporary SQLite files. It checks occupied ports, invalid destinations, authentication, import, shutdown, reopen, token rotation and crash recovery.
