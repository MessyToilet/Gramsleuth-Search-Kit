import { ConvexMirror, postgresConfig } from './desktop-providers.js';
import { isAbsolute } from 'node:path';
import { createDataService } from '../services/create-data-service.js';
import { createApiServer } from './api-server.js';
import { getHttpConfig } from './config.js';

// Private desktop entry point. Never read a deployment profile or a .env file.
const databasePath = process.env.GRAMSLEUTH_DATABASE_PATH;
const config = getHttpConfig({
  GRAMSLEUTH_HTTP_HOST: '127.0.0.1',
  GRAMSLEUTH_API_KEY: process.env.GRAMSLEUTH_API_KEY,
  GRAMSLEUTH_HTTP_PORT: process.env.GRAMSLEUTH_HTTP_PORT,
});
if (!config.apiKey || !databasePath || (!isAbsolute(databasePath) && databasePath !== ':memory:')) {
  throw new Error('Missing desktop launch parameters');
}
const service = process.env.DATABASE_URL
  ? await createDataService(postgresConfig(process.env.DATABASE_URL))
  : process.env.CONVEX_SITE
    ? new ConvexMirror(process.env.CONVEX_SITE, process.env.CONVEX_TOKEN)
    : await createDataService({ provider: 'sqlite', databasePath });
try {
  await service.migrate();
  if (service instanceof ConvexMirror) await service.refresh();
  const server = createApiServer(service, config, () => {});
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // The OS selects a free port unless a fixed one was explicitly requested.
    server.listen(process.env.GRAMSLEUTH_HTTP_PORT ? config.port : 0, config.host, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('No TCP address'));
        return;
      }
      // stdout is the private startup handshake. EOF on stdin means the owner left.
      process.stdout.write(String(address.port) + '\n');
      process.stdin.once('end', () => server.close(() => resolve()));
      process.stdin.resume();
    });
  });
} finally {
  await service.close();
}
