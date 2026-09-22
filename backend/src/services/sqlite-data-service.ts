import type { DatabaseSync } from 'node:sqlite';

import type { SqliteDatabaseConfig } from '../database/config.js';
import { openDatabase } from '../database/connection.js';
import { migrateDatabase } from '../database/migrations.js';
import type {
  PageRequest,
  RelationshipDirection,
  SetOperation,
} from '../domain/graph.js';
import { importSnapshot } from '../import/snapshot-importer.js';
import { GraphRepository } from '../repositories/graph-repository.js';
import { RelationshipRepository } from '../repositories/relationship-repository.js';
import { UserRepository } from '../repositories/user-repository.js';
import type {
  DataService,
  GraphQueries,
  RelationshipQueries,
  UserQueries,
} from './data-service.js';

class SqliteUserQueries implements UserQueries {
  constructor(private readonly repository: UserRepository) {}

  async findById(id: string) {
    return this.repository.findById(id);
  }

  async findByUsername(username: string) {
    return this.repository.findByUsername(username);
  }

  async searchByNamePrefix(prefix: string, page: PageRequest = {}) {
    return this.repository.searchByNamePrefix(prefix, page);
  }

  async search(query: string, page: PageRequest = {}) {
    return this.repository.search(query, page);
  }
}

class SqliteRelationshipQueries implements RelationshipQueries {
  constructor(private readonly repository: RelationshipRepository) {}

  async findFollowerChanges(subjectId: string) {
    return this.repository.findFollowerChanges(subjectId);
  }

  async findCurrentFollowing(subjectId: string, page: PageRequest = {}) {
    return this.repository.findCurrentFollowing(subjectId, page);
  }

  async findCurrentFollowers(subjectId: string, page: PageRequest = {}) {
    return this.repository.findCurrentFollowers(subjectId, page);
  }

  async findFollowingAt(
    subjectId: string,
    at: number,
    page: PageRequest = {},
  ) {
    return this.repository.findFollowingAt(subjectId, at, page);
  }

  async findFollowersAt(
    subjectId: string,
    at: number,
    page: PageRequest = {},
  ) {
    return this.repository.findFollowersAt(subjectId, at, page);
  }

  async findHistory(
    followerId: string,
    followedId: string,
    page: PageRequest = {},
  ) {
    return this.repository.findHistory(followerId, followedId, page);
  }
}

class SqliteGraphQueries implements GraphQueries {
  constructor(private readonly repository: GraphRepository) {}

  async getAllCurrent() {
    return this.repository.getAllCurrent();
  }

  async combineCurrentRelationships(
    subjectIds: readonly string[],
    direction: RelationshipDirection,
    operation: SetOperation,
    page: PageRequest = {},
  ) {
    return this.repository.combineCurrentRelationships(
      subjectIds,
      direction,
      operation,
      page,
    );
  }

  async combineCurrentGraph(
    subjectIds: readonly string[],
    direction: RelationshipDirection,
    operation: SetOperation,
    page: PageRequest = {},
  ) {
    return this.repository.combineCurrentGraph(
      subjectIds,
      direction,
      operation,
      page,
    );
  }
}

export class SqliteDataService implements DataService {
  readonly provider = 'sqlite' as const;
  readonly users: UserQueries;
  readonly relationships: RelationshipQueries;
  readonly graph: GraphQueries;
  private readonly database: DatabaseSync;

  constructor(config: SqliteDatabaseConfig) {
    this.database = openDatabase(config.databasePath);
    this.users = new SqliteUserQueries(new UserRepository(this.database));
    this.relationships = new SqliteRelationshipQueries(
      new RelationshipRepository(this.database),
    );
    this.graph = new SqliteGraphQueries(new GraphRepository(this.database));
  }

  async migrate() {
    return migrateDatabase(this.database);
  }

  async getImportState() {
    const row = this.database.prepare(`
      SELECT last_snapshot_at
      FROM import_state
      WHERE singleton = 1
    `).get() as { last_snapshot_at: number } | undefined;
    return { lastSnapshotAt: row?.last_snapshot_at ?? null };
  }

  async importSnapshot(input: unknown, importedAt: number = Date.now()) {
    return importSnapshot(this.database, input, importedAt);
  }

  async close(): Promise<void> {
    this.database.close();
  }
}
