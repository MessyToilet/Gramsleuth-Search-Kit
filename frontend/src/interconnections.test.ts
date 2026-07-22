import { describe, expect, it } from 'vitest';

import type { GraphEdge } from './domain';
import {
  analyzeInterconnections,
  connectedSelectionEdgeKeysFor,
  connectedSelectionFor,
  followEdgeKey,
} from './interconnections';

function mutual(left: string, right: string): readonly GraphEdge[] {
  return [
    { followerId: left, followedId: right },
    { followerId: right, followedId: left },
  ];
}

describe('reciprocal interconnections', () => {
  it('includes reciprocal triangles and excludes a user connected to only one member', () => {
    const analysis = analyzeInterconnections([
      ...mutual('A', 'B'),
      ...mutual('A', 'C'),
      ...mutual('B', 'C'),
      ...mutual('A', 'D'),
    ]);

    expect([...analysis.nodeIds].sort()).toEqual(['A', 'B', 'C']);
    expect(analysis.edgeKeys.has(followEdgeKey('A', 'B'))).toBe(true);
    expect(analysis.edgeKeys.has(followEdgeKey('A', 'D'))).toBe(false);
    expect([...connectedSelectionFor(analysis, new Set(['A']))].sort()).toEqual(['A', 'B', 'C']);
    expect([...connectedSelectionFor(analysis, new Set(['D']))]).toEqual([]);
  });

  it('supports overlapping Connected Selections through shared nodes', () => {
    const analysis = analyzeInterconnections([
      ...mutual('A', 'B'),
      ...mutual('A', 'C'),
      ...mutual('B', 'C'),
      ...mutual('A', 'E'),
      ...mutual('B', 'E'),
    ]);

    expect([...analysis.nodeIds].sort()).toEqual(['A', 'B', 'C', 'E']);
    expect([...connectedSelectionFor(analysis, new Set(['A']))].sort()).toEqual(['A', 'B', 'C', 'E']);
    expect([...connectedSelectionFor(analysis, new Set(['C']))].sort()).toEqual(['A', 'B', 'C']);
    expect([...connectedSelectionFor(analysis, new Set(['E']))].sort()).toEqual(['A', 'B', 'E']);
    const cEdges = connectedSelectionEdgeKeysFor(analysis, new Set(['C']));
    expect(cEdges.has(followEdgeKey('A', 'C'))).toBe(true);
    expect(cEdges.has(followEdgeKey('A', 'E'))).toBe(false);
  });

  it('does not count one-way relationships as interconnections', () => {
    const analysis = analyzeInterconnections([
      { followerId: 'A', followedId: 'B' },
      { followerId: 'B', followedId: 'C' },
      { followerId: 'C', followedId: 'A' },
    ]);

    expect([...analysis.nodeIds]).toEqual([]);
    expect([...analysis.edgeKeys]).toEqual([]);
  });
});
