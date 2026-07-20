import { randomUUID } from 'node:crypto';
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { getDatabaseConfig } from './config.js';
import { openReadonlyDatabase } from './connection.js';

export interface SqliteVerificationResult {
  readonly integrity: 'ok';
  readonly users: number;
  readonly followPeriods: number;
  readonly snapshotImports: number;
}

export interface SqliteBackupResult extends SqliteVerificationResult {
  readonly source: string;
  readonly destination: string;
  readonly bytes: number;
}

function countRows(databasePath: string, table: string): number {
  const database = openReadonlyDatabase(databasePath);
  try {
    const row = database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
      count: number;
    };
    return row.count;
  } finally {
    database.close();
  }
}

export function verifySqliteDatabase(databasePath: string): SqliteVerificationResult {
  const absolutePath = resolve(databasePath);
  const database = openReadonlyDatabase(absolutePath);
  try {
    const integrity = database.prepare('PRAGMA integrity_check').get() as {
      integrity_check: string;
    };
    if (integrity.integrity_check !== 'ok') {
      throw new Error(`SQLite integrity check failed: ${integrity.integrity_check}`);
    }
    const foreignKeyFailures = database.prepare('PRAGMA foreign_key_check').all();
    if (foreignKeyFailures.length > 0) {
      throw new Error(`SQLite foreign-key check found ${foreignKeyFailures.length} failure(s).`);
    }
  } finally {
    database.close();
  }

  return {
    integrity: 'ok',
    users: countRows(absolutePath, 'users'),
    followPeriods: countRows(absolutePath, 'follow_periods'),
    snapshotImports: countRows(absolutePath, 'snapshot_imports'),
  };
}

export function backupSqliteDatabase(
  sourcePath: string,
  destinationPath: string,
): SqliteBackupResult {
  const source = resolve(sourcePath);
  const destination = resolve(destinationPath);
  if (source === destination) {
    throw new Error('Backup destination must differ from the source database.');
  }
  if (existsSync(destination)) {
    throw new Error(`Backup destination already exists: ${destination}`);
  }

  mkdirSync(dirname(destination), { recursive: true });
  const temporary = `${destination}.partial-${process.pid}-${randomUUID()}`;
  const sourceDatabase = openReadonlyDatabase(source);

  try {
    try {
      sourceDatabase.prepare('VACUUM INTO ?').run(temporary);
    } finally {
      sourceDatabase.close();
    }
    const verification = verifySqliteDatabase(temporary);
    copyFileSync(temporary, destination, constants.COPYFILE_EXCL);
    return {
      source,
      destination,
      bytes: statSync(destination).size,
      ...verification,
    };
  } finally {
    rmSync(temporary, { force: true });
  }
}

const entryPoint = process.argv[1];

if (entryPoint && import.meta.url === pathToFileURL(entryPoint).href) {
  const destination = process.argv[2];
  if (!destination) {
    console.error('Usage: npm run db:backup:sqlite -- <new-backup.sqlite>');
    process.exitCode = 1;
  } else {
    try {
      const config = getDatabaseConfig();
      if (config.provider !== 'sqlite') {
        throw new Error('db:backup:sqlite requires the SQLite provider.');
      }
      console.log(
        JSON.stringify(
          backupSqliteDatabase(config.databasePath, destination),
          null,
          2,
        ),
      );
    } catch (error) {
      console.error('SQLite backup failed.', error);
      process.exitCode = 1;
    }
  }
}
