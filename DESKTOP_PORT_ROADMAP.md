# Gramsleuth Desktop Port -- C++ Native EXE Roadmap

**Document:** `DESKTOP_PORT_ROADMAP.md`  
**Status:** Draft -- Planning  
**Target:** Port `frontend/` (React + Sigma.js) + `backend/` (Node/TS) + `bot/` (Python) into a single native Windows `Gramsleuth.exe` (C++20)  
**Design Direction:** Palantir Gotham / CIA Analyst Tool -- flat, dense, angular, tabular. No gradients, no pill buttons, max 2px radius, 1px borders.  
**Date:** 2026-08-23  
**Author:** OpenCode -- Muse Spark

---

## 0. Executive Summary

Current system is a split stack: `backend/src/*` (TypeScript, `node:sqlite` + `pg`) serving HTTP, `frontend/src/*` (React, Sigma.js, Graphology, ForceAtlas2 worker) rendering, and `bot/scraper|bot/crawler` (Python, `requests`, Redis) producing snapshots. It works but is bounded by browser memory/GC, JS number handling, main-thread layout, and HTTP round-trips for mass ingestion.

The port keeps **identical data semantics** from `GRAMSLEUTH_PROJECT_BRIEF.md:28-635` (digit-only `TEXT` IDs, `follow_periods` with `ended_at IS NULL`, global `import_state` watermark, two-phase username reconciliation, `snapshot_imports` audit) while replacing the runtime with a native desktop app that:

* renders 50k–200k nodes at 60fps without DOM
* ingests millions of edges via zero-copy bulk transactions, not paginated HTTP
* manages N concurrent DB connections (local SQLite + remote PostgreSQL) in-process
* embeds scraper/crawler controls that are currently CLI-only and broken in `bot/crawler/plan.md:42-63`

No feature is dropped silently. Each web capability is mapped 1:1 to a native module and verified by parity tests.

---

## 1. Design Principles -- Palantir / CIA Theme

Reference: `frontend/src/styles.css:1-70` currently uses `Inter`, `radial-gradient`, `border-radius:7-12px`, `backdrop-filter:blur`. The port inverts this.

| Token | Web (Current) | Desktop (Target) | Rationale |
|---|---|---|---|
| Background | `radial-gradient` + `#090d0c` | Flat `#0A0E13` canvas, `#11161C` panels | Eliminates wash, improves contrast for long sessions |
| Borders | `1px solid #26322e`, `radius 7px` | `1px solid #2A333A`, `radius 2px` max, `0px` for tables/graph | Angular, machine-like, aligns to grid |
| Typography | `Inter 12-15px`, Georgia headings | `IBM Plex Sans 11px` UI, `JetBrains Mono 10px` IDs/tables, `IBM Plex Mono` for code | Monospace for IDs prevents misread; dense |
| Accent | `#f2b84b` amber soft, `mint #5ad0b6` | Flat `#C1963A` (subject), `#2FAE8E` (result), `#3A7BD5` (mutual) -- no glow/shadow | Flat, no `box-shadow` |
| Panels | Blurred, rounded, shadow `0 20px 70px` | Sharp, bordered, `QFrame::Box`, no shadow | CIA dossier feel |
| Density | Loose, 24ms progressive reveal | Dense tables, virtualized lists, 4px grid | Operator throughput |

**Rule enforced in code review:** `stylelint` equivalent for Qt QSS -- CI fails on `qlineargradient`, `border-radius > 2px`, or `box-shadow`.

---

## 2. Technology Decision

| Concern | Decision | Alternatives Rejected | Reason |
|---|---|---|---|
| **Framework** | **Qt 6.6+ Widgets** (C++20, CMake, `qt_standard_project_setup`) | Electron, Tauri, Dear ImGui, wxWidgets | Widgets gives native HW-accelerated `QGraphicsView`/`QOpenGLWidget`, mature `QtSql`, `QNetworkAccessManager`, professional tables (`QTableView` + `QSortFilterProxyModel`). ImGui is immediate-mode, poor for dense forms/job tables. |
| **Build** | CMake + `vcpkg` + `ninja`, MSVC 2022 | qmake | CMake is required for Qt6 + IDE portability |
| **Graph Render** | `QGraphicsView` + custom `QOpenGLWidget` viewport, layout in C++ thread pool | Embed Chromium (Cef), keep Sigma.js | Eliminates JS heap; enables 100k+ nodes. Port `frontend/src/layout.ts` and `forceAtlasWorker.ts` to C++ (Barnes-Hut ForceAtlas2). Optional `OGDF` for clique analysis later. |
| **DB Access** | `SQLite` via `sqlite3` directly (keep `STRICT` + `json_valid`, from `backend/database/schema.sql:62-188`) + `libpq` / `QtSql QPSQL` for Postgres | ORM (ODBC) | Must preserve exact SQL from `backend/src/repositories/*` and `import/snapshot-importer.ts:256-371`. Direct binding keeps `TEXT` ID invariant. |
| **JSON/Schema** | `nlohmann/json` + `json-schema-validator` | Qt JSON | Strict validation matching `backend/src/import/snapshot-validator.ts` |
| **HTTP/Scraper** | `libcurl` + `QtNetwork` hybrid (Qt for UI concurrency, curl for raw header/cookie fidelity) | Embed Python | Full control over `INSTAGRAM_COOKIES`, `USER_AGENT`, `X-CSRFToken` derivation (`bot/scraper/client.py`), proxy sticky (`bot/crawler/proxy.py`) |
| **Concurrency** | `QThreadPool`, `QtConcurrent`, `QMutex`, `QReadWriteLock`, `std::atomic` | `std::thread` raw | Qt integration with event loop |
| **Tests** | `GoogleTest` + `Qt Test` + `Catch2` for core, `ApprovalTests` for SQL parity, `Squish`/Qt Test for UI | -- | Must run `ctest` offline, no live Instagram/Redis |
| **Installer** | `Qt Installer Framework` + `windeployqt` single `Gramsleuth.exe` | MSI via WiX (later) | Single EXE + sidecar DLLs first, code-signed |

**Repository layout after M01:**

