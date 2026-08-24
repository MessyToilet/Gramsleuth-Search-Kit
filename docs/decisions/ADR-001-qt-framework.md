# ADR-001 — Qt 6 Widgets for Desktop Shell

* Status: Accepted (GSK-M00)
* Date: 2026-08-23

## Context

Need native Windows EXE with dense tables, HW-accelerated graph, mature DB/networking, Palantir flat theme. Candidates: Qt Widgets, Qt Quick, Tauri, Dear ImGui, wxWidgets.

## Decision

Use **Qt 6.6+ Widgets** with CMake + vcpkg + MSVC 2022. `QGraphicsView/QOpenGLWidget` for graph, `QTableView` for jobs, `QSqlDatabase`/`libpq` for DB, `QNetworkAccessManager` for scraper.

## Consequences

* Proven `QSS` theming for 2px radius flat theme, `QKeychain` for secrets.
* Heavier binary than ImGui but manageable via `windeployqt` trimming.
* Widgets mature for CIA-style dense forms; Quick would require QML churn.

## Alternatives Considered

* ImGui — immediate-mode, poor for persistent job tables.
* Tauri — still web heap, defeats mass-data goal.
* wxWidgets — weaker OpenGL/graph support.
