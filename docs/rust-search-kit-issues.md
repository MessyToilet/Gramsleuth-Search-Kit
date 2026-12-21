# Search Kit refactor issues

Baseline 8f2262b. Each section is one published GitHub issue. Use one PR per task against refactor/rust-search-kit. Include tests and update the affected docs.

The Qt shell and TypeScript backend both contain storage code. The web client is the functional reference for graph interaction. Keep the existing backend as the data service during migration. Local mode starts it with SQLite. External mode uses PostgreSQL through the service. Files and both scraper adapters converge on the same ingestion queue. Python and Redis remain optional for dataset-only use.

Start with SK-01 and SK-02 independently. Defer removal of Qt until packaged parity passes. Keep the web deployment unless separately retired.

## [SK-01 Record the Rust desktop architecture](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/70)

Depends on no other task.

Supersede docs/decisions/ADR-001-qt-framework.md for new work. Compare native Rust UI toolkits with a small graph rendering spike. Document the selected toolkit, service lifecycle and rollback.

**Acceptance criteria**

Show keyboard navigation and pan/zoom on a synthetic graph. Record frame times and target platforms.

## [SK-02 Capture snapshot and query compatibility fixtures](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/71)

Depends on no other task.

Use backend/src/domain/snapshot.ts and backend/examples/snapshot.example.json to create synthetic v1 fixtures and expected API results.

**Acceptance criteria**

Cover large string IDs, null names, incomplete lists, stale timestamps, duplicate imports and follow changes. Run against the existing backend.

## [SK-03 Bootstrap the Rust Search Kit shell](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/72)

Depends on SK-01.

Add a Cargo workspace under search-kit/ with Display, Scraper and Settings navigation based on desktop/src/app/MainWindow.cpp. Separate UI state from I/O.

**Acceptance criteria**

Launch without Python, Redis or a database. Verify navigation and disconnected state with a mock service.

## [SK-04 Add Rust build checks](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/73)

Depends on SK-03.

Add a dedicated workflow alongside .github/workflows/desktop.yml. Pin the toolchain and commit the application lockfile.

**Acceptance criteria**

Run formatting, Clippy, tests and a locked build on Windows and Linux. Keep legacy checks passing.

## [SK-05 Implement the asynchronous data service client](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/74)

Depends on SK-02, SK-03.

Map backend/src/http/api-server.ts routes into typed Rust requests and responses. Include readiness, request IDs, pagination, cancellation and bounded timeouts.

**Acceptance criteria**

Test success, malformed JSON, unauthorized, timeout and late responses using a mock server. Redact tokens.

## [SK-06 Launch a local SQLite service](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/75)

Depends on SK-05.

Run the existing backend on loopback with an isolated writable database path and per-launch authentication. Manage readiness and owned process shutdown.

**Acceptance criteria**

Import and reopen a temporary database offline. Test occupied ports, startup failure and crash recovery without terminating unrelated processes.

## [SK-07 Configure external storage profiles](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/76)

Depends on SK-05.

Use backend/src/database/config.ts to support external PostgreSQL through a managed service or an existing API endpoint. Store secret references separately from profile metadata.

**Acceptance criteria**

Test TLS failure, invalid credentials, profile switching and restart. Clear cached results on switch and never silently fall back to SQLite.

## [SK-08 Verify compatibility with existing desktop databases](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/77)

Depends on SK-02.

Compare desktop/src/db/migrations with backend/database migrations and migration ledgers. Document supported upgrade paths and add a guarded converter only if needed.

**Acceptance criteria**

Exercise copies of both database types. Verify history and import IDs survive. Reject incompatible files before writing and demonstrate restore.

## [SK-09 Build a shared snapshot ingestion queue](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/78)

Depends on SK-05.

Route complete snapshots through POST /api/v1/snapshots with import-state checks. Preserve original import IDs and deterministic ordering. Reuse backend validation.

**Acceptance criteria**

Test replay after timeout, stale data, oversized input, cancellation and partial batches. Failed items must leave history intact.

## [SK-10 Add dataset upload and preview](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/79)

Depends on SK-09.

Support file selection and drag-and-drop for one or more v1 JSON snapshots. Adapt preflight behavior from desktop/src/db/BulkImporter.cpp. Show target database and per-file status.

