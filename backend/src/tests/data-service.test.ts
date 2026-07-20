import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Pool } from 'pg';

import { getDatabaseConfig } from '../database/config.js';
import { countUsers } from '../database/count-users.js';
import { backupSqliteDatabase } from '../database/sqlite-backup.js';
import { PostgresUserRepository } from '../repositories/postgres-user-repository.js';
import { createDataService } from '../services/create-data-service.js';

const subject = {
  id: '10000000000000000001',
  username: 'subject',
  name: 'Subject User',
};
const followed = {
  id: '20000000000000000002',
  username: 'followed',
  name: 'Followed User',
};

test('database provider configuration defaults locally and validates PostgreSQL', () => {
  assert.deepEqual(
    getDatabaseConfig({
      GRAMSLEUTH_DATABASE_PROVIDER: 'sqlite',
      GRAMSLEUTH_DATABASE_PATH: 'custom.sqlite',
    }),
    {
      provider: 'sqlite',
      databasePath: 'custom.sqlite',
    },
  );

  assert.deepEqual(
    getDatabaseConfig({
      GRAMSLEUTH_DATABASE_PROVIDER: 'postgresql',
      DATABASE_URL: 'postgresql://example.invalid/gramsleuth',
      GRAMSLEUTH_DB_POOL_MAX: '7',
    }),
    {
      provider: 'postgresql',
      connectionString: 'postgresql://example.invalid/gramsleuth',
      poolMax: 7,
    },
  );

  assert.throws(
    () =>
      getDatabaseConfig({
        GRAMSLEUTH_DATABASE_PROVIDER: 'postgresql',
      }),
    /DATABASE_URL is required/,
  );
  assert.throws(
    () =>
      getDatabaseConfig({
        GRAMSLEUTH_DATABASE_PROVIDER: 'unknown',
      }),
    /must be sqlite or postgresql/,
  );
});

test('SQLite data service exposes the asynchronous provider-neutral contract', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'gramsleuth-service-'));
  const databasePath = join(directory, 'service.sqlite');
  const service = await createDataService({ provider: 'sqlite', databasePath });

  try {
    const migration = await service.migrate();
    assert.deepEqual(migration.applied, ['001_initial']);

    const imported = await service.importSnapshot(
      {
        schemaVersion: 1,
        importId: 'service-import',
        snapshotAt: 100,
        subject,
        following: { complete: true, users: [followed] },
        followers: { complete: true, users: [] },
      },
      101,
    );
    assert.equal(imported.status, 'imported');
    assert.equal((await service.users.findById(subject.id))?.id, subject.id);
    assert.deepEqual(
      (await service.relationships.findCurrentFollowing(subject.id)).items.map(
        (user) => user.id,
      ),
      [followed.id],
    );
    assert.equal(
      await countUsers({ provider: 'sqlite', databasePath }),
      2,
    );

    const backupPath = join(directory, 'backup.sqlite');
    const backup = backupSqliteDatabase(databasePath, backupPath);
    assert.equal(backup.integrity, 'ok');
    assert.equal(backup.users, 2);
    assert.equal(backup.followPeriods, 1);
    assert.equal(backup.snapshotImports, 1);
    assert.equal(existsSync(backupPath), true);
    assert.throws(
      () => backupSqliteDatabase(databasePath, backupPath),
      /already exists/,
    );
  } finally {
    await service.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('PostgreSQL service can be selected without opening a connection eagerly', async () => {
  const service = await createDataService({
    provider: 'postgresql',
    connectionString: 'postgresql://example.invalid/gramsleuth',
    poolMax: 3,
  });

  assert.equal(service.provider, 'postgresql');
  await service.close();
});

test('PostgreSQL user repository maps network bigint values safely', async () => {
  const queries: Array<{ sql: string; parameters: readonly unknown[] }> = [];
  const pool = {
    async query(sql: string, parameters: readonly unknown[]) {
      queries.push({ sql, parameters });
      return {
        rows: [
          {
            id: subject.id,
            username: subject.username,
            name: subject.name,
            metadata: { source: 'test' },
            first_seen_at: '100',
            last_seen_at: '200',
            updated_at: '200',
          },
        ],
      };
    },
  } as unknown as Pool;
  const repository = new PostgresUserRepository(pool);
  const user = await repository.findById(subject.id);

  assert.equal(user?.firstSeenAt, 100);
  assert.deepEqual(user?.metadata, { source: 'test' });
  assert.match(queries[0]?.sql ?? '', /WHERE id = \$1/);
  assert.deepEqual(queries[0]?.parameters, [subject.id]);
});
