import type { GraphView } from './domain';

function sqlText(value: string | null): string {
  return value === null ? 'NULL' : `'${value.replaceAll("'", "''")}'`;
}

export function buildSqlExport(view: GraphView, exportedAt = Date.now()): string {
  const users = [...view.users].sort((a, b) => a.id.localeCompare(b.id));
  const edges = [...view.edges].sort((a, b) => {
    const follower = a.followerId.localeCompare(b.followerId);
    return follower || a.followedId.localeCompare(b.followedId);
  });
  const lines = [
    '-- Gramsleuth displayed-graph export',
    '-- This is a bounded display subset, not a complete relationship-history backup.',
    'BEGIN TRANSACTION;',
    'CREATE TABLE IF NOT EXISTS gramsleuth_export_metadata (key TEXT PRIMARY KEY, value TEXT);',
    'CREATE TABLE IF NOT EXISTS gramsleuth_export_users (id TEXT PRIMARY KEY, username TEXT, name TEXT, first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);',
    'CREATE TABLE IF NOT EXISTS gramsleuth_export_edges (follower_id TEXT NOT NULL, followed_id TEXT NOT NULL, PRIMARY KEY (follower_id, followed_id));',
    `INSERT OR REPLACE INTO gramsleuth_export_metadata (key, value) VALUES ('schema_version', '1');`,
    `INSERT OR REPLACE INTO gramsleuth_export_metadata (key, value) VALUES ('exported_at', ${sqlText(String(exportedAt))});`,
    `INSERT OR REPLACE INTO gramsleuth_export_metadata (key, value) VALUES ('description', ${sqlText(view.description)});`,
    `INSERT OR REPLACE INTO gramsleuth_export_metadata (key, value) VALUES ('node_count', '${users.length}');`,
    `INSERT OR REPLACE INTO gramsleuth_export_metadata (key, value) VALUES ('edge_count', '${edges.length}');`,
  ];

  for (const user of users) {
    lines.push(
      `INSERT OR REPLACE INTO gramsleuth_export_users (id, username, name, first_seen_at, last_seen_at, updated_at) VALUES (${sqlText(user.id)}, ${sqlText(user.username)}, ${sqlText(user.name)}, ${user.firstSeenAt}, ${user.lastSeenAt}, ${user.updatedAt});`,
    );
  }
  for (const edge of edges) {
    lines.push(
      `INSERT OR REPLACE INTO gramsleuth_export_edges (follower_id, followed_id) VALUES (${sqlText(edge.followerId)}, ${sqlText(edge.followedId)});`,
    );
  }
  lines.push('COMMIT;', '');
  return lines.join('\n');
}

export function downloadTextFile(contents: string, fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
