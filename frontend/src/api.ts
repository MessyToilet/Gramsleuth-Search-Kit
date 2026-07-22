import type {
  ApiProblem,
  FollowerChanges,
  Page,
  RelationshipDirection,
  RelationshipLabel,
  SetOperation,
  GraphEdge,
  SnapshotImportResult,
  User,
} from './domain';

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

interface GraphSnapshot {
  readonly users: readonly User[];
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

export function getAllGraph(signal?: AbortSignal): Promise<GraphSnapshot> {
  return request<GraphSnapshot>('/api/v1/graph/all', withSignal(signal));
}

export function getUserById(id: string, signal?: AbortSignal): Promise<User> {
  return request<User>(`/api/v1/users/${encodeURIComponent(id)}`, withSignal(signal));
}

export function getFollowerChanges(userId: string, signal?: AbortSignal): Promise<FollowerChanges> {
  return request<FollowerChanges>(
    `/api/v1/users/${encodeURIComponent(userId)}/changes`,
    withSignal(signal),
  );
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
  const value = query.trim();
  if (!value) return [];
  const params = new URLSearchParams({ q: value, limit: '12', offset: '0' });
  const page = await request<Page<User>>(`/api/v1/users/search?${params}`, withSignal(signal));
  return page.items;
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

export async function getAllRelationships(
  userId: string,
  label: RelationshipLabel,
  signal?: AbortSignal,
): Promise<readonly User[]> {
  const users = new Map<string, User>();
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const page = await getRelationships(userId, label, offset, 200, signal);
    for (const user of page.items) users.set(user.id, user);
    hasMore = page.hasMore;
    if (!hasMore) break;
    if (page.items.length === 0) {
      throw new Error(`The server reported more ${label}, but returned an empty page.`);
    }
    offset += page.items.length;
  }

  return [...users.values()];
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

export async function combineAllGraph(
  subjectIds: readonly string[],
  direction: RelationshipDirection,
  operation: SetOperation,
  signal?: AbortSignal,
): Promise<GraphPage> {
  const users = new Map<string, User>();
  const edges = new Map<string, GraphEdge>();
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const page = await combineGraph(subjectIds, direction, operation, offset, 200, signal);
    for (const user of page.items) users.set(user.id, user);
    for (const edge of page.edges) {
      edges.set(`${edge.followerId}->${edge.followedId}`, edge);
    }
    hasMore = page.hasMore;
    if (!hasMore) break;
    if (page.items.length === 0) {
      throw new Error('The server reported more set results, but returned an empty page.');
    }
    offset += page.items.length;
  }

  return {
    items: [...users.values()],
    edges: [...edges.values()],
    limit: users.size,
    offset: 0,
    hasMore: false,
  };
}

export function importSnapshot(input: unknown, signal?: AbortSignal): Promise<SnapshotImportResult> {
  return request<SnapshotImportResult>('/api/v1/snapshots', {
    method: 'POST',
    ...withSignal(signal),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}
