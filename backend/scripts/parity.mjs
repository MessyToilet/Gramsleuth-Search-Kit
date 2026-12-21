import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { createApiServer } from '../dist/http/api-server.js';
import { createDataService } from '../dist/services/create-data-service.js';

const adminUrl = new URL(process.env.SK19_ADMIN_URL);
assert.ok(['postgres:', 'postgresql:'].includes(adminUrl.protocol));
assert.equal(adminUrl.hostname, '127.0.0.1');
assert.equal(adminUrl.search, '');
const token = randomUUID();
const fixtures = name => JSON.parse(readFileSync(new URL('../examples/compatibility/' + name, import.meta.url)));
const scenario = fixtures('scenario.json');
const cwd = new URL('../../search-kit/', import.meta.url);
const env = { ...process.env };
delete env.SK19_ADMIN_URL;
delete env.DATABASE_URL;
delete env.PGPASSWORD;
delete env.SK19_SWITCH;
const python = execFileSync(process.platform === 'win32' ? 'python' : 'python3',
  ['-I', '-c', 'import sys;print(sys.executable)'], { env, encoding: 'utf8' }).trim();
const build = execFileSync('cargo', ['test', '--locked', '--lib', '--no-run', '--message-format=json'],
  { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 16 * 1024 * 1024 });
const binary = build.trim().split('\n').map(line => JSON.parse(line)).find(x => x.executable && x.target.name === 'search_kit').executable;

async function serve(config, run) {
  const db = await createDataService(config);
  const server = createApiServer(db, { host: '127.0.0.1', port: 0, apiKey: token, maxBodyBytes: 65536 }, () => {});
  try {
    await db.migrate();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    await run(server.address().port);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

async function check(port, step) {
  const result = await fetch('http://127.0.0.1:' + port + '/api/v1' + step.path, {
    method: step.method,
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-request-id': 'sk-02' },
    body: JSON.stringify(step.file ? fixtures(step.file) : step.body),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(result.status, step.status, step.path);
  assert.deepEqual(await result.json(), step.expected);
}

async function exercise(config, source, other) {
  async function submit(port, step, switched = false) {
    const { stdout } = await promisify(execFile)(binary, ['--ignored', '--nocapture', 'parity_step'], {
      cwd, timeout: 30000,
      env: {
        ...env, SK19_TOKEN: token, SK19_SOURCE: source, SK19_FILE: step.file,
        SK19_PORT: String(port), SK19_OTHER: String(other), SK19_PYTHON: python,
        ...(switched && { SK19_SWITCH: 'yes' }),
      },
    });
    assert.match(stdout, /1 passed/);
    if (!switched) {
      const result = JSON.parse(stdout.match(/SK19_RESULT (.+)/)[1]);
      assert.deepEqual(result, step.status === 409 ? 409 : step.expected);
    }
  }
  const empty = { ...scenario[3], expected: { lastSnapshotAt: null } };
  await serve(config, async port => {
    if (source !== 'upload') await submit(port, scenario[0], true);
    await check(port, empty);
    for (const step of scenario) {
      // Incomplete lists must also fail at the service boundary.
      if (step.file && step.status !== 400) await submit(port, step);
      else await check(port, step);
      await check(other, empty);
    }
  });
  await serve(config, async port => {
    await submit(port, scenario[1]);
    for (const step of scenario.slice(11)) await check(port, step);
    await check(other, empty);
  });
  console.log(config.provider, source, 'passed including restart');
}

const admin = new pg.Client({ connectionString: adminUrl.href });
await admin.connect();
const dir = mkdtempSync(join(tmpdir(), 'sk19-'));
try {
  await serve({ provider: 'sqlite', databasePath: join(dir, 'other.sqlite') }, async other => {
    for (const source of ['upload', 'builtin', 'external']) {
      await exercise({ provider: 'sqlite', databasePath: join(dir, source + '.sqlite') }, source, other);
      const name = 'sk19_' + randomUUID().replaceAll('-', '');
      await admin.query('CREATE DATABASE ' + name);
      try {
        const url = new URL(adminUrl);
        url.pathname = '/' + name;
        await exercise({ provider: 'postgresql', connectionString: url.href, poolMax: 3 }, source, other);
      } finally {
        await admin.query('DROP DATABASE ' + name);
      }
    }
  });
} finally {
  await admin.end();
  rmSync(dir, { recursive: true });
}
