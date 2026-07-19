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
}