```text
desktop/
  CMakeLists.txt
  vcpkg.json
  src/
    app/            # main, Application shell, navigation (Display/Scraper/Settings)
    design/         # Palantir QSS, tokens, icons (flat)
    core/           # types: UserId=QString, Snapshot, FollowPeriod -- mirrors backend/src/domain/*
    db/             # ConnectionManager, Migrations, DataService, import transactions
    graph/          # GraphStore (Graphology port), LayoutController, BarnesHut, Interconnections
    scraper/        # InstagramCollector interface, WebCookieCollector, header/cookie models
    crawler/        # Scheduler, RedisStore (optional), local JobQueue, ImportCoordinator
    ui/
      display/      # GraphPage, GraphView, InspectorPanel
      scraper/      # ScraperPage, SessionEditor, JobTable
      settings/     # SettingsPage, ConnectionEditor, Diagnostics
  tests/
  resources/
docs/                # canonical project documentation -- see GSK-M00
  README.md          # docs index + map to code
  getting-started/
    installation.md
    quickstart.md
  user-manual/
    display-page.md
    settings-page.md
    scraper-page.md
    crawler-jobs.md
    ingestion.md
  architecture/
    overview.md
    data-model.md
    import-pipeline.md
    graph-engine.md
    scraper-design.md
    crawler-scheduling.md
    security.md
  design/
    palantir-theme.md
    tokens.md
    component-library.md
  decisions/
    ADR-001-qt-framework.md
    ADR-002-db-access.md
    ADR-003-graph-render.md
    ADR-004-scraper-transport.md
  operations/
    build.md
    testing.md
    release.md
    backup-restore.md
  api/
    data-service.md
```

Keep `backend/`, `frontend/`, `bot/` untouched until parity suite passes. Desktop imports `backend/database/schema.sql` and `backend/database/postgresql/migrations/` as source of truth -- no drift.
Root `README.md` becomes a thin router (badges, quickstart, link to `docs/README.md`). No duplicated setup instructions.

---

## 3. Label & Naming Standard (SWE)

### 3.1 Milestone Naming

`GSK-M<NN> -- <Area>: <Outcome>` -- e.g., `GSK-M01 -- Foundation: Toolchain & DataService Contract`

Milestones are **GitHub Milestones** with due date + description + blocked-by list.

### 3.2 Issue Naming

`GSK-<ID> -- [<type>] <area>: <imperative summary>`

* `ID` is sequential global (GSK-101 … GSK-199 for M01, etc.). No reuse.
* `type` ∈ `feat`, `fix`, `refactor`, `chore`, `docs`, `test`, `perf`, `sec`
* `area` ∈ `app`, `design`, `db`, `graph`, `scraper`, `crawler`, `settings`, `ingest`, `build`, `qa`

Example: `GSK-104 -- [feat] db: implement SQLite DataService with BEGIN IMMEDIATE`

### 3.3 Label Taxonomy

| Label | Values |
|---|---|
| `type` | `feat`, `fix`, `refactor`, `chore`, `docs`, `test`, `perf`, `sec` |
| `area` | `app`, `design`, `db`, `graph`, `scraper`, `crawler`, `settings`, `ingest`, `build`, `qa` |
| `priority` | `P0-critical`, `P1-high`, `P2-medium`, `P3-low` |
| `effort` | `XS (<1d)`, `S (1-2d)`, `M (3-5d)`, `L (1-2w)`, `XL (>2w)` |
| `risk` | `risk:low`, `risk:med`, `risk:high` |
| `deps` | `blocked`, `needs:design`, `needs:db` |

Branch naming: `feat/GSK-104-sqlite-dataservice` . Commit: `feat(db): implement SQLite DataService (#104)` (Conventional Commits). PR must link milestone + close issue.

---

## 4. Milestone Overview & Dependency Graph

| Milestone | Title | Goal in One Sentence | Depends On | Est. |
|---|---|---|---|---|
| **GSK-M00** | Repository Hygiene: docs/ System and Living Documentation | Establish canonical `docs/` (READMEs, manuals, architecture, ADRs) and hygiene gates that every other milestone must keep green | -- | 1w + continuous |
| **GSK-M01** | Foundation: Toolchain and Parity Harness | Boot Qt6 CMake app shell with Palantir QSS and a failing parity test suite that mirrors TS behavior | M00 | 2w |
| **GSK-M02** | Data Layer: Multi-DB and Migration Engine | Provider-neutral `DataService` (Qt) that passes every `backend/src/tests/*.test.ts` equivalence | M01 | 3w |
| **GSK-M03** | Ingestion Engine: Mass Import at Scale | Bulk, transactional snapshot importer sustaining 100k edges/s, reusing `importId`/`payloadHash`/`watermark` logic | M02 | 3w |
| **GSK-M04** | Display Page: Native Graph and Layout | Port `GraphCanvas.tsx:1-1394` + `layout.ts` + `interconnections.ts` to OpenGL, handle 100k nodes | M01, M02 | 4w |
| **GSK-M05** | Settings Page: Connection Manager | Local/remote DB connections, pooling, switching, diagnostics -- replaces `.env` editing | M02 | 2w |
| **GSK-M06** | Scraper Page: Bot Control Surface | UI for cookies/headers/proxy/scheduling, live job table -- replaces CLI `bot/crawler/cli.py` | M01, M03 | 3w |
| **GSK-M07** | Crawler Repair: Scheduler and Coordinator | Fix broken `bot/crawler/crawl.py`/`redis.py`, make leased queues + ordered importer reliable (local-first) | M03, M06 | 3w |
| **GSK-M08** | Hardening, Perf and Packaging | Stress 1M edges, memory profiling, QSS audit, signed installer, web parity sign-off | M04, M05, M07 | 2w |

```
M00 ─> M01 ─┬─> M02 ─┬─> M03 ─┬─> M06 ─> M07 ─> M08
            │        │        └─> M04 ───────> M08
            │        └─> M05 ───────────────> M08
            └─> M04 (UI shell ready early)
M00 ─ - - -> all milestones (docs gate, never closed until M08)
```

Critical path: M00 -> M01 -> M02 -> M03 -> M07 -> M08. M04 and M05 parallelize after M02. M00 is continuous -- every PR must update `docs/` or explicitly state `docs: no-change`.

---

## 5. Detailed Milestones

### GSK-M00 -- Repository Hygiene: docs/ System and Living Documentation

**Goal:** Stop documentation rot before the port starts. Establish `docs/` as the single source of truth for READMEs, user manuals, architecture, and design decisions, with hygiene gates enforced in CI and updated by every milestone.

**Rationale:** `README.md:1` and `HANDOFF.md:1` are 700+ line living docs with no index, no ADRs, and no user-manual split. Without hygiene the C++ port will duplicate or contradict them. `docs/` canonicalizes knowledge and makes `frontend/Plan.md` + `bot/crawler/plan.md` historical rather than authoritative.

**Issues:**

