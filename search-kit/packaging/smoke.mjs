import { execFile } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

if (!process.argv[2]) throw Error('Pass the package path');
const base = mkdtempSync(join(tmpdir(), 'Search Kit smoke '));
const local = join(base, 'local');
const external = join(base, 'external');
const exe = process.platform === 'win32' ? 'search-kit.exe' : 'search-kit';
const env = { PATH: '', SystemRoot: process.env.SystemRoot, TEMP: base, TMP: base, TMPDIR: base, HOME: base };
const opts = { cwd: base, env, timeout: 60_000, windowsHide: true };
const run = promisify(execFile);
const calls = [];
const server = createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer package-check') return res.writeHead(401).end();
  calls.push(req.url);
  res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': req.headers['x-request-id'] });
  res.end(JSON.stringify(req.url === '/health/ready'
    ? { status: 'ready', provider: 'postgresql' } : { lastSnapshotAt: null }));
});
try {
  cpSync(resolve(process.argv[2]), local, { recursive: true });
  const snapshot = join(base, 'snapshot.json');
  copyFileSync(fileURLToPath(new URL('../../backend/examples/snapshot.example.json', import.meta.url)), snapshot);
  await run(join(local, exe), ['--check-local', snapshot], opts);
  console.log('Offline SQLite upload and lookup passed');
  mkdirSync(external);
  copyFileSync(join(local, exe), join(external, exe));
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  await run(join(external, exe), ['--check-external', String(server.address().port)], opts);
  if (calls.join() !== '/health/ready,/api/v1/import-state') throw Error('Unexpected profile checks');
  console.log('External-only service probe passed without Node or Python in the client folder or PATH');
  if (process.argv[3]) {
    const check = execFile(resolve(process.argv[3]), ['-I', '-B', join(local, 'resources/bot/search_kit.py')], opts);
    const output = new Promise((ok, fail) => {
      let data = '';
      check.stdout.on('data', chunk => { data += chunk; });
      check.on('error', fail);
      check.on('close', code => code === 0 ? ok(data) : fail(Error('Python bridge failed')));
    });
    // Missing keys force local rejection after importing all dependencies.
    check.stdin.end('{}');
    if (JSON.parse(await output).state !== 'failed') throw Error('Expected a local rejection');
    console.log('Optional isolated Python bridge passed');
  }
} finally {
  server.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 3 });
}
