# Opening a Qt database with the Rust desktop

The desktop uses the TypeScript service for all migrations. A stock Qt database with the recorded 001_initial migration can be opened on a copy without conversion. Stop Qt and its writers first. Qt and the backend use different PostgreSQL migration lock names.

## Supported baselines

| Provider | Comparison | Preflight on existing 001_initial |
| --- | --- | --- |
| SQLite | Same strict tables, checks, foreign keys and indexes. SQL formatting differs. | Compare the catalog to an in-memory backend baseline. Extra application objects also cause rejection. |
| PostgreSQL | Same tables, identity, indexes and import lock. Qt declares references inline and the backend uses table-level constraints. | Resolve required columns and check the seven named indexes and singleton lock. This does not prove every constraint or column type is intact. |

Both providers store version, SHA-256 checksum and applied_at in schema_migrations. The [digest list](../../backend/src/database/initial-compatibility.ts) accepts only reviewed Qt and backend variants of 001_initial for the same provider, including LF and CRLF. The service leaves the recorded checksum unchanged. Subsequent versions still require exact matches. Retain the [Qt SQL fixtures](../../desktop/src/db/migrations) when retiring build targets.

Use a dedicated database. Empty databases initialize normally. A nonempty schema without a ledger, empty ledger, unknown version, changed checksum or failed baseline check requires investigation. Do not add a ledger manually, replace hashes or remove checks. Restore a known-good copy or reopen the original with the matching build.

## Copy, verify and restore

1. Pause all writes. Record the following results and retain an independent backup. Include the original Qt version and profile settings in the recovery record. Keep credentials out of logs.

~~~sql
SELECT * FROM schema_migrations ORDER BY version;
SELECT * FROM snapshot_imports ORDER BY snapshot_at;
SELECT * FROM follow_periods ORDER BY period_id;
SELECT * FROM import_state;
~~~

2. For SQLite use the SQLite shell on the source and run `.backup backup.sqlite` with a new destination. Copy that backup to a fresh working path. This avoids copying only the main file of a live WAL database. Check `PRAGMA integrity_check;` and `PRAGMA foreign_key_check;` on the copy. Expect one ok and zero violations.
3. For PostgreSQL take a managed snapshot or use `pg_dump -Fc -f backup.dump source_db` and restore to a new empty database with `pg_restore --exit-on-error -d working_db backup.dump`. Use a role that can restore ownership and grants. Point an isolated backend at the restored database.
4. Connect to the copy using [Settings](../getting-started/rust-desktop.md). Compare the four query results before enabling imports. Keep the original untouched until the cutover is accepted.
5. To roll back, stop the service and select the original Qt profile. If the original is unavailable, repeat the restore to a new path or database from the untouched backup. Compare the same queries before reopening Qt. Changes after the backup require separate reconciliation.

## Verification

From backend run `npm test`. The SQLite tests use both Qt line endings, synthetic follow history and a restored file. For the PostgreSQL clone test use an isolated local instance with database creation privileges. Set SK08_TEST_POSTGRES=1, PGPORT and PGPASSWORD in the test process before running the same command. It connects to 127.0.0.1 as postgres, creates uniquely named test databases, clones a populated template, verifies rejection and restores from the template. No deployment URL is read by this test.
