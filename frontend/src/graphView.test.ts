import { describe, expect, it } from 'vitest';

import type { GraphView, User } from './domain';
import { relationshipLayerKey } from './domain';
import {
  recursiveBuildView,
  relationshipLayerView,
  relationshipSubjectsAfterExpansion,
} from './graphView';

function user(id: string, username: string): User {
  return {
    id,
    username,
    name: username,
    metadata: null,
    firstSeenAt: 1,
    lastSeenAt: 1,
    updatedAt: 1,
  };
}

const alice = user('1', 'alice');
const bob = user('2', 'bob');
const carol = user('3', 'carol');
const dave = user('4', 'dave');
const complete: GraphView = {
  users: [alice, bob, carol, dave],
  edges: [
    { followerId: alice.id, followedId: bob.id },
    { followerId: bob.id, followedId: alice.id },
    { followerId: alice.id, followedId: carol.id },
    { followerId: carol.id, followedId: dave.id },
  ],
  subjectIds: [],
  resultIds: [],
  description: 'complete',
};

describe('relationship layer views', () => {
  it('preserves follower and following direction for a subject', () => {
    const following = relationshipLayerView(complete, [alice], 'following');
    const followers = relationshipLayerView(complete, [alice], 'followers');

    expect(following.edges).toEqual([
      {
        followerId: alice.id,
        followedId: bob.id,
        layers: [relationshipLayerKey(alice.id, 'following')],
      },
      {
        followerId: alice.id,
        followedId: carol.id,
        layers: [relationshipLayerKey(alice.id, 'following')],
      },
    ]);
    expect(followers.edges).toEqual([
      {
        followerId: bob.id,
        followedId: alice.id,
        layers: [relationshipLayerKey(alice.id, 'followers')],
      },
    ]);
    expect(following.subjectIds).toEqual([]);
    expect(followers.subjectIds).toEqual([]);
  });

  it('includes both directions only for reciprocal relationships', () => {
    const mutual = relationshipLayerView(complete, [alice], 'mutual');

    expect(mutual.users.map((candidate) => candidate.id)).toEqual([alice.id, bob.id]);
    expect(mutual.edges).toEqual([
      {
        followerId: alice.id,
        followedId: bob.id,
        layers: [relationshipLayerKey(alice.id, 'mutual')],
      },
      {
        followerId: bob.id,
        followedId: alice.id,
        layers: [relationshipLayerKey(alice.id, 'mutual')],
      },
    ]);
  });

  it('promotes only explicitly selected relationship targets to Subjects', () => {
    expect([...relationshipSubjectsAfterExpansion(new Set([alice.id]), [bob.id, carol.id], false)])
      .toEqual([alice.id]);
    expect([...relationshipSubjectsAfterExpansion(new Set([alice.id]), [bob.id, carol.id], true)])
      .toEqual([alice.id, bob.id, carol.id]);
  });

  it('builds breadth-first to the requested depth without making leaf nodes subjects', () => {
    const depthOne = recursiveBuildView(complete, alice, 1);
    const depthTwo = recursiveBuildView(complete, alice, 2);

    expect(depthOne.view.users.map((candidate) => candidate.id)).not.toContain(dave.id);
    expect(depthTwo.view.users.map((candidate) => candidate.id)).toContain(dave.id);
    expect(depthTwo.expandedLayers).toContain(relationshipLayerKey(alice.id, 'following'));
    expect(depthTwo.expandedLayers).not.toContain(relationshipLayerKey(carol.id, 'following'));
    expect(depthTwo.expandedLayers).not.toContain(relationshipLayerKey(dave.id, 'following'));
    expect(depthTwo.view.subjectIds).toEqual([alice.id]);
  });
});
