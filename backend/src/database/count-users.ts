import { pathToFileURL } from 'node:url';

import {
  getDatabaseConfig,
  type DatabaseConfig,
} from './config.js';
import { openReadonlyDatabase } from './connection.js';
import { createPostgresPool } from './postgresql.js';

function parseCount(value: unknown): number {
  const count = typeof value === 'number' ? value : Number(value);

  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('Database returned an invalid or unsafe user count.');
  }

  return count;
}

export async function countUsers(config: DatabaseConfig): Promise<number> {
  if (config.provider === 'sqlite') {
    const database = openReadonlyDatabase(config.databasePath);

    try {
      const row = database
        .prepare('SELECT COUNT(*) AS count FROM users')
        .get() as { count: number };
      return parseCount(row.count);
    } finally {
      database.close();
    }
  }

  const pool = createPostgresPool(config);

  try {
    const result = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM users',
    );
    return parseCount(result.rows[0]?.count);
  } finally {
    await pool.end();
  }
}

const entryPoint = process.argv[1];

if (entryPoint && import.meta.url === pathToFileURL(entryPoint).href) {
  const config = getDatabaseConfig();

  try {
    console.log(
      JSON.stringify(
        {
          provider: config.provider,
          totalUsers: await countUsers(config),
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error('User count failed.', error);
    process.exitCode = 1;
  }
}
