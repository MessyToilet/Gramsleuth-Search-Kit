import iterate from 'graphology-layout-forceatlas2/iterate.js';
import type { ForceAtlas2Settings } from 'graphology-layout-forceatlas2';

interface ForceAtlasWorkerRequest {
  readonly generation: number;
  readonly iterations: number;
  readonly settings: ForceAtlas2Settings;
  readonly nodes: Float32Array;
  readonly edges?: Float32Array;
}

interface ForceAtlasWorkerResponse {
  readonly generation: number;
  readonly nodes: Float32Array;
}

interface WorkerScope {
  onmessage: ((event: MessageEvent<ForceAtlasWorkerRequest>) => void) | null;
  postMessage(message: ForceAtlasWorkerResponse, transfer: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
let edgeMatrix: Float32Array | null = null;

scope.onmessage = ({ data }): void => {
  if (data.edges) edgeMatrix = data.edges;
  if (!edgeMatrix) return;

  for (let iteration = 0; iteration < data.iterations; iteration += 1) {
    iterate(data.settings, data.nodes, edgeMatrix);
  }

  scope.postMessage(
    { generation: data.generation, nodes: data.nodes },
    [data.nodes.buffer],
  );
};
