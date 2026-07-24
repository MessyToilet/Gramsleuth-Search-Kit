import { INTERCONNECTIONS_LAYER, REGULAR_CONNECTIONS_LAYER } from './domain';
import { relationshipLayerKey } from './domain';
import type { GraphEdge, GraphView, RelationshipLayerLabel, User } from './domain';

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

export function addDisplayedInterconnections(current: GraphView, complete: GraphView): GraphView {
  const displayedIds = new Set(current.users.map((user) => user.id));
  const edges = new Map<string, GraphEdge>();
  for (const edge of current.edges) {
    const layers = edge.layers ?? [REGULAR_CONNECTIONS_LAYER];
    edges.set(edgeKey(edge), { ...edge, layers });
  }
  for (const edge of complete.edges) {
    if (!displayedIds.has(edge.followerId) || !displayedIds.has(edge.followedId)) continue;
    const key = edgeKey(edge);
    const existing = edges.get(key);
    edges.set(key, existing
      ? { ...existing, layers: [...new Set([...(existing.layers ?? []), INTERCONNECTIONS_LAYER])] }
      : { ...edge, layers: [INTERCONNECTIONS_LAYER] });
  }
  return { ...current, edges: [...edges.values()] };
}

/** Builds one relationship-layer addition from the already cached complete graph. */
export function relationshipLayerView(
  complete: GraphView,
  subjects: readonly User[],
  label: RelationshipLayerLabel,
): GraphView {
  const subjectIds = new Set(subjects.map((subject) => subject.id));
  const completeUsers = new Map(complete.users.map((user) => [user.id, user]));
  const users = new Map(subjects.map((subject) => [subject.id, subject]));
  const edges: GraphEdge[] = [];

  if (label === 'mutual') {
    const directedEdges = new Set(complete.edges.map((edge) => edgeKey(edge)));
    for (const edge of complete.edges) {
      if (!directedEdges.has(`${edge.followedId}->${edge.followerId}`)) continue;
      const layers: string[] = [];
      if (subjectIds.has(edge.followerId)) {
        layers.push(relationshipLayerKey(edge.followerId, 'mutual'));
      }
      if (subjectIds.has(edge.followedId)) {
        layers.push(relationshipLayerKey(edge.followedId, 'mutual'));
      }
      if (layers.length === 0) continue;
      const follower = completeUsers.get(edge.followerId);
      const followed = completeUsers.get(edge.followedId);
      if (!follower || !followed) continue;
      users.set(follower.id, follower);
      users.set(followed.id, followed);
      edges.push({ ...edge, layers });
    }
  } else {
    for (const edge of complete.edges) {
      const subjectId = label === 'following' ? edge.followerId : edge.followedId;
      if (!subjectIds.has(subjectId)) continue;
      const follower = completeUsers.get(edge.followerId);
      const followed = completeUsers.get(edge.followedId);
      if (!follower || !followed) continue;
      users.set(follower.id, follower);
      users.set(followed.id, followed);
      edges.push({ ...edge, layers: [relationshipLayerKey(subjectId, label)] });
    }
  }

  return {
    users: [...users.values()],
    edges,
    subjectIds: [],
    resultIds: [],
    hasMore: false,
    description: `${label} for ${subjects.length} subject${subjects.length === 1 ? '' : 's'}`,
  };
}

/** Only explicitly selected relationship targets are promoted to Subjects. */
export function relationshipSubjectsAfterExpansion(
  current: ReadonlySet<string>,
  targetIds: Iterable<string>,
  explicitlySelected: boolean,
): ReadonlySet<string> {
  const next = new Set(current);
  if (explicitlySelected) {
    for (const targetId of targetIds) next.add(targetId);
  }
  return next;
}

export interface RecursiveBuildResult {
  readonly view: GraphView;
  readonly expandedLayers: ReadonlySet<string>;
}

