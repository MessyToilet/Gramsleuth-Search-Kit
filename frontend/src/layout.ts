import type { ForceLayoutSettings } from 'graphology-layout-force';

import type { GraphView, User } from './domain';

export interface Position {
  readonly x: number;
  readonly y: number;
}

export interface GraphBuildStep {
  readonly user: User;
  readonly parentId: string | null;
  readonly componentIndex: number;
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

export function forceSettings(_nodeCount: number, dispersion: number): ForceLayoutSettings {
  const normalized = Math.max(0, Math.min(100, dispersion)) / 100;

  return {
    attraction: 0.00005,
    repulsion: 0.002 + Math.pow(normalized, 2) * 0.02,
    gravity: 0,
    inertia: 0.32,
    maxMove: 10,
  };
}