| ID | Title | Type/Area | Priority/Effort | Dependencies | Acceptance (Done) |
|---|---|---|---|---|---|
| **GSK-001** | `[chore] docs: scaffold canonical docs/ + index + ownership` | `chore` `docs` | P0 M | -- | Create `docs/README.md` (map of all docs -> code paths with `file_path:line` links), `docs/getting-started/installation.md` + `quickstart.md` extracted from `README.md:98-154`, `docs/decisions/README.md` (ADR template), `docs/CONTRIBUTING.md` (doc-update rule). Root `README.md` trimmed to badges + 10-line quickstart + `-> docs/README.md`. CI checks: `docs/README.md` lists every top-level doc; dead-link check. |
| **GSK-002** | `[docs] docs: architecture & design choices (ADRs)` | `docs` `docs` | P0 L | 001 | Write `docs/architecture/overview.md` (C4 Level 2: web vs desktop), `data-model.md` (digest of `GRAMSLEUTH_PROJECT_BRIEF.md:76-188` + `HANDOFF.md:675-689`), `import-pipeline.md` (watermark/audit/username-reconcile flow), `graph-engine.md` (exact vs Barnes-Hut threshold 180), `scraper-design.md` (web transport vs deferred mobile), `security.md` (redacted secrets, `QKeychain`). Record ADRs: `ADR-001` Qt 6 Widgets (vs Tauri/ImGui, links §2), `ADR-002` sqlite3 direct + libpq (vs ORM), `ADR-003` QGraphicsView+OpenGL (vs Cef), `ADR-004` libcurl+QtNetwork (vs embed Python). Each ADR has Context/Decision/Consequences/Alternatives. Reviewed by maintainer. |
| **GSK-003** | `[docs] docs: user manuals (Display / Settings / Scraper / Ingestion)` | `docs` `docs` | P0 L | 001 | Split operator docs from `README.md:174-322` + `frontend/Plan.md:72-94` into `docs/user-manual/display-page.md` (Build, Show all, layers, Clean, undo, search equation examples), `settings-page.md` (multi-DB, pool, diagnostics), `scraper-page.md` (cookies/headers/proxy, job table), `crawler-jobs.md` (run create/pause/retry, BFS depth semantics), `ingestion.md` (mass import, queue, transfer). Each manual has screenshots (flat theme) + keyboard table + troubleshooting. Versioned per milestone. |
| **GSK-004** | `[chore] docs: hygiene gates & repo standards` | `chore` `build` | P0 M | 001 | Add `docs/REVIEW_CHECKLIST.md` (every PR: update `docs/architecture/*` if schema/import/graph changed; update `docs/user-manual/*` if UI changed; add ADR if decision changed). CI: `markdownlint`, `lychee` link check, `vale` style, `git diff --stat` fails if `desktop/src/*` changed without `docs/**` or `docs: no-change` label. Enforce label taxonomy from §3.3 + `CONTRIBUTING.md` branch/commit rules. Add `docs/CHANGELOG.md` (Keep a Changelog) seeded from `HANDOFF.md:13-99`. |
| **GSK-005** | `[feat] design: palantir theme spec as living doc` | `docs` `design` | P1 M | 002 | `docs/design/palantir-theme.md` + `tokens.md` + `component-library.md` -- single visual contract superseding scattered `frontend/src/styles.css:62-70` tribal knowledge. Defines tokens table (§1), do/don't for radius/gradient/shadow, density grid, icon set (flat, 1px stroke). Storybook-equivalent `desktop/resources/design-preview.html` renders all components. Any QSS change must update this doc. |

**Expectations:** After M00, `git log -- docs/` is non-empty for every feature PR; `docs/README.md` is the entry point for any new engineer (5-minute orientation). No setup instruction lives only in `README.md` or Slack.

**Testing:**
* CI: `markdownlint docs/**/*.md`, `lychee --offline docs/README.md`, check `docs/decisions/*.md` has required ADR sections, verify every `docs/architecture/*.md` links to code with `file:line`.
* Review: docs PR requires `docs` CODEOWNER approval separate from `code` approval.
* Fresh-clone test: new contributor follows `docs/getting-started/quickstart.md` alone to build and run `Gramsleuth.exe` + import `backend/examples/snapshot.example.json`.

**Depends:** None. Blocks M01 (M01 PRs must pass docs gate). Continuous through M08 -- each later milestone adds a `docs:` issue to update manuals/architecture for its area.

---

### GSK-M01 -- Foundation: Toolchain and Parity Harness

**Goal:** A buildable `Gramsleuth.exe` that opens to an empty Palantir shell; no graph DB yet. Establishes the quality gate everything else must pass.

**Rationale:** Without a deterministic build and parity harness, the port will drift from `GRAMSLEUTH_PROJECT_BRIEF.md:190-635` (STRICT, JSON, half-open intervals, watermark). Replicate all 4 TS test suites as C++ `ctest`.

**Issues:**

| ID | Title | Type/Area | Priority/Effort | Dependencies | Acceptance (Done) |
|---|---|---|---|---|---|
| **GSK-101** | `[chore] build: init Qt6 CMake + vcpkg + CI` | `chore` `build` | P0 L | -- | `desktop/CMakeLists.txt` builds with Qt 6.6, MSVC 2022, `ninja`; `windeployqt` produces runnable EXE; GitHub Actions (Windows) runs `cmake --build && ctest` |
| **GSK-102** | `[feat] app: shell + navigation (Display/Scraper/Settings)` | `feat` `app` | P0 M | 101 | `QMainWindow` with left rail: Display, Scraper, Settings, diagnostics footer; view stack; no web gradients; keyboard: `Ctrl+1/2/3` switches |
| **GSK-103** | `[feat] design: Palantir token system + QSS` | `feat` `design` | P0 M | 101 | Flat tokens (see §1) in `design/tokens.h`; global `app.qss` with 2px radius max; `design/README.md` with do/don't screenshots; CI `qss-lint` rejects `gradient|radius>2` |
| **GSK-104** | `[test] qa: parity harness from TS suites` | `test` `qa` | P0 L | 101 | Port `backend/src/tests/snapshot-importer.test.ts`, `repositories.test.ts`, `data-service.test.ts`, `http-api.test.ts` expectations into `tests/parity/*` (GoogleTest). Initially 80% failing -- defines contract. Covers: ID string preservation, duplicate normalization, watermark, pagination (`hasMore`), set ops (`UNION/INTERSECT/EXCEPT`) |
| **GSK-105** | `[chore] core: domain types (User, FollowPeriod, Snapshot)` | `feat` `core` | P0 S | 104 | `core/types.h` mirrors `backend/src/domain/snapshot.ts` + `graph.ts`: `UserId=QString` (never `int64`), `FollowPeriod{endedAt: optional<int64>}`, half-open helper `contains(t)` |
| **GSK-106** | `[docs] docs: foundation docs update` | `docs` `docs` | P1 S | 105 | Update `docs/architecture/overview.md` (toolchain diagram), `docs/operations/build.md` (CMake presets, vcpkg, CI badge), `docs/getting-started/installation.md` (Qt 6.6+MSVC reqs). PR blocked without. |

**Expectations:** App launches < 800ms, no console, noJS, no embedded browser.

**Testing:**
* Unit: `ctest -R parity` -- 40 tests, initially red.
* UI smoke: `Qt Test` checks rail navigation and QSS load.
* Build: clean clone + `vcpkg install && cmake --preset release` on Win 10/11.
* Docs: `markdownlint` + `lychee` pass for updated `docs/operations/build.md`.

**Depends:** GSK-M00. Blocks all.

---

### GSK-M02 -- Data Layer: Multi-DB and Migration Engine

