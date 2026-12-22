import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const backend = join(root, 'backend');
const workspace = join(root, 'search-kit');
const [major, minor] = process.versions.node.split('.').map(Number);
if (major !== 22 || minor < 13) throw Error('Use the official Node 22.13+ LTS binary from the 22.x line');
if (!process.argv[2]) throw Error('Pass a new output directory');
const destination = resolve(process.argv[2]);
const exe = process.platform === 'win32' ? '.exe' : '';
const opts = { cwd: workspace, stdio: 'inherit' };
execFileSync('cargo', ['build', '--locked', '--release', '--features', 'bundled'], opts);
const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--format-version=1', '--no-deps'], { cwd: workspace }));
// Never overwrite an existing installation. Copy only reviewed resource paths.
mkdirSync(destination);
const assets = join(destination, 'resources');
const service = join(assets, 'backend');
mkdirSync(service, { recursive: true });
copyFileSync(join(metadata.target_directory, 'release', 'search-kit' + exe), join(destination, 'search-kit' + exe));
copyFileSync(process.execPath, join(assets, 'node' + exe));
if (process.env.NODE_LICENSE) copyFileSync(process.env.NODE_LICENSE, join(assets, 'NODE-LICENSE'));
else console.warn('Local testing only. Supply NODE_LICENSE before distribution.');
copyFileSync(join(backend, 'package.json'), join(service, 'package.json'));
const stage = mkdtempSync(join(tmpdir(), 'sk-ts-'));
try {
  execFileSync(process.execPath, [join(backend, 'node_modules/typescript/bin/tsc'), '--project', 'tsconfig.json',
    '--outDir', stage, '--sourceMap', 'false'], { cwd: backend, stdio: 'inherit' });
  cpSync(stage, join(service, 'dist'), { recursive: true, filter: path => path !== join(stage, 'tests') });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
for (const dir of ['migrations', 'postgresql/migrations']) {
  cpSync(join(backend, 'database', dir), join(service, 'database', dir), { recursive: true });
}
const lock = JSON.parse(readFileSync(join(backend, 'package-lock.json'), 'utf8'));
for (const [name, entry] of Object.entries(lock.packages)) {
  if (!name || entry.dev) continue;
  const src = join(backend, name);
  if (entry.optional && !existsSync(src)) continue;
  if (!name.startsWith('node_modules/') || name.includes('..')) throw Error('Unexpected lock entry');
  cpSync(src, join(service, name), { recursive: true, filter: path =>
    !['node_modules', 'tests', 'test', '.env'].includes(path.split(/[\\/]/).pop()) });
}
mkdirSync(join(assets, 'bot/scraper'), { recursive: true });
mkdirSync(join(assets, 'bot/crawler'), { recursive: true });
const crawler = ['__init__','backend_client','cli','config','crawl','errors','importer','models',
  'proxy','redis_store','retention','runtime','scheduler','service','staging','worker'];
for (const file of [...crawler.map(name => 'crawler/' + name + '.py'), 'scraper/checkpoint.py', 'search_kit.py', 'scraper/__init__.py', 'scraper/client.py', 'scraper/fetch.py', 'scraper/scrape.py']) {
  copyFileSync(join(root, 'bot', file), join(assets, 'bot', file));
}
copyFileSync(join(workspace, 'packaging/requirements.txt'), join(assets, 'bot/requirements.txt'));
console.log('Built', destination);
