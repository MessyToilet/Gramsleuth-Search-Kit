import { describe, expect, it } from 'vitest';

import {
  EXACT_LAYOUT_NODE_LIMIT,
  forceAtlasEdgeWeight,
  forceAtlasSettings,
  forceSettings,
  graphBuildOrder,
  growthPosition,
  shouldRepelPair,
  usesWorkerLayout,
} from './layout';

const alice = {
  id: '100', username: 'alice', name: 'Alice', metadata: null,
  firstSeenAt: 1, lastSeenAt: 1, updatedAt: 1,
};
const bob = {
  id: '200', username: 'bob', name: 'Bob', metadata: null,
  firstSeenAt: 1, lastSeenAt: 1, updatedAt: 1,
};
const carol = {
  id: '300', username: 'carol', name: 'Carol', metadata: null,
  firstSeenAt: 1, lastSeenAt: 1, updatedAt: 1,
};

describe('force layout setup', () => {
  it('starts alphabetically and walks connected users before unrelated users', () => {
    const steps = graphBuildOrder({
      users: [carol, bob, alice],
      edges: [{ followerId: alice.id, followedId: carol.id }],
      subjectIds: [],
      description: 'test',
    }, null);

    expect(steps.map((step) => step.user.id)).toEqual([alice.id, carol.id, bob.id]);
    expect(steps.map((step) => step.parentId)).toEqual([null, alice.id, null]);
  });

  it('honors a selected start user', () => {
    const steps = graphBuildOrder({
      users: [alice, bob, carol],
      edges: [{ followerId: alice.id, followedId: carol.id }],
      subjectIds: [],
      description: 'test',
    }, bob.id);

    expect(steps[0]?.user.id).toBe(bob.id);
  });

  it('keeps natural spacing forces independent of graph size', () => {
    const small = forceSettings(10, 52);
    const large = forceSettings(1000, 52);
    expect(large.repulsion).toBe(small.repulsion);
    expect(large.springLength).toBeGreaterThan(100);
    expect(large.damping).toBeLessThan(0.8);
    expect(large.maxMove).toBeLessThan(20);
  });

  it('supports stronger dispersion through the expanded slider range', () => {
    expect(forceSettings(20, 300).repulsion).toBeGreaterThan(forceSettings(20, 200).repulsion);
    expect(forceSettings(20, 350).repulsion).toBe(forceSettings(20, 300).repulsion);
  });

  it('scales connected-node attraction independently of dispersion', () => {
    expect(forceSettings(20, 100, 0).springStrength).toBe(0);
    expect(forceSettings(20, 100, 100).springStrength).toBeCloseTo(0.0045);
    expect(forceSettings(20, 100, 200).springStrength)
      .toBeGreaterThan(forceSettings(20, 100, 100).springStrength);
    expect(forceAtlasEdgeWeight(0)).toBe(0);
    expect(forceAtlasEdgeWeight(100)).toBe(1);
    expect(forceAtlasEdgeWeight(250)).toBe(2);
  });

  it('repels only pairs without a direct connection', () => {
    const connectedNeighbors = new Map([
      ['100', new Set(['200'])],
      ['200', new Set(['100'])],
      ['300', new Set<string>()],
    ]);
    expect(shouldRepelPair(connectedNeighbors, '100', '200')).toBe(false);
    expect(shouldRepelPair(connectedNeighbors, '200', '100')).toBe(false);
    expect(shouldRepelPair(connectedNeighbors, '100', '300')).toBe(true);
  });

  it('uses Barnes-Hut worker settings for large views', () => {
    const normal = forceAtlasSettings(5000, 100);
    const dispersed = forceAtlasSettings(5000, 300);
    expect(normal.barnesHutOptimize).toBe(true);
    expect(normal.adjustSizes).toBe(true);
    expect(dispersed.scalingRatio).toBeGreaterThan(normal.scalingRatio ?? 0);
  });

  it('moves medium and large views off the rendering thread', () => {
    expect(usesWorkerLayout(EXACT_LAYOUT_NODE_LIMIT)).toBe(false);
    expect(usesWorkerLayout(EXACT_LAYOUT_NODE_LIMIT + 1)).toBe(true);
  });

  it('places connected growth near its parent and unrelated components farther away', () => {
    const connected = growthPosition('200', { x: 0, y: 0 }, 0);
    const unrelated = growthPosition('300', null, 3);
    expect(Math.hypot(connected.x, connected.y)).toBeLessThan(170);
    expect(Math.hypot(unrelated.x, unrelated.y)).toBeGreaterThan(700);
  });
});
