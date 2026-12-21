# Gramsleuth Docs — Index

[Portable release and recovery](getting-started/portable.md)

**Canonical documentation for Gramsleuth Search Kit.** Every setup instruction, architecture decision, and operator manual lives here. `README.md` at root is a router only.

> **Rule:** Any PR that changes `desktop/src/**`, `backend/src/**`, `frontend/src/**`, or `bot/**` must update the relevant doc below or add label `docs: no-change` with justification. CI enforces `markdownlint` + `lychee` + CODEOWNER review.

## Map

[Run the Rust desktop shell](getting-started/rust-desktop.md)

| Document | Code Path | Purpose |
|---|---|---|
| `getting-started/installation.md` | `desktop/CMakeLists.txt`, `vcpkg.json` | Prerequisites, Qt 6.6 + MSVC, vcpkg, clean build |
| `getting-started/quickstart.md` | `desktop/src/app/` | 5-minute build → run → import `backend/examples/snapshot.example.json` |
| `user-manual/display-page.md` | `desktop/src/ui/display/`, `desktop/src/graph/` | Display page: Build/Show all, layers, Clean, search equations |
| `user-manual/settings-page.md` | `desktop/src/db/`, `desktop/src/ui/settings/` | Settings: multi-DB connections, pooling, diagnostics |
| `user-manual/scraper-page.md` | `desktop/src/scraper/` | Scraper: cookies/headers/proxy, single collect, job table |
| `user-manual/crawler-jobs.md` | `desktop/src/crawler/` | Crawler: run create, depth, pause/resume/cancel, retry |
| `user-manual/ingestion.md` | `desktop/src/db/import/` | Mass ingestion: queue, hashing, watermark, transfer |
| `architecture/overview.md` | `DESKTOP_PORT_ROADMAP.md:4` | C4 L2 — web vs desktop, module boundaries |
| `architecture/data-model.md` | `backend/database/schema.sql:62`, `backend/src/domain/` | `users`/`follow_periods`/`snapshot_imports`/`import_state` + half-open interval |
| `architecture/import-pipeline.md` | `backend/src/import/` | Validator → `BEGIN IMMEDIATE` → `snapshot_ids` TEMP → two-phase username → watermark |
| `architecture/graph-engine.md` | `frontend/src/layout.ts`, `forceAtlasWorker.ts` | GraphStore, exact (≤180) vs Barnes-Hut, packed buffers |
| `architecture/scraper-design.md` | `bot/scraper/client.py` | `WebCookieClient` vs deferred `MobilePrivateClient` |
| `architecture/crawler-scheduling.md` | `bot/crawler/plan.md:231` | Run/target model, JobQueue leases, coordinator watermark sync |
| `architecture/security.md` | `desktop/src/db/`, `scraper/` | `QKeychain`, redaction, no secret in logs/Redis |
| `design/palantir-theme.md` | `desktop/src/design/` | Flat theme tokens, do/don't, density |
| `design/tokens.md` | `desktop/src/design/tokens.h` | Color/typography/border tokens (§1) |
| `design/component-library.md` | `desktop/resources/` | Component screenshots |
| `decisions/` | — | ADRs — immutable once accepted |
| `operations/build.md` | `desktop/CMakeLists.txt` | CMake presets, `windeployqt`, CI |
| `operations/testing.md` | `desktop/tests/` | `ctest` layers, mock network, perf harness |
| `operations/release.md` | `desktop/CMakeLists.txt` | `QtIFW`, signing, auto-update |
| `operations/backup-restore.md` | `backend/src/database/sqlite-backup.ts` | Verify/backup/transfer workflows |
| `api/data-service.md` | `backend/src/services/data-service.ts` | `IDataService` QFuture contract |

## Quickstart

1. See `getting-started/installation.md` for prerequisites.
2. Follow `getting-started/quickstart.md` to build `Gramsleuth.exe` and import a snapshot.
3. Pick a manual under `user-manual/` for your task.

## Contributing

* Add ADR for any decision change: `docs/decisions/ADR-00N-title.md` (Context/Decision/Consequences/Alternatives).
* Update architecture doc if schema/import/graph changes.
* Update user manual if UI changes.
* Run `markdownlint docs/**/*.md && lychee --offline docs/README.md` before push.

## Archive

* `archive/frontend-Plan.md` — superseded `frontend/Plan.md`
* `archive/crawler-plan.md` — superseded `bot/crawler/plan.md`

Superseded docs carry a banner linking to their canonical replacement.

## Changelog

See `CHANGELOG.md` at repo root and `docs/CHANGELOG.md` (desktop-filtered).
