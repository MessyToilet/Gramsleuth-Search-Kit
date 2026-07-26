import type {
  FollowPeriod,
  FollowerChanges,
  GraphPage,
  GraphSnapshot,
  Page,
  PageRequest,
  RelationshipDirection,
  SetOperation,
  User,
} from '../domain/graph.js';
import type { SnapshotImportResult } from '../import/snapshot-importer.js';
import type { MigrationResult } from '../database/migrations.js';

export interface UserQueries {
  findById(id: string): Promise<User | null>;
  findByUsername(username: string): Promise<User | null>;
  searchByNamePrefix(prefix: string, page?: PageRequest): Promise<Page<User>>;
  search(query: string, page?: PageRequest): Promise<Page<User>>;
}

export interface RelationshipQueries {
  findFollowerChanges(subjectId: string): Promise<FollowerChanges>;
  findCurrentFollowing(
    subjectId: string,
    page?: PageRequest,
  ): Promise<Page<User>>;
  findCurrentFollowers(
    subjectId: string,
    page?: PageRequest,
  ): Promise<Page<User>>;
  findFollowingAt(
    subjectId: string,
    at: number,
    page?: PageRequest,
  ): Promise<Page<User>>;
  findFollowersAt(
    subjectId: string,
    at: number,
    page?: PageRequest,
  ): Promise<Page<User>>;
  findHistory(
    followerId: string,
    followedId: string,
    page?: PageRequest,
  ): Promise<Page<FollowPeriod>>;
}

export interface GraphQueries {
  getAllCurrent(): Promise<GraphSnapshot>;
  combineCurrentRelationships(
    subjectIds: readonly string[],
    direction: RelationshipDirection,
    operation: SetOperation,
    page?: PageRequest,
  ): Promise<Page<User>>;
  combineCurrentGraph(
    subjectIds: readonly string[],
    direction: RelationshipDirection,
    operation: SetOperation,
    page?: PageRequest,
  ): Promise<GraphPage>;
}

export interface DataService {
  readonly provider: 'sqlite' | 'postgresql';
  readonly users: UserQueries;
  readonly relationships: RelationshipQueries;
  readonly graph: GraphQueries;
  migrate(): Promise<MigrationResult>;
  getImportState(): Promise<{ readonly lastSnapshotAt: number | null }>;
  importSnapshot(input: unknown, importedAt?: number): Promise<SnapshotImportResult>;
  close(): Promise<void>;
}
