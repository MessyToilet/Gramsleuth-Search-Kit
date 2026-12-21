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

## Rust desktop

The [Rust application](../../search-kit/src/main.rs) owns the UI, session lifecycle, import queue and provider adapters. It launches a local loopback service for SQLite or connects to an authenticated service backed by PostgreSQL. The TypeScript backend owns migrations, validation and transactional writes. The Python bridge and external scrapers supply complete snapshots through the [provider protocol](../api/scraper-provider.md).

[ADR-005](../decisions/ADR-005-rust-desktop.md) supersedes the Qt framework decision. The legacy desktop SQL resources remain test inputs for [database compatibility](../operations/desktop-database-compatibility.md). Follow the [rollback guide](../operations/build.md#qt-rollback) to build Qt.
