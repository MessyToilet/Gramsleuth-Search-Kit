# Architecture — Overview

> Stub — filled in GSK-M00 (GSK-002) then updated each milestone. C4 Level 2.

## Web (Current)

`frontend/` (React+Sigma/Graphology) ↔ HTTP ↔ `backend/src/` (Node TS, `node:sqlite`/`pg`, `DataService`) ↔ SQLite/PG. `bot/scraper` + `bot/crawler` (Python, Redis) produce `schemaVersion:1` snapshots.

Source of truth: `GRAMSLEUTH_PROJECT_BRIEF.md`, `backend/database/schema.sql:62`, `HANDOFF.md`.

## Desktop (Target)

Single `Gramsleuth.exe` (Qt 6 Widgets, C++20, CMake). Modules: `app/`, `design/`, `core/`, `db/` (`ConnectionManager`→`DataService`), `graph/` (`GraphStore`+`LayoutController`), `scraper/` (`IInstagramCollector`), `crawler/` (`JobQueue`+`Coordinator`), `ui/display|scraper|settings`.

No HTTP indirection for ingestion; no browser heap for graph.

## Decisions

See `decisions/ADR-001`…`ADR-004`.
