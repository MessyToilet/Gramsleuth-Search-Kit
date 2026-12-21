import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

import { equivalentInitial } from './initial-compatibility.js';
import type { MigrationResult } from './migrations.js';

const DEFAULT_MIGRATIONS_DIRECTORY = fileURLToPath(
  new URL('../../database/postgresql/migrations/', import.meta.url),
);
const MIGRATION_FILENAME = /^\d{3}_[a-z0-9_]+\.sql$/;
const MIGRATION_LOCK_NAME = 'gramsleuth:schema-migrations';

interface AppliedMigrationRow {
  readonly version: string;
  readonly checksum: string;
}

function checksum(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

export async function migratePostgres(
  pool: Pool,
  migrationsDirectory = DEFAULT_MIGRATIONS_DIRECTORY,
  appliedAt: number = Date.now(),
): Promise<MigrationResult> {
  if (!Number.isSafeInteger(appliedAt) || appliedAt < 0) {
    throw new Error('Migration appliedAt must be a safe, nonnegative integer.');
  }

  const filenames = readdirSync(migrationsDirectory)
    .filter((filename) => filename.endsWith('.sql'))
    .sort();
  const invalidFilename = filenames.find(
    (filename) => !MIGRATION_FILENAME.test(filename),
  );

  if (invalidFilename) {
    throw new Error(
      `Invalid migration filename ${invalidFilename}; expected NNN_name.sql.`,
    );
  }

  const duplicatePrefix = filenames.find(
    (filename, index) =>
      index > 0 && filename.slice(0, 3) === filenames[index - 1]?.slice(0, 3),
  );

  if (duplicatePrefix) {
    throw new Error(`Duplicate migration number ${duplicatePrefix.slice(0, 3)}.`);
  }

  const client = await pool.connect();
  let advisoryLockHeld = false;

  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [
      MIGRATION_LOCK_NAME,
    ]);
    advisoryLockHeld = true;
    const relations = await client.query<{ relname: string }>(`
      SELECT relname FROM pg_class WHERE relnamespace = current_schema()::regnamespace
      AND relkind IN ('r','p','v','m','f','S')
    `);
    const hasLedger = relations.rows.some(row => row.relname === 'schema_migrations');
    if (!hasLedger && relations.rows.length) {
      throw new Error('Refusing to initialize a nonempty PostgreSQL schema without a migration ledger.');
    }
    if (!hasLedger) await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY CHECK (version <> ''),
        checksum TEXT NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
        applied_at BIGINT NOT NULL CHECK (applied_at >= 0)
      )
    `);

    const appliedResult = await client.query<AppliedMigrationRow>(
      'SELECT version, checksum FROM schema_migrations',
    );
    if (!appliedResult.rows.length && hasLedger) {
      throw new Error('Existing PostgreSQL tables have no migration history.');
    }
    const appliedByVersion = new Map(
      appliedResult.rows.map((row) => [row.version, row.checksum]),
    );
    const versions = filenames.map((filename) =>
      filename.slice(0, -'.sql'.length),
    );
    const missing = appliedResult.rows.find(
      (row) => !versions.includes(row.version),
    );

    if (missing) {
      throw new Error(`Applied migration ${missing.version} is missing from disk.`);
    }

    let pendingSeen = false;

    for (const version of versions) {
      if (!appliedByVersion.has(version)) {
        pendingSeen = true;
      } else if (pendingSeen) {
        throw new Error(
          `Migration history is out of order at ${version}; applied migrations must form a prefix.`,
        );
      }
    }

    const result: { applied: string[]; skipped: string[] } = {
      applied: [],
      skipped: [],
    };

    for (const [index, filename] of filenames.entries()) {
      const version = versions[index]!;
      const sql = readFileSync(join(migrationsDirectory, filename), 'utf8');
      const migrationChecksum = checksum(sql);
      const recordedChecksum = appliedByVersion.get(version);

      if (recordedChecksum !== undefined) {
        if (recordedChecksum !== migrationChecksum &&
            !equivalentInitial('postgresql', version, migrationChecksum, recordedChecksum)) {
          throw new Error(
            `Migration ${version} changed after it was applied; restore its original contents.`,
          );
        }

        if (version === '001_initial' && appliedResult.rows.length === 1 &&
            migrationsDirectory === DEFAULT_MIGRATIONS_DIRECTORY) {
          // Resolve every data column without scanning any application rows.
          await client.query(`
            SELECT u.id, u.username, u.name, u.metadata, u.first_seen_at, u.last_seen_at,
              u.updated_at, s.import_id, s.payload_hash, s.subject_id, s.direction,
              s.snapshot_at, s.imported_at, i.singleton, i.last_snapshot_at,
              p.period_id, p.follower_id, p.followed_id, p.first_seen_at,
              p.last_seen_at, p.ended_at, m.applied_at
            FROM users u, snapshot_imports s, import_state i, follow_periods p, schema_migrations m
            LIMIT 0
          `);
          const lock = await client.query('SELECT singleton FROM import_lock WHERE singleton = 1');
          const indexes = await client.query(`
            SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()
            AND indexname IN ('idx_users_username','idx_users_name','idx_snapshot_imports_timestamp',
              'idx_follow_periods_active_edge','idx_follow_periods_current_incoming',
              'idx_follow_periods_outgoing_history','idx_follow_periods_incoming_history')
          `);
          if (lock.rowCount !== 1 || indexes.rowCount !== 7) {
            throw new Error('PostgreSQL import lock or baseline indexes missing.');
          }
        }
        result.skipped.push(version);
        continue;
      }

      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query(
          `
            INSERT INTO schema_migrations (version, checksum, applied_at)
            VALUES ($1, $2, $3)
          `,
          [version, migrationChecksum, appliedAt],
        );
        await client.query('COMMIT');
        result.applied.push(version);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }

    return result;
  } finally {
    if (advisoryLockHeld) {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [
        MIGRATION_LOCK_NAME,
      ]);
    }

    client.release();
  }
}
