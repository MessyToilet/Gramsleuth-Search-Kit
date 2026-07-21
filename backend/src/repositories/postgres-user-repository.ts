import type { Pool } from 'pg';

import type { PageRequest } from '../domain/graph.js';
import type { UserQueries } from '../services/data-service.js';
import { queryPostgresUserPage } from './postgres-repository-utils.js';
import {
  mapUserRow,
  type UserRow,
  validateUserId,
} from './repository-utils.js';

const USER_COLUMNS = `
  id,
  username,
  name,
  metadata,
  first_seen_at,
  last_seen_at,
  updated_at
`;

function escapeLikePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, '\\$&');
}

export class PostgresUserRepository implements UserQueries {
  constructor(private readonly pool: Pool) {}

  async findById(id: string) {
    validateUserId(id);
    const result = await this.pool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE id = $1`,
      [id],
    );

    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async findByUsername(username: string) {
    if (username.trim() === '') {
      throw new TypeError('username must be a nonempty string.');
    }

    const result = await this.pool.query<UserRow>(
      `
        SELECT ${USER_COLUMNS}
        FROM users
        WHERE lower(username) = lower($1)
      `,
      [username],
    );

    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async searchByNamePrefix(prefix: string, page: PageRequest = {}) {
    if (prefix.trim() === '') {
      throw new TypeError('name prefix must be a nonempty string.');
    }

    return queryPostgresUserPage(
      this.pool,
      `
        SELECT ${USER_COLUMNS}
        FROM users
        WHERE lower(name) LIKE lower($1) ESCAPE '\\'
        ORDER BY lower(name), id
      `,
      [`${escapeLikePrefix(prefix)}%`],
      page,
    );
  }

  async search(query: string, page: PageRequest = {}) {
    const value = query.trim().replace(/^@/, '');
    if (value === '') {
      throw new TypeError('search query must be a nonempty string.');
    }
    const prefix = `${escapeLikePrefix(value)}%`;

    return queryPostgresUserPage(
      this.pool,
      `
        SELECT ${USER_COLUMNS}
        FROM users
        WHERE id LIKE $1 ESCAPE '\\'
           OR lower(username) LIKE lower($1) ESCAPE '\\'
           OR lower(name) LIKE lower($1) ESCAPE '\\'
        ORDER BY
          CASE
            WHEN id = $2 THEN 0
            WHEN lower(username) = lower($2) THEN 1
            WHEN lower(username) LIKE lower($1) ESCAPE '\\' THEN 2
            WHEN id LIKE $1 ESCAPE '\\' THEN 3
            ELSE 4
          END,
          username IS NULL,
          lower(username),
          lower(name),
          id
      `,
      [prefix, value],
      page,
    );
  }
}