**Acceptance criteria**

Test unreadable files, incomplete lists, duplicate paths and mixed valid/invalid batches. Preview must perform zero writes.

## [SK-11 Define the scraper provider interface](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/80)

Depends on SK-02, SK-03.

Specify capabilities, submission, status, cancellation, error codes and complete snapshot results. Define a versioned HTTP adapter contract with example payloads.

**Acceptance criteria**

Run a fake provider through success, failure, cancellation and unsupported capabilities. No provider gets database credentials.

## [SK-12 Wrap the built-in Python scraper](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/81)

Depends on SK-11.

Add a machine-readable adapter around bot/scraper/scrape.py. Isolate job output, separate diagnostics from results and preserve the existing CLI and bot/crawler behavior.

**Acceptance criteria**

Use a fake collector to test success, missing Python, cancellation and incomplete output. Verify no credentials appear in logs or process arguments.

## [SK-13 Attach third-party scraping APIs](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/82)

Depends on SK-11.

Implement the HTTP provider adapter with configurable endpoint, authentication reference, capability discovery and bounded polling. Document mapping a custom API.

**Acceptance criteria**

Test two mock endpoints, rate limits, unauthorized responses, cross-host redirects and invalid results. Prevent duplicate job submission on timeout.

## [SK-14 Connect scraper controls to ingestion](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/83)

Depends on SK-09, SK-12, SK-13.

Add provider selection, connection test, job progress, cancellation and retry to the Rust Scraper view. Pin each job to its original storage profile.

**Acceptance criteria**

Run both mock providers through the same queue. Changing profiles mid-job must never write to the newly selected database.

## [SK-15 Implement search and user inspection](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/84)

Depends on SK-05.

Port frontend/src/UserInspector.tsx and search behavior from frontend/src/App.tsx. Support permanent ID, username, prefix and paginated relationship lists.

**Acceptance criteria**

Test ambiguous names, empty results, keyboard selection and rapid queries. Ignore superseded responses.

## [SK-16 Render the interactive relationship graph](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/85)

Depends on SK-15.

Use frontend/src/GraphCanvas.tsx and graphReconcile.test.ts as references. Add directed edges, progressive expansion, selection, camera controls and background layout.

**Acceptance criteria**

Verify reciprocal edges, stable node identity and inspector synchronization. Report responsiveness on the fixture from task 01.

## [SK-17 Restore historical and set queries](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/86)

Depends on SK-16.

Expose as-of views, relationship changes and graph union, intersection and difference through existing service endpoints.

**Acceptance criteria**

Compare results with task 02 fixtures across follow, unfollow and re-follow events. Verify direction and pagination.

## [SK-18 Restore graph and data exports](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/87)

Depends on SK-16.

Implement current-camera PNG and compatible SQL export using frontend/src/exportSql.ts as a reference. Document export scope.

**Acceptance criteria**

Test a cropped view, Unicode and quoted names, a cancelled save and SQL round-trip in a disposable database.

## [SK-19 Run end-to-end parity tests](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/88)

Depends on SK-06, SK-07, SK-08, SK-10, SK-14, SK-17, SK-18.

Exercise upload, built-in and external mock providers against SQLite and disposable PostgreSQL. Compare search, graph, history and replay results.

**Acceptance criteria**

Automate the matrix without live accounts. Assert restart persistence, failure isolation and no writes to another profile.

## [SK-20 Package and document the Rust release](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/89)

Depends on SK-04, SK-19.

Bundle the local service runtime and provide a tested Python setup for the built-in scraper. Update README.md, installation, user manual and troubleshooting docs.

**Acceptance criteria**

Smoke-test clean Windows and Linux installs, offline upload and external-only operation without Python. Document rollback to the previous client.

## [SK-21 Retire superseded Qt build targets](https://github.com/MessyToilet/Gramsleuth-Search-Kit/issues/90)

Depends on SK-20.

After parity evidence is available, remove Qt-only build files and workflows on a dedicated PR. Preserve migration fixtures, backend, Python and web deployment.

**Acceptance criteria**

Verify clean builds, links, Compose and regression tests. Record the last working Qt revision and rollback commands.
