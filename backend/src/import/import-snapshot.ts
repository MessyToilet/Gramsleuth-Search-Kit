import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { openDatabase } from '../database/connection.js';
import { importSnapshot } from './snapshot-importer.js';

const inputPath = process.argv[2];

if (!inputPath) {
  console.error('Usage: npm run db:import -- <snapshot.json>');
  process.exitCode = 1;
} else {
  const absoluteInputPath = resolve(inputPath);
  const database = openDatabase();

  try {
    const input: unknown = JSON.parse(readFileSync(absoluteInputPath, 'utf8'));
    const result = importSnapshot(database, input);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(`Failed to import ${absoluteInputPath}.`, error);
    process.exitCode = 1;
  } finally {
    database.close();
  }
}
