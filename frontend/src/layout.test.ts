import { describe, expect, it } from 'vitest';

import { forceAtlasSettings, forceSettings, graphBuildOrder, growthPosition } from './layout';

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
    expect(forceSettings(20, 200).repulsion).toBeGreaterThan(forceSettings(20, 100).repulsion);
    expect(forceSettings(20, 250).repulsion).toBe(forceSettings(20, 200).repulsion);
  });

  it('uses Barnes-Hut worker settings for large views', () => {
    const normal = forceAtlasSettings(5000, 100);
    const dispersed = forceAtlasSettings(5000, 200);
    expect(normal.barnesHutOptimize).toBe(true);
    expect(normal.adjustSizes).toBe(true);
    expect(dispersed.scalingRatio).toBeGreaterThan(normal.scalingRatio ?? 0);
  });

  it('places connected growth near its parent and unrelated components farther away', () => {
    const connected = growthPosition('200', { x: 0, y: 0 }, 0);
    const unrelated = growthPosition('300', null, 3);
    expect(Math.hypot(connected.x, connected.y)).toBeLessThan(170);
    expect(Math.hypot(unrelated.x, unrelated.y)).toBeGreaterThan(700);
  });
});
