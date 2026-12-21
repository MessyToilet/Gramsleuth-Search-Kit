# Rust Search Kit migration review

Use the [21 issues](rust-search-kit-issues.md) as the canonical backlog. Start SK-01 and SK-02 independently. Use [egui and eframe](decisions/ADR-005-rust-desktop.md) for new desktop work.

## Decisions to verify before cutover

| Risk | Code to inspect | Release check |
| --- | --- | --- |
| Two storage implementations can disagree | desktop/src/db/ConnectionManager.cpp and backend/src/database | SK-08 opens copies of existing databases and compares migrations and history before any upgrade. Reject incompatible schemas without writing. |
| Two importers could process the same job | bot/crawler/importer.py and backend/src/import | SK-09 and SK-12 assign one importer per job. Simulate lost acknowledgements and verify one committed audit result after replay. |
| Partial data can imply false unfollows | bot/crawler/staging.py and backend/src/import/snapshot-validator.ts | SK-10 and SK-13 reject incomplete sources before ingestion. Include a fixture where an absent list differs from a complete empty list. |
| Profile changes can mix results | frontend/src/api.ts and backend/src/services/data-service.ts | SK-05 through SK-07 bind requests to a session, discard late responses and block destination changes during writes. Test with overlapping IDs in two databases. |
| Provider credentials can cross boundaries | bot/crawler/backend_client.py and the new external adapter | SK-13 tests redirects and log redaction. Never send database credentials to providers. |
| Graph loading can block the UI | frontend/src/GraphCanvas.tsx and /api/v1/graph/view | SK-16 measures interaction during paged loading. Verify cancellation on a large synthetic dataset. |

## Tracker reconciliation

Compare existing issues by scope and acceptance criteria before publishing drafts. Retain matching tickets and link their numbers from dependent work. Close unrelated or superseded open issues as unplanned, preserving their history. Keep pull requests and completed issues untouched.
