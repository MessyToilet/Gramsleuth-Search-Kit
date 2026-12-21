# Import snapshots

In the [portable client](../getting-started/portable.md), open Settings and choose a writable SQLite path or an authenticated service. Open Datasets, preview files and confirm only after checking the active destination. Python is optional.

Use the ingestion queue to import one or more complete schema-version-1 snapshot JSON files into
the active database connection.

## Queue files

1. Select or drag snapshot JSON files into the ingestion table.
2. Review the extracted timestamp and SHA-256 hash.
3. Resolve rejected files before starting; hovering a rejected row shows its validation message.
4. Start the queue. Files run oldest-to-newest by `snapshotAt`, regardless of selection order.

The queue records these outcomes:

- **Imported** — new data committed and the global watermark advanced.
- **Replayed** — the same `importId`, canonical content, subject, and timestamp already exist; no
  rows changed.
- **Rejected** — validation, watermark, ID-conflict, database, or transfer checks failed.
- **Pending** — saved for a later run. Pending rows remain after restarting Gramsleuth.

Each completed row records a request ID for diagnostics. Never edit a queued file in place. If the
filesystem-change indicator appears, remove the entry and add the file again so its hash and
timestamp are revalidated.

## Watermark and ordering errors

Every database has one global import watermark. A new snapshot must have a `snapshotAt` strictly
greater than the current watermark. If a queue contains out-of-order files, Gramsleuth sorts them
before processing. A stale file remains rejected; changing its timestamp is unsafe because the
timestamp represents when the authoritative relationship lists were observed.

## Cancel an import

Cancellation stops before the next transaction begins. An active transaction is never left partly
applied: it completes atomically or rolls back. Wait for the current row to reach Imported,
Replayed, or Rejected before closing the application.

## Transfer SQLite data to PostgreSQL

Before transfer:

1. Back up the SQLite file.
2. Select the intended PostgreSQL connection and verify it is empty.
3. Keep the source file closed in other tools.
4. Run source validation. A foreign-key error must be repaired or restored from backup.

The transfer refuses a non-empty target and does not merge databases. It preserves historical
period IDs, import hashes, and the global watermark. If transfer fails, the PostgreSQL transaction
is rolled back and the source remains unchanged.

## Troubleshooting

- **Numeric ID rejected:** IDs must be quoted JSON strings, including values that fit in an integer.
- **Incomplete list rejected:** both `following.complete` and `followers.complete` must be `true`.
- **Import ID conflict:** generate a new `importId` only when the content is genuinely a different
  observation; do not relabel a previously imported payload.
- **Username collision:** one case-insensitive username cannot belong to two IDs in the same
  snapshot. Correct the producer data.
- **Stale timestamp:** import into a fresh database or use the correctly ordered original files.

