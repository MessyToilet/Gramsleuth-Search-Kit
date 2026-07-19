import { openDatabase } from './connection.js';
import { migrateDatabase } from './migrations.js';

const database = openDatabase();

try {
  const result = migrateDatabase(database);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error('Database migration failed.', error);
  process.exitCode = 1;
} finally {
  database.close();
}
