import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';

import { openDatabase } from '../database/connection.js';
import { initializeDatabase } from '../database/initialize.js';
import { importSnapshot } from '../import/snapshot-importer.js';
import {
  hashSnapshot,
  SnapshotValidationError,
  validateSnapshot,
} from '../import/snapshot-validator.js';

const subject = {
  id: '10000000000000000001',
  username: 'subject',
  name: 'Subject User',
};
const followedUser = {
  id: '20000000000000000002',
  username: 'followed',
  name: 'Followed User',
};
const followerUser = {
  id: '30000000000000000003',
  username: 'follower',
  name: 'Follower User',
};

function snapshot(
  importId: string,
  snapshotAt: number,
  followingUsers: readonly object[],
  followerUsers: readonly object[],
): object {
  return {
    schemaVersion: 1,
    importId,
    snapshotAt,
    subject: { ...subject },
    following: { complete: true, users: followingUsers },
    followers: { complete: true, users: followerUsers },
  };
}

test('validator rejects numeric IDs and incomplete lists', () => {
  const numericId = snapshot('numeric-id', 1, [], []);
  (numericId as { subject: { id: number } }).subject.id = 123;

  assert.throws(
    () => validateSnapshot(numericId),
    (error: unknown) =>
      error instanceof SnapshotValidationError &&
      error.message.includes('digit-only JSON string'),
  );

  const incomplete = snapshot('incomplete', 1, [], []) as {
    following: { complete: boolean };
  };
  incomplete.following.complete = false;

  assert.throws(
    () => validateSnapshot(incomplete),
    (error: unknown) =>
      error instanceof SnapshotValidationError &&
      error.message.includes('complete must be true'),
  );
});

test('validator rejects conflicting duplicate identities', () => {
  assert.throws(
    () =>
      validateSnapshot(
        snapshot(
          'conflict',
          1,
          [followedUser, { ...followedUser, username: 'changed' }],
          [],
        ),
      ),
    (error: unknown) =>
      error instanceof SnapshotValidationError &&
      error.message.includes('conflicting records'),
  );
});

test('validator normalizes agreeing duplicate relationship records', () => {
  const validated = validateSnapshot(
    snapshot(
      'agreeing-duplicate',
      2,
      [followedUser, { ...followedUser }],
      [],
    ),
  );

  assert.deepEqual(validated.following.users, [followedUser]);
});

test('canonical hashes ignore relationship-list ordering', () => {
  const extraUser = {
    id: '40000000000000000004',
    username: 'extra',
    name: 'Extra User',
  };
  const first = validateSnapshot(
    snapshot('ordered', 10, [followedUser, extraUser], []),
  );
  const second = validateSnapshot(
    snapshot('ordered', 10, [extraUser, followedUser], []),
  );

  assert.equal(hashSnapshot(first), hashSnapshot(second));
});

test('transactional importer handles lifecycle, replay, and stale input', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gramsleuth-import-'));
  const databasePath = join(directory, 'test.sqlite');
  let database: DatabaseSync | undefined;

  before(() => {
    initializeDatabase(databasePath);
    database = openDatabase(databasePath);
  });

  after(() => {
    database?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const firstSnapshot = snapshot(
    'first',
    100,
    [followedUser],
    [followerUser],
  );
  const firstResult = importSnapshot(database!, firstSnapshot, 101);

  assert.equal(firstResult.status, 'imported');
  assert.equal(firstResult.usersUpserted, 3);
  assert.equal(firstResult.periodsStarted, 2);
  assert.deepEqual(
    database!
      .prepare(`
        SELECT follower_id, followed_id
        FROM follow_periods
        WHERE ended_at IS NULL
        ORDER BY follower_id, followed_id
      `)
      .all()
      .map((row) => ({ ...row })),
    [
      {
        follower_id: '10000000000000000001',
        followed_id: '20000000000000000002',
      },
      {
        follower_id: '30000000000000000003',
        followed_id: '10000000000000000001',
      },
    ],
  );

  const replay = importSnapshot(database!, firstSnapshot, 102);
  assert.equal(replay.status, 'replayed');
  assert.equal(replay.periodsStarted, 0);

  assert.throws(
    () => importSnapshot(database!, snapshot('first', 110, [], []), 103),
    (error: unknown) =>
      error instanceof SnapshotValidationError &&
      error.message.includes('already used for different content'),
  );

  const secondSnapshot = snapshot(
    'second',
    200,
    [],
    [followedUser],
  );
  const secondResult = importSnapshot(database!, secondSnapshot, 201);

  assert.equal(secondResult.periodsStarted, 1);
  assert.equal(secondResult.periodsEnded, 2);
  assert.deepEqual(
    database!
      .prepare(`
        SELECT follower_id, followed_id
        FROM follow_periods
        WHERE ended_at IS NULL
      `)
      .all()
      .map((row) => ({ ...row })),
    [
      {
        follower_id: '20000000000000000002',
        followed_id: '10000000000000000001',
      },
    ],
  );

  assert.throws(
    () => importSnapshot(database!, snapshot('stale', 150, [], []), 202),
    (error: unknown) =>
      error instanceof SnapshotValidationError &&
      error.message.includes('not newer than watermark'),
  );

  const newUsernameOwner = {
    id: '40000000000000000004',
    username: followedUser.username,
    name: 'New Username Owner',
  };
  importSnapshot(
    database!,
    snapshot('username-transfer', 300, [newUsernameOwner], []),
    301,
  );

  assert.deepEqual(
    database!
      .prepare(`
        SELECT id, username
        FROM users
        WHERE id IN (?, ?)
        ORDER BY id
      `)
      .all(followedUser.id, newUsernameOwner.id)
      .map((row) => ({ ...row })),
    [
      { id: followedUser.id, username: null },
      { id: newUsernameOwner.id, username: followedUser.username },
    ],
  );

  assert.equal(
    (
      database!
        .prepare('SELECT COUNT(*) AS count FROM snapshot_imports')
        .get() as { count: number }
    ).count,
    3,
  );
  assert.equal(
    (
      database!
        .prepare('SELECT last_snapshot_at FROM import_state WHERE singleton = 1')
        .get() as { last_snapshot_at: number }
    ).last_snapshot_at,
    300,
  );
});
