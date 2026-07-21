import type { DatabaseSync } from 'node:sqlite';

import type { Page, PageRequest, User } from '../domain/graph.js';
import {
  mapUserRow,
  queryUserPage,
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

export class UserRepository {
  constructor(private readonly database: DatabaseSync) {}

  findById(id: string): User | null {
    validateUserId(id);
    const row = this.database
      .prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`)
      .get(id);

    return row ? mapUserRow(row as never) : null;
  }

  findByUsername(username: string): User | null {
    if (username.trim() === '') {
      throw new TypeError('username must be a nonempty string.');
    }

    const row = this.database
      .prepare(`
        SELECT ${USER_COLUMNS}
        FROM users
        WHERE username = ? COLLATE NOCASE
      `)
      .get(username);

    return row ? mapUserRow(row as never) : null;
  }

  searchByNamePrefix(
    prefix: string,
    page: PageRequest = {},
  ): Page<User> {
    if (prefix.trim() === '') {
      throw new TypeError('name prefix must be a nonempty string.');
    }

    return queryUserPage(
      this.database,
      `
        SELECT ${USER_COLUMNS}
        FROM users
        WHERE name LIKE ? ESCAPE '\\' COLLATE NOCASE
        ORDER BY name COLLATE NOCASE, id
      `,
      [`${escapeLikePrefix(prefix)}%`],
      page,
    );
  }

  search(query: string, page: PageRequest = {}): Page<User> {
    const value = query.trim().replace(/^@/, '');
    if (value === '') {
      throw new TypeError('search query must be a nonempty string.');
    }
    const prefix = `${escapeLikePrefix(value)}%`;

    return queryUserPage(
      this.database,
      `
        SELECT ${USER_COLUMNS}
        FROM users
        WHERE id LIKE ? ESCAPE '\\'
           OR username LIKE ? ESCAPE '\\' COLLATE NOCASE
           OR name LIKE ? ESCAPE '\\' COLLATE NOCASE
        ORDER BY
          CASE
            WHEN id = ? THEN 0
            WHEN username = ? COLLATE NOCASE THEN 1
            WHEN username LIKE ? ESCAPE '\\' COLLATE NOCASE THEN 2
            WHEN id LIKE ? ESCAPE '\\' THEN 3
            ELSE 4
          END,
          username IS NULL,
          username COLLATE NOCASE,
          name COLLATE NOCASE,
          id
      `,
      [prefix, prefix, prefix, value, value, prefix, prefix],
      page,
    );
  }
}
