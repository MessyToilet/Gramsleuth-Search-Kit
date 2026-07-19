import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';

const DEFAULT_MIGRATIONS_DIRECTORY = fileURLToPath(
  new URL('../../database/migrations/', import.meta.url),
);
const MIGRATION_FILENAME = /^\d{3}_[a-z0-9_]+\.sql$/;

interface AppliedMigrationRow {
  readonly version: string;
  readonly checksum: string;
}

export interface MigrationResult {
  readonly applied: readonly string[];
  readonly skipped: readonly string[];
}

function checksum(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

export function migrateDatabase(
  database: DatabaseSync,
  migrationsDirectory = DEFAULT_MIGRATIONS_DIRECTORY,
  appliedAt: number = Date.now(),
): MigrationResult {
  if (!Number.isSafeInteger(appliedAt) || appliedAt < 0) {
    throw new Error('Migration appliedAt must be a safe, nonnegative integer.');
  }

  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY CHECK (version <> ''),
      checksum TEXT NOT NULL CHECK (
        length(checksum) = 64
        AND checksum NOT GLOB '*[^0-9a-f]*'
      ),
      applied_at INTEGER NOT NULL CHECK (applied_at >= 0)
    ) STRICT;
  `);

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

  const appliedRows = database
    .prepare('SELECT version, checksum FROM schema_migrations')
    .all() as unknown as AppliedMigrationRow[];
  const appliedByVersion = new Map(
    appliedRows.map((row) => [row.version, row.checksum]),
  );
  const availableVersions = filenames.map((filename) =>
    filename.slice(0, -'.sql'.length),
  );
  const missingAppliedMigration = appliedRows.find(
    (row) => !availableVersions.includes(row.version),
  );

  if (missingAppliedMigration) {
    throw new Error(
      `Applied migration ${missingAppliedMigration.version} is missing from disk.`,
    );
  }

  let pendingMigrationSeen = false;

  for (const version of availableVersions) {
    if (!appliedByVersion.has(version)) {
      pendingMigrationSeen = true;
    } else if (pendingMigrationSeen) {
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
    const version = availableVersions[index]!;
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

    let transactionActive = false;

    try {
      database.exec('BEGIN IMMEDIATE');
      transactionActive = true;
      database.exec(sql);
      database
        .prepare(`
          INSERT INTO schema_migrations (version, checksum, applied_at)
          VALUES (?, ?, ?)
        `)
        .run(version, migrationChecksum, appliedAt);
      database.exec('COMMIT');
      transactionActive = false;
      result.applied.push(version);
    } catch (error) {
      if (transactionActive) {
        database.exec('ROLLBACK');
      }

      throw error;
    }
  }

  return result;
}
