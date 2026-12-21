# Building Search Kit

Use the [Rust workspace](../../search-kit/Cargo.toml) and pinned toolchain. Install the MSVC C++ tools and Windows SDK on Windows x64. On Ubuntu 24.04 x64 install a native compiler and the graphics development packages listed in the [Rust workflow](../../.github/workflows/rust-search-kit.yml). Install Node 22.x at least 22.13 with npm. Run these commands from the repository root.

~~~sh
npm ci --prefix backend
npm run build --prefix backend
cd search-kit
cargo build --locked
cargo test --locked
cargo run --locked
~~~

For a relocatable build follow the [package and smoke checks](../getting-started/portable.md#build-and-check-a-package). Run [cross-database parity](testing.md#cross-database-parity) with a disposable PostgreSQL server. The React client, Python crawler and Compose deployment retain their existing build paths.

## Qt rollback

The last revision containing all Qt build inputs before SK-21 was [158ce30](https://github.com/MessyToilet/Gramsleuth-Search-Kit/commit/158ce30618f8e2445a4e60c5ad8f38aeb452b948). Its Qt build was not recompiled during retirement. Use a separate worktree to keep the Rust checkout and local changes intact. Run from the repository root in a Visual Studio developer shell with GitHub access.

~~~powershell
git fetch origin refactor/rust-search-kit
git worktree add --detach ../gsk-qt 158ce30618f8e2445a4e60c5ad8f38aeb452b948
Set-Location ../gsk-qt
Get-Content docs/getting-started/installation.md
~~~

Follow that checkout's Qt SDK and vcpkg setup before building there.

~~~powershell
cmake --preset release
cmake --build --preset release
ctest --preset release --output-on-failure
~~~

Stop both clients and all writers before restoring a [pre-upgrade copy](desktop-database-compatibility.md) into a separate destination. Keep the Rust database intact. Never run both writers against the same database. The retained desktop sources and migration fixtures support compatibility checks, while Qt build targets and their workflow live only in the historical checkout.
