import type { Pool } from 'pg';

import type { PageRequest } from '../domain/graph.js';
import type { RelationshipQueries } from '../services/data-service.js';
import { queryPostgresUserPage } from './postgres-repository-utils.js';
import {
  mapUserRow,
  normalizePageRequest,
  toSafeInteger,
  type UserRow,
  validateTimestamp,
  validateUserId,
} from './repository-utils.js';

interface FollowPeriodRow {
  readonly period_id: number | string;
  readonly follower_id: string;
  readonly followed_id: string;
  readonly first_seen_at: number | string;
  readonly last_seen_at: number | string;
  readonly ended_at: number | string | null;
}

const USER_COLUMNS = `
  u.id,
  u.username,
  u.name,
  u.metadata,
  u.first_seen_at,
  u.last_seen_at,
  u.updated_at
`;

export class PostgresRelationshipRepository implements RelationshipQueries {
  constructor(private readonly pool: Pool) {}

  async findFollowerChanges(subjectId: string) {
    validateUserId(subjectId, 'subjectId');
    const snapshots = await this.pool.query<{ snapshot_at: number | string }>(`
      SELECT snapshot_at
      FROM snapshot_imports
      WHERE subject_id = $1
        AND direction IN ('followers', 'both')
      ORDER BY snapshot_at DESC
      LIMIT 2
    `, [subjectId]);
    const currentSnapshotAt = snapshots.rows[0]
      ? toSafeInteger(snapshots.rows[0].snapshot_at, 'snapshot_at')
      : null;
    const previousSnapshotAt = snapshots.rows[1]
      ? toSafeInteger(snapshots.rows[1].snapshot_at, 'snapshot_at')
      : null;
    if (currentSnapshotAt === null || previousSnapshotAt === null) {
      return { previousSnapshotAt, currentSnapshotAt, followedBy: [], unfollowedBy: [] };
    }

    const queryChangedUsers = async (timestampColumn: 'first_seen_at' | 'ended_at') => {
      const result = await this.pool.query<UserRow>(`
        SELECT ${USER_COLUMNS}
        FROM follow_periods AS fp
        JOIN users AS u ON u.id = fp.follower_id
        WHERE fp.followed_id = $1
          AND fp.${timestampColumn} > $2
          AND fp.${timestampColumn} <= $3
        ORDER BY u.username IS NULL, lower(u.username), u.id
      `, [subjectId, previousSnapshotAt, currentSnapshotAt]);
      const users = result.rows.map(mapUserRow);
      return [...new Map(users.map((user) => [user.id, user])).values()];
    };

    return {
      previousSnapshotAt,
      currentSnapshotAt,
      followedBy: await queryChangedUsers('first_seen_at'),
      unfollowedBy: await queryChangedUsers('ended_at'),
    };
  }

  async findCurrentFollowing(subjectId: string, page: PageRequest = {}) {
    validateUserId(subjectId, 'subjectId');
    return queryPostgresUserPage(
      this.pool,
      `
        SELECT ${USER_COLUMNS}
        FROM follow_periods AS fp
        JOIN users AS u ON u.id = fp.followed_id
        WHERE fp.follower_id = $1
          AND fp.ended_at IS NULL
        ORDER BY u.username IS NULL, lower(u.username), u.id
      `,
      [subjectId],
      page,
    );
  }

  async findCurrentFollowers(subjectId: string, page: PageRequest = {}) {
    validateUserId(subjectId, 'subjectId');
    return queryPostgresUserPage(
      this.pool,
      `
        SELECT ${USER_COLUMNS}
        FROM follow_periods AS fp
        JOIN users AS u ON u.id = fp.follower_id
        WHERE fp.followed_id = $1
          AND fp.ended_at IS NULL
        ORDER BY u.username IS NULL, lower(u.username), u.id
      `,
      [subjectId],
      page,
    );
  }

  async findFollowingAt(
    subjectId: string,
    at: number,
    page: PageRequest = {},
  ) {
    validateUserId(subjectId, 'subjectId');
    validateTimestamp(at, 'at');
    return queryPostgresUserPage(
      this.pool,
      `
        SELECT ${USER_COLUMNS}
        FROM follow_periods AS fp
        JOIN users AS u ON u.id = fp.followed_id
        WHERE fp.follower_id = $1
          AND fp.first_seen_at <= $2
          AND (fp.ended_at IS NULL OR fp.ended_at > $2)
        ORDER BY u.username IS NULL, lower(u.username), u.id
      `,
      [subjectId, at],
      page,
    );
  }

  async findFollowersAt(
    subjectId: string,
    at: number,
    page: PageRequest = {},
  ) {
    validateUserId(subjectId, 'subjectId');
    validateTimestamp(at, 'at');
    return queryPostgresUserPage(
      this.pool,
      `
        SELECT ${USER_COLUMNS}
        FROM follow_periods AS fp
        JOIN users AS u ON u.id = fp.follower_id
        WHERE fp.followed_id = $1
          AND fp.first_seen_at <= $2
          AND (fp.ended_at IS NULL OR fp.ended_at > $2)
        ORDER BY u.username IS NULL, lower(u.username), u.id
      `,
      [subjectId, at],
      page,
    );
  }

  async findHistory(
    followerId: string,
    followedId: string,
    request: PageRequest = {},
  ) {
    validateUserId(followerId, 'followerId');
    validateUserId(followedId, 'followedId');
    const page = normalizePageRequest(request);
    const result = await this.pool.query<FollowPeriodRow>(
      `
        SELECT
          period_id,
          follower_id,
          followed_id,
          first_seen_at,
          last_seen_at,
          ended_at
        FROM follow_periods
        WHERE follower_id = $1
          AND followed_id = $2
        ORDER BY first_seen_at DESC, period_id DESC
        LIMIT $3 OFFSET $4
      `,
      [followerId, followedId, page.limit + 1, page.offset],
    );

    return {
      items: result.rows.slice(0, page.limit).map((row) => ({
        periodId: toSafeInteger(row.period_id, 'period_id'),
        followerId: row.follower_id,
        followedId: row.followed_id,
        firstSeenAt: toSafeInteger(row.first_seen_at, 'first_seen_at'),
        lastSeenAt: toSafeInteger(row.last_seen_at, 'last_seen_at'),
        endedAt:
          row.ended_at === null
            ? null
            : toSafeInteger(row.ended_at, 'ended_at'),
      })),
      limit: page.limit,
      offset: page.offset,
      hasMore: result.rows.length > page.limit,
    };
  }
}
