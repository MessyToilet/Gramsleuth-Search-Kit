# Architecture Decision Records (ADRs)

Immutable once accepted. Supersede via new ADR that references the prior one.

## Template

```md
# ADR-00N — Title

* Status: Proposed | Accepted | Superseded by ADR-00M
* Date: YYYY-MM-DD
* Deciders: …

## Context

## Decision

## Consequences

## Alternatives Considered
```

## Index

* `ADR-001-qt-framework.md` — Qt 6 Widgets vs Tauri/ImGui/wxWidgets
* `ADR-002-db-access.md` — sqlite3 direct + libpq vs ORM
* `ADR-003-graph-render.md` — QGraphicsView+OpenGL vs Cef
* `ADR-004-scraper-transport.md` — libcurl+QtNetwork vs embed Python
* [ADR-005](ADR-005-rust-desktop.md) — Rust desktop, supersedes ADR-001 for new work
