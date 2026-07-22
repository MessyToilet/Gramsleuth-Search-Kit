import type { DatabaseSync } from 'node:sqlite';

import type {
  FollowPeriod,
  FollowerChanges,
  Page,
  PageRequest,
  User,
} from '../domain/graph.js';
import {
  normalizePageRequest,
  mapUserRow,
  queryUserPage,
  type UserRow,
  validateTimestamp,
  validateUserId,
} from './repository-utils.js';

interface FollowPeriodRow {
  readonly period_id: number;
  readonly follower_id: string;
  readonly followed_id: string;
  readonly first_seen_at: number;
  readonly last_seen_at: number;
  readonly ended_at: number | null;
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

function mapFollowPeriod(row: FollowPeriodRow): FollowPeriod {
  return {
    periodId: row.period_id,
    followerId: row.follower_id,
    followedId: row.followed_id,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    endedAt: row.ended_at,
  };
}

export class RelationshipRepository {
  constructor(private readonly database: DatabaseSync) {}

  findFollowerChanges(subjectId: string): FollowerChanges {
    validateUserId(subjectId, 'subjectId');
    const snapshots = this.database.prepare(`
      SELECT snapshot_at
      FROM snapshot_imports
      WHERE subject_id = ?
        AND direction IN ('followers', 'both')
      ORDER BY snapshot_at DESC
      LIMIT 2
    `).all(subjectId) as unknown as Array<{ snapshot_at: number }>;
    const currentSnapshotAt = snapshots[0]?.snapshot_at ?? null;
    const previousSnapshotAt = snapshots[1]?.snapshot_at ?? null;
    if (currentSnapshotAt === null || previousSnapshotAt === null) {
      return { previousSnapshotAt, currentSnapshotAt, followedBy: [], unfollowedBy: [] };
    }

    const queryChangedUsers = (timestampColumn: 'first_seen_at' | 'ended_at'): readonly User[] => {
      const rows = this.database.prepare(`
        SELECT ${USER_COLUMNS}
        FROM follow_periods AS fp
        JOIN users AS u ON u.id = fp.follower_id
        WHERE fp.followed_id = ?
          AND fp.${timestampColumn} > ?
          AND fp.${timestampColumn} <= ?
        ORDER BY u.username IS NULL, u.username COLLATE NOCASE, u.id
      `).all(subjectId, previousSnapshotAt, currentSnapshotAt) as unknown as UserRow[];
      const users = rows.map(mapUserRow);
      return [...new Map(users.map((user) => [user.id, user])).values()];
    };

    return {
      previousSnapshotAt,
      currentSnapshotAt,
      followedBy: queryChangedUsers('first_seen_at'),
      unfollowedBy: queryChangedUsers('ended_at'),
    };
  }

  findCurrentFollowing(
    subjectId: string,
    page: PageRequest = {},
  ): Page<User> {
    validateUserId(subjectId, 'subjectId');
    return queryUserPage(
      this.database,
      `
        SELECT ${USER_COLUMNS}
        FROM follow_periods AS fp
        JOIN users AS u ON u.id = fp.followed_id
        WHERE fp.follower_id = ?
          AND fp.ended_at IS NULL
        ORDER BY u.username IS NULL, u.username COLLATE NOCASE, u.id
      `,
      [subjectId],
      page,
    );
  }

  findCurrentFollowers(
    subjectId: string,
    page: PageRequest = {},
  ): Page<User> {
    validateUserId(subjectId, 'subjectId');
    return queryUserPage(
      this.database,
      `
        SELECT ${USER_COLUMNS}
        FROM follow_periods AS fp
        JOIN users AS u ON u.id = fp.follower_id
        WHERE fp.followed_id = ?
          AND fp.ended_at IS NULL
        ORDER BY u.username IS NULL, u.username COLLATE NOCASE, u.id
      `,
      [subjectId],
      page,
    );
  }

  findFollowingAt(
    subjectId: string,
    at: number,
    page: PageRequest = {},
  ): Page<User> {
    validateUserId(subjectId, 'subjectId');
    validateTimestamp(at, 'at');
    return queryUserPage(
      this.database,
      `
        SELECT ${USER_COLUMNS}
        FROM follow_periods AS fp
        JOIN users AS u ON u.id = fp.followed_id
        WHERE fp.follower_id = ?
          AND fp.first_seen_at <= ?
          AND (fp.ended_at IS NULL OR fp.ended_at > ?)
        ORDER BY u.username IS NULL, u.username COLLATE NOCASE, u.id
      `,
      [subjectId, at, at],
      page,
    );
  }

  findFollowersAt(
    subjectId: string,
    at: number,
    page: PageRequest = {},
  ): Page<User> {
    validateUserId(subjectId, 'subjectId');
    validateTimestamp(at, 'at');
    return queryUserPage(
      this.database,
      `
        SELECT ${USER_COLUMNS}
        FROM follow_periods AS fp
        JOIN users AS u ON u.id = fp.follower_id
        WHERE fp.followed_id = ?
          AND fp.first_seen_at <= ?
          AND (fp.ended_at IS NULL OR fp.ended_at > ?)
        ORDER BY u.username IS NULL, u.username COLLATE NOCASE, u.id
      `,
      [subjectId, at, at],
      page,
    );
  }

  findHistory(
    followerId: string,
    followedId: string,
    request: PageRequest = {},
  ): Page<FollowPeriod> {
    validateUserId(followerId, 'followerId');
    validateUserId(followedId, 'followedId');
    const page = normalizePageRequest(request);
    const rows = this.database
      .prepare(`
        SELECT
          period_id,
          follower_id,
          followed_id,
          first_seen_at,
          last_seen_at,
          ended_at
        FROM follow_periods
        WHERE follower_id = ?
          AND followed_id = ?
        ORDER BY first_seen_at DESC, period_id DESC
        LIMIT ? OFFSET ?
      `)
      .all(
        followerId,
        followedId,
        page.limit + 1,
        page.offset,
      ) as unknown as FollowPeriodRow[];

    return {
      items: rows.slice(0, page.limit).map(mapFollowPeriod),
      limit: page.limit,
      offset: page.offset,
      hasMore: rows.length > page.limit,
    };
  }
}
