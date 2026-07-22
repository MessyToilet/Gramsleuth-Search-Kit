import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { openDatabase } from '../database/connection.js';
import { initializeDatabase } from '../database/initialize.js';
import { migrateDatabase } from '../database/migrations.js';
import { importSnapshot } from '../import/snapshot-importer.js';
import { GraphRepository } from '../repositories/graph-repository.js';
import { RelationshipRepository } from '../repositories/relationship-repository.js';
import { UserRepository } from '../repositories/user-repository.js';

const alice = {
  id: '10000000000000000001',
  username: 'alpha',
  name: 'Alice Adams',
};
const bob = {
  id: '20000000000000000002',
  username: 'beta',
  name: 'Bob Brown',
};
const carol = {
  id: '30000000000000000003',
  username: null,
  name: 'Carol Clark',
};
const david = {
  id: '40000000000000000004',
  username: 'delta',
  name: 'David Davis',
};
const eve = {
  id: '50000000000000000005',
  username: 'echo',
  name: 'Eve Evans',
};

function snapshot(
  importId: string,
  snapshotAt: number,
  subject: object,
  following: readonly object[],
  followers: readonly object[],
): object {
  return {
    schemaVersion: 1,
    importId,
    snapshotAt,
    subject,
    following: { complete: true, users: following },
    followers: { complete: true, users: followers },
  };
}

function ids(items: readonly { id: string }[]): string[] {
  return items.map((item) => item.id);
}

