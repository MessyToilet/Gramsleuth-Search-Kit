# Architecture — Overview

This page is the C4 level-2 map for the existing web stack and the native
desktop port. It records ownership boundaries; detailed behavior belongs in the
module-specific architecture pages introduced by later milestones.

## Web (Current)

`frontend/` (React + Sigma/Graphology) communicates over HTTP with
`backend/src/` (Node TypeScript, `node:sqlite`/`pg`, and `DataService`). The
backend persists to SQLite or PostgreSQL. `bot/scraper` and `bot/crawler`
(Python, optionally Redis) produce `schemaVersion:1` snapshots.

Source of truth: `GRAMSLEUTH_PROJECT_BRIEF.md`, `backend/database/schema.sql:62`, `HANDOFF.md`.

## Desktop (Target)

The target is one `Gramsleuth.exe` built with Qt 6 Widgets, C++20, and CMake.
The foundation provides `app/`, `design/`, and `core/`. The data-layer
milestone adds `db/` (`ConnectionManager`, providers, repositories, and the
asynchronous `DataService`). Later milestones add `graph/`
(`GraphStore` and `LayoutController`), `scraper/` (`IInstagramCollector`),
`crawler/` (`JobQueue` and `Coordinator`), and the feature views.

No HTTP indirection for ingestion; no browser heap for graph.

## Desktop Toolchain

```mermaid
flowchart LR
    Source[C++20 source] --> CMake[CMake 3.27 presets]
    Manifest[vcpkg manifest] --> Dependencies[Qt 6.6+, GTest, SQLite, libpq, JSON]
    Dependencies --> CMake
    CMake --> Ninja[Ninja + MSVC 2022]
    Ninja --> Tests[Qt Test + GoogleTest + QSS policy]
    Ninja --> Executable[Gramsleuth.exe]
    Executable --> Deploy[windeployqt runtime bundle]
    Tests --> Actions[GitHub Actions Windows 2022 / 2025]
```

`UserId` remains `QString` throughout the native boundary. IDs are validated as
non-empty ASCII digits and are never converted to a numeric type. The parity
suite in `desktop/tests/parity/` is the behavior contract shared with the web
implementation.

The data layer preserves the TypeScript repository contract through
`desktop/tests/db/`. See [Data-layer architecture](data-model.md) for provider,
schema, pagination, and half-open relationship details.

## Decisions

See [ADR-001](../decisions/ADR-001-qt-framework.md) for the framework decision.
Additional persistence, rendering, and collection ADRs arrive with their owning
milestones.
