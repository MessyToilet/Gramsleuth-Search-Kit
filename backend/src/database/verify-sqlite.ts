import { resolve } from 'node:path';

import { verifySqliteDatabase } from './sqlite-backup.js';

const inputPath = process.argv[2];

if (!inputPath) {
  console.error('Usage: npm run db:verify:sqlite -- <database.sqlite>');
  process.exitCode = 1;
} else {
  const databasePath = resolve(inputPath);
  try {
    console.log(
      JSON.stringify(
        {
          database: databasePath,
          ...verifySqliteDatabase(databasePath),
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error('SQLite verification failed.', error);
    process.exitCode = 1;
  }
}