**Goal:** Provider-neutral `DataService` in C++ that is byte-for-byte compatible with `backend/src/services/data-service.ts` and both migration sets.

**Rationale:** Settings and Display and Ingestion all depend on correct data. Current logic is split across `backend/src/database/connection.ts`, `postgresql.ts`, `migrations.ts`, `postgres-migrations.ts`, `repositories/*`, and `import/*`. Consolidate behind one async interface using `QSqlDatabase` + direct `sqlite3` for `BEGIN IMMEDIATE`/`TEMP TABLE snapshot_ids`.

**Issues:**

| ID | Title | Type/Area | Priority/Effort | Dependencies | Acceptance |
|---|---|---|---|---|---|
| **GSK-201** | `[feat] db: ConnectionManager + multi-DB registry` | `feat` `db` | P0 L | M01 | Manages N named connections (`local-sqlite`, `remote-pg-1` …). Each entry: provider, path/URL (redacted in logs), `poolMax`, health. `QComboBox` model for Settings. Validates `DATABASE_URL` non-logging (`backend/src/database/config.ts` parity). No dual-write -- one active writer. |
| **GSK-202** | `[feat] db: SQLite provider (STRICT, FK, STRICT migrations)` | `feat` `db` | P0 L | 201 | Opens with `PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000` per `backend/src/database/connection.ts:??`. Runs `backend/database/migrations/001_initial.sql` + checksum store `schema_migrations` exactly (`backend/src/database/migrations.ts`). `PRAGMA integrity_check` on open. |
| **GSK-203** | `[feat] db: PostgreSQL provider (pool, import_lock)` | `feat` `db` | P0 L | 201 | Pooled `QPSQL`/`libpq` (pool `GRAMSLEUTH_DB_POOL_MAX`). `SELECT ... FOR UPDATE` on `import_lock` mirroring `backend/src/import/postgres-snapshot-importer.ts`. Advisory lock for migrations (`postgres-migrations.ts`). |
| **GSK-204** | `[refactor] db: DataService interface (async via QFuture)` | `feat` `db` | P0 M | 202,203 | `IDataService` with `QFuture<User> getUserById`, `searchUsers`, `getFollowing`, `getFollowers`, `getHistory`, `graphCombine`, `getImportState`, `importSnapshot` -- all `QFuture`/`QtConcurrent`, never blocking UI. Lazy provider selection like `create-data-service.ts`. |
| **GSK-205** | `[feat] db: repositories (User, Relationship, Graph) C++` | `feat` `db` | P0 L | 204 | Ports `backend/src/repositories/*` queries verbatim: `idx_users_username COLLATE NOCASE`, `idx_follow_periods_*` partial indexes, `hasMore` (fetch N+1), stable `ORDER BY username IS NULL, username COLLATE NOCASE, id LIMIT ? OFFSET ?`, half-open `first_seen_at <= t AND (ended_at IS NULL OR ended_at > t)`, set ops with `INTERSECT/EXCEPT`. 200-row cap, 20-subject cap enforced. |
| **GSK-206** | `[test] qa: DB parity suite green` | `test` `qa` | P0 M | 205 | `tests/db/*` replays `repositories.test.ts` fixtures against disposable SQLite + (optional live PG) via `ctest`. Includes `GRAMSLEUTH_PROJECT_BRIEF.md:632-635` pagination determinism with null usernames, `idx_snapshot_imports_timestamp` watermark. 100% pass before closing M02. |
| **GSK-207** | `[docs] docs: data-layer architecture & connection manual` | `docs` `docs` | P1 S | 206 | Update `docs/architecture/data-model.md` (SQLite `STRICT` + PG `JSONB`/`import_lock` mapping), `docs/api/data-service.md` (`IDataService` contract), `docs/user-manual/settings-page.md` (§ connection table), `docs/operations/backup-restore.md` (verify/backup). |

**Expectations:** Switching active connection in Settings updates all repos without restart; error shows `X-Request-Id` analogue (`requestId` UUID per query).

**Testing:**
* Unit: `GTest` `DataServiceTest.*` -- migration idempotency, checksum tamper rejection, prefix search.
* Integration: disposable `gramsleuth_test.sqlite` (temp dir), optional `DATABASE_URL` live PG.
* Fuzz: ID `TEXT` preservation -- `18446744073709551615` round-trips without `qint64` loss.
* Docs: `docs/architecture/data-model.md` diagram matches `backend/database/schema.sql:62-188`.

**Depends:** M01. Blocks M03, M04, M05.

---

### GSK-M03 -- Ingestion Engine: Mass Import at Scale

**Goal:** Bulk importer that honors every rule in `GRAMSLEUTH_PROJECT_BRIEF.md:222-412` and `HANDOFF.md:470-512` but ingests 10–100× faster than HTTP `POST /api/v1/snapshots`.

**Rationale:** Current importer validates envelope then opens one `BEGIN IMMEDIATE`, uses `TEMP TABLE snapshot_ids` for closure, reconciles username transfers in two phases. Desktop must keep that transaction but add streaming/batching for mass ingestion and survive 5 MiB `GRAMSLEUTH_HTTP_MAX_BODY_BYTES` bypass (now in-process).

**Issues:**

| ID | Title | Type/Area | Priority/Effort | Dependencies | Acceptance |
|---|---|---|---|---|---|
| **GSK-301** | `[feat] ingest: snapshot validator (nlohmann) -- complete contract` | `feat` `ingest` | P0 M | M02 | Ports `backend/src/import/snapshot-validator.ts`: rejects numeric IDs, `complete:true` required both directions, self-edge reject, duplicate ID with conflict reject, case-insensitive username clash in batch, canonical payload SHA-256 (ordered keys, sorted `users` by `id`), unknown-field reject. `snapshot.example.json` passes. |
| **GSK-302** | `[feat] ingest: transactional importer (SQLite) with temp table + two-phase username` | `feat` `ingest` | P0 L | 301 | Replicates `backend/src/import/snapshot-importer.ts` steps 1–14 (`HANDOFF.md:494-512`): `BEGIN IMMEDIATE`, replay/conflict check, watermark `snapshotAt > last_snapshot_at`, two-phase username `ON CONFLICT(id) DO UPDATE ... COALESCE`, `snapshot_ids TEMP TABLE`, `UPDATE follow_periods SET ended_at=? WHERE ... NOT EXISTS (snapshot_ids)` per direction, audit + watermark, `COMMIT`/`ROLLBACK`. |
| **GSK-303** | `[feat] ingest: PostgreSQL importer (import_lock FOR UPDATE)` | `feat` `ingest` | P0 M | 302 | Mirrors `postgres-snapshot-importer.ts`: one pooled client, `SELECT * FROM import_lock FOR UPDATE`, array membership vs temp table, same semantics. |
| **GSK-304** | `[perf] ingest: bulk/streaming + progress` | `perf` `ingest` | P1 L | 302 | For large snapshots: `QFile` streaming parse (not load-all), prepared statement batching (users upsert 1000/batch), `QProgressDialog` cancellable; sustains >=50k edges/s on SQLite NVMe. Emits `ingestProgress{users, periodsStarted, periodsEnded}`. |
| **GSK-305** | `[feat] ingest: multi-file queue + filesystem watcher` | `feat` `ingest` | P1 M | 304 | Drag-drop folder or file list into app; queue persists via `QSettings`; processes in `snapshotAt` order (global watermark). UI shows per-file hash, status (`imported`/`replayed`/`rejected`), `requestId`. Replaces `npm run db:import -- file.json` loop. |
| **GSK-306** | `[feat] ingest: SQLite->Postgres guarded transfer (desktop)` | `feat` `db` | P2 M | 203 | Ports `backend/src/database/transfer-sqlite-to-postgres.ts`: open source read-only, `PRAGMA foreign_key_check`, target empty guard, copy users/periods/`snapshot_imports`/`import_state` in one PG txn, preserve `period_id` + `setval` sequence. UI button in Settings with dry-run. |
| **GSK-307** | `[docs] docs: ingestion manual + import pipeline doc` | `docs` `docs` | P1 S | 306 | Update `docs/architecture/import-pipeline.md` (validator -> `BEGIN IMMEDIATE` -> `snapshot_ids` -> audit + watermark), `docs/user-manual/ingestion.md` (drag-drop, queue, hash, replay vs rejected), `docs/operations/build.md` (ingest perf flags). |

**Expectations:** Importing `bot/crawler/data/final/*.json` batch does not block graph interaction; failures roll back with reason (stale `snapshotAt`, conflicting `importId`, body too large analogue).

**Testing:**
* Unit: validator fuzz -- numeric ID, incomplete, duplicate conflict, ordered hash equivalence.
* Transaction: same cases as `HANDOFF.md:872-892` -- first-follow, unfollow, re-follow, empty complete closes all, direction isolation, replay idempotent, stale reject, rename/swap.
* Perf: 200k-edge snapshot completes < 5s SQLite, memory < 400MB.
* Parity: imported DB produces identical `/api/v1/graph/all` + repository pages vs Node backend dump.
* Docs: `docs/architecture/import-pipeline.md` sequence diagram matches `HANDOFF.md:494-512` steps.

**Depends:** M02. Blocks M06, M07.

---

### GSK-M04 -- Display Page: Native Graph and Layout

**Goal:** Feature-parity with `frontend/src/App.tsx:166-1086`, `GraphCanvas.tsx:1-1394`, `UserInspector.tsx`, `graphView.ts`, `interconnections.ts`, `search.ts`, `layout.ts`, but native and capable of 100k nodes.

**Rationale:** Current WebGL Sigma + Graphology + Barnes-Hut worker is clever but GC-bound and limited to ~180 nodes exact mode. C++ can do packed `Float32Array` forces natively, share physics memory, and virtualize tables.

**Issues:**

| ID | Title | Type/Area | Priority/Effort | Dependencies | Acceptance |
|---|---|---|---|---|---|
| **GSK-401** | `[feat] graph: GraphStore (directed, deduped, normalized)` | `feat` `graph` | P0 L | M02 | C++ port of `frontend/src/graphView.ts` + `graphReconcile.ts`: `normalizeGraphView`, `mergeGraphViews`, `pruneGraphOrphans`, `pruneSetResultView`, `recursiveBuildView(depth)`, `relationshipLayerView(followers/following/mutual)`, `addDisplayedInterconnections`. IDs stay `QString`, never `double`. |
| **GSK-402** | `[feat] graph: interconnections (maximal reciprocal cliques)` | `feat` `graph` | P0 L | 401 | Ports `interconnections.ts`: `analyzeInterconnections(edges, strength)` finding maximal fully reciprocal groups (`Bron–Kerbosch` with pivot, optimized for up to strength 5+), `connectedSelectionsFor`, `connectedSelectionColor`, outline Hamiltonian cycle. Unit parity vs `interconnections.test.ts`. |
| **GSK-403** | `[feat] graph: layout engine (exact + Barnes-Hut worker)` | `feat` `graph` | P0 XL | 401 | C++ port of `frontend/src/layout.ts` + `forceAtlasWorker.ts`: exact O(n²) repulsion only for unconnected pairs (<=180 nodes) reusing packed buffers; beyond, Barnes-Hut octree, theta 0.5->1.0 size-aware, collision disable >2500, 1–8 iterations per publish, `workerPositionSyncMs 80–400ms`. Runs in `QThreadPool`, not main thread. Pause/resume, 5s settlement stop. |
| **GSK-404** | `[feat] ui-display: QGraphicsView / OpenGL canvas` | `feat` `graph` | P0 XL | 403 | `GraphView` widget: nodes as `QGraphicsEllipseItem` (size by role: subject 11, result 8, neighbor 6, ×1.35 selected), edges as `QGraphicsPathItem` with arrows (thickness from `edgeScale`), LOD: arrow->line at `cameraRatio >=1.2` (`GraphCanvas.tsx:44`). Camera: wheel zoom, `+`/`-`, `Backspace` fit (`fitCamera`), drag pan, middle-drag move node (`GraphCanvas.tsx:1318-1365`). Label threshold `usernameTolerance` 0–30. 60fps at 5k edges on mid laptop. |
| **GSK-405** | `[feat] ui-display: inspector + search palette` | `feat` `app` | P0 M | 401 | Right panel: identity (`username/name/id` + copy), `Followings/Followers/Changes` virtualized lists with `hasMore` auto-paging (`frontend/src/api.ts` loop), filter by `id/username/name` (`inspectorSearch.ts`), `Add all to graph`. Space palette: ranked `username/id/name-prefix` search + set equations `following(@a) & following(@b)` parsed by ported `search.ts` grammar. Recent history (10) session-only. |
| **GSK-406** | `[feat] ui-display: layers, Clean, undo, export` | `feat` `app` | P1 L | 404,405 | Relationship layer toolbar (`followers/following/mutual` with scope `All nodes / 1 selected / N selected`), collapse removes orphan nodes; `Clear` (undoable), `Clean` (retain selection + reciprocal groups, recursive), `Ctrl+Z` full history (view + selection + positions) (`App.tsx:283-391`), `Save image` via `QGraphicsView::render` -> PNG. SQL export via desktop DB query (standalone `gramsleuth_export_*` tables) matching `exportSql.ts`. |
| **GSK-407** | `[test] qa: graph parity + perf` | `test` `qa` | P1 M | 406 | `graphView.test.ts`, `interconnections.test.ts`, `layout.test.ts` equivalents. Visual: 100/500/1k/5k node smoke, frame time <16ms, memory stable after clear. |
| **GSK-408** | `[docs] docs: display manual + graph engine doc` | `docs` `docs` | P1 S | 407 | Update `docs/architecture/graph-engine.md` (GraphStore, layout tiers, virtualization), `docs/design/component-library.md` (graph/inspector/palette components), `docs/user-manual/display-page.md` (full operator flow from `frontend/Plan.md:826-919`). |

