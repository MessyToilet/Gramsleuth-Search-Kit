import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { getDatabasePath, openDatabase } from './connection.js';
const SCHEMA_PATH = fileURLToPath(new URL('../../database/schema.sql', import.meta.url));
export function initializeDatabase(databasePath = getDatabasePath()) {
    const schema = readFileSync(SCHEMA_PATH, 'utf8');
    const database = openDatabase(databasePath);
    try {
        database.exec(schema);
        const result = database
            .prepare('PRAGMA foreign_keys')
            .get();
        if (result.foreign_keys !== 1) {
            throw new Error('SQLite foreign-key enforcement is disabled.');
        }
    }
    finally {
        database.close();
    }
}
const entryPoint = process.argv[1];
if (entryPoint && import.meta.url === pathToFileURL(entryPoint).href) {
    try {
        const databasePath = getDatabasePath();
        initializeDatabase(databasePath);
        console.log(`Initialized SQLite database at ${databasePath}`);
    }
    catch (error) {
        console.error('Database initialization failed.', error);
        process.exitCode = 1;
    }
}
//# sourceMappingURL=initialize.js.map