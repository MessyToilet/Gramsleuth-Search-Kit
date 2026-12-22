import type { PostgresDatabaseConfig } from '../database/config.js';
import type { SnapshotUser } from '../domain/snapshot.js';
import { hashSnapshot, validateSnapshot, SnapshotValidationError } from '../import/snapshot-validator.js';
import { SqliteDataService } from '../services/sqlite-data-service.js';

export function postgresConfig(uri: string): PostgresDatabaseConfig {
  const url = new URL(uri);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname ||
      [...url.searchParams.keys()].some(key => key !== 'sslmode')) {
    throw new Error('Expected a PostgreSQL database URI');
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    url.searchParams.set('sslmode', 'verify-full');
  }
  return { provider: 'postgresql', connectionString: url.href, poolMax: 4 };
}

type Header = { snapshot: string; importId: string; snapshotAt: number; total: number };
type Row = { direction: 'following' | 'followers'; profile: SnapshotUser };
type Page<T> = { page: T[]; isDone: boolean; continueCursor: string; subject: SnapshotUser };

export class ConvexMirror extends SqliteDataService {
  private pending = Promise.resolve();
  constructor(private site: string, private token: string | undefined) {
    super({ provider: 'sqlite', databasePath: ':memory:' });
    if (!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.convex\.site$/.test(site) || !token || token.includes('|'))
      throw new Error('Invalid Convex settings');
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(this.site + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('Convex request failed');
    return await response.json() as T;
  }

  private async *pages<T>(snapshot?: string): AsyncGenerator<Page<T>> {
    let cursor: string | null = null;
    for (;;) {
      const result: Page<T> = await this.post('/snapshots/read', { snapshot, cursor });
      yield result;
      if (result.isDone) return;
      if (!result.continueCursor || cursor === result.continueCursor) throw new Error('Invalid cursor');
      cursor = result.continueCursor;
    }
  }

  async refresh() {
    for await (const batch of this.pages<Header>()) {
      for (const { snapshot, importId, snapshotAt, total } of batch.page) {
        const lists = { following: [] as SnapshotUser[], followers: [] as SnapshotUser[] };
        let subject;
        for await (const page of this.pages<Row>(snapshot)) {
          subject = page.subject;
          for (const row of page.page) lists[row.direction].push(row.profile);
        }
        if (lists.following.length + lists.followers.length !== total) throw new Error('Incomplete snapshot');
        await super.importSnapshot({ schemaVersion: 1, importId, snapshotAt, subject,
          following: { complete: true, users: lists.following },
          followers: { complete: true, users: lists.followers } });
      }
    }
  }

  override async importSnapshot(input: unknown, importedAt = Date.now()) {
    const snapshot = validateSnapshot(input);
    const write = this.pending.then(async () => {
      const { importId, snapshotAt, subject } = snapshot;
      const { lastSnapshotAt } = await this.getImportState();
      // SQLite resolves exact replays and rejects conflicts before any remote write.
      if (lastSnapshotAt !== null && snapshotAt <= lastSnapshotAt)
        return super.importSnapshot(snapshot, importedAt);
      const digest = hashSnapshot(snapshot);
      const rows = (['following', 'followers'] as const).flatMap(direction =>
        snapshot[direction].users.map(profile => ({ direction, profile })));
      for (let offset = 0; offset < Math.max(1, rows.length); offset += 100) {
        const reply = await this.post<{ accepted: boolean }>('/snapshots', {
          importId, snapshotAt, subject, digest, total: rows.length, offset,
          rows: rows.slice(offset, offset + 100),
        });
        if (!reply.accepted) throw new SnapshotValidationError('Convex rejected the snapshot');
      }
      return super.importSnapshot(snapshot, importedAt);
    });
    this.pending = write.then(() => {}, () => {});
    return write;
  }
}
