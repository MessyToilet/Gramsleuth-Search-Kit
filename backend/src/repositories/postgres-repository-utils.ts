import type { Pool } from 'pg';

import type { Page, PageRequest, User } from '../domain/graph.js';
import {
  mapUserRow,
  normalizePageRequest,
  type UserRow,
} from './repository-utils.js';

export async function queryPostgresUserPage(
  pool: Pool,
  sql: string,
  parameters: readonly unknown[],
  request: PageRequest = {},
): Promise<Page<User>> {
  const page = normalizePageRequest(request);
  const limitParameter = parameters.length + 1;
  const offsetParameter = parameters.length + 2;
  const result = await pool.query<UserRow>(
    `${sql}\nLIMIT $${limitParameter} OFFSET $${offsetParameter}`,
    [...parameters, page.limit + 1, page.offset],
  );
  const hasMore = result.rows.length > page.limit;

  return {
    items: result.rows.slice(0, page.limit).map(mapUserRow),
    limit: page.limit,
    offset: page.offset,
    hasMore,
  };
}