**Expectations:** Palantir table density for inspector; graph background flat `#090D0C` without `radial-gradient`; footer key centered with `Subject/Result/Connected` dots; `-> Follows` legend. No rounded pills.

**Testing:**
* Unit: `GraphStoreTest` (dedup, direction `A->B` vs `B->A`), `InterconnectionTest` (overlap, outline).
* Layout: determinism -- same IDs -> same jittered start (`growthPosition` hash), convergence <5s.
* UI: `QTest` key sequences -- `Space` palette, `Escape` deselect, `Ctrl+A` select subjects, `Tab` inspector toggle.
* Perf: `benchmark_layout --nodes 5000 --edges 25000` reports p50/p95 frame.
* Docs: `docs/user-manual/display-page.md` passes fresh-user test (follow without `README.md`).

**Depends:** M01, M02. Parallel with M03.

---

### GSK-M05 -- Settings Page: Connection Manager

**Goal:** Replace editing `backend/.env` / `docker.env.example` with a proper settings UI supporting local SQLite files + multiple remote Postgres, pooling, diagnostics.

**Rationale:** Spec requires `Settings which manages DB connection, either local or virtual. The app needs to support mass data ingestion, and possible multi db connections.` Current code hardcodes one active provider via `GRAMSLEUTH_DATABASE_PROVIDER` (`backend/src/database/config.ts`).

**Issues:**

| ID | Title | Type/Area | Priority/Effort | Dependencies | Acceptance |
|---|---|---|---|---|---|
| **GSK-501** | `[feat] settings: connection editor UI` | `feat` `settings` | P0 M | M02 | `SettingsPage` with table of connections: name, provider (`sqlite`/`postgresql`), path or `host:port/db` (redacted URL), pool max, color. Add/edit/delete, test connection button, duplicate guard. SQLite path via `QFileDialog`, PG via form (host, port, db, user, password, `sslmode=require`). |
| **GSK-502** | `[feat] settings: secure credential store` | `sec` `settings` | P0 M | 501 | Passwords/cookies never in `QSettings` plaintext -- use `QKeychain` (Windows Credential Manager). `GRAMSLEUTH_API_KEY`/`DATABASE_URL` redacted in logs/UI (`CRAWLER_KEY_PREFIX` pattern from `compose.yaml:3`). Export `.env` optionally for Docker compat but not required. |
| **GSK-503** | `[feat] settings: live switching + pooling` | `feat` `db` | P0 M | 501 | Switch active connection without restart: `DataService::setActive(id)` drains pool, re-runs `health/ready` equivalent, updates `provider` badge in footer. Pool config `GRAMSLEUTH_DB_POOL_MAX` editable per connection. |
| **GSK-504** | `[feat] settings: diagnostics & maintenance` | `feat` `db` | P1 M | 503 | Buttons: `Verify` (`PRAGMA integrity_check` + `foreign_key_check` + counts like `db:verify:sqlite`), `Backup` (`VACUUM INTO` via `sqlite-backup.ts` port), `Transfer SQLite->Postgres` (GSK-306 wizard), `Counts` (`db:count-users`). Log pane with redacted `X-Request-Id`. |
| **GSK-505** | `[test] qa: settings flows` | `test` `qa` | P1 S | 504 | `QTest` -- add local, add remote, fail bad password, switch active, survive restart (persist `activeId`). Manual: sibling PG visible, switch 10× no leak (`QSqlDatabase` handle count). |
| **GSK-506** | `[docs] docs: settings manual update` | `docs` `docs` | P1 XS | 505 | Refresh `docs/user-manual/settings-page.md` + `docs/operations/backup-restore.md` (verify/backup/transfer wizard screenshots). |

**Expectations:** Up to 8 named connections, 2 active concurrent readers + 1 writer serialization (import_lock). All secrets hidden by default with reveal button.

**Testing:** Unit for URL parsing/validation; integration against disposable PG; UI test for redaction.
* Docs: settings manual covers every field + error code.

**Depends:** M02.

---

### GSK-M06 -- Scraper Page: Bot Control Surface

**Goal:** Bring the headless Python scraper (`bot/scraper/fetch.py`, `scrape.py`, `client.py`) into a native tab where operators edit session, inspect requests, schedule jobs, and watch progress.

**Rationale:** Spec: `Scraper page, UI for the instagram bot. Scraper page should allow for inserting cookies, changing request headers etc, schedule jobs, see current jobs. and other misc tasks related to webscraping.` Currently this is `.env` + CLI.

**Issues:**

| ID | Title | Type/Area | Priority/Effort | Dependencies | Acceptance |
|---|---|---|---|---|---|
| **GSK-601** | `[feat] scraper: session editor (cookies/headers/proxy)` | `feat` `scraper` | P0 L | M01 | Form: `BOT_PK`, `INSTAGRAM_COOKIES` (paste raw `Cookie:` header -> parsed table, `csrftoken` auto-extract for `X-CSRFToken` like `bot/scraper/client.py`), `USER_AGENT`, extra headers KV table, proxy `CRAWLER_PROXY_URL` (alias + URL, sticky per `bot/crawler/proxy.py`), timeout/pacing (`CRAWLER_REQUEST_DELAY_SECONDS`, `JITTER`). Validate proxy scheme, redact in display. Save per-profile. |
| **GSK-602** | `[feat] scraper: InstagramCollector C++ port` | `feat` `scraper` | P0 XL | 601 | `IInstagramCollector::collect(userId) -> CollectedBundle{subject, following{complete, users}, followers{complete, users}}`. Implements terminal-pagination check, repeated cursor detection, `complete:true` only after exhausting, bounded timeouts, cancellation token between pages. Uses `QNetworkAccessManager` or `libcurl` with one session per worker (`BOT_PK`). Keeps ID as `QString` digit-only. |
| **GSK-603** | `[feat] scraper: single-target run + preview` | `feat` `scraper` | P0 M | 602 | UI: input Instagram `id` (digit-only, reject username unless resolved via existing DB), button `Collect` -> live log (page count, cursor, elapsed), preview table of normalized users, bundle checksum. Does NOT finalize `snapshotAt`/`importId` -- that is coordinator's job (M07). “Write final snapshot” button for standalone mode mimics `python -m bot.scraper`. |
| **GSK-604** | `[feat] scraper: job table & history` | `feat` `scraper` | P1 M | 603 | `QTableView` of jobs: `jobId`, `targetId`, `depth`, `state` (`queued`/`collecting`/`staged`/`imported`/`failed`), `attempt`, `lastErrorCategory`, `workerId`, duration. Filter by state, search by ID. Double-click opens log + staged artifact path. Reads from local `JobQueue` (SQLite `jobs` table) + optional Redis (M07). |
| **GSK-605** | `[feat] scraper: header/cookie diagnostics` | `feat` `scraper` | P1 S | 601 | “Test session” probe: `GET /api/v1/users/:id` + web `www.instagram.com/api/v1/users/{pk}/info/` count-limited probe (like `HANDOFF.md:910-914` live probe), show resolved `subject.username/name`, report `auth_expired`/`challenge_required` without retry. Never log cookie. |
| **GSK-606** | `[test] qa: scraper parity` | `test` `qa` | P1 M | 604 | Mocked `QNetworkAccessManager` returns paginated JSON with cursors; tests for incomplete rejection, loop detection, cancellation, jitter. No live Instagram in CI. |
| **GSK-607** | `[docs] docs: scraper manual + transport ADR` | `docs` `docs` | P1 S | 606 | Update `docs/architecture/scraper-design.md` (session/header/proxy models, `WebCookieCollector` vs deferred `MobilePrivateClient` per `HANDOFF.md:193-213`), `docs/user-manual/scraper-page.md` (cookie paste, header KV, test-session probe), `docs/decisions/ADR-004-scraper-transport.md`. |

