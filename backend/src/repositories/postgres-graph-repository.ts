import type { Pool } from 'pg';

import type {
  DirectedGraphEdge,
  GraphPage,
  GraphSnapshot,
  PageRequest,
  RelationshipDirection,
  SetOperation,
} from '../domain/graph.js';
import type { GraphQueries } from '../services/data-service.js';
import { queryPostgresUserPage } from './postgres-repository-utils.js';
import { mapUserRow, validateUserId, type UserRow } from './repository-utils.js';

const MAX_SET_SUBJECTS = 20;

export class PostgresGraphRepository implements GraphQueries {
  constructor(private readonly pool: Pool) {}

  async getAllCurrent(): Promise<GraphSnapshot> {
    const [users, edges] = await Promise.all([
      this.pool.query<UserRow>(`
        SELECT
          id,
          username,
          name,
          metadata,
          first_seen_at,
          last_seen_at,
          updated_at
        FROM users
        ORDER BY username IS NULL, lower(username), id
      `),
      this.pool.query<{
        readonly follower_id: string;
        readonly followed_id: string;
      }>(`
        SELECT follower_id, followed_id
        FROM follow_periods
        WHERE ended_at IS NULL
        ORDER BY follower_id, followed_id
      `),
    ]);

    return {
      users: users.rows.map(mapUserRow),
      edges: edges.rows.map((row) => ({
        followerId: row.follower_id,
        followedId: row.followed_id,
      })),
    };
  }

  async combineCurrentRelationships(
    subjectIds: readonly string[],
    direction: RelationshipDirection,
    operation: SetOperation,
    page: PageRequest = {},
  ) {
    const minimum = operation === 'union' ? 1 : 2;

    if (subjectIds.length < minimum || subjectIds.length > MAX_SET_SUBJECTS) {
      throw new TypeError(
        `${operation} requires ${minimum} through ${MAX_SET_SUBJECTS} subjects.`,
      );
    }

    if (new Set(subjectIds).size !== subjectIds.length) {
      throw new TypeError('Set-operation subject IDs must be unique.');
    }

    subjectIds.forEach((id, index) =>
      validateUserId(id, `subjectIds[${index}]`),
    );

    if (direction !== 'incoming' && direction !== 'outgoing') {
      throw new TypeError('direction must be incoming or outgoing.');
    }

    if (!['union', 'intersection', 'difference'].includes(operation)) {
      throw new TypeError(
        'operation must be union, intersection, or difference.',
      );
    }

    const operator =
      operation === 'union'
        ? 'UNION'
        : operation === 'intersection'
          ? 'INTERSECT'
          : 'EXCEPT';
    const idColumn = direction === 'outgoing' ? 'followed_id' : 'follower_id';
    const subjectColumn =
      direction === 'outgoing' ? 'follower_id' : 'followed_id';
    const selections = subjectIds.map(
      (_, index) => `
        SELECT ${idColumn} AS user_id
        FROM follow_periods
        WHERE ${subjectColumn} = $${index + 1}
          AND ended_at IS NULL
      `,
    );

    return queryPostgresUserPage(
      this.pool,
      `
        WITH result_ids AS (
          ${selections.join(`\n${operator}\n`)}
        )
        SELECT
          u.id,
          u.username,
          u.name,
          u.metadata,
          u.first_seen_at,
          u.last_seen_at,
          u.updated_at
        FROM result_ids AS result
        JOIN users AS u ON u.id = result.user_id
        ORDER BY u.username IS NULL, lower(u.username), u.id
      `,
      subjectIds,
      page,
    );
  }

  async combineCurrentGraph(
    subjectIds: readonly string[],
    direction: RelationshipDirection,
    operation: SetOperation,
    page: PageRequest = {},
  ): Promise<GraphPage> {
    const users = await this.combineCurrentRelationships(
      subjectIds,
      direction,
      operation,
      page,
    );
    const resultIds = users.items.map((user) => user.id);
    if (resultIds.length === 0) {
      return { ...users, edges: [] };
    }

    const subjectPlaceholders = subjectIds.map((_, index) => `$${index + 1}`);
    const resultPlaceholders = resultIds.map(
      (_, index) => `$${subjectIds.length + index + 1}`,
    );
    const subjectColumn = direction === 'outgoing' ? 'follower_id' : 'followed_id';
    const resultColumn = direction === 'outgoing' ? 'followed_id' : 'follower_id';
    const result = await this.pool.query<{
      readonly follower_id: string;
      readonly followed_id: string;
    }>(`
      SELECT follower_id, followed_id
      FROM follow_periods
      WHERE ended_at IS NULL
        AND ${subjectColumn} IN (${subjectPlaceholders.join(', ')})
        AND ${resultColumn} IN (${resultPlaceholders.join(', ')})
      ORDER BY follower_id, followed_id
    `, [...subjectIds, ...resultIds]);
    const edges: DirectedGraphEdge[] = result.rows.map((row) => ({
      followerId: row.follower_id,
      followedId: row.followed_id,
    }));

    return { ...users, edges };
  }
}
