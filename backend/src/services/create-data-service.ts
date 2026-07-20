import {
  getDatabaseConfig,
  type DatabaseConfig,
} from '../database/config.js';
import type { DataService } from './data-service.js';

export async function createDataService(
  config: DatabaseConfig = getDatabaseConfig(),
): Promise<DataService> {
  if (config.provider === 'sqlite') {
    const { SqliteDataService } = await import('./sqlite-data-service.js');
    return new SqliteDataService(config);
  }

  const { PostgresDataService } = await import('./postgres-data-service.js');
  return new PostgresDataService(config);
}