**Expectations:** Operator can rotate cookie without editing files, see exactly what headers are sent, and abort a stuck job.

**Testing:** Unit for cookie parse, `X-CSRFToken` derivation, proxy redaction; mocked network integration for pagination; UI test for job table sort/filter.
* Docs: scraper manual lists every env var mapping (`bot/crawler/config.py` table) with redaction note.

**Depends:** M01, M03 (needs validator types).

---

### GSK-M07 -- Crawler Repair: Scheduler and Coordinator

**Goal:** Fix the broken `bot/crawler/` (`crawl.py` removes target before lease, marks scraped on failure, no dedupe/lease/retry per `bot/crawler/plan.md:49-54`) and make it a reliable native subsystem.

**Rationale:** Spec: `the bot crawler/ section of the bot currently does not work, but will be needed to schedule jobs, etc`. The plan document already defines the correct architecture (`plan.md:128-145`) -- scheduler, worker, import coordinator, Redis, staging. Port that to C++ with local-first queue (Redis optional) so scheduling works even without Docker.

**Issues:**

| ID | Title | Type/Area | Priority/Effort | Dependencies | Acceptance |
|---|---|---|---|---|---|
| **GSK-701** | `[fix] crawler: replace crawl.py/redis.py with C++ JobQueue + Scheduler` | `fix` `crawler` | P0 L | M06 | Local SQLite `jobs` tables mirroring `plan.md:272-288` key schema (`runs`, `run:*:targets`, `jobs:ready` sorted-set via table with `leaseExpiry`, `jobs:retry` with `notBefore`). Atomic ops via `BEGIN IMMEDIATE` (or Redis Lua later). Dedupe by `(run_id,target_id)`, retain lowest `depth`, bounded depth `max_depth`, BFS barrier (`plan.md:49-54` fix). |
| **GSK-702** | `[feat] crawler: Worker lifecycle (lease, heartbeat, retry taxonomy)` | `feat` `crawler` | P0 L | 701 | Worker claims `jobs:ready -> jobs:processing` atomically, renews lease `CRAWLER_LEASE_SECONDS=120`/`HEARTBEAT=15`, handles `transient_network`/`rate_limited`/`upstream_server`/`auth_expired`/`challenge_required`/`target_unavailable`/`pagination_loop`/`staging_error` categories (`plan.md:550-572`). One session per `BOT_PK`, jitter, cooldown `900s` on 429, sticky proxy. Concurrency test: 4 workers no duplicate active target. |
| **GSK-703** | `[feat] crawler: Staging store (atomic + checksum)` | `feat` `crawler` | P0 M | 702 | Ports `bot/crawler/staging.py`: `bot/crawler/data/staged/<run_id>/<target_id>-<job_id>.json` + `data/final/<run_id>/instagram-<target_id>-<snapshot_at>.json`, temp-file -> atomic rename, SHA-256 verify, `quarantine/` on mismatch. Windows race-safe. |
| **GSK-704** | `[feat] crawler: Ordered ImportCoordinator (watermark sync)` | `feat` `crawler` | P0 L | 703, M03 | Singleton coordinator (lease `locks:importer`). On start reads `GET /api/v1/import-state` equivalent via `DataService::getImportState()` -> seeds `last_snapshot_at` clock (`plan.md:384-388`). Assigns `snapshotAt = max(now, last+1)` + stable `importId`, builds final `schemaVersion:1` envelope, writes finalized file atomically, calls `importSnapshot` (same txn as GSK-302), treats `imported`+`replayed` as success, expands frontier only on success (`plan.md:411`). Pause on `stale/conflict`. |
| **GSK-705** | `[feat] crawler: Redis adapter (optional)` | `feat` `crawler` | P1 M | 704 | `hiredis`/`redis++` adapter implementing same `RedisStore` interface as local queue. Enabled via `CRAWLER_REDIS_URL` (TLS outside localhost, `CRAWLER_PLAINTEXT_HOST_ALLOWLIST`). When absent, local queue is authoritative. Contract tests with `fakeredis` equivalent (in-process mock). |
| **GSK-706** | `[feat] crawler: scheduling UI (run create, pause/resume/cancel, retry)` | `feat` `crawler` | P1 M | 701 | Scraper page extension: `Run create` dialog (seed IDs or seed-file `scrape_list.txt.example` parse -- one digit ID per line, ignore blank/`#`, reject username), `max_depth`, `Run list/status/pause/resume/cancel`, `failures list`, `target retry <run_id> <id>`, worker list. Mirrors `bot/crawler/cli.py` commands. Confirmation for destructive. |
| **GSK-707** | `[test] qa: crawler E2E` | `test` `qa` | P1 L | 706 | Offline suite (53+ tests analogue to `HANDOFF.md:83-87`): depth 0/1/overlap, BFS barrier, crash reclaim after lease expiry, ordered import despite out-of-order completion, pause/resume/cancel, retry same payload, `imported`+`replayed` handling. No live Instagram. |
| **GSK-708** | `[docs] docs: crawler scheduling doc + manual` | `docs` `docs` | P1 S | 707 | Update `docs/architecture/crawler-scheduling.md` (run/target model `plan.md:231-269`, Redis vs local queue, lease/heartbeat/retry taxonomy `plan.md:550-572`), `docs/user-manual/crawler-jobs.md` (seed file spec, run lifecycle), `docs/operations/testing.md` (crawler E2E matrix). |

**Expectations:** Scheduling works out-of-box with zero Redis (single-host). Adding `CRAWLER_REDIS_URL` enables multi-worker without code change.

**Testing:** Local SQLite concurrency (4 workers, mocked Instagram), Redis integration toggle, coordinator restart reuse of same `snapshotAt`/`importId`.
* Docs: `docs/architecture/crawler-scheduling.md` state diagram matches implemented `JobQueue`.

