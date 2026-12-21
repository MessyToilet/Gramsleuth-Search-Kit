import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Pool } from 'pg';

import { migrateDatabase } from '../database/migrations.js';
import { migratePostgres } from '../database/postgres-migrations.js';
import { importSnapshot } from '../import/snapshot-importer.js';
import { importPostgresSnapshot } from '../import/postgres-snapshot-importer.js';

function resource(path: string) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}
const snapshots = ['initial', 'removed', 'restored'].map(name =>
  JSON.parse(resource(`../../examples/compatibility/${name}.json`)));
const ledger = "INSERT INTO schema_migrations VALUES ('001_initial', ?, 123)";
const queries = [
  'SELECT * FROM schema_migrations',
  'SELECT * FROM snapshot_imports ORDER BY snapshot_at',
  'SELECT * FROM follow_periods ORDER BY period_id',
  'SELECT * FROM import_state',
];
function qt(suffix: string, ending: string) {
  const sql = resource(`../../../desktop/src/db/migrations/001_initial${suffix}.sql`)
    .replace(/\r?\n/g, ending);
  return { sql, hash: createHash('sha256').update(sql).digest('hex') };
}

test('SK-08 SQLite Qt copies retain history and ledger on open and restore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sk08-'));
  const backup = join(dir, 'backup.sqlite');
  const copy = join(dir, 'copy.sqlite');
  try {
    for (const ending of ['\n', '\r\n']) {
      const { sql, hash } = qt('', ending);
      const db = new DatabaseSync(backup);
      db.exec(sql);
      db.prepare(ledger).run(hash);
      snapshots.forEach(s => importSnapshot(db, s));
      const state = (d: DatabaseSync) => queries.map(q => d.prepare(q).all());
      const expected = state(db);
      db.close();
      copyFileSync(backup, copy);
      const working = new DatabaseSync(copy);
      try {
        assert.deepEqual(migrateDatabase(working).skipped, ['001_initial']);
        assert.deepEqual(state(working), expected);
        working.exec('DROP INDEX idx_users_name');
        assert.throws(() => migrateDatabase(working), /differs/);
      } finally {
        working.close();
      }
      copyFileSync(backup, copy);
      const restored = new DatabaseSync(copy, { readOnly: true });
      assert.deepEqual(state(restored), expected);
      restored.close();
      rmSync(backup);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SK-08 SQLite rejects unrelated or tampered files byte for byte', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sk08-'));
  try {
    for (const kind of ['unrelated', 'tampered']) {
      const path = join(dir, kind);
      const db = new DatabaseSync(path);
      if (kind === 'unrelated') db.exec('CREATE TABLE notes(id INTEGER)');
      else {
        db.exec(qt('', '\n').sql);
        db.prepare(ledger).run('0'.repeat(64));
      }
      const before = readFileSync(path);
      assert.throws(() => migrateDatabase(db), /without a migration ledger|changed after/);
      db.close();
      assert.deepEqual(readFileSync(path), before);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SK-08 PostgreSQL Qt template clone, rejection and restore', {
  skip: process.env.SK08_TEST_POSTGRES !== '1',
}, async () => {
  const pool = (database: string) => new Pool({
    database, host: '127.0.0.1', user: 'postgres', max: 1,
  });
  const admin = pool('postgres');
  const source = 'sk08_' + randomUUID().replaceAll('-', '');
  const clone = source + '_copy';
  const state = async (db: Pool) => Promise.all(queries.map(async q => (await db.query(q)).rows));
  try {
    await admin.query('CREATE DATABASE ' + source);
    const db = pool(source);
    let expected;
    try {
      const { sql, hash } = qt('_postgresql', '\r\n');
      await db.query(sql);
      await db.query(ledger.replace('?', '$1'), [hash]);
      for (const s of snapshots) await importPostgresSnapshot(db, s);
      expected = await state(db);
    } finally {
      await db.end();
    }
    for (const restore of [false, true]) {
      await admin.query(`CREATE DATABASE ${clone} TEMPLATE ${source}`);
      const copy = pool(clone);
      try {
        assert.deepEqual((await migratePostgres(copy)).skipped, ['001_initial']);
        assert.deepEqual(await state(copy), expected);
        if (!restore) {
          await copy.query('DELETE FROM import_lock');
          await assert.rejects(migratePostgres(copy), /import lock/);
          assert.equal((await copy.query('SELECT * FROM import_lock')).rowCount, 0);
          await copy.query("UPDATE schema_migrations SET checksum = repeat('0', 64)");
          await assert.rejects(migratePostgres(copy), /changed after/);
          await copy.query('DROP TABLE schema_migrations');
          await assert.rejects(migratePostgres(copy), /without a migration ledger/);
          assert.equal((await copy.query("SELECT to_regclass('schema_migrations') AS t")).rows[0].t, null);
        }
      } finally {
        await copy.end();
        await admin.query('DROP DATABASE ' + clone);
      }
    }
  } finally {
    await admin.query('DROP DATABASE IF EXISTS ' + source);
    await admin.end();
  }
});
