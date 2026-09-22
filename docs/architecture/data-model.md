# Data-Layer Architecture

The desktop data layer is provider-neutral above Qt SQL. `ConnectionManager`
owns up to eight named SQLite or PostgreSQL configurations, `DataService`
dispatches every operation to a worker pool, and the repositories own query
semantics. UI code never opens a database or executes SQL directly.

## Provider Boundary

SQLite connections enable foreign keys and a five-second busy timeout every
time they open. Startup requires SQLite 3.37 or newer, runs
`PRAGMA integrity_check`, and applies checksummed migrations transactionally.
PostgreSQL uses bounded QPSQL leases. Migrations take a PostgreSQL advisory
lock; snapshot writes additionally lock the single `import_lock` row with
`SELECT ... FOR UPDATE` so writers are serialized across application
processes.

Connection URLs are validated before use. Passwords are redacted from model
roles, diagnostics, errors produced by Gramsleuth, and documentation examples.
Only one named connection is active for writes; switching never dual-writes.

## Canonical Tables

The native migrations mirror `backend/database/schema.sql`:

| Table | Purpose | Important constraints |
| --- | --- | --- |
| `users` | Stable profile identity and latest observed attributes | Digit-only text ID; case-insensitive unique non-null username; JSON object metadata |
| `follow_periods` | One uninterrupted directed relationship period | No self-edge; one active row per edge; foreign keys cascade |
| `snapshot_imports` | Accepted import ledger | Unique import ID and timestamp; lowercase SHA-256 payload hash |
| `import_state` | Global snapshot watermark | Exactly one logical row, keyed by `singleton = 1` |
| `schema_migrations` | Applied migration ledger | Immutable SHA-256 checksum per version |
| `import_lock` | PostgreSQL writer mutex | PostgreSQL only; exactly one row |

User IDs stay as `QString` from disk to UI. They are never converted to an
integer, which preserves identifiers larger than JavaScript's safe numeric
range.

## Relationship Time Model

`follow_periods` uses a half-open interval:

```text
first_seen_at <= t AND (ended_at IS NULL OR ended_at > t)
```

The relationship exists at `first_seen_at` and does not exist at `ended_at`.
Re-following creates a new period instead of rewriting history. Current edges
have `ended_at IS NULL`; partial indexes support both outgoing and incoming
lookups.

## Query Invariants

- Page limits default to 50 and are capped at 200.
- Repositories fetch `limit + 1` rows to calculate `hasMore` without a count.
- User pages order non-null usernames first, case-insensitively, then by ID.
- Graph set operations accept at most 20 unique subjects.
- UNION, INTERSECTION, and DIFFERENCE retain SQL set semantics.
- Graph edge output is ordered by follower ID and followed ID.

The disposable database suite in `desktop/tests/db/` replays these invariants
against the embedded STRICT migration.
