import type { GraphEdge } from './domain';

export interface InterconnectionAnalysis {
  readonly nodeIds: ReadonlySet<string>;
  readonly edgeKeys: ReadonlySet<string>;
  readonly membersByNode: ReadonlyMap<string, ReadonlySet<string>>;
  readonly edgeKeysByNode: ReadonlyMap<string, ReadonlySet<string>>;
}

export function followEdgeKey(followerId: string, followedId: string): string {
  return `follow:${followerId}:${followedId}`;
}

/**
 * Finds reciprocal triangles. Each triangle is a Connected Selection of at
 * least three users where every pair follows one another. Overlapping triangles
 * remain discoverable through each shared user's membership set.
 */
export function analyzeInterconnections(edges: readonly GraphEdge[]): InterconnectionAnalysis {
  const directed = new Set(edges.map((edge) => followEdgeKey(edge.followerId, edge.followedId)));
  const mutualNeighbors = new Map<string, Set<string>>();

  for (const edge of edges) {
    if (edge.followerId === edge.followedId) continue;
    if (!directed.has(followEdgeKey(edge.followedId, edge.followerId))) continue;
    const followerNeighbors = mutualNeighbors.get(edge.followerId) ?? new Set<string>();
    const followedNeighbors = mutualNeighbors.get(edge.followedId) ?? new Set<string>();
    followerNeighbors.add(edge.followedId);
    followedNeighbors.add(edge.followerId);
    mutualNeighbors.set(edge.followerId, followerNeighbors);
    mutualNeighbors.set(edge.followedId, followedNeighbors);
  }

  const nodes = [...mutualNeighbors.keys()].sort((left, right) => left.localeCompare(right));
  const nodeOrder = new Map(nodes.map((node, index) => [node, index]));
  const nodeIds = new Set<string>();
  const edgeKeys = new Set<string>();
  const membersByNode = new Map<string, Set<string>>();
  const edgeKeysByNode = new Map<string, Set<string>>();

  for (let leftIndex = 0; leftIndex < nodes.length; leftIndex += 1) {
    const left = nodes[leftIndex];
    if (!left) continue;
    for (const middle of mutualNeighbors.get(left) ?? []) {
      const middleIndex = nodeOrder.get(middle);
      if (middleIndex === undefined || middleIndex <= leftIndex) continue;
      for (const right of mutualNeighbors.get(middle) ?? []) {
        const rightIndex = nodeOrder.get(right);
        if (rightIndex === undefined || rightIndex <= middleIndex) continue;
        if (!mutualNeighbors.get(left)?.has(right)) continue;

        const triangle = [left, middle, right] as const;
        for (const member of triangle) {
          nodeIds.add(member);
          const membership = membersByNode.get(member) ?? new Set<string>();
          for (const candidate of triangle) membership.add(candidate);
          membersByNode.set(member, membership);
        }
        const trianglePairs: readonly (readonly [string, string])[] = [
          [left, middle], [middle, left],
          [left, right], [right, left],
          [middle, right], [right, middle],
        ];
        const triangleEdgeKeys = trianglePairs
          .map(([source, target]) => followEdgeKey(source, target));
        for (const key of triangleEdgeKeys) edgeKeys.add(key);
        for (const member of triangle) {
          const memberEdgeKeys = edgeKeysByNode.get(member) ?? new Set<string>();
          for (const key of triangleEdgeKeys) memberEdgeKeys.add(key);
          edgeKeysByNode.set(member, memberEdgeKeys);
        }
      }
    }
  }

  return { nodeIds, edgeKeys, membersByNode, edgeKeysByNode };
}

export function connectedSelectionFor(
  analysis: InterconnectionAnalysis,
  selectedIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const connected = new Set<string>();
  for (const selectedId of selectedIds) {
    for (const member of analysis.membersByNode.get(selectedId) ?? []) connected.add(member);
  }
  return connected;
}

export function connectedSelectionEdgeKeysFor(
  analysis: InterconnectionAnalysis,
  selectedIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const connectedEdges = new Set<string>();
  for (const selectedId of selectedIds) {
    for (const edgeKey of analysis.edgeKeysByNode.get(selectedId) ?? []) connectedEdges.add(edgeKey);
  }
  return connectedEdges;
}
