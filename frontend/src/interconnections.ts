import type { GraphEdge } from './domain';

export const CONNECTED_SELECTION_COLORS = [
  '#4d9dff',
  '#b47cff',
  '#ff6f91',
  '#37cdb5',
  '#ff9f43',
  '#8bcf4d',
  '#5f7cff',
  '#d8c34d',
] as const;

export function connectedSelectionColor(index: number): string {
  return CONNECTED_SELECTION_COLORS[index % CONNECTED_SELECTION_COLORS.length] ?? '#4d9dff';
}

export interface ConnectedSelection {
  readonly id: string;
  readonly nodeIds: readonly string[];
  readonly edgeKeys: ReadonlySet<string>;
  readonly colorIndex: number;
}

export interface InterconnectionAnalysis {
  readonly selections: readonly ConnectedSelection[];
  readonly nodeIds: ReadonlySet<string>;
  readonly edgeKeys: ReadonlySet<string>;
  readonly membersByNode: ReadonlyMap<string, ReadonlySet<string>>;
  readonly edgeKeysByNode: ReadonlyMap<string, ReadonlySet<string>>;
}

export type ConnectedSelectionOperator = 'union' | 'intersection';

export function followEdgeKey(followerId: string, followedId: string): string {
  return `follow:${followerId}:${followedId}`;
}

/** Returns both directed records for a deterministic Hamiltonian cycle. */
export function connectedSelectionOutlineEdgeKeys(
  selection: Pick<ConnectedSelection, 'nodeIds'>,
): ReadonlySet<string> {
  const outline = new Set<string>();
  if (selection.nodeIds.length < 2) return outline;
  for (let index = 0; index < selection.nodeIds.length; index += 1) {
    const source = selection.nodeIds[index];
    const target = selection.nodeIds[(index + 1) % selection.nodeIds.length];
    if (!source || !target || source === target) continue;
    outline.add(followEdgeKey(source, target));
    outline.add(followEdgeKey(target, source));
  }
  return outline;
}

/** Finds clique chords hidden by Outline mode without hiding edges needed by another group. */
export function connectedSelectionHiddenChordKeys(
  selections: readonly ConnectedSelection[],
  outlinedSelectionIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const visibleEdges = new Set<string>();
  const hiddenCandidates = new Set<string>();
  for (const selection of selections) {
    if (!outlinedSelectionIds.has(selection.id)) {
      for (const edge of selection.edgeKeys) visibleEdges.add(edge);
      continue;
    }
    const outline = connectedSelectionOutlineEdgeKeys(selection);
    for (const edge of outline) visibleEdges.add(edge);
    for (const edge of selection.edgeKeys) {
      if (!outline.has(edge)) hiddenCandidates.add(edge);
    }
  }
  for (const edge of visibleEdges) hiddenCandidates.delete(edge);
  return hiddenCandidates;
}

/** Finds every reciprocal directed edge whose endpoints are already in scope. */
export function reciprocalEdgeKeysWithin(
  edges: readonly GraphEdge[],
  nodeIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const directed = new Set(edges.map((edge) => followEdgeKey(edge.followerId, edge.followedId)));
  const reciprocal = new Set<string>();
  for (const edge of edges) {
    if (!nodeIds.has(edge.followerId) || !nodeIds.has(edge.followedId)) continue;
    if (!directed.has(followEdgeKey(edge.followedId, edge.followerId))) continue;
    reciprocal.add(followEdgeKey(edge.followerId, edge.followedId));
  }
  return reciprocal;
}

function intersect(left: ReadonlySet<string>, right: ReadonlySet<string>): Set<string> {
  return new Set([...left].filter((value) => right.has(value)));
}

