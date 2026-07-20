export interface HttpConfig {
  readonly host: string;
  readonly port: number;
  readonly maxBodyBytes: number;
  readonly apiKey?: string;
}

function parseInteger(
  value: string | undefined,
  fallback: number,
  name: string,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined) {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} through ${maximum}.`);
  }
  return parsed;
}

export function getHttpConfig(
  environment: NodeJS.ProcessEnv = process.env,
): HttpConfig {
  const host = environment.GRAMSLEUTH_HTTP_HOST?.trim() || '127.0.0.1';
  const port = parseInteger(
    environment.GRAMSLEUTH_HTTP_PORT,
    3000,
    'GRAMSLEUTH_HTTP_PORT',
    1,
    65_535,
  );
  const maxBodyBytes = parseInteger(
    environment.GRAMSLEUTH_HTTP_MAX_BODY_BYTES,
    5 * 1024 * 1024,
    'GRAMSLEUTH_HTTP_MAX_BODY_BYTES',
    1024,
    50 * 1024 * 1024,
  );
  const apiKey = environment.GRAMSLEUTH_API_KEY?.trim();
  if (apiKey && apiKey.length < 16) {
    throw new Error('GRAMSLEUTH_API_KEY must contain at least 16 characters.');
  }
  if (!apiKey && !['127.0.0.1', '::1', 'localhost'].includes(host.toLowerCase())) {
    throw new Error(
      'GRAMSLEUTH_API_KEY is required when GRAMSLEUTH_HTTP_HOST is not loopback.',
    );
  }

  return {
    host,
    port,
    maxBodyBytes,
    ...(apiKey ? { apiKey } : {}),
  };
}
