import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

import type { Page, PageRequest, User } from '../domain/graph.js';

const USER_ID = /^[0-9]+$/;
const DEFAULT_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;

interface UserRow {
  readonly id: string;
  readonly username: string | null;
  readonly name: string | null;
  readonly metadata: string | null;
  readonly first_seen_at: number;
  readonly last_seen_at: number;
  readonly updated_at: number;
}

export interface NormalizedPageRequest {
  readonly limit: number;
  readonly offset: number;
}

export function validateUserId(id: string, fieldName = 'userId'): void {
  if (!USER_ID.test(id)) {
    throw new TypeError(`${fieldName} must be a nonempty, digit-only string.`);
  }
}

export function validateTimestamp(
  timestamp: number,
  fieldName = 'timestamp',
): void {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new TypeError(
      `${fieldName} must be a safe, nonnegative integer timestamp.`,
    );
  }
}

export function normalizePageRequest(
  request: PageRequest = {},
): NormalizedPageRequest {
  const limit = request.limit ?? DEFAULT_LIMIT;
  const offset = request.offset ?? 0;

  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw new TypeError(
      `limit must be an integer from 1 through ${MAX_PAGE_LIMIT}.`,
    );
  }

  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new TypeError('offset must be a nonnegative integer.');
  }

  return { limit, offset };
}

function parseMetadata(metadata: string | null): Record<string, unknown> | null {
  if (metadata === null) {
    return null;
  }

  const parsed: unknown = JSON.parse(metadata);

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Stored user metadata must be a JSON object or null.');
  }

  return parsed as Record<string, unknown>;
}

export function mapUserRow(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    metadata: parseMetadata(row.metadata),
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    updatedAt: row.updated_at,
  };
}

export function queryUserPage(
  database: DatabaseSync,
  sql: string,
  parameters: readonly SQLInputValue[],
  request: PageRequest = {},
): Page<User> {
  const page = normalizePageRequest(request);
  const rows = database
    .prepare(`${sql}\nLIMIT ? OFFSET ?`)
    .all(...parameters, page.limit + 1, page.offset) as unknown as UserRow[];
  const hasMore = rows.length > page.limit;

  return {
    items: rows.slice(0, page.limit).map(mapUserRow),
    limit: page.limit,
    offset: page.offset,
    hasMore,
  };
}