**Depends:** M03, M06. Blocks M08.

---

### GSK-M08 -- Hardening, Perf and Packaging

**Goal:** Prove the EXE handles “more data more efficiently” than the web app, then ship.

**Rationale:** Without quantified perf and packaging, the port is a dev build.

**Issues:**

| ID | Title | Type/Area | Priority/Effort | Dependencies | Acceptance |
|---|---|---|---|---|---|
| **GSK-801** | `[perf] qa: stress & perf baselines` | `perf` `qa` | P0 L | M04, M07 | Datasets: 100k/500k/1M edges (synthetic + real anonymized). Metrics: import throughput, query p95 (`following`/`followers`, `graphCombine`), graph FPS, memory (no leak after 10× clear/build), SQLite `VACUUM` size. Compare vs Node backend numbers. Publish `PERF.md`. |
| **GSK-802** | `[refactor] design: QSS audit + density pass` | `refactor` `design` | P1 M | M04, M05 | No `gradient`, `radius<=2`, `Inter` removed, tables compact (`QHeaderView::setSectionResizeMode`), inspector 328px parity but denser. Screenshot diff vs `frontend/src/styles.css` approved. |
| **GSK-803** | `[chore] build: installer + code sign + auto-update` | `chore` `build` | P0 M | 801 | `windeployqt` + `QtIFW` installer `Gramsleuth-Setup.exe`, single `Gramsleuth.exe` launch, start menu, file association `.gramsleuth.json`, signed with cert, `settings` migrates from `frontend` localStorage equivalent. |
| **GSK-804** | `[test] qa: parity sign-off (web -> desktop)` | `test` `qa` | P0 M | 802 | Run identical snapshot sequences through web backend and desktop DB; `diff` of `SELECT * FROM users / follow_periods / snapshot_imports ORDER BY id` + API-equivalent queries identical. UI parity checklist from `frontend/Plan.md:826-919` (selection, layers, Clean, undo, PNG/SQL export, search history). |
| **GSK-805** | `[docs] docs: final docs sweep + handoff + changelog` | `docs` `docs` | P1 M | 804 | Final pass: `docs/CHANGELOG.md` (all milestones), `HANDOFF.md` rewrite (desktop handoff, parity numbers), `docs/README.md` freshness, `docs/getting-started/quickstart.md` 5-minute test, dead-link + screenshot sweep. Deprecate `npm run dev` instructions behind feature flag. |
| **GSK-806** | `[chore] docs: repo hygiene gate -- enforce long-term` | `chore` `build` | P1 S | 805 | Lock `docs/` hygiene permanently: CODEOWNERS (`docs/** @docs-owners`), PR template checklist (docs updated? ADR needed?), `CONTRIBUTING.md` doc rule, `markdownlint`+`lychee` required status check. Archive `frontend/Plan.md` + `bot/crawler/plan.md` as `docs/archive/*.md` with superseded banner linking to new canonical docs. |

**Expectations:** EXE < 120MB installer, cold start < 1s, supports 200k visible nodes where web stutters at 2k.

**Testing:** Manual + automated on clean VMs (Win10/11), high-DPI, 3 monitors, no admin rights.
* Docs: `lychee` zero broken links, `docs/README.md` covers every feature in 1 click, `CHANGELOG` matches git tags.

**Depends:** M04, M05, M07.

---

## 6. Cross-Cutting Concerns

* **ID invariant:** `QString` everywhere; CI `grep -R "Number(id)"` fails. `QJsonValue::toDouble` banned for `id`.
* **Security:** Cookies/proxy/DB passwords only in `QKeychain`, never in `QSettings`/logs/Redis payloads. `GET /api/v1/import-state` analogue keeps credentials out of `GET` logs.
* **Logs:** Structured `QJsonDocument` one-line logs with `requestId`, `runId`, `targetId`, `category`; no bodies.
* **Offline-first:** All `ctest` hermetic. Live Instagram/PG tests behind `LIVE_TESTS=1` flag, never in default CI.
* **Migration discipline:** Never edit `001_initial.sql`; new migration is `002_...sql` for both providers + checksum, like `backend/src/database/migrations.ts:??`.
* **Repository hygiene:** Every PR touches `docs/` or is labeled `docs: no-change` with justification. `docs/README.md` is the router -- no doc lives only in a README scatter. `docs/architecture/` is authoritative over code comments for data-model/import/graph decisions. ADRs in `docs/decisions/` are immutable once accepted; supersede via new ADR. `docs/user-manual/` is operator-facing; `docs/operations/` is maintainer-facing. Hygiene gated in CI (`markdownlint`, `lychee`, required `docs` CODEOWNER review). See GSK-M00.

## 7. Test Strategy Summary

| Layer | Tool | What |
|---|---|---|
| Unit | GoogleTest | Domain, validator, hash determinism, deduplication, clique, config redaction |
| DB | GTest + temp SQLite | Migration, repo queries, import watermark, username transfer, pagination stability |
| Graph | GTest + benchmarks | GraphStore merges, layout determinism, Barnes-Hut correctness |
| UI | Qt Test + `QTestEventList` | Rail nav, palette, inspector, layer toggle, Clean/undo |
| E2E | `ctest` + mocked network | Single scrape, depth-1 overlap, crash reclaim, ordered import |
| Perf | `QBenchmark` + custom harness | Import MB/s, query p95, FPS, memory |
| Visual | Screenshot compare | QSS flatness, density |

## 8. Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Instagram web endpoint change | Collector isolated behind `IInstagramCollector`; fail closed, version pin probe fixture |
| Qt 6 binary size | `windeployqt --no-translations --no-system-d3d-compiler` + UPX optional |
| PG driver missing on Win | Bundle `qsqlpsql.dll` + `libpq.dll`, test on clean VM |
| Graph clique explosion | Cap `Interconnection Strength >=3`, incremental Bron–Kerbosch with timeout |
| Large DB blocks UI | All `DataService` calls `QtConcurrent`, progress + cancel token |

---

## 9. Appendix -- Suggested GitHub Milestones (Copy-Paste)

**Milestone: GSK-M00 -- Repository Hygiene: docs/ System and Living Documentation**  
Due: +1w -- Issues: GSK-001…005 -- Blocked by: none -- Continuous gate for all

**Milestone: GSK-M01 -- Foundation: Toolchain and Parity Harness**  
Due: +2w -- Issues: GSK-101…106 -- Blocked by: M00

**Milestone: GSK-M02 -- Data Layer: Multi-DB and Migration Engine**  
Due: +5w -- Issues: GSK-201…207 -- Blocked by: M01

*(Continue for M03…M08 as above -- each now includes its `+1 docs` issue: GSK-307, 408, 506, 607, 708, 805-806)*

---

**Next step after approval:** Create milestones + issues from §5 via `gh` CLI, then start `feat/GSK-101-qt-cmake` branch.
