import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';

import type {
  PageRequest,
  RelationshipDirection,
  SetOperation,
} from '../domain/graph.js';
import { SnapshotValidationError } from '../import/snapshot-validator.js';
import type { DataService } from '../services/data-service.js';
import type { HttpConfig } from './config.js';
import { ApiError } from './errors.js';

export type ApiLogEntry = Readonly<Record<string, unknown>>;
export type ApiLogger = (entry: ApiLogEntry) => void;

interface GraphRequestBody {
  readonly subjectIds: readonly string[];
  readonly direction: RelationshipDirection;
  readonly operation: SetOperation;
  readonly limit?: number;
  readonly offset?: number;
}

function defaultLogger(entry: ApiLogEntry): void {
  console.log(JSON.stringify(entry));
}

function requestId(request: IncomingMessage): string {
  const supplied = request.headers['x-request-id'];
  if (
    typeof supplied === 'string' &&
    supplied.length >= 1 &&
    supplied.length <= 128 &&
    /^[A-Za-z0-9._:-]+$/.test(supplied)
  ) {
    return supplied;
  }
  return randomUUID();
}

function sendJson(
  response: ServerResponse,
  status: number,
  payload: unknown,
  id: string,
): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Request-Id': id,
  });
  response.end(body);
}

function sendError(response: ServerResponse, error: ApiError, id: string): void {
  sendJson(
    response,
    error.status,
    {
      error: {
        code: error.code,
        message: error.message,
        requestId: id,
      },
    },
    id,
  );
}

function authenticate(request: IncomingMessage, apiKey: string | undefined): void {
  if (!apiKey) {
    return;
  }

  const authorization = request.headers.authorization;
  const expected = Buffer.from(`Bearer ${apiKey}`);
  const actual = Buffer.from(typeof authorization === 'string' ? authorization : '');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new ApiError(401, 'unauthorized', 'A valid bearer API key is required.');
  }
}

