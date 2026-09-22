# Snapshot import pipeline

The native ingestion engine accepts schema-version-1 Instagram snapshots and applies them to
SQLite or PostgreSQL with identical temporal semantics. A snapshot is authoritative only when
both relationship lists contain `complete: true`.

## Input contract

The validator rejects unknown fields, numeric IDs, non-digit string IDs, unsafe or negative
timestamps, incomplete lists, self-relationships, conflicting duplicate identities, and
case-insensitive username collisions. Exact duplicates are normalized and relationship users are
sorted by permanent ID. The normalized document is serialized in schema order and hashed with
SHA-256, making hashes independent of input list order.

## Transaction sequence

Both providers execute the following sequence. SQLite serializes with `BEGIN IMMEDIATE`;
PostgreSQL checks out one pooled connection, starts a transaction, and locks the singleton
`import_lock` row with `FOR UPDATE`.

1. Validate and normalize the complete input before opening a transaction.
2. Compute the canonical payload hash.
3. Serialize imports.
4. Detect an exact replay or conflicting `importId` reuse.
5. Reject a new `snapshotAt` at or below the global watermark.
6. Reconcile case-insensitive username ownership by permanent Instagram ID.
7. Upsert the subject and all listed users.
8. Refresh or create outgoing follow periods.
9. End outgoing periods absent from the complete following list.
10. Refresh or create incoming follow periods.
11. End incoming periods absent from the complete followers list.
12. Record the `snapshot_imports` audit row.
13. Advance the singleton `import_state` watermark.
14. Commit everything, or roll back everything on any error.

An exact replay returns `replayed` without modifying rows or advancing the watermark. Reusing an
`importId` for different content is an error. Follow periods are half-open: an edge is active at
time `t` when `first_seen_at <= t` and `ended_at` is null or greater than `t`.

## Scaling and cancellation

`BulkImporter` memory-maps the input file when the platform permits, avoiding an extra copy of the
raw payload. Validation and database work run on a single background worker so the UI thread stays
responsive. Progress reports processed bytes, total bytes, and validated users. Cancellation is
checked before validation and before starting the transaction; once a database transaction begins,
it is allowed to commit or roll back atomically. Database user batches are capped at 1,000.

## Queue ordering

`ImportQueue` is a `QAbstractTableModel` suitable for a drag-and-drop `QTableView`. It stores the
absolute path, canonical hash, `snapshotAt`, status, request ID, and rejection text in `QSettings`.
Pending entries are processed in ascending global-watermark order and survive application restarts.
A filesystem watcher signals when a queued source changes; operators should revalidate changed
files before processing them.

## SQLite-to-PostgreSQL transfer

Transfer opens SQLite with `QSQLITE_OPEN_READONLY`, runs `PRAGMA foreign_key_check`, and refuses a
PostgreSQL target containing any users, periods, imports, or watermark state. It copies users,
follow periods, import audit rows, and state in one locked PostgreSQL transaction, preserves
`period_id`, and resets the identity sequence to the transferred maximum. Any failure rolls back the
entire target transaction.

