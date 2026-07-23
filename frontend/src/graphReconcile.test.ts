import { DirectedGraph } from 'graphology';
import { describe, expect, it, vi } from 'vitest';

import { clearGraphAtomically } from './graphReconcile';

describe('graph reconciliation', () => {
  it('clears a large graph with one aggregate event and no per-item drops', () => {
    const graph = new DirectedGraph({ allowSelfLoops: false, multi: false });
    for (let index = 0; index < 1_000; index += 1) {
      graph.addNode(String(index));
      if (index > 0) graph.addDirectedEdge(String(index - 1), String(index));
    }
    const cleared = vi.fn();
    const nodeDropped = vi.fn();
    const edgeDropped = vi.fn();
    graph.on('cleared', cleared);
    graph.on('nodeDropped', nodeDropped);
    graph.on('edgeDropped', edgeDropped);

    expect(clearGraphAtomically(graph)).toBe(true);
    expect(graph.order).toBe(0);
    expect(graph.size).toBe(0);
    expect(cleared).toHaveBeenCalledOnce();
    expect(nodeDropped).not.toHaveBeenCalled();
    expect(edgeDropped).not.toHaveBeenCalled();
  });

  it('does nothing when the graph is already empty', () => {
    const graph = new DirectedGraph({ allowSelfLoops: false, multi: false });
    const cleared = vi.fn();
    graph.on('cleared', cleared);

    expect(clearGraphAtomically(graph)).toBe(false);
    expect(cleared).not.toHaveBeenCalled();
  });
});
