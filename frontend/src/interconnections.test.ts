import { describe, expect, it } from 'vitest';

import type { GraphEdge } from './domain';
import {
  analyzeInterconnections,
  connectedSelectionHiddenChordKeys,
  connectedSelectionOutlineEdgeKeys,
  connectedSelectionEdgeKeysFor,
  connectedSelectionFor,
  connectedSelectionsFor,
  followEdgeKey,
  reciprocalEdgeKeysWithin,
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
    expect(analysis.selections).toHaveLength(1);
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
    expect(analysis.selections.map((selection) => selection.nodeIds)).toEqual([
      ['A', 'B', 'C'],
      ['A', 'B', 'E'],
    ]);
    expect(analysis.selections.map((selection) => selection.colorIndex)).toEqual([0, 1]);
    expect([...connectedSelectionFor(analysis, new Set(['A']))].sort()).toEqual(['A', 'B', 'C', 'E']);
    expect([...connectedSelectionFor(analysis, new Set(['C']))].sort()).toEqual(['A', 'B', 'C']);
    expect([...connectedSelectionFor(analysis, new Set(['E']))].sort()).toEqual(['A', 'B', 'E']);
    const cEdges = connectedSelectionEdgeKeysFor(analysis, new Set(['C']));
    expect(cEdges.has(followEdgeKey('A', 'C'))).toBe(true);
    expect(cEdges.has(followEdgeKey('A', 'E'))).toBe(false);
    expect(connectedSelectionsFor(analysis, new Set(['C', 'E']), 'union'))
      .toHaveLength(2);
    expect(connectedSelectionsFor(analysis, new Set(['C', 'E']), 'intersection'))
      .toHaveLength(0);
    expect(connectedSelectionsFor(analysis, new Set(['A', 'B']), 'intersection'))
      .toHaveLength(2);
    expect(connectedSelectionsFor(analysis, new Set(['A', 'C']), 'intersection')
      .map((selection) => selection.nodeIds)).toEqual([['A', 'B', 'C']]);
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

  it('closes a mutual view over reciprocal edges between its existing nodes', () => {
    const edges = [
      ...mutual('A', 'B'),
      ...mutual('A', 'C'),
      ...mutual('B', 'C'),
      { followerId: 'C', followedId: 'D' },
    ];
    const closure = reciprocalEdgeKeysWithin(edges, new Set(['A', 'B', 'C']));

    expect(closure).toHaveLength(6);
    expect(closure.has(followEdgeKey('B', 'C'))).toBe(true);
    expect(closure.has(followEdgeKey('C', 'D'))).toBe(false);
  });

  it('uses strength as the minimum fully reciprocal group size', () => {
    const completeFour = [
      ...mutual('A', 'B'),
      ...mutual('A', 'C'),
      ...mutual('A', 'D'),
      ...mutual('B', 'C'),
      ...mutual('B', 'D'),
      ...mutual('C', 'D'),
    ];

    const defaultAnalysis = analyzeInterconnections(completeFour);
    expect(defaultAnalysis.selections).toHaveLength(1);
    expect(defaultAnalysis.selections[0]?.nodeIds).toEqual(['A', 'B', 'C', 'D']);
    expect(analyzeInterconnections(completeFour, 4).selections[0]?.nodeIds).toEqual(['A', 'B', 'C', 'D']);
    expect(analyzeInterconnections(completeFour, 5).selections).toEqual([]);
  });

  it('reduces a reciprocal group to a deterministic Hamiltonian outline', () => {
    const outline = connectedSelectionOutlineEdgeKeys({ nodeIds: ['A', 'B', 'C', 'D'] });

    expect(outline).toHaveLength(8);
    expect(outline.has(followEdgeKey('A', 'B'))).toBe(true);
    expect(outline.has(followEdgeKey('B', 'C'))).toBe(true);
    expect(outline.has(followEdgeKey('C', 'D'))).toBe(true);
    expect(outline.has(followEdgeKey('D', 'A'))).toBe(true);
    expect(outline.has(followEdgeKey('A', 'C'))).toBe(false);
  });

  it('hides outline chords unless another displayed group needs the edge', () => {
    const completeFour = [
      ...mutual('A', 'B'),
      ...mutual('A', 'C'),
      ...mutual('A', 'D'),
      ...mutual('B', 'C'),
      ...mutual('B', 'D'),
      ...mutual('C', 'D'),
    ];
    const primary = analyzeInterconnections(completeFour).selections[0];
    expect(primary).toBeDefined();
    if (!primary) return;

    const hidden = connectedSelectionHiddenChordKeys([primary], new Set([primary.id]));
    expect(hidden.has(followEdgeKey('A', 'C'))).toBe(true);
    expect(hidden.has(followEdgeKey('B', 'D'))).toBe(true);

    const supportingGroup = {
      id: 'A:C:E',
      nodeIds: ['A', 'C', 'E'],
      edgeKeys: new Set([
        ...mutual('A', 'C'),
        ...mutual('A', 'E'),
        ...mutual('C', 'E'),
      ].map((edge) => followEdgeKey(edge.followerId, edge.followedId))),
      colorIndex: 1,
    };
    const protectedHidden = connectedSelectionHiddenChordKeys(
      [primary, supportingGroup],
      new Set([primary.id]),
    );
    expect(protectedHidden.has(followEdgeKey('A', 'C'))).toBe(false);
    expect(protectedHidden.has(followEdgeKey('B', 'D'))).toBe(true);
  });
});
