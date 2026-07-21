import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

import type {
  DirectedGraphEdge,
  GraphPage,
  GraphSnapshot,
  Page,
  PageRequest,
  RelationshipDirection,
  SetOperation,
  User,
} from '../domain/graph.js';
import {
  mapUserRow,
  queryUserPage,
  validateUserId,
  type UserRow,
} from './repository-utils.js';

const MAX_SET_SUBJECTS = 20;

function validateSubjects(
  subjectIds: readonly string[],
  operation: SetOperation,
): void {
  const minimum = operation === 'union' ? 1 : 2;

  if (subjectIds.length < minimum || subjectIds.length > MAX_SET_SUBJECTS) {
    throw new TypeError(
      `${operation} requires ${minimum} through ${MAX_SET_SUBJECTS} subjects.`,
    );
  }

  const uniqueIds = new Set(subjectIds);

  if (uniqueIds.size !== subjectIds.length) {
    throw new TypeError('Set-operation subject IDs must be unique.');
  }

  subjectIds.forEach((id, index) => validateUserId(id, `subjectIds[${index}]`));
}

export class GraphRepository {
  constructor(private readonly database: DatabaseSync) {}

  getAllCurrent(): GraphSnapshot {
    const userRows = this.database.prepare(`
      SELECT
        id,
        username,
        name,
        metadata,
        first_seen_at,
        last_seen_at,
        updated_at
      FROM users
      ORDER BY username IS NULL, username COLLATE NOCASE, id
    `).all() as unknown as UserRow[];
    const edgeRows = this.database.prepare(`
      SELECT follower_id, followed_id
      FROM follow_periods
      WHERE ended_at IS NULL
      ORDER BY follower_id, followed_id
    `).all() as unknown as Array<{
      readonly follower_id: string;
      readonly followed_id: string;
    }>;

    return {
      users: userRows.map(mapUserRow),
      edges: edgeRows.map((row) => ({
        followerId: row.follower_id,
        followedId: row.followed_id,
      })),
    };
  }

  combineCurrentRelationships(
    subjectIds: readonly string[],
    direction: RelationshipDirection,
    operation: SetOperation,
    page: PageRequest = {},
  ): Page<User> {
    validateSubjects(subjectIds, operation);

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
    const selection = `
      SELECT ${idColumn} AS user_id
      FROM follow_periods
      WHERE ${subjectColumn} = ?
        AND ended_at IS NULL
    `;
    const compoundQuery = subjectIds.map(() => selection).join(`\n${operator}\n`);
    const parameters: SQLInputValue[] = [...subjectIds];

    return queryUserPage(
      this.database,
      `
        WITH result_ids AS (
          ${compoundQuery}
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
        ORDER BY u.username IS NULL, u.username COLLATE NOCASE, u.id
      `,
      parameters,
      page,
    );
  }

  combineCurrentGraph(
    subjectIds: readonly string[],
    direction: RelationshipDirection,
    operation: SetOperation,
    page: PageRequest = {},
  ): GraphPage {
    const users = this.combineCurrentRelationships(
      subjectIds,
      direction,
      operation,
      page,
    );
    const resultIds = users.items.map((user) => user.id);
    if (resultIds.length === 0) {
      return { ...users, edges: [] };
    }

    const subjectPlaceholders = subjectIds.map(() => '?').join(', ');
    const resultPlaceholders = resultIds.map(() => '?').join(', ');
    const followerColumn = direction === 'outgoing' ? 'follower_id' : 'followed_id';
    const resultColumn = direction === 'outgoing' ? 'followed_id' : 'follower_id';
    const rows = this.database.prepare(`
      SELECT follower_id, followed_id
      FROM follow_periods
      WHERE ended_at IS NULL
        AND ${followerColumn} IN (${subjectPlaceholders})
        AND ${resultColumn} IN (${resultPlaceholders})
      ORDER BY follower_id, followed_id
    `).all(...subjectIds, ...resultIds) as unknown as Array<{
      readonly follower_id: string;
      readonly followed_id: string;
    }>;
    const edges: DirectedGraphEdge[] = rows.map((row) => ({
      followerId: row.follower_id,
      followedId: row.followed_id,
    }));

    return { ...users, edges };
  }
}
