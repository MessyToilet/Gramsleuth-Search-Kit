import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
const DEFAULT_DATABASE_PATH = fileURLToPath(new URL('../../data/gramsleuth.sqlite', import.meta.url));
export function getDatabasePath() {
    return process.env.GRAMSLEUTH_DATABASE_PATH ?? DEFAULT_DATABASE_PATH;
}
export function openDatabase(databasePath = getDatabasePath()) {
    mkdirSync(dirname(databasePath), { recursive: true });
    const database = new DatabaseSync(databasePath, {
        enableForeignKeyConstraints: true,
        enableDoubleQuotedStringLiterals: false,
    });
    // Foreign-key enforcement is connection-local in SQLite, so keep this here
    // even though schema.sql also enables it for the initialization connection.
    database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
    return database;
}
//# sourceMappingURL=connection.js.map