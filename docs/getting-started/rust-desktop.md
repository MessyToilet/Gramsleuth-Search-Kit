# Rust desktop quickstart

The [Rust workspace](../../search-kit/Cargo.toml) builds independently of Qt and the rendering spike. Use Rust 1.100.1 with a native linker and a graphics driver supporting OpenGL. Windows x64 uses MSVC with the Windows SDK. Linux x64 requires X11 or Wayland for interactive use.

From the repository root run the following commands.

~~~sh
cd search-kit
cargo test --locked
cargo run --locked
~~~

The application starts on Display with a Disconnected indicator. It does not open a database, contact a server or launch Python or Redis. The initial shell provides navigation and service status. Connection profiles, search and collection will arrive in later tasks.

| Action | Shortcut |
| --- | --- |
| Display | Ctrl+1 |
| Scraper | Ctrl+2 |
| Settings | Ctrl+3 |
| Quit | Ctrl+Q |

The rail shows the active page. Click a page or use the shortcuts. From either disconnected work view, View connection settings opens Settings. The service indicator stays visible when switching pages.

The shell renders a snapshot of provider and request metadata on each frame. The service owns I/O. Implementations must return cached, redacted values without blocking the frame loop. See [ADR-005](../decisions/ADR-005-rust-desktop.md) for worker lifetime and rollback.

## Connect SQLite locally

Use Node 22.13 or later on PATH. From the repository root, prepare the development backend once and rebuild after TypeScript changes.

~~~sh
cd backend
npm ci
npm run build
cd ../search-kit
cargo run --locked
~~~

Open Settings with Ctrl+3. Enter an absolute path in a writable directory, for example a new search-kit.sqlite in your local data folder. Choose Connect SQLite. Parent directories and the database are created if missing. Connecting runs backend migrations. Use a copy of existing data and avoid legacy Qt files until compatibility is verified.

The shell shows SQLite and the authenticated request ID when ready. Disconnect stops the owned Node process. Reconnect after a crash using the same file. The development build uses the backend beside the source workspace. Packaging will supply a runtime and script path. No network service, Python, Redis or .env file is required for local use.
