# Changelog — Desktop Port

Adheres to Keep a Changelog. Filtered from root `CHANGELOG.md`.

## [Unreleased]

### Removed

- Retired the Qt CMake presets, vcpkg manifest and Qt workflow. The [Rust build](operations/build.md) replaces them. The previous build is [recoverable separately](operations/build.md#qt-rollback).

### Added

* `DESKTOP_PORT_ROADMAP.md` with GSK-M00..M08 milestones (GSK-001..806)
* `docs/` canonical structure per GSK-M00

## [0.1.0] — 2026-07-26 — Web baseline

* See `HANDOFF.md:5` — TS backend, Sigma/Graphology frontend, Python scraper, Redis crawler.
