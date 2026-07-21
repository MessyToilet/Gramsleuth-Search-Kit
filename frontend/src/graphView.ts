import type { GraphEdge, GraphView, User } from './domain';

function edgeKey(edge: GraphEdge): string {
  return `${edge.followerId}->${edge.followedId}`;
}

export function mergeGraphViews(current: GraphView, addition: GraphView): GraphView {
  const users = new Map<string, User>(current.users.map((user) => [user.id, user]));
  const edges = new Map<string, GraphEdge>(current.edges.map((edge) => [edgeKey(edge), edge]));
  for (const user of addition.users) users.set(user.id, user);
  for (const edge of addition.edges) {
    const key = edgeKey(edge);
    const existing = edges.get(key);
    if (!existing) {
      edges.set(key, edge);
    } else if (!existing.layers || !edge.layers) {
      edges.set(key, { followerId: edge.followerId, followedId: edge.followedId });
    } else {
      edges.set(key, {
        followerId: edge.followerId,
        followedId: edge.followedId,
        layers: [...new Set([...existing.layers, ...edge.layers])],
      });
    }
  }

  return {
    users: [...users.values()],
    edges: [...edges.values()],
    subjectIds: [...new Set([...current.subjectIds, ...addition.subjectIds])],
    resultIds: [...new Set([...(current.resultIds ?? []), ...(addition.resultIds ?? [])])],
    hasMore: Boolean(current.hasMore || addition.hasMore),
    description: addition.description,
  };
}

export function normalizeGraphView(current: GraphView): GraphView {
  const users = new Map<string, User>();
  for (const user of current.users) users.set(user.id, user);
  const edges = new Map<string, GraphEdge>();
  for (const edge of current.edges) {
    if (!users.has(edge.followerId) || !users.has(edge.followedId)) continue;
    edges.set(edgeKey(edge), edge);
  }
  const availableIds = new Set(users.keys());
  return {
    ...current,
    users: [...users.values()],
    edges: [...edges.values()],
    subjectIds: [...new Set(current.subjectIds)].filter((id) => availableIds.has(id)),
    resultIds: [...new Set(current.resultIds ?? [])].filter((id) => availableIds.has(id)),
  };
}

export function removeGraphLayer(current: GraphView, layer: string): GraphView {
  const edges = current.edges.flatMap((edge): GraphEdge[] => {
    if (!edge.layers?.includes(layer)) return [edge];
    const remainingLayers = edge.layers.filter((candidate) => candidate !== layer);
    return remainingLayers.length > 0
      ? [{ ...edge, layers: remainingLayers }]
      : [];
  });
  const retainedIds = new Set<string>([
    ...current.subjectIds,
    ...(current.resultIds ?? []),
  ]);
  for (const edge of edges) {
    retainedIds.add(edge.followerId);
    retainedIds.add(edge.followedId);
  }

  return {
    ...current,
    users: current.users.filter((user) => retainedIds.has(user.id)),
    edges,
    description: current.description,
  };
}

export function pruneSetResultView(current: GraphView): GraphView {
  const resultIds = new Set(current.resultIds ?? []);
  const relevantIds = new Set(resultIds);
  for (const edge of current.edges) {
    relevantIds.add(edge.followerId);
    relevantIds.add(edge.followedId);
  }

  const availableIds = new Set(
    current.users
      .filter((user) => relevantIds.has(user.id))
      .map((user) => user.id),
  );
  return {
    ...current,
    users: current.users.filter((user) => availableIds.has(user.id)),
    edges: current.edges.filter((edge) =>
      availableIds.has(edge.followerId) && availableIds.has(edge.followedId)),
    subjectIds: current.subjectIds.filter((id) => availableIds.has(id)),
    resultIds: [...resultIds].filter((id) => availableIds.has(id)),
  };
}

export function emptyGraphView(): GraphView {
  return {
    users: [],
    edges: [],
    subjectIds: [],
    resultIds: [],
    hasMore: false,
    description: 'Empty graph',
  };
}
