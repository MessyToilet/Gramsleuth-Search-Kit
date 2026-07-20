import { createDataService } from '../services/create-data-service.js';
import { createApiServer, type ApiLogger } from './api-server.js';
import { getHttpConfig } from './config.js';

const logger: ApiLogger = (entry) => console.log(JSON.stringify(entry));
const config = getHttpConfig();
const service = await createDataService();

try {
  await service.migrate();
  const server = createApiServer(service, config, logger);
  let shuttingDown = false;

  const shutdown = (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger({ event: 'server_stopping', signal });

    const forceTimer = setTimeout(() => {
      logger({ event: 'server_force_close' });
      server.closeAllConnections();
    }, 10_000);
    forceTimer.unref();

    server.close(() => {
      clearTimeout(forceTimer);
      void service.close().then(() => {
        logger({ event: 'server_stopped' });
      });
    });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  server.on('error', (error) => {
    logger({ event: 'server_error', errorName: error.name, errorMessage: error.message });
    process.exitCode = 1;
    if (!shuttingDown) {
      shuttingDown = true;
      void service.close();
    }
  });

  server.listen(config.port, config.host, () => {
    logger({
      event: 'server_started',
      provider: service.provider,
      host: config.host,
      port: config.port,
      authentication: config.apiKey ? 'bearer' : 'disabled',
    });
  });
} catch (error) {
  logger({
    event: 'server_start_failed',
    errorName: error instanceof Error ? error.name : 'UnknownError',
    errorMessage: error instanceof Error ? error.message : String(error),
  });
  await service.close();
  process.exitCode = 1;
}
