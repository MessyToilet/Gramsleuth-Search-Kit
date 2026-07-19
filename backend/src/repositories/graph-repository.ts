import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

import type {
  Page,
  PageRequest,
  RelationshipDirection,
  SetOperation,
  User,
} from '../domain/graph.js';
import { queryUserPage, validateUserId } from './repository-utils.js';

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
}
