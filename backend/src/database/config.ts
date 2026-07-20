import { getDatabasePath } from './connection.js';

export type DatabaseProvider = 'sqlite' | 'postgresql';

export interface SqliteDatabaseConfig {
  readonly provider: 'sqlite';
  readonly databasePath: string;
}

export interface PostgresDatabaseConfig {
  readonly provider: 'postgresql';
  readonly connectionString: string;
  readonly poolMax: number;
}

export type DatabaseConfig = SqliteDatabaseConfig | PostgresDatabaseConfig;

function parsePoolMax(value: string | undefined): number {
  if (value === undefined) {
    return 10;
  }

  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 50) {
    throw new Error('GRAMSLEUTH_DB_POOL_MAX must be an integer from 1 to 50.');
  }

  return parsed;
}

export function getDatabaseConfig(
  environment: NodeJS.ProcessEnv = process.env,
): DatabaseConfig {
  const provider = environment.GRAMSLEUTH_DATABASE_PROVIDER ?? 'sqlite';

  if (provider === 'sqlite') {
    return {
      provider,
      databasePath:
        environment.GRAMSLEUTH_DATABASE_PATH ?? getDatabasePath(environment),
    };
  }

  if (provider === 'postgresql') {
    const connectionString = environment.DATABASE_URL;

    if (!connectionString) {
      throw new Error(
        'DATABASE_URL is required when GRAMSLEUTH_DATABASE_PROVIDER=postgresql.',
      );
    }

    return {
      provider,
      connectionString,
      poolMax: parsePoolMax(environment.GRAMSLEUTH_DB_POOL_MAX),
    };
  }

  throw new Error(
    'GRAMSLEUTH_DATABASE_PROVIDER must be sqlite or postgresql.',
  );
}
