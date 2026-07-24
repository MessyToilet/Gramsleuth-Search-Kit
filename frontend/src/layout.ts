import type { GraphView, User } from './domain';
import type { ForceAtlas2Settings } from 'graphology-layout-forceatlas2';

export interface Position {
  readonly x: number;
  readonly y: number;
}

export interface GraphBuildStep {
  readonly user: User;
  readonly parentId: string | null;
  readonly componentIndex: number;
}

export interface GraphForceSettings {
  readonly springLength: number;
  readonly springStrength: number;
  readonly repulsion: number;
  readonly damping: number;
  readonly maxMove: number;
}

export const EXACT_LAYOUT_NODE_LIMIT = 180;

export interface CollectionDelta {
  readonly add: readonly string[];
  readonly remove: readonly string[];
}

export interface CollapsedPhysicsEdge {
  readonly source: string;
  readonly target: string;
  readonly multiplicity: 1 | 2;
}

export function collectionDelta(
  current: Iterable<string>,
  desired: ReadonlySet<string>,
): CollectionDelta {
  const currentSet = new Set(current);
  return {
    add: [...desired].filter((key) => !currentSet.has(key)),
    remove: [...currentSet].filter((key) => !desired.has(key)),
  };
}

/**
 * ForceAtlas2 does not need two springs for a reciprocal relationship. Keep a
 * single physical edge and preserve direction count as a weight multiplier;
 * the rendering graph still owns both directed arrows.
 */
export function collapsePhysicsEdges(
  edges: Iterable<readonly [string, string]>,
): readonly CollapsedPhysicsEdge[] {
  const pairs = new Map<
    string,
    { source: string; target: string; directions: Set<0 | 1> }
  >();

  for (const [rawSource, rawTarget] of edges) {
    if (rawSource === rawTarget) continue;
    const forward = rawSource.localeCompare(rawTarget) <= 0;
    const source = forward ? rawSource : rawTarget;
    const target = forward ? rawTarget : rawSource;
    const key = `${source.length}:${source}${target}`;
    const pair = pairs.get(key) ?? { source, target, directions: new Set<0 | 1>() };
    pair.directions.add(forward ? 0 : 1);
    pairs.set(key, pair);
  }

  return [...pairs.values()].map(({ source, target, directions }) => ({
    source,
    target,
    multiplicity: directions.size > 1 ? 2 : 1,
  }));
}

export function usesWorkerLayout(nodeCount: number): boolean {
  return nodeCount > EXACT_LAYOUT_NODE_LIMIT;
}

export function shouldRepelPair(
  connectedPairs: Uint8Array,
  nodeCount: number,
  leftIndex: number,
  rightIndex: number,
): boolean {
  return connectedPairs[leftIndex * nodeCount + rightIndex] === 0;
}

export function workerPositionSyncMs(
  nodeCount: number,
  averageMovement = Number.POSITIVE_INFINITY,
): number {
  const sizeInterval = nodeCount <= 500
    ? 80
    : nodeCount <= 1_500
      ? 120
      : nodeCount <= 5_000
        ? 180
        : 250;
  const activityMultiplier = averageMovement < 0.02
    ? 2
    : averageMovement < 0.2
      ? 1.5
      : 1;
  return Math.min(400, Math.round(sizeInterval * activityMultiplier));
}

/** Number of simulation steps performed before one worker message is emitted. */
export function forceAtlasIterationsPerPublish(nodeCount: number): number {
  if (nodeCount <= 500) return 1;
  if (nodeCount <= 1_500) return 2;
  if (nodeCount <= 3_500) return 4;
  if (nodeCount <= 8_000) return 6;
  return 8;
}

/** Briefly yields between worker batches so physics cannot monopolize a core. */
export function forceAtlasPublishDelayMs(nodeCount: number): number {
  if (nodeCount <= 500) return 8;
  if (nodeCount <= 1_500) return 16;
  if (nodeCount <= 3_500) return 32;
  if (nodeCount <= 8_000) return 50;
  return 66;
}

function mix(value: number): number {
  let mixed = value >>> 0;
  mixed ^= mixed >>> 16;
  mixed = Math.imul(mixed, 0x7feb352d);
  mixed ^= mixed >>> 15;
  mixed = Math.imul(mixed, 0x846ca68b);
  mixed ^= mixed >>> 16;
  return mixed >>> 0;
}

