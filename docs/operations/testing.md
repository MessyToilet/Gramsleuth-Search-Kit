# Testing Search Kit

Run `npm test --prefix backend` from the repository root to verify validation, migrations, repositories, fixture queries and HTTP behavior. The [desktop database checks](desktop-database-compatibility.md) continue to use the original Qt migration inputs. The [portable smoke tests](../getting-started/portable.md#build-and-check-a-package) exercise the installed application separately.

## Rust desktop checks

[Search Kit CI](../../.github/workflows/rust-search-kit.yml) runs on Windows 2025 and Ubuntu 24.04 for pull requests touching the workspace or its workflow, and for matching pushes to main or refactor/rust-search-kit. Changes to retained Qt migration fixtures also trigger this matrix. The backend test command compiles the service and exercises SQLite compatibility on each platform. Tests run headlessly. Interactive graphics still need a manual smoke test.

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

## Cross-database parity

Use Node 22.13 or newer, Python 3, the pinned Rust toolchain and a disposable PostgreSQL server. Supply SK19_ADMIN_URL through the test environment with a connection URI for a role with CREATEDB on 127.0.0.1. Use a URI without query parameters. Do not commit it. From backend run the following commands.

~~~sh
npm ci
npm run build
node scripts/parity.mjs
~~~

The runner creates one random PostgreSQL database and one temporary SQLite file per source. It drops its own databases and removes temporary files on normal completion and assertion failure. Each source must pass the 20-step [compatibility scenario](../../backend/examples/compatibility/scenario.json). The Rust queue receives previewed uploads, the isolated Python bridge with an offline collector, or a local HTTP provider. The Python fixture fixes timestamps and import IDs for exact replay and hash comparisons. Incomplete data is also sent directly to the HTTP boundary to assert rejection. A separate empty profile detects unintended writes.

Expect six success lines. Each case closes and reopens the service and its database connections before repeating the first import and checking final history, graph operations and relationship pages. This tests persisted data across service reopening within one Node process. Packaged application startup and native dialogs require separate smoke tests.