function parseIntegerParameter(
  value: string | null,
  name: string,
): number | undefined {
  if (value === null) {
    return undefined;
  }
  if (!/^[0-9]+$/.test(value)) {
    throw new ApiError(400, 'invalid_request', `${name} must be a nonnegative integer.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new ApiError(400, 'invalid_request', `${name} is outside the safe integer range.`);
  }
  return parsed;
}

function pageFromUrl(url: URL): PageRequest {
  const limit = parseIntegerParameter(url.searchParams.get('limit'), 'limit');
  const offset = parseIntegerParameter(url.searchParams.get('offset'), 'offset');
  return {
    ...(limit === undefined ? {} : { limit }),
    ...(offset === undefined ? {} : { offset }),
  };
}

function decodePathValue(value: string, name: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ApiError(400, 'invalid_request', `${name} is not valid URL encoding.`);
  }
}

async function readJsonBody(
  request: IncomingMessage,
  maxBodyBytes: number,
): Promise<unknown> {
  const contentType = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new ApiError(415, 'unsupported_media_type', 'Content-Type must be application/json.');
  }

  const declaredLength = request.headers['content-length'];
  if (declaredLength && Number(declaredLength) > maxBodyBytes) {
    throw new ApiError(413, 'body_too_large', `Request body exceeds ${maxBodyBytes} bytes.`);
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBodyBytes) {
      throw new ApiError(413, 'body_too_large', `Request body exceeds ${maxBodyBytes} bytes.`);
    }
    chunks.push(buffer);
  }

  if (size === 0) {
    throw new ApiError(400, 'invalid_json', 'Request body must contain JSON.');
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new ApiError(400, 'invalid_json', 'Request body is not valid JSON.');
  }
}

function expectObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  }
  return value as Record<string, unknown>;
}

function parseGraphBody(value: unknown): GraphRequestBody {
  const body = expectObject(value);
  const allowed = new Set(['subjectIds', 'direction', 'operation', 'limit', 'offset']);
  const unknown = Object.keys(body).find((key) => !allowed.has(key));
  if (unknown) {
    throw new ApiError(400, 'invalid_request', `${unknown} is not a supported graph field.`);
  }
  if (!Array.isArray(body.subjectIds) || !body.subjectIds.every((id) => typeof id === 'string')) {
    throw new ApiError(400, 'invalid_request', 'subjectIds must be an array of strings.');
  }
  if (body.direction !== 'incoming' && body.direction !== 'outgoing') {
    throw new ApiError(400, 'invalid_request', 'direction must be incoming or outgoing.');
  }
  if (!['union', 'intersection', 'difference'].includes(String(body.operation))) {
    throw new ApiError(400, 'invalid_request', 'operation must be union, intersection, or difference.');
  }
  for (const name of ['limit', 'offset'] as const) {
    const field = body[name];
    if (field !== undefined && (!Number.isSafeInteger(field) || Number(field) < 0)) {
      throw new ApiError(400, 'invalid_request', `${name} must be a nonnegative integer.`);
    }
  }
  return {
    subjectIds: body.subjectIds,
    direction: body.direction,
    operation: body.operation as SetOperation,
    ...(body.limit === undefined ? {} : { limit: body.limit as number }),
    ...(body.offset === undefined ? {} : { offset: body.offset as number }),
  };
}

function normalizeError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }
  if (error instanceof SnapshotValidationError) {
    const conflict = /already used|not newer than watermark/.test(error.message);
    return new ApiError(
      conflict ? 409 : 400,
      conflict ? 'snapshot_conflict' : 'invalid_snapshot',
      error.message,
    );
  }
  if (error instanceof TypeError) {
    return new ApiError(400, 'invalid_request', error.message);
  }
  return new ApiError(500, 'internal_error', 'The server could not complete the request.');
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
  service: DataService,
  config: HttpConfig,
  id: string,
): Promise<void> {
  const method = request.method ?? 'GET';
  const url = new URL(request.url ?? '/', 'http://localhost');

  if (method === 'GET' && url.pathname === '/health/live') {
    sendJson(response, 200, { status: 'ok' }, id);
    return;
  }
  if (method === 'GET' && url.pathname === '/health/ready') {
    await service.users.findById('0');
    sendJson(response, 200, { status: 'ready', provider: service.provider }, id);
    return;
  }

  authenticate(request, config.apiKey);

  if (method === 'GET' && url.pathname === '/api/v1/users/search') {
    const query = url.searchParams.get('q');
    if (query === null) {
      throw new ApiError(400, 'invalid_request', 'q is required.');
    }
    sendJson(response, 200, await service.users.search(query, pageFromUrl(url)), id);
    return;
  }

  if (method === 'GET' && url.pathname === '/api/v1/users') {
    const prefix = url.searchParams.get('namePrefix');
    if (prefix === null) {
      throw new ApiError(400, 'invalid_request', 'namePrefix is required.');
    }
    sendJson(response, 200, await service.users.searchByNamePrefix(prefix, pageFromUrl(url)), id);
    return;
  }

  const usernameMatch = /^\/api\/v1\/users\/by-username\/([^/]+)$/.exec(url.pathname);
  if (method === 'GET' && usernameMatch?.[1]) {
    const username = decodePathValue(usernameMatch[1], 'username');
    const user = await service.users.findByUsername(username);
    if (!user) {
      throw new ApiError(404, 'user_not_found', 'User was not found.');
    }
    sendJson(response, 200, user, id);
    return;
  }

  const relationshipMatch = /^\/api\/v1\/users\/([^/]+)\/(following|followers)$/.exec(url.pathname);
  if (method === 'GET' && relationshipMatch?.[1] && relationshipMatch[2]) {
    const subjectId = decodePathValue(relationshipMatch[1], 'subjectId');
    const at = parseIntegerParameter(url.searchParams.get('at'), 'at');
    const page = pageFromUrl(url);
    const result = relationshipMatch[2] === 'following'
      ? at === undefined
        ? await service.relationships.findCurrentFollowing(subjectId, page)
        : await service.relationships.findFollowingAt(subjectId, at, page)
      : at === undefined
        ? await service.relationships.findCurrentFollowers(subjectId, page)
        : await service.relationships.findFollowersAt(subjectId, at, page);
    sendJson(response, 200, result, id);
    return;
  }

  const followerChangesMatch = /^\/api\/v1\/users\/([^/]+)\/changes$/.exec(url.pathname);
  if (method === 'GET' && followerChangesMatch?.[1]) {
    const subjectId = decodePathValue(followerChangesMatch[1], 'subjectId');
    sendJson(response, 200, await service.relationships.findFollowerChanges(subjectId), id);
    return;
  }

  const userMatch = /^\/api\/v1\/users\/([^/]+)$/.exec(url.pathname);
  if (method === 'GET' && userMatch?.[1]) {
    const user = await service.users.findById(decodePathValue(userMatch[1], 'userId'));
    if (!user) {
      throw new ApiError(404, 'user_not_found', 'User was not found.');
    }
    sendJson(response, 200, user, id);
    return;
  }

  if (method === 'GET' && url.pathname === '/api/v1/relationships/history') {
    const followerId = url.searchParams.get('followerId');
    const followedId = url.searchParams.get('followedId');
    if (!followerId || !followedId) {
      throw new ApiError(400, 'invalid_request', 'followerId and followedId are required.');
    }
    sendJson(
      response,
      200,
      await service.relationships.findHistory(followerId, followedId, pageFromUrl(url)),
      id,
    );
    return;
  }

  if (method === 'GET' && url.pathname === '/api/v1/graph/all') {
    sendJson(response, 200, await service.graph.getAllCurrent(), id);
    return;
  }

  if (method === 'GET' && url.pathname === '/api/v1/import-state') {
    sendJson(response, 200, await service.getImportState(), id);
    return;
  }

  if (method === 'POST' && url.pathname === '/api/v1/graph/combine') {
    const body = parseGraphBody(await readJsonBody(request, config.maxBodyBytes));
    sendJson(
      response,
      200,
      await service.graph.combineCurrentRelationships(
        body.subjectIds,
        body.direction,
        body.operation,
        { ...(body.limit === undefined ? {} : { limit: body.limit }), ...(body.offset === undefined ? {} : { offset: body.offset }) },
      ),
      id,
    );
    return;
  }

  if (method === 'POST' && url.pathname === '/api/v1/graph/view') {
    const body = parseGraphBody(await readJsonBody(request, config.maxBodyBytes));
    sendJson(
      response,
      200,
      await service.graph.combineCurrentGraph(
        body.subjectIds,
        body.direction,
        body.operation,
        { ...(body.limit === undefined ? {} : { limit: body.limit }), ...(body.offset === undefined ? {} : { offset: body.offset }) },
      ),
      id,
    );
    return;
  }

  if (method === 'POST' && url.pathname === '/api/v1/snapshots') {
    const input = await readJsonBody(request, config.maxBodyBytes);
    sendJson(response, 200, await service.importSnapshot(input), id);
    return;
  }

  throw new ApiError(404, 'route_not_found', 'Route was not found.');
}

export function createApiServer(
  service: DataService,
  config: HttpConfig,
  logger: ApiLogger = defaultLogger,
): Server {
  return createServer((request, response) => {
    const id = requestId(request);
    const startedAt = performance.now();

    void route(request, response, service, config, id)
      .catch((error: unknown) => {
        const apiError = normalizeError(error);
        if (apiError.status >= 500) {
          logger({
            event: 'request_error',
            requestId: id,
            errorName: error instanceof Error ? error.name : 'UnknownError',
            errorMessage: error instanceof Error ? error.message : String(error),
          });
        }
        if (!response.headersSent) {
          sendError(response, apiError, id);
        } else {
          response.end();
        }
      })
      .finally(() => {
        logger({
          event: 'request_complete',
          requestId: id,
          method: request.method,
          path: (request.url ?? '/').split('?')[0],
          status: response.statusCode,
          durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
        });
      });
  });
}
