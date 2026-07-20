import type { DatabaseSync } from 'node:sqlite';
import type { PoolClient } from 'pg';

import { getDatabaseConfig } from './config.js';
import { getDatabasePath, openReadonlyDatabase } from './connection.js';
import { migratePostgres } from './postgres-migrations.js';
import { createPostgresPool } from './postgresql.js';

const BATCH_SIZE = 500;

interface CountRow {
  readonly count: number | string;
}

interface TransferCounts {
  users: number;
  followPeriods: number;
  snapshotImports: number;
  importState: number;
}

async function insertBatch(
  client: PoolClient,
  table: string,
  columns: readonly string[],
  rows: readonly (readonly unknown[])[],
): Promise<void> {
  if (rows.length === 0) {
    return;
  }

  const values: unknown[] = [];
  const placeholders = rows.map((row) => {
    if (row.length !== columns.length) {
      throw new Error(`Invalid transfer row width for ${table}.`);
    }

    const rowPlaceholders = row.map((value) => {
      values.push(value);
      return `$${values.length}`;
    });
    return `(${rowPlaceholders.join(', ')})`;
  });

  await client.query(
    `
      INSERT INTO ${table} (${columns.join(', ')})
      VALUES ${placeholders.join(', ')}
    `,
    values,
  );
}

async function transferQuery(
  source: DatabaseSync,
  client: PoolClient,
  selectSql: string,
  table: string,
  columns: readonly string[],
  mapRow: (row: Record<string, unknown>) => readonly unknown[],
): Promise<number> {
  const iterator = source.prepare(selectSql).iterate() as Iterable<
    Record<string, unknown>
  >;
  let batch: (readonly unknown[])[] = [];
  let transferred = 0;

  for (const row of iterator) {
    batch.push(mapRow(row));

    if (batch.length >= BATCH_SIZE) {
      await insertBatch(client, table, columns, batch);
      transferred += batch.length;
      batch = [];
    }
  }

  await insertBatch(client, table, columns, batch);
  transferred += batch.length;
  return transferred;
}

async function assertEmptyTarget(client: PoolClient): Promise<void> {
  const result = await client.query<CountRow>(`
    SELECT
      (SELECT COUNT(*) FROM users)
      + (SELECT COUNT(*) FROM follow_periods)
      + (SELECT COUNT(*) FROM snapshot_imports)
      + (SELECT COUNT(*) FROM import_state) AS count
  `);

  if (Number(result.rows[0]?.count ?? 0) !== 0) {
    throw new Error(
      'PostgreSQL target is not empty; transfer refuses to merge or overwrite data.',
    );
  }
}

function assertValidSource(source: DatabaseSync): void {
  const violations = source.prepare('PRAGMA foreign_key_check').all();

  if (violations.length > 0) {
    throw new Error('SQLite source has foreign-key violations.');
  }
}

async function transferData(
  source: DatabaseSync,
  client: PoolClient,
): Promise<TransferCounts> {
  const users = await transferQuery(
    source,
    client,
    `
      SELECT id, username, name, metadata, first_seen_at, last_seen_at, updated_at
      FROM users
      ORDER BY id
    `,
    'users',
    [
      'id',
      'username',
      'name',
      'metadata',
      'first_seen_at',
      'last_seen_at',
      'updated_at',
    ],
    (row) => [
      row.id,
      row.username,
      row.name,
      row.metadata,
      row.first_seen_at,
      row.last_seen_at,
      row.updated_at,
    ],
  );
  const followPeriods = await transferQuery(
    source,
    client,
    `
      SELECT
        period_id,
        follower_id,
        followed_id,
        first_seen_at,
        last_seen_at,
        ended_at
      FROM follow_periods
      ORDER BY period_id
    `,
    'follow_periods',
    [
      'period_id',
      'follower_id',
      'followed_id',
      'first_seen_at',
      'last_seen_at',
      'ended_at',
    ],
    (row) => [
      row.period_id,
      row.follower_id,
      row.followed_id,
      row.first_seen_at,
      row.last_seen_at,
      row.ended_at,
    ],
  );
  const snapshotImports = await transferQuery(
    source,
    client,
    `
      SELECT
        import_id,
        payload_hash,
        subject_id,
        direction,
        snapshot_at,
        imported_at
      FROM snapshot_imports
      ORDER BY snapshot_at
    `,
    'snapshot_imports',
    [
      'import_id',
      'payload_hash',
      'subject_id',
      'direction',
      'snapshot_at',
      'imported_at',
    ],
    (row) => [
      row.import_id,
      row.payload_hash,
      row.subject_id,
      row.direction,
      row.snapshot_at,
      row.imported_at,
    ],
  );
  const importState = await transferQuery(
    source,
    client,
    'SELECT singleton, last_snapshot_at FROM import_state',
    'import_state',
    ['singleton', 'last_snapshot_at'],
    (row) => [row.singleton, row.last_snapshot_at],
  );

  await client.query(`
    SELECT setval(
      pg_get_serial_sequence('follow_periods', 'period_id'),
      COALESCE((SELECT MAX(period_id) FROM follow_periods), 1),
      EXISTS(SELECT 1 FROM follow_periods)
    )
  `);

  return { users, followPeriods, snapshotImports, importState };
}

const sourcePath =
  process.env.GRAMSLEUTH_SOURCE_SQLITE_PATH ?? getDatabasePath();
const postgresConfig = getDatabaseConfig({
  ...process.env,
  GRAMSLEUTH_DATABASE_PROVIDER: 'postgresql',
});

if (postgresConfig.provider !== 'postgresql') {
  throw new Error('PostgreSQL transfer configuration could not be resolved.');
}

const pool = createPostgresPool(postgresConfig);
const source = openReadonlyDatabase(sourcePath);

try {
  assertValidSource(source);
  const migration = await migratePostgres(pool);
  const client = await pool.connect();
  let transactionActive = false;

  try {
    await client.query('BEGIN');
    transactionActive = true;
    await client.query(
      'SELECT singleton FROM import_lock WHERE singleton = 1 FOR UPDATE',
    );
    await assertEmptyTarget(client);
    const transferred = await transferData(source, client);
    await client.query('COMMIT');
    transactionActive = false;
    console.log(
      JSON.stringify(
        {
          source: sourcePath,
          target: 'DATABASE_URL',
          migrations: migration,
          transferred,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    if (transactionActive) {
      await client.query('ROLLBACK');
    }

    throw error;
  } finally {
    client.release();
  }
} catch (error) {
  console.error('SQLite-to-PostgreSQL transfer failed.', error);
  process.exitCode = 1;
} finally {
  source.close();
  await pool.end();
}
