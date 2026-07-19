import type { DatabaseSync } from 'node:sqlite';

import type { InstagramSnapshot, SnapshotUser } from '../domain/snapshot.js';
import {
  hashSnapshot,
  SnapshotValidationError,
  validateSnapshot,
} from './snapshot-validator.js';

interface ExistingImportRow {
  readonly payload_hash: string;
  readonly subject_id: string;
  readonly direction: string;
  readonly snapshot_at: number;
}

interface ImportStateRow {
  readonly last_snapshot_at: number;
}

interface UsernameOwnerRow {
  readonly id: string;
  readonly updated_at: number;
}

export interface SnapshotImportResult {
  readonly status: 'imported' | 'replayed';
  readonly importId: string;
  readonly payloadHash: string;
  readonly usersUpserted: number;
  readonly edgesRefreshed: number;
  readonly periodsStarted: number;
  readonly periodsEnded: number;
}

interface MutableImportCounts {
  edgesRefreshed: number;
  periodsStarted: number;
  periodsEnded: number;
}

function collectUsers(snapshot: InstagramSnapshot): SnapshotUser[] {
  const usersById = new Map<string, SnapshotUser>();

  for (const user of [
    snapshot.subject,
    ...snapshot.following.users,
    ...snapshot.followers.users,
  ]) {
    usersById.set(user.id, user);
  }

  return [...usersById.values()];
}

function reconcileUsernames(
  database: DatabaseSync,
  users: readonly SnapshotUser[],
  snapshotAt: number,
): SnapshotUser[] {
  const findOwner = database.prepare(`
    SELECT id, updated_at
    FROM users
    WHERE username = ? COLLATE NOCASE
      AND id <> ?
  `);
  const staleOwnerIds = new Set<string>();
  const effectiveUsers: SnapshotUser[] = [];

  for (const user of users) {
    if (user.username === null) {
      effectiveUsers.push(user);
      continue;
    }

    const owner = findOwner.get(user.username, user.id) as
      | UsernameOwnerRow
      | undefined;

    if (!owner) {
      effectiveUsers.push(user);
      continue;
    }

    if (owner.updated_at <= snapshotAt) {
      staleOwnerIds.add(owner.id);
      effectiveUsers.push(user);
    } else {
      // Do not let older profile data steal a username from a newer owner.
      effectiveUsers.push({ ...user, username: null });
    }
  }

  const clearUsername = database.prepare(`
    UPDATE users
    SET username = NULL,
        updated_at = MAX(updated_at, ?)
    WHERE id = ?
  `);

  for (const ownerId of staleOwnerIds) {
    clearUsername.run(snapshotAt, ownerId);
  }

  return effectiveUsers;
}

function upsertUsers(
  database: DatabaseSync,
  users: readonly SnapshotUser[],
  snapshotAt: number,
): void {
  const upsert = database.prepare(`
    INSERT INTO users (
      id,
      username,
      name,
      metadata,
      first_seen_at,
      last_seen_at,
      updated_at
    )
    VALUES (?, ?, ?, NULL, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      username = CASE
        WHEN excluded.updated_at >= users.updated_at
        THEN COALESCE(excluded.username, users.username)
        ELSE users.username
      END,
      name = CASE
        WHEN excluded.updated_at >= users.updated_at
        THEN COALESCE(excluded.name, users.name)
        ELSE users.name
      END,
      first_seen_at = MIN(users.first_seen_at, excluded.first_seen_at),
      last_seen_at = MAX(users.last_seen_at, excluded.last_seen_at),
      updated_at = MAX(users.updated_at, excluded.updated_at)
  `);

  for (const user of users) {
    upsert.run(
      user.id,
      user.username,
      user.name,
      snapshotAt,
      snapshotAt,
      snapshotAt,
    );
  }
}

function stageSnapshotIds(
  database: DatabaseSync,
  ids: readonly string[],
): void {
  database.exec(`
    CREATE TEMP TABLE IF NOT EXISTS snapshot_ids (
      id TEXT PRIMARY KEY
    ) WITHOUT ROWID;
    DELETE FROM snapshot_ids;
  `);

  const insertId = database.prepare(
    'INSERT INTO snapshot_ids (id) VALUES (?)',
  );

  for (const id of ids) {
    insertId.run(id);
  }
}

function refreshOrStartEdge(
  database: DatabaseSync,
  followerId: string,
  followedId: string,
  snapshotAt: number,
  counts: MutableImportCounts,
): void {
  const refresh = database.prepare(`
    UPDATE follow_periods
    SET last_seen_at = ?
    WHERE follower_id = ?
      AND followed_id = ?
      AND ended_at IS NULL
  `);
  const refreshed = refresh.run(snapshotAt, followerId, followedId);

  if (Number(refreshed.changes) > 0) {
    counts.edgesRefreshed += Number(refreshed.changes);
    return;
  }

  database
    .prepare(`
      INSERT INTO follow_periods (
        follower_id,
        followed_id,
        first_seen_at,
        last_seen_at,
        ended_at
      )
      VALUES (?, ?, ?, ?, NULL)
    `)
    .run(followerId, followedId, snapshotAt, snapshotAt);
  counts.periodsStarted += 1;
}