/** Builds both relationship directions breadth-first to the requested depth. */
export function recursiveBuildView(
  complete: GraphView,
  root: User,
  requestedDepth: number,
): RecursiveBuildResult {
  const depth = Math.max(1, Math.floor(requestedDepth));
  const usersById = new Map(complete.users.map((user) => [user.id, user]));
  usersById.set(root.id, root);
  const outgoing = new Map<string, GraphEdge[]>();
  const incoming = new Map<string, GraphEdge[]>();
  for (const edge of complete.edges) {
    outgoing.set(edge.followerId, [...(outgoing.get(edge.followerId) ?? []), edge]);
    incoming.set(edge.followedId, [...(incoming.get(edge.followedId) ?? []), edge]);
  }

  const includedUsers = new Map<string, User>([[root.id, root]]);
  const includedEdges = new Map<string, GraphEdge>();
  const expandedLayers = new Set<string>();
  const visited = new Set<string>([root.id]);
  let frontier = [root.id];

  const mergeEdge = (edge: GraphEdge, layer: string): void => {
    const key = edgeKey(edge);
    const existing = includedEdges.get(key);
    includedEdges.set(key, {
      followerId: edge.followerId,
      followedId: edge.followedId,
      layers: [...new Set([...(existing?.layers ?? []), layer])],
    });
  };

  for (let level = 0; level < depth && frontier.length > 0; level += 1) {
    const nextFrontier: string[] = [];
    for (const subjectId of frontier) {
      const followersLayer = relationshipLayerKey(subjectId, 'followers');
      const followingLayer = relationshipLayerKey(subjectId, 'following');
      // Recursive neighbors supply topology, but only the chosen root begins as
      // an explicitly expanded Subject. A later user action can promote any
      // generated neighbor by activating one of its relationship layers.
      if (subjectId === root.id) {
        expandedLayers.add(followersLayer);
        expandedLayers.add(followingLayer);
      }
      for (const edge of outgoing.get(subjectId) ?? []) {
        const related = usersById.get(edge.followedId);
        if (!related) continue;
        includedUsers.set(related.id, related);
        mergeEdge(edge, followingLayer);
        if (!visited.has(related.id)) {
          visited.add(related.id);
          nextFrontier.push(related.id);
        }
      }
      for (const edge of incoming.get(subjectId) ?? []) {
        const related = usersById.get(edge.followerId);
        if (!related) continue;
        includedUsers.set(related.id, related);
        mergeEdge(edge, followersLayer);
        if (!visited.has(related.id)) {
          visited.add(related.id);
          nextFrontier.push(related.id);
        }
      }
    }
    frontier = nextFrontier;
  }

  return {
    view: {
      users: [...includedUsers.values()],
      edges: [...includedEdges.values()],
      subjectIds: [root.id],
      resultIds: [],
      hasMore: false,
      description: `Built from ${root.username ? `@${root.username}` : root.name || root.id} to depth ${depth}`,
    },
    expandedLayers,
  };
}

export function removeGraphEdgeLayer(current: GraphView, layer: string): GraphView {
  return {
    ...current,
    edges: current.edges.flatMap((edge): GraphEdge[] => {
      if (!edge.layers?.includes(layer)) return [edge];
      const remainingLayers = edge.layers.filter((candidate) => candidate !== layer);
      return remainingLayers.length > 0
        ? [{ ...edge, layers: remainingLayers }]
        : [];
    }),
  };
}

export function pruneGraphOrphans(
  current: GraphView,
  extraRetainedIds: ReadonlySet<string> = new Set(),
): GraphView {
  const retainedIds = new Set<string>([
    ...current.subjectIds,
    ...(current.resultIds ?? []),
    ...extraRetainedIds,
  ]);
  for (const edge of current.edges) {
    retainedIds.add(edge.followerId);
    retainedIds.add(edge.followedId);
  }
  const users = current.users.filter((user) => retainedIds.has(user.id));
  const availableIds = new Set(users.map((user) => user.id));
  return {
    ...current,
    users,
    edges: current.edges.filter((edge) =>
      availableIds.has(edge.followerId) && availableIds.has(edge.followedId)),
    subjectIds: current.subjectIds.filter((id) => availableIds.has(id)),
    resultIds: (current.resultIds ?? []).filter((id) => availableIds.has(id)),
  };
}

export function removeGraphLayer(current: GraphView, layer: string): GraphView {
  return pruneGraphOrphans(removeGraphEdgeLayer(current, layer));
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
