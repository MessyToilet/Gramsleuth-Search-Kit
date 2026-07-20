import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { createDataService } from '../services/create-data-service.js';

const inputPath = process.argv[2];

if (!inputPath) {
  console.error('Usage: npm run db:import -- <snapshot.json>');
  process.exitCode = 1;
} else {
  const absoluteInputPath = resolve(inputPath);
  const service = await createDataService();

  try {
    const input: unknown = JSON.parse(readFileSync(absoluteInputPath, 'utf8'));
    const result = await service.importSnapshot(input);
    console.log(
      JSON.stringify({ provider: service.provider, ...result }, null, 2),
    );
  } catch (error) {
    console.error(`Failed to import ${absoluteInputPath}.`, error);
    process.exitCode = 1;
  } finally {
    await service.close();
  }
}