function hashId(id: string): number {
  let hash = 2166136261;
  for (const character of id) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function alphabeticalUserCompare(left: User, right: User): number {
  const leftLabel = left.username ?? left.name ?? left.id;
  const rightLabel = right.username ?? right.name ?? right.id;
  return leftLabel.localeCompare(rightLabel, undefined, {
    numeric: true,
    sensitivity: 'base',
  }) || left.id.localeCompare(right.id);
}

export function graphBuildOrder(
  view: GraphView,
  preferredStartId: string | null,
): readonly GraphBuildStep[] {
  const users = new Map(view.users.map((user) => [user.id, user]));
  const adjacency = new Map<string, Set<string>>(
    view.users.map((user) => [user.id, new Set<string>()]),
  );
  for (const edge of view.edges) {
    if (!users.has(edge.followerId) || !users.has(edge.followedId)) continue;
    adjacency.get(edge.followerId)?.add(edge.followedId);
    adjacency.get(edge.followedId)?.add(edge.followerId);
  }

  const alphabetized = [...view.users].sort(alphabeticalUserCompare);
  const preferred = preferredStartId ? users.get(preferredStartId) : undefined;
  const roots = preferred
    ? [preferred, ...alphabetized.filter((user) => user.id !== preferred.id)]
    : alphabetized;
  const visited = new Set<string>();
  const steps: GraphBuildStep[] = [];
  let componentIndex = 0;

  for (const root of roots) {
    if (visited.has(root.id)) continue;
    visited.add(root.id);
    const queue: Array<{ user: User; parentId: string | null }> = [
      { user: root, parentId: null },
    ];
    for (let index = 0; index < queue.length; index += 1) {
      const current = queue[index];
      if (!current) continue;
      steps.push({ ...current, componentIndex });
      const neighbors = [...(adjacency.get(current.user.id) ?? [])]
        .map((id) => users.get(id))
        .filter((user): user is User => Boolean(user))
        .sort(alphabeticalUserCompare);
      for (const neighbor of neighbors) {
        if (visited.has(neighbor.id)) continue;
        visited.add(neighbor.id);
        queue.push({ user: neighbor, parentId: current.user.id });
      }
    }
    componentIndex += 1;
  }

  return steps;
}

export function growthPosition(
  id: string,
  parent: Position | null,
  componentIndex: number,
): Position {
  const hash = hashId(id);
  const angle = (mix(hash) / 4294967295) * Math.PI * 2;
  if (parent) {
    const distance = 90 + (mix(hash ^ 0x9e3779b9) / 4294967295) * 70;
    return {
      x: parent.x + Math.cos(angle) * distance,
      y: parent.y + Math.sin(angle) * distance,
    };
  }

  if (componentIndex === 0) return { x: 0, y: 0 };
  const componentAngle = componentIndex * Math.PI * (3 - Math.sqrt(5));
  const componentRadius = 420 * Math.sqrt(componentIndex);
  return {
    x: Math.cos(componentAngle) * componentRadius,
    y: Math.sin(componentAngle) * componentRadius,
  };
}

export function forceSettings(
  _nodeCount: number,
  dispersion: number,
  attraction = 100,
): GraphForceSettings {
  const normalized = Math.max(0, Math.min(300, dispersion)) / 100;
  const normalizedAttraction = Math.max(0, Math.min(200, attraction)) / 100;

  return {
    springLength: 135,
    springStrength: 0.0045 * normalizedAttraction,
    repulsion: 1800 + Math.pow(normalized, 2) * 11_000,
    damping: 0.72,
    maxMove: 10,
  };
}

export function forceAtlasEdgeWeight(attraction: number): number {
  return Math.max(0, Math.min(200, attraction)) / 100;
}

/** Large-view settings run in a worker so layout work cannot block the UI. */
export function forceAtlasSettings(
  nodeCount: number,
  dispersion: number,
): ForceAtlas2Settings {
  const normalized = Math.max(0, Math.min(300, dispersion)) / 100;

  return {
    // Pairwise collision adjustment becomes expensive and is visually
    // redundant once Barnes-Hut is arranging thousands of small nodes.
    adjustSizes: nodeCount <= 2_500,
    barnesHutOptimize: true,
    barnesHutTheta: nodeCount <= 1_000
      ? 0.5
      : nodeCount <= 2_500
        ? 0.65
        : nodeCount <= 5_000
          ? 0.8
          : 1,
    edgeWeightInfluence: 1,
    gravity: 0.01,
    linLogMode: true,
    scalingRatio: 7 + Math.pow(normalized, 2) * 18,
    slowDown: Math.max(3, 1 + Math.log(Math.max(2, nodeCount))),
    strongGravityMode: false,
  };
}
