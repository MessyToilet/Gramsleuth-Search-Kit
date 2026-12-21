# Rust Search Kit refactor

Baseline 8f2262b. Each heading below is one proposed issue. Use a short-lived branch off refactor/rust-search-kit per task. Include the listed test evidence in the PR. Use synthetic data and disposable databases.

## Current implementation and proposed boundary

The React client in frontend/src/api.ts already uses /api/v1. The Qt desktop has its own ConnectionManager, DataService, ImportQueue and importers. Porting those alongside backend/src/services would leave two owners of migration and history semantics. Keep the TypeScript service as the only database writer. Run it as a managed local process for SQLite or configure it for external PostgreSQL. A remote service can also own the PostgreSQL connection. Rust owns the desktop experience. Python stays optional and runs separately.

The crawler currently stages complete bundles and imports in order. Preserve its CLI. In desktop mode bind each job to one destination and one importer. External providers return data, never database credentials. Start with complete v1 JSON files. Partial lists can create false unfollows. Keep both legacy clients available until parity passes.

## SK01 Freeze data compatibility

Start immediately. Derive fixtures from backend/examples and backend/src/tests. Record expected search, graph and history responses after initial import, replay, stale input, rename and re-follow. Run against SQLite and disposable PostgreSQL and document any differences before changing behavior.

## SK02 Bootstrap the Rust desktop

Start immediately. Add a Cargo workspace with an eframe/egui shell, navigation and background message handling. Record toolkit rationale alongside ADR-001. Verify keyboard navigation and responsive rendering during a delayed mock request on Windows and Linux.

## SK03 Add Rust CI

After SK02. Add a separate workflow for locked builds, formatting, Clippy and tests on both desktop targets. Verify the Qt workflow still runs independently.

## SK04 Build the data API client

After SK01 and SK02. Mirror frontend/src/api.ts in typed asynchronous Rust methods. Preserve string IDs, page metadata and timestamps. Test cancellation, malformed payloads, timeout and structured HTTP errors with a mock server.

## SK05 Manage local SQLite sessions

After SK04. Launch the backend on loopback with an explicit database path and per-session access control. Reuse backend migrations. Test fresh and existing files, failed migration, port collision and shutdown without stopping unrelated processes.

## SK06 Support external PostgreSQL profiles

After SK04. Configure PostgreSQL through backend/src/database/config.ts or select an authenticated remote service. Verify TLS, schema compatibility and connectivity before activation. Test bad credentials and unreachable hosts. Keep the previous profile usable and redact secrets.

## SK07 Build connection settings

After SK05 and SK06. Add profile selection, test connection and visible destination. Store secrets in OS credential storage. Block switching during writes and discard late reads on profile change. Test restart and cross-profile isolation.

## SK08 Implement dataset upload

After SK07. Select v1 JSON files, preview destination and counts, validate through the backend validator and submit to POST /api/v1/snapshots in timestamp order. Show per-file outcomes and allow stopping before the next file. Test partial, invalid, duplicate and stale files against both stores.

## SK09 Specify scraper provider protocol

Start immediately. Document versioned capabilities, submit, status, cancellation and complete result retrieval with job IDs and idempotency keys. Specify authentication, size limits, ordering and error semantics. Supply mock success, unsupported-version and incomplete-result fixtures.

## SK10 Expose the Python built-in provider

After SK09. Wrap bot/crawler/service.py behind the protocol. Reuse staging and expose complete results for desktop ingestion without running a second importer. Preserve CLI behavior. Test cancellation, retry and exactly one delivery outcome with fake workers.

## SK11 Implement external provider adapters

After SK04 and SK09. Add a Rust provider interface and configurable HTTP adapter. Validate capabilities, restrict credentials to the configured origin and bound retries. Test mock authentication failure, rate limits, interrupted polling and incompatible versions.

## SK12 Build scraper controls

After SK08, SK10 and SK11. Offer built-in and external connections, start/status/cancel and result import through SK08. Bind jobs to their original destination. Test provider loss, reconnect and repeated completion. Search and uploads must work with no Python or Redis installed.

## SK13 Implement user search

After SK07. Port ranked search, exact lookup and pagination from the web client. Test large string IDs, empty results and rapid query changes where older responses arrive last.

## SK14 Implement relationship inspection

After SK13. Port UserInspector behavior for directed lists, changes and historical views. Compare both directions and time boundaries with SK01 fixtures. Document or implement missing API coverage before enabling controls.

## SK15 Implement graph exploration

After SK13. Use paged graph views for directed edges, selection, union, intersection and difference. Compare membership with SK01 and test a large synthetic graph without blocking input or requiring a full graph download.

## SK16 Verify end-to-end parity

After SK12, SK14 and SK15. Exercise file, mock Python and mock external inputs against both stores. Compare replay, rollback, history and graph outputs after restart. Include an upgrade rehearsal on a database copy and a tested restore procedure.

## SK17 Package the desktop

After SK03 and SK16. Bundle Rust and the local backend runtime for Windows and Linux. Document optional Python and Redis setup. Smoke-test clean installs, offline file import and external connection without development tools.

## SK18 Switch the default client

After SK17. Update README, HANDOFF, desktop roadmap, build instructions and support matrix. Document rollback to the prior client and verify the quickstart. Retire superseded Qt build jobs only after parity evidence is linked. Preserve database files and migration history.
