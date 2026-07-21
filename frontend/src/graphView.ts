import type { GraphEdge, GraphView, User } from './domain';

function edgeKey(edge: GraphEdge): string {
  return `${edge.followerId}->${edge.followedId}`;
}

export function mergeGraphViews(current: GraphView, addition: GraphView): GraphView {
  const users = new Map<string, User>(current.users.map((user) => [user.id, user]));
  const edges = new Map<string, GraphEdge>(current.edges.map((edge) => [edgeKey(edge), edge]));
  for (const user of addition.users) users.set(user.id, user);
  for (const edge of addition.edges) edges.set(edgeKey(edge), edge);

  return {
    users: [...users.values()],
    edges: [...edges.values()],
    subjectIds: [...new Set([...current.subjectIds, ...addition.subjectIds])],
    resultIds: [...new Set([...(current.resultIds ?? []), ...(addition.resultIds ?? [])])],
    hasMore: Boolean(current.hasMore || addition.hasMore),
    description: addition.description,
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