function maximalCliques(
  mutualNeighbors: ReadonlyMap<string, ReadonlySet<string>>,
  minimumSize: number,
): readonly (readonly string[])[] {
  const results: string[][] = [];

  const visit = (clique: readonly string[], candidates: Set<string>, excluded: Set<string>): void => {
    if (clique.length + candidates.size < minimumSize) return;
    if (candidates.size === 0 && excluded.size === 0) {
      if (clique.length >= minimumSize) results.push([...clique].sort());
      return;
    }

    let pivot: string | null = null;
    let pivotCandidateNeighbors = -1;
    for (const candidate of [...candidates, ...excluded]) {
      const neighbors = mutualNeighbors.get(candidate) ?? new Set<string>();
      const candidateNeighbors = [...candidates].filter((value) => neighbors.has(value)).length;
      if (candidateNeighbors > pivotCandidateNeighbors) {
        pivot = candidate;
        pivotCandidateNeighbors = candidateNeighbors;
      }
    }

    const pivotNeighbors = pivot ? mutualNeighbors.get(pivot) ?? new Set<string>() : new Set<string>();
    const branches = [...candidates]
      .filter((candidate) => !pivotNeighbors.has(candidate))
      .sort((left, right) => left.localeCompare(right));

    for (const candidate of branches) {
      const neighbors = mutualNeighbors.get(candidate) ?? new Set<string>();
      visit(
        [...clique, candidate],
        intersect(candidates, neighbors),
        intersect(excluded, neighbors),
      );
      candidates.delete(candidate);
      excluded.add(candidate);
    }
  };

  visit(
    [],
    new Set([...mutualNeighbors.keys()].sort((left, right) => left.localeCompare(right))),
    new Set(),
  );
  return results.sort((left, right) => left.join('\u0000').localeCompare(right.join('\u0000')));
}

/** Finds maximal fully reciprocal groups at or above the requested strength. */
export function analyzeInterconnections(
  edges: readonly GraphEdge[],
  minimumStrength = 3,
): InterconnectionAnalysis {
  const minimumSize = Math.max(3, Math.floor(minimumStrength));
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

  const cliqueNodes = maximalCliques(mutualNeighbors, minimumSize);
  const selections: ConnectedSelection[] = cliqueNodes.map((nodes, colorIndex) => {
    const edgeKeys = new Set<string>();
    for (let leftIndex = 0; leftIndex < nodes.length; leftIndex += 1) {
      const left = nodes[leftIndex];
      if (!left) continue;
      for (let rightIndex = leftIndex + 1; rightIndex < nodes.length; rightIndex += 1) {
        const right = nodes[rightIndex];
        if (!right) continue;
        edgeKeys.add(followEdgeKey(left, right));
        edgeKeys.add(followEdgeKey(right, left));
      }
    }
    return {
      id: nodes.join(':'),
      nodeIds: nodes,
      edgeKeys,
      colorIndex,
    };
  });

  const nodeIds = new Set<string>();
  const edgeKeys = new Set<string>();
  const membersByNode = new Map<string, Set<string>>();
  const edgeKeysByNode = new Map<string, Set<string>>();
  for (const selection of selections) {
    for (const member of selection.nodeIds) {
      nodeIds.add(member);
      const membership = membersByNode.get(member) ?? new Set<string>();
      for (const candidate of selection.nodeIds) membership.add(candidate);
      membersByNode.set(member, membership);
      const memberEdgeKeys = edgeKeysByNode.get(member) ?? new Set<string>();
      for (const key of selection.edgeKeys) memberEdgeKeys.add(key);
      edgeKeysByNode.set(member, memberEdgeKeys);
    }
    for (const key of selection.edgeKeys) edgeKeys.add(key);
  }

  return { selections, nodeIds, edgeKeys, membersByNode, edgeKeysByNode };
}

export function connectedSelectionsFor(
  analysis: InterconnectionAnalysis,
  selectedIds: ReadonlySet<string>,
  operator: ConnectedSelectionOperator = 'union',
): readonly ConnectedSelection[] {
  if (selectedIds.size === 0) return [];
  return analysis.selections.filter((selection) => operator === 'intersection'
    ? [...selectedIds].every((selectedId) => selection.nodeIds.includes(selectedId))
    : selection.nodeIds.some((member) => selectedIds.has(member)));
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
