import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConvexMirror, postgresConfig } from '../http/desktop-providers.js';

test('remote PostgreSQL verifies TLS, local connections work, unrelated URLs fail', () => {
  const local = 'postgresql://user@localhost:5432/search';
  assert.equal(postgresConfig(local).connectionString, local);
  const remote = postgresConfig('postgres://user@db.example.org/postgres?sslmode=disable');
  assert.match(remote.connectionString, /sslmode=verify-full/);
  assert.throws(() => postgresConfig('https://example.org'));
  assert.throws(() => postgresConfig(local + '?host=other'));
});

test('Convex batches, recovers from an interrupted upload and reloads searchable pages', async t => {
  const site = 'https://test.ca-central-1.convex.site';
  const subject = { id: '1', username: 'example', name: null };
  const users = Array.from({ length: 101 }, (_, i) =>
    ({ id: String(i + 2), username: null, name: null }));
  const snapshot = { schemaVersion: 1, importId: 'one', snapshotAt: 1, subject,
    following: { complete: true, users }, followers: { complete: true, users: [] } };
  let fail = true;
  const offsets: number[] = [];
  const rows: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer app-token');
    const body = JSON.parse(String(options.body));
    if (url === site + '/snapshots') {
      offsets.push(body.offset);
      if (fail && body.offset) return new Response(null, { status: 503 });
      rows.splice(body.offset, body.rows.length, ...body.rows);
      return Response.json({ accepted: true });
    }
    assert.equal(url, site + '/snapshots/read');
    if (!body.snapshot) return Response.json({ isDone: true,
      page: [{ snapshot: 'id', importId: 'one', snapshotAt: 1, total: 101 }] });
    return Response.json({ subject, isDone: !!body.cursor, continueCursor: 'next',
      page: body.cursor ? rows.slice(50) : rows.slice(0, 50) });
  });
  const first = new ConvexMirror(site, 'app-token');
  await first.migrate();
  await assert.rejects(first.importSnapshot(snapshot));
  assert.equal(await first.users.findById('1'), null);
  fail = false;
  await first.importSnapshot(snapshot);
  assert.deepEqual(offsets, [0, 100, 0, 100]);
  await first.close();
  const next = new ConvexMirror(site, 'app-token');
  await next.migrate();
  await next.refresh();
  assert.equal((await next.users.findById('102'))?.id, '102');
  assert.equal((await next.importSnapshot(snapshot)).status, 'replayed');
  await next.close();
});
