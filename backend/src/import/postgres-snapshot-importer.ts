import type { Pool, PoolClient } from 'pg';

import type { InstagramSnapshot, SnapshotUser } from '../domain/snapshot.js';
import { toSafeInteger } from '../repositories/repository-utils.js';
import type { SnapshotImportResult } from './snapshot-importer.js';
import {
  hashSnapshot,
  SnapshotValidationError,
  validateSnapshot,
} from './snapshot-validator.js';

interface ExistingImportRow {
  readonly payload_hash: string;
  readonly subject_id: string;
  readonly direction: string;
  readonly snapshot_at: number | string;
}

interface ImportStateRow {
  readonly last_snapshot_at: number | string;
}

interface UsernameOwnerRow {
  readonly id: string;
  readonly updated_at: number | string;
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

async function reconcileUsernames(
  client: PoolClient,
  users: readonly SnapshotUser[],
  snapshotAt: number,
): Promise<SnapshotUser[]> {
  const staleOwnerIds = new Set<string>();
  const effectiveUsers: SnapshotUser[] = [];

  for (const user of users) {
    if (user.username === null) {
      effectiveUsers.push(user);
      continue;
    }

    const result = await client.query<UsernameOwnerRow>(
      `
        SELECT id, updated_at
        FROM users
        WHERE lower(username) = lower($1)
          AND id <> $2
      `,
      [user.username, user.id],
    );
    const owner = result.rows[0];

    if (!owner) {
      effectiveUsers.push(user);
    } else if (
      toSafeInteger(owner.updated_at, 'updated_at') <= snapshotAt
    ) {
      staleOwnerIds.add(owner.id);
      effectiveUsers.push(user);
    } else {
      effectiveUsers.push({ ...user, username: null });
    }
  }

  if (staleOwnerIds.size > 0) {
    await client.query(
      `
        UPDATE users
        SET username = NULL,
            updated_at = GREATEST(updated_at, $1)
        WHERE id = ANY($2::text[])
      `,
      [snapshotAt, [...staleOwnerIds]],
    );
  }

  return effectiveUsers;
}

async function upsertUsers(
  client: PoolClient,
  users: readonly SnapshotUser[],
  snapshotAt: number,
): Promise<void> {
  for (const user of users) {
    await client.query(
      `
        INSERT INTO users (
          id,
          username,
          name,
          metadata,
          first_seen_at,
          last_seen_at,
          updated_at
        )
        VALUES ($1, $2, $3, NULL, $4, $4, $4)
        ON CONFLICT (id) DO UPDATE SET
          username = CASE
            WHEN EXCLUDED.updated_at >= users.updated_at
            THEN COALESCE(EXCLUDED.username, users.username)
            ELSE users.username
          END,
          name = CASE
            WHEN EXCLUDED.updated_at >= users.updated_at
            THEN COALESCE(EXCLUDED.name, users.name)
            ELSE users.name
          END,
          first_seen_at = LEAST(users.first_seen_at, EXCLUDED.first_seen_at),
          last_seen_at = GREATEST(users.last_seen_at, EXCLUDED.last_seen_at),
          updated_at = GREATEST(users.updated_at, EXCLUDED.updated_at)
      `,
      [user.id, user.username, user.name, snapshotAt],
    );
  }
}

async function refreshOrStartEdge(
  client: PoolClient,
  followerId: string,
  followedId: string,
  snapshotAt: number,
  counts: MutableImportCounts,
): Promise<void> {
  const refreshed = await client.query(
    `
      UPDATE follow_periods
      SET last_seen_at = $1
      WHERE follower_id = $2
        AND followed_id = $3
        AND ended_at IS NULL
    `,
    [snapshotAt, followerId, followedId],
  );

  if ((refreshed.rowCount ?? 0) > 0) {
    counts.edgesRefreshed += refreshed.rowCount ?? 0;
    return;
  }

  await client.query(
    `
      INSERT INTO follow_periods (
        follower_id,
        followed_id,
        first_seen_at,
        last_seen_at,
        ended_at
      )
      VALUES ($1, $2, $3, $3, NULL)
    `,
    [followerId, followedId, snapshotAt],
  );
  counts.periodsStarted += 1;
}

async function importFollowing(
  client: PoolClient,
  snapshot: InstagramSnapshot,
  counts: MutableImportCounts,
): Promise<void> {
  const followedIds = snapshot.following.users.map((user) => user.id);

  for (const followedId of followedIds) {
    await refreshOrStartEdge(
      client,
      snapshot.subject.id,
      followedId,
      snapshot.snapshotAt,
      counts,
    );
  }

  const ended = await client.query(
    `
      UPDATE follow_periods
      SET ended_at = $1
      WHERE follower_id = $2
        AND ended_at IS NULL
        AND NOT (followed_id = ANY($3::text[]))
    `,
    [snapshot.snapshotAt, snapshot.subject.id, followedIds],
  );
  counts.periodsEnded += ended.rowCount ?? 0;
}

async function importFollowers(
  client: PoolClient,
  snapshot: InstagramSnapshot,
  counts: MutableImportCounts,
): Promise<void> {
  const followerIds = snapshot.followers.users.map((user) => user.id);

  for (const followerId of followerIds) {
    await refreshOrStartEdge(
      client,
      followerId,
      snapshot.subject.id,
      snapshot.snapshotAt,
      counts,
    );
  }

  const ended = await client.query(
    `
      UPDATE follow_periods
      SET ended_at = $1
      WHERE followed_id = $2
        AND ended_at IS NULL
        AND NOT (follower_id = ANY($3::text[]))
    `,
    [snapshot.snapshotAt, snapshot.subject.id, followerIds],
  );
  counts.periodsEnded += ended.rowCount ?? 0;
}

export async function importPostgresSnapshot(
  pool: Pool,
  input: unknown,
  importedAt: number = Date.now(),
): Promise<SnapshotImportResult> {
  const snapshot = validateSnapshot(input);
  const payloadHash = hashSnapshot(snapshot);

  if (!Number.isSafeInteger(importedAt) || importedAt < 0) {
    throw new SnapshotValidationError(
      'importedAt must be a safe, nonnegative integer.',
    );
  }

  const client = await pool.connect();
  let transactionActive = false;

  try {
    await client.query('BEGIN');
    transactionActive = true;
    await client.query(
      'SELECT singleton FROM import_lock WHERE singleton = 1 FOR UPDATE',
    );

    const existingResult = await client.query<ExistingImportRow>(
      `
        SELECT payload_hash, subject_id, direction, snapshot_at
        FROM snapshot_imports
        WHERE import_id = $1
      `,
      [snapshot.importId],
    );
    const existing = existingResult.rows[0];

    if (existing) {
      const isExactReplay =
        existing.payload_hash === payloadHash &&
        existing.subject_id === snapshot.subject.id &&
        existing.direction === 'both' &&
        toSafeInteger(existing.snapshot_at, 'snapshot_at') ===
          snapshot.snapshotAt;

      if (!isExactReplay) {
        throw new SnapshotValidationError(
          `importId ${snapshot.importId} was already used for different content.`,
        );
      }

      await client.query('ROLLBACK');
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

    const stateResult = await client.query<ImportStateRow>(
      'SELECT last_snapshot_at FROM import_state WHERE singleton = 1',
    );
    const state = stateResult.rows[0];

    if (
      state &&
      snapshot.snapshotAt <=
        toSafeInteger(state.last_snapshot_at, 'last_snapshot_at')
    ) {
      throw new SnapshotValidationError(
        `snapshotAt ${snapshot.snapshotAt} is not newer than watermark ${state.last_snapshot_at}.`,
      );
    }

    const users = await reconcileUsernames(
      client,
      collectUsers(snapshot),
      snapshot.snapshotAt,
    );
    await upsertUsers(client, users, snapshot.snapshotAt);

    const counts: MutableImportCounts = {
      edgesRefreshed: 0,
      periodsStarted: 0,
      periodsEnded: 0,
    };
    await importFollowing(client, snapshot, counts);
    await importFollowers(client, snapshot, counts);

    await client.query(
      `
        INSERT INTO snapshot_imports (
          import_id,
          payload_hash,
          subject_id,
          direction,
          snapshot_at,
          imported_at
        )
        VALUES ($1, $2, $3, 'both', $4, $5)
      `,
      [
        snapshot.importId,
        payloadHash,
        snapshot.subject.id,
        snapshot.snapshotAt,
        importedAt,
      ],
    );
    await client.query(
      `
        INSERT INTO import_state (singleton, last_snapshot_at)
        VALUES (1, $1)
        ON CONFLICT (singleton) DO UPDATE SET
          last_snapshot_at = EXCLUDED.last_snapshot_at
      `,
      [snapshot.snapshotAt],
    );
    await client.query('COMMIT');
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
      await client.query('ROLLBACK');
    }

    throw error;
  } finally {
    client.release();
  }
}