function importFollowing(
  database: DatabaseSync,
  snapshot: InstagramSnapshot,
  counts: MutableImportCounts,
): void {
  const followedIds = snapshot.following.users.map((user) => user.id);
  stageSnapshotIds(database, followedIds);

  for (const followedId of followedIds) {
    refreshOrStartEdge(
      database,
      snapshot.subject.id,
      followedId,
      snapshot.snapshotAt,
      counts,
    );
  }

  const ended = database
    .prepare(`
      UPDATE follow_periods
      SET ended_at = ?
      WHERE follower_id = ?
        AND ended_at IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM snapshot_ids AS snapshot
          WHERE snapshot.id = follow_periods.followed_id
        )
    `)
    .run(snapshot.snapshotAt, snapshot.subject.id);
  counts.periodsEnded += Number(ended.changes);
}

function importFollowers(
  database: DatabaseSync,
  snapshot: InstagramSnapshot,
  counts: MutableImportCounts,
): void {
  const followerIds = snapshot.followers.users.map((user) => user.id);
  stageSnapshotIds(database, followerIds);

  for (const followerId of followerIds) {
    refreshOrStartEdge(
      database,
      followerId,
      snapshot.subject.id,
      snapshot.snapshotAt,
      counts,
    );
  }

  const ended = database
    .prepare(`
      UPDATE follow_periods
      SET ended_at = ?
      WHERE followed_id = ?
        AND ended_at IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM snapshot_ids AS snapshot
          WHERE snapshot.id = follow_periods.follower_id
        )
    `)
    .run(snapshot.snapshotAt, snapshot.subject.id);
  counts.periodsEnded += Number(ended.changes);
}

export function importSnapshot(
  database: DatabaseSync,
  input: unknown,
  importedAt: number = Date.now(),
): SnapshotImportResult {
  const snapshot = validateSnapshot(input);
  const payloadHash = hashSnapshot(snapshot);

  if (!Number.isSafeInteger(importedAt) || importedAt < 0) {
    throw new SnapshotValidationError(
      'importedAt must be a safe, nonnegative integer.',
    );
  }

  let transactionActive = false;

  try {
    database.exec('BEGIN IMMEDIATE');
    transactionActive = true;

    const existing = database
      .prepare(`
        SELECT payload_hash, subject_id, direction, snapshot_at
        FROM snapshot_imports
        WHERE import_id = ?
      `)
      .get(snapshot.importId) as ExistingImportRow | undefined;

    if (existing) {
      const isExactReplay =
        existing.payload_hash === payloadHash &&
        existing.subject_id === snapshot.subject.id &&
        existing.direction === 'both' &&
        existing.snapshot_at === snapshot.snapshotAt;

      if (!isExactReplay) {
        throw new SnapshotValidationError(
          `importId ${snapshot.importId} was already used for different content.`,
        );
      }

      database.exec('ROLLBACK');
      transactionActive = false;
      return {
        status: 'replayed',
        importId: snapshot.importId,
        payloadHash,
        usersUpserted: 0,
        edgesRefreshed: 0,
        periodsStarted: 0,
        periodsEnded: 0,
      };
    }

    const importState = database
      .prepare(`
        SELECT last_snapshot_at
        FROM import_state
        WHERE singleton = 1
      `)
      .get() as ImportStateRow | undefined;

    if (importState && snapshot.snapshotAt <= importState.last_snapshot_at) {
      throw new SnapshotValidationError(
        `snapshotAt ${snapshot.snapshotAt} is not newer than watermark ${importState.last_snapshot_at}.`,
      );
    }

    const users = reconcileUsernames(
      database,
      collectUsers(snapshot),
      snapshot.snapshotAt,
    );
    upsertUsers(database, users, snapshot.snapshotAt);

    const counts: MutableImportCounts = {
      edgesRefreshed: 0,
      periodsStarted: 0,
      periodsEnded: 0,
    };
    importFollowing(database, snapshot, counts);
    importFollowers(database, snapshot, counts);

    database
      .prepare(`
        INSERT INTO snapshot_imports (
          import_id,
          payload_hash,
          subject_id,
          direction,
          snapshot_at,
          imported_at
        )
        VALUES (?, ?, ?, 'both', ?, ?)
      `)
      .run(
        snapshot.importId,
        payloadHash,
        snapshot.subject.id,
        snapshot.snapshotAt,
        importedAt,
      );

    database
      .prepare(`
        INSERT INTO import_state (singleton, last_snapshot_at)
        VALUES (1, ?)
        ON CONFLICT(singleton) DO UPDATE SET
          last_snapshot_at = excluded.last_snapshot_at
      `)
      .run(snapshot.snapshotAt);

    database.exec('COMMIT');
    transactionActive = false;

    return {
      status: 'imported',
      importId: snapshot.importId,
      payloadHash,
      usersUpserted: users.length,
      ...counts,
    };
  } catch (error) {
    if (transactionActive) {
      database.exec('ROLLBACK');
    }

    throw error;
  }
}
