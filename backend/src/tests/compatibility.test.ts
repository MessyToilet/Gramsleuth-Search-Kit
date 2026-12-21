import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { createApiServer } from '../http/api-server.js';
import { createDataService } from '../services/create-data-service.js';

interface Step {
  method: 'GET' | 'POST';
  path: string;
  file?: string;
  body?: unknown;
  status: number;
  expected: unknown;
}

function fixture(name: string): string {
  return readFileSync(new URL(`../../examples/compatibility/${name}`, import.meta.url), 'utf8');
}

test('SK-02 v1 snapshot and ordered HTTP query compatibility', async () => {
  const steps: Step[] = JSON.parse(fixture('scenario.json'));
  assert.equal(steps.length, 20);
  const service = await createDataService({ provider: 'sqlite', databasePath: ':memory:' });
  const server = createApiServer(
    service, { host: '127.0.0.1', port: 0, maxBodyBytes: 65536 }, () => {},
  );

  try {
    await service.migrate();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as AddressInfo;
    for (const [index, step] of steps.entries()) {
      const label = `Step ${index + 1} ${step.method} ${step.path}`;
      const response = await fetch(`http://127.0.0.1:${port}/api/v1${step.path}`, {
        method: step.method,
        headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'sk-02' },
        ...(step.method === 'POST' && {
          body: step.file ? fixture(step.file) : JSON.stringify(step.body),
        }),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, step.status, label);
      assert.deepEqual(await response.json(), step.expected, label);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await service.close();
  }
});
