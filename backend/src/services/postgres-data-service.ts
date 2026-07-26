import type { Pool } from 'pg';

import type { PostgresDatabaseConfig } from '../database/config.js';
import { migratePostgres } from '../database/postgres-migrations.js';
import { createPostgresPool } from '../database/postgresql.js';
import { importPostgresSnapshot } from '../import/postgres-snapshot-importer.js';
import { PostgresGraphRepository } from '../repositories/postgres-graph-repository.js';
import { PostgresRelationshipRepository } from '../repositories/postgres-relationship-repository.js';
import { PostgresUserRepository } from '../repositories/postgres-user-repository.js';
import type { DataService } from './data-service.js';

export class PostgresDataService implements DataService {
  readonly provider = 'postgresql' as const;
  readonly users: PostgresUserRepository;
  readonly relationships: PostgresRelationshipRepository;
  readonly graph: PostgresGraphRepository;
  private readonly pool: Pool;

  constructor(config: PostgresDatabaseConfig) {
    this.pool = createPostgresPool(config);
    this.users = new PostgresUserRepository(this.pool);
    this.relationships = new PostgresRelationshipRepository(this.pool);
    this.graph = new PostgresGraphRepository(this.pool);
  }

  async migrate() {
    return migratePostgres(this.pool);
  }

  async getImportState() {
    const result = await this.pool.query<{ last_snapshot_at: string }>(`
      SELECT last_snapshot_at
      FROM import_state
      WHERE singleton = 1
    `);
    const value = result.rows[0]?.last_snapshot_at;
    if (value === undefined) {
      return { lastSnapshotAt: null };
    }
    const lastSnapshotAt = Number(value);
    if (!Number.isSafeInteger(lastSnapshotAt) || lastSnapshotAt < 0) {
      throw new RangeError('PostgreSQL last_snapshot_at was not a safe integer.');
    }
    return { lastSnapshotAt };
  }

  async importSnapshot(input: unknown, importedAt: number = Date.now()) {
    return importPostgresSnapshot(this.pool, input, importedAt);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
