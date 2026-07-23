interface ClearableGraph {
  readonly order: number;
  readonly size: number;
  clear(): void;
}

/**
 * Clears a rendered graph with one Graphology `cleared` event instead of a
 * node/edge event storm. Sigma reindexes in response to graph mutations, so
 * repeated `dropNode` calls become prohibitively expensive on large graphs.
 */
export function clearGraphAtomically(graph: ClearableGraph): boolean {
  if (graph.order === 0 && graph.size === 0) return false;
  graph.clear();
  return true;
}
