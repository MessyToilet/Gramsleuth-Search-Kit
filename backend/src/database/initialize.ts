import { pathToFileURL } from 'node:url';

import { getDatabasePath, openDatabase } from './connection.js';
import { migrateDatabase } from './migrations.js';

export function initializeDatabase(databasePath = getDatabasePath()): void {
  const database = openDatabase(databasePath);

  try {
    migrateDatabase(database);

    const result = database
      .prepare('PRAGMA foreign_keys')
      .get() as { foreign_keys: number };

    if (result.foreign_keys !== 1) {
      throw new Error('SQLite foreign-key enforcement is disabled.');
    }
  } finally {
    database.close();
  }
}

const entryPoint = process.argv[1];

if (entryPoint && import.meta.url === pathToFileURL(entryPoint).href) {
  try {
    const databasePath = getDatabasePath();
    initializeDatabase(databasePath);
    console.log(`Initialized SQLite database at ${databasePath}`);
  } catch (error) {
    console.error('Database initialization failed.', error);
    process.exitCode = 1;
  }
}
