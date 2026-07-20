import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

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
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY CHECK (version <> ''),
        checksum TEXT NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
        applied_at BIGINT NOT NULL CHECK (applied_at >= 0)
      )
    `);

    const appliedResult = await client.query<AppliedMigrationRow>(
      'SELECT version, checksum FROM schema_migrations',
    );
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

      if (recordedChecksum) {
        if (recordedChecksum !== migrationChecksum) {
          throw new Error(
            `Migration ${version} changed after it was applied; restore its original contents.`,
          );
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
