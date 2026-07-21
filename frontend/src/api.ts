import type {
  ApiProblem,
  Page,
  RelationshipDirection,
  RelationshipLabel,
  SetOperation,
  GraphEdge,
  SnapshotImportResult,
  User,
} from './domain';
import { isInstagramId } from './domain';

interface ErrorEnvelope {
  readonly error?: ApiProblem;
}

interface ReadyResponse {
  readonly status: 'ready';
  readonly provider: 'sqlite' | 'postgresql';
}

interface GraphPage extends Page<User> {
  readonly edges: readonly GraphEdge[];
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;

  constructor(status: number, problem: ApiProblem) {
    super(problem.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = problem.code;
    if (problem.requestId) this.requestId = problem.requestId;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...init?.headers,
    },
  });

  if (!response.ok) {
    let envelope: ErrorEnvelope = {};
    try {
      envelope = (await response.json()) as ErrorEnvelope;
    } catch {
      // A proxy or networking layer may return a non-JSON response.
    }
    const responseRequestId = response.headers.get('x-request-id');
    throw new ApiError(response.status, envelope.error ?? {
      code: 'request_failed',
      message: `The server returned HTTP ${response.status}.`,
      ...(responseRequestId ? { requestId: responseRequestId } : {}),
    });
  }

  return (await response.json()) as T;
}

function withSignal(signal: AbortSignal | undefined): Pick<RequestInit, 'signal'> {
  return signal ? { signal } : {};
}

export function getReadiness(signal?: AbortSignal): Promise<ReadyResponse> {
  return request<ReadyResponse>('/health/ready', withSignal(signal));
}

export function getUserById(id: string, signal?: AbortSignal): Promise<User> {
  return request<User>(`/api/v1/users/${encodeURIComponent(id)}`, withSignal(signal));
}

export function getUserByUsername(username: string, signal?: AbortSignal): Promise<User> {
  return request<User>(`/api/v1/users/by-username/${encodeURIComponent(username)}`, withSignal(signal));
}

export function searchByName(
  prefix: string,
  limit = 8,
  signal?: AbortSignal,
): Promise<Page<User>> {
  const params = new URLSearchParams({
    namePrefix: prefix,
    limit: String(limit),
    offset: '0',
  });
  return request<Page<User>>(`/api/v1/users?${params}`, withSignal(signal));
}

export async function searchUsers(query: string, signal?: AbortSignal): Promise<readonly User[]> {
  const value = query.trim().replace(/^@/, '');
  if (!value) return [];

  const found = new Map<string, User>();
  const exactRequest = isInstagramId(value)
    ? getUserById(value, signal)
    : getUserByUsername(value, signal);

  const [exact, names] = await Promise.allSettled([
    exactRequest,
    searchByName(value, 8, signal),
  ]);

  if (exact.status === 'fulfilled') found.set(exact.value.id, exact.value);
  if (names.status === 'fulfilled') {
    for (const user of names.value.items) found.set(user.id, user);
  }
  return [...found.values()];
}

export function getRelationships(
  userId: string,
  label: RelationshipLabel,
  offset = 0,
  limit = 100,
  signal?: AbortSignal,
): Promise<Page<User>> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  return request<Page<User>>(
    `/api/v1/users/${encodeURIComponent(userId)}/${label}?${params}`,
    withSignal(signal),
  );
}

export function combineGraph(
  subjectIds: readonly string[],
  direction: RelationshipDirection,
  operation: SetOperation,
  offset = 0,
  limit = 200,
  signal?: AbortSignal,
): Promise<GraphPage> {
  return request<GraphPage>('/api/v1/graph/view', {
    method: 'POST',
    ...withSignal(signal),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subjectIds, direction, operation, offset, limit }),
  });
}

export function importSnapshot(input: unknown, signal?: AbortSignal): Promise<SnapshotImportResult> {
  return request<SnapshotImportResult>('/api/v1/snapshots', {
    method: 'POST',
    ...withSignal(signal),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}
