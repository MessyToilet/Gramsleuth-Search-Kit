import { pathToFileURL } from 'node:url';

import { getDatabasePath, openDatabase } from './connection.js';
import { migrateDatabase } from './migrations.js';
import { getDatabaseConfig } from './config.js';
import { createDataService } from '../services/create-data-service.js';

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
  const config = getDatabaseConfig();
  const service = await createDataService(config);

  try {
    const result = await service.migrate();
    console.log(
      JSON.stringify(
        {
          provider: config.provider,
          location:
            config.provider === 'sqlite' ? config.databasePath : 'DATABASE_URL',
          ...result,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error('Database initialization failed.', error);
    process.exitCode = 1;
  } finally {
    await service.close();
  }
}
