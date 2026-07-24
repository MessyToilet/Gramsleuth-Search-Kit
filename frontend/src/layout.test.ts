import { describe, expect, it } from 'vitest';

import {
  collapsePhysicsEdges,
  collectionDelta,
  EXACT_LAYOUT_NODE_LIMIT,
  forceAtlasEdgeWeight,
  forceAtlasIterationsPerPublish,
  forceAtlasPublishDelayMs,
  forceAtlasSettings,
  forceSettings,
  graphBuildOrder,
  growthPosition,
  shouldRepelPair,
  usesWorkerLayout,
  workerPositionSyncMs,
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
  it('finds incremental topology additions and removals', () => {
    expect(collectionDelta(['a', 'b'], new Set(['b', 'c']))).toEqual({
      add: ['c'],
      remove: ['a'],
    });
  });

  it('collapses reciprocal arrows to one weighted physics edge', () => {
    expect(collapsePhysicsEdges([
      ['a', 'b'],
      ['b', 'a'],
      ['b', 'c'],
      ['b', 'c'],
    ])).toEqual([
      { source: 'a', target: 'b', multiplicity: 2 },
      { source: 'b', target: 'c', multiplicity: 1 },
    ]);
  });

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
    const connectedPairs = new Uint8Array(3 * 3);
    connectedPairs[0 * 3 + 1] = 1;
    connectedPairs[1 * 3 + 0] = 1;
    expect(shouldRepelPair(connectedPairs, 3, 0, 1)).toBe(false);
    expect(shouldRepelPair(connectedPairs, 3, 1, 0)).toBe(false);
    expect(shouldRepelPair(connectedPairs, 3, 0, 2)).toBe(true);
  });

  it('uses Barnes-Hut worker settings for large views', () => {
    const small = forceAtlasSettings(500, 100);
    const normal = forceAtlasSettings(5000, 100);
    const dispersed = forceAtlasSettings(5000, 300);
    expect(normal.barnesHutOptimize).toBe(true);
    expect(small.adjustSizes).toBe(true);
    expect(normal.adjustSizes).toBe(false);
    expect(normal.barnesHutTheta).toBeGreaterThan(small.barnesHutTheta ?? 0);
    expect(dispersed.scalingRatio).toBeGreaterThan(normal.scalingRatio ?? 0);
  });

  it('batches and paces worker output more aggressively for large views', () => {
    expect(forceAtlasIterationsPerPublish(500)).toBe(1);
    expect(forceAtlasIterationsPerPublish(3_000)).toBe(4);
    expect(forceAtlasIterationsPerPublish(10_000)).toBe(8);
    expect(forceAtlasPublishDelayMs(500)).toBeLessThan(forceAtlasPublishDelayMs(3_000));
    expect(forceAtlasPublishDelayMs(3_000)).toBeLessThan(forceAtlasPublishDelayMs(10_000));
  });

  it('moves medium and large views off the rendering thread', () => {
    expect(usesWorkerLayout(EXACT_LAYOUT_NODE_LIMIT)).toBe(false);
    expect(usesWorkerLayout(EXACT_LAYOUT_NODE_LIMIT + 1)).toBe(true);
  });

  it('reduces worker-to-renderer synchronization as size grows and motion settles', () => {
    expect(workerPositionSyncMs(300)).toBe(80);
    expect(workerPositionSyncMs(2_000)).toBe(180);
    expect(workerPositionSyncMs(10_000)).toBe(250);
    expect(workerPositionSyncMs(2_000, 0.1)).toBe(270);
    expect(workerPositionSyncMs(2_000, 0.001)).toBe(360);
  });

  it('places connected growth near its parent and unrelated components farther away', () => {
    const connected = growthPosition('200', { x: 0, y: 0 }, 0);
    const unrelated = growthPosition('300', null, 3);
    expect(Math.hypot(connected.x, connected.y)).toBeLessThan(170);
    expect(Math.hypot(unrelated.x, unrelated.y)).toBeGreaterThan(700);
  });
});
