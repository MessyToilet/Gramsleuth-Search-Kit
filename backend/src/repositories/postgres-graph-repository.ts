import type { Pool } from 'pg';

import type {
  PageRequest,
  RelationshipDirection,
  SetOperation,
} from '../domain/graph.js';
import type { GraphQueries } from '../services/data-service.js';
import { queryPostgresUserPage } from './postgres-repository-utils.js';
import { validateUserId } from './repository-utils.js';

const MAX_SET_SUBJECTS = 20;

export class PostgresGraphRepository implements GraphQueries {
  constructor(private readonly pool: Pool) {}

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
}
