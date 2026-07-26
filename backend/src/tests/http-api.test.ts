import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createApiServer } from '../http/api-server.js';
import { getHttpConfig } from '../http/config.js';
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
const follower = {
  id: '30000000000000000003',
  username: 'follower',
  name: 'Follower User',
};

test('HTTP configuration protects non-loopback bindings', () => {
  assert.deepEqual(getHttpConfig({}), {
    host: '127.0.0.1',
    port: 3000,
    maxBodyBytes: 5 * 1024 * 1024,
  });
  assert.throws(
    () => getHttpConfig({ GRAMSLEUTH_HTTP_HOST: '0.0.0.0' }),
    /API_KEY is required/,
  );
  assert.throws(
    () => getHttpConfig({ GRAMSLEUTH_API_KEY: 'too-short' }),
    /at least 16 characters/,
  );
});

test('HTTP API exposes health, queries, graph operations, imports, auth, and limits', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'gramsleuth-http-'));
  const databasePath = join(directory, 'api.sqlite');
  const service = await createDataService({ provider: 'sqlite', databasePath });
  const logs: Array<Readonly<Record<string, unknown>>> = [];
  const server = createApiServer(
    service,
    {
      host: '127.0.0.1',
      port: 0,
      maxBodyBytes: 1024,
      apiKey: 'test-key',
    },
    (entry) => logs.push(entry),
  );

  try {
    await service.migrate();
    await service.importSnapshot(
      {
        schemaVersion: 1,
        importId: 'http-initial',
        snapshotAt: 100,
        subject,
        following: { complete: true, users: [followed] },
        followers: { complete: true, users: [follower] },
      },
      101,
    );

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const authorized = { Authorization: 'Bearer test-key' };

    const live = await fetch(`${baseUrl}/health/live`);
    assert.equal(live.status, 200);
    assert.equal((await live.json() as { status: string }).status, 'ok');

    const ready = await fetch(`${baseUrl}/health/ready`);
    assert.equal(ready.status, 200);
    assert.equal((await ready.json() as { provider: string }).provider, 'sqlite');

    const unauthorized = await fetch(`${baseUrl}/api/v1/users/${subject.id}`);
    assert.equal(unauthorized.status, 401);
    assert.ok(unauthorized.headers.get('x-request-id'));

    const initialImportState = await fetch(`${baseUrl}/api/v1/import-state`, {
      headers: authorized,
    });
    assert.equal(initialImportState.status, 200);
    assert.deepEqual(await initialImportState.json(), { lastSnapshotAt: 100 });

    const user = await fetch(`${baseUrl}/api/v1/users/${subject.id}`, {
      headers: authorized,
    });
    assert.equal(user.status, 200);
    assert.equal((await user.json() as { id: string }).id, subject.id);

    const byUsername = await fetch(
      `${baseUrl}/api/v1/users/by-username/SUBJECT`,
      { headers: authorized },
    );
    assert.equal(byUsername.status, 200);
    assert.equal((await byUsername.json() as { id: string }).id, subject.id);

    const search = await fetch(
      `${baseUrl}/api/v1/users?namePrefix=Subject&limit=10&offset=0`,
      { headers: authorized },
    );
    assert.deepEqual(
      (await search.json() as { items: Array<{ id: string }> }).items.map((item) => item.id),
      [subject.id],
    );

    const usernameSearch = await fetch(
      `${baseUrl}/api/v1/users/search?q=subj&limit=10`,
      { headers: authorized },
    );
    assert.deepEqual(
      (await usernameSearch.json() as { items: Array<{ id: string }> }).items.map((item) => item.id),
      [subject.id],
    );

    const idSearch = await fetch(
      `${baseUrl}/api/v1/users/search?q=100000&limit=10`,
      { headers: authorized },
    );
    assert.deepEqual(
      (await idSearch.json() as { items: Array<{ id: string }> }).items.map((item) => item.id),
      [subject.id],
    );

    const following = await fetch(
      `${baseUrl}/api/v1/users/${subject.id}/following`,
      { headers: authorized },
    );
    assert.deepEqual(
      (await following.json() as { items: Array<{ id: string }> }).items.map((item) => item.id),
      [followed.id],
    );

    const followers = await fetch(
      `${baseUrl}/api/v1/users/${subject.id}/followers?at=100`,
      { headers: authorized },
    );
    assert.deepEqual(
      (await followers.json() as { items: Array<{ id: string }> }).items.map((item) => item.id),
      [follower.id],
    );

    const history = await fetch(
      `${baseUrl}/api/v1/relationships/history?followerId=${subject.id}&followedId=${followed.id}`,
      { headers: authorized },
    );
    assert.equal(
      (await history.json() as { items: unknown[] }).items.length,
      1,
    );

    const graph = await fetch(`${baseUrl}/api/v1/graph/combine`, {
      method: 'POST',
      headers: { ...authorized, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subjectIds: [subject.id],
        direction: 'outgoing',
        operation: 'union',
      }),
    });
    assert.deepEqual(
      (await graph.json() as { items: Array<{ id: string }> }).items.map((item) => item.id),
      [followed.id],
    );

    const graphView = await fetch(`${baseUrl}/api/v1/graph/view`, {
      method: 'POST',
      headers: { ...authorized, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subjectIds: [subject.id],
        direction: 'outgoing',
        operation: 'union',
      }),
    });
    const graphViewBody = await graphView.json() as {
      items: Array<{ id: string }>;
      edges: Array<{ followerId: string; followedId: string }>;
    };
    assert.deepEqual(graphViewBody.items.map((item) => item.id), [followed.id]);
    assert.deepEqual(graphViewBody.edges, [
      { followerId: subject.id, followedId: followed.id },
    ]);

    const completeGraph = await fetch(`${baseUrl}/api/v1/graph/all`, {
      headers: authorized,
    });
    assert.equal(completeGraph.status, 200);
    const completeGraphBody = await completeGraph.json() as {
      users: Array<{ id: string }>;
      edges: Array<{ followerId: string; followedId: string }>;
    };
    assert.deepEqual(
      completeGraphBody.users.map((item) => item.id).sort(),
      [subject.id, followed.id, follower.id].sort(),
    );
    assert.deepEqual(completeGraphBody.edges, [
      { followerId: subject.id, followedId: followed.id },
      { followerId: follower.id, followedId: subject.id },
    ]);

    const imported = await fetch(`${baseUrl}/api/v1/snapshots`, {
      method: 'POST',
      headers: { ...authorized, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: 1,
        importId: 'http-second',
        snapshotAt: 200,
        subject,
        following: { complete: true, users: [] },
        followers: { complete: true, users: [] },
      }),
    });
    assert.equal(imported.status, 200);
    assert.equal((await imported.json() as { status: string }).status, 'imported');

    const updatedImportState = await fetch(`${baseUrl}/api/v1/import-state`, {
      headers: authorized,
    });
    assert.deepEqual(await updatedImportState.json(), { lastSnapshotAt: 200 });

    const changes = await fetch(
      `${baseUrl}/api/v1/users/${subject.id}/changes`,
      { headers: authorized },
    );
    assert.equal(changes.status, 200);
    const changesBody = await changes.json() as {
      previousSnapshotAt: number | null;
      currentSnapshotAt: number | null;
      followedBy: Array<{ id: string }>;
      unfollowedBy: Array<{ id: string }>;
    };
    assert.equal(changesBody.previousSnapshotAt, 100);
    assert.equal(changesBody.currentSnapshotAt, 200);
    assert.deepEqual(changesBody.followedBy, []);
    assert.deepEqual(changesBody.unfollowedBy.map((item) => item.id), [follower.id]);

    const oversized = await fetch(`${baseUrl}/api/v1/graph/combine`, {
      method: 'POST',
      headers: { ...authorized, 'Content-Type': 'application/json' },
      body: JSON.stringify({ padding: 'x'.repeat(2048) }),
    });
    assert.equal(oversized.status, 413);

    const missing = await fetch(`${baseUrl}/api/v1/missing`, {
      headers: { ...authorized, 'X-Request-Id': 'known-request-id' },
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('x-request-id'), 'known-request-id');
    assert.ok(logs.some((entry) => entry.event === 'request_complete'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await service.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
