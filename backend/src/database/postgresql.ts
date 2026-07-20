import { Pool } from 'pg';

import type { PostgresDatabaseConfig } from './config.js';

export function createPostgresPool(config: PostgresDatabaseConfig): Pool {
  return new Pool({
    connectionString: config.connectionString,
    max: config.poolMax,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  });
}