test('migration runner is idempotent and records the baseline migration', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gramsleuth-migrations-'));
  const databasePath = join(directory, 'migrations.sqlite');
  const database = openDatabase(databasePath);

  try {
    const first = migrateDatabase(database, undefined, 10);
    const second = migrateDatabase(database, undefined, 20);

    assert.deepEqual(first.applied, ['001_initial']);
    assert.deepEqual(second.skipped, ['001_initial']);
    assert.equal(
      (
        database
          .prepare('SELECT COUNT(*) AS count FROM schema_migrations')
          .get() as { count: number }
      ).count,
      1,
    );
    assert.deepEqual(
      database
        .prepare(`
          SELECT name
          FROM sqlite_schema
          WHERE type = 'table'
            AND name NOT LIKE 'sqlite_%'
          ORDER BY name
        `)
        .all()
        .map((row) => ({ ...row })),
      [
        { name: 'follow_periods' },
        { name: 'import_state' },
        { name: 'schema_migrations' },
        { name: 'snapshot_imports' },
        { name: 'users' },
      ],
    );
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('migration runner rejects a changed applied migration', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gramsleuth-checksum-'));
  const migrationsDirectory = join(directory, 'migrations');
  const databasePath = join(directory, 'checksum.sqlite');
  const database = openDatabase(databasePath);

  try {
    // The test directory already exists as the parent of the database; place
    // migration files in a dedicated child directory.
    mkdirSync(migrationsDirectory);
    const migrationPath = join(migrationsDirectory, '001_test.sql');
    writeFileSync(migrationPath, 'CREATE TABLE example (id INTEGER);\n');
    migrateDatabase(database, migrationsDirectory, 10);
    writeFileSync(
      migrationPath,
      'CREATE TABLE example (id INTEGER, name TEXT);\n',
    );

    assert.throws(
      () => migrateDatabase(database, migrationsDirectory, 20),
      /changed after it was applied/,
    );
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('repositories query users, directions, history, and graph sets', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gramsleuth-repositories-'));
  const databasePath = join(directory, 'repositories.sqlite');
  initializeDatabase(databasePath);
  const database = openDatabase(databasePath);

  try {
    importSnapshot(
      database,
      snapshot('alice-100', 100, alice, [bob, carol], [david]),
      101,
    );
    importSnapshot(
      database,
      snapshot('eve-200', 200, eve, [bob, david], [alice]),
      201,
    );

    const users = new UserRepository(database);
    const relationships = new RelationshipRepository(database);
    const graph = new GraphRepository(database);

    assert.equal(users.findById(alice.id)?.id, alice.id);
    assert.equal(users.findByUsername('BETA')?.id, bob.id);
    assert.deepEqual(ids(users.searchByNamePrefix('Car').items), [carol.id]);
    assert.deepEqual(ids(users.search('alp').items), [alice.id]);
    assert.deepEqual(ids(users.search('100000').items), [alice.id]);
    assert.equal(users.findById('99999999999999999999'), null);

    const firstPage = relationships.findCurrentFollowing(alice.id, {
      limit: 2,
      offset: 0,
    });
    const secondPage = relationships.findCurrentFollowing(alice.id, {
      limit: 2,
      offset: 2,
    });
    assert.deepEqual(ids(firstPage.items), [bob.id, eve.id]);
    assert.equal(firstPage.hasMore, true);
    assert.deepEqual(ids(secondPage.items), [carol.id]);
    assert.equal(secondPage.hasMore, false);
    assert.deepEqual(
      ids(relationships.findCurrentFollowers(alice.id).items),
      [david.id],
    );

    assert.deepEqual(
      ids(relationships.findFollowingAt(alice.id, 150).items),
      [bob.id, carol.id],
    );
    assert.deepEqual(
      ids(relationships.findFollowersAt(alice.id, 150).items),
      [david.id],
    );

    assert.deepEqual(
      ids(
        graph.combineCurrentRelationships(
          [alice.id, eve.id],
          'outgoing',
          'union',
        ).items,
      ),
      [bob.id, david.id, eve.id, carol.id],
    );
    assert.deepEqual(
      ids(
        graph.combineCurrentRelationships(
          [alice.id, eve.id],
          'outgoing',
          'intersection',
        ).items,
      ),
      [bob.id],
    );
    assert.deepEqual(
      ids(
        graph.combineCurrentRelationships(
          [alice.id, eve.id],
          'outgoing',
          'difference',
        ).items,
      ),
      [eve.id, carol.id],
    );
    assert.deepEqual(
      ids(
        graph.combineCurrentRelationships(
          [alice.id, eve.id],
          'incoming',
          'union',
        ).items,
      ),
      [alice.id, david.id],
    );
    const graphView = graph.combineCurrentGraph(
      [alice.id, eve.id],
      'outgoing',
      'intersection',
    );
    assert.deepEqual(ids(graphView.items), [bob.id]);
    assert.deepEqual(graphView.edges, [
      { followerId: alice.id, followedId: bob.id },
      { followerId: eve.id, followedId: bob.id },
    ]);
    const completeGraph = graph.getAllCurrent();
    assert.deepEqual(
      ids(completeGraph.users).sort(),
      [alice.id, bob.id, carol.id, david.id, eve.id].sort(),
    );
    assert.ok(completeGraph.edges.some((edge) =>
      edge.followerId === alice.id && edge.followedId === bob.id));
    assert.ok(completeGraph.edges.some((edge) =>
      edge.followerId === eve.id && edge.followedId === david.id));

    importSnapshot(
      database,
      snapshot('alice-300', 300, alice, [carol], []),
      301,
    );
    assert.deepEqual(
      ids(relationships.findCurrentFollowing(alice.id).items),
      [carol.id],
    );
    assert.deepEqual(
      ids(relationships.findFollowingAt(alice.id, 250).items),
      [bob.id, eve.id, carol.id],
    );
    const firstFollowerChanges = relationships.findFollowerChanges(alice.id);
    assert.equal(firstFollowerChanges.previousSnapshotAt, 100);
    assert.equal(firstFollowerChanges.currentSnapshotAt, 300);
    assert.deepEqual(ids(firstFollowerChanges.followedBy), []);
    assert.deepEqual(ids(firstFollowerChanges.unfollowedBy), [david.id]);

    importSnapshot(
      database,
      snapshot('alice-400', 400, alice, [bob, carol], [eve]),
      401,
    );
    const secondFollowerChanges = relationships.findFollowerChanges(alice.id);
    assert.equal(secondFollowerChanges.previousSnapshotAt, 300);
    assert.equal(secondFollowerChanges.currentSnapshotAt, 400);
    assert.deepEqual(ids(secondFollowerChanges.followedBy), [eve.id]);
    assert.deepEqual(ids(secondFollowerChanges.unfollowedBy), []);
    const history = relationships.findHistory(alice.id, bob.id);
    assert.equal(history.items.length, 2);
    assert.equal(history.items[0]?.firstSeenAt, 400);
    assert.equal(history.items[0]?.endedAt, null);
    assert.equal(history.items[1]?.firstSeenAt, 100);
    assert.equal(history.items[1]?.endedAt, 300);

    assert.throws(
      () => users.findById('not-an-id'),
      /digit-only string/,
    );
    assert.throws(
      () => relationships.findCurrentFollowing(alice.id, { limit: 201 }),
      /limit must be an integer/,
    );
    assert.throws(
      () =>
        graph.combineCurrentRelationships(
          [alice.id, alice.id],
          'outgoing',
          'intersection',
        ),
      /must be unique/,
    );
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
