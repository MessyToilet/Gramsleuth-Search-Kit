import { getDatabaseConfig } from './config.js';
import { createDataService } from '../services/create-data-service.js';

const config = getDatabaseConfig();
const service = await createDataService(config);

try {
  const result = await service.migrate();
  console.log(JSON.stringify({ provider: config.provider, ...result }, null, 2));
} catch (error) {
  console.error('Database migration failed.', error);
  process.exitCode = 1;
} finally {
  await service.close();
}
