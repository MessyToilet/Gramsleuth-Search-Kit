import { downloadAsPNG } from '@sigma/export-image';
import { DirectedGraph } from 'graphology';
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import Sigma from 'sigma';
import { drawDiscNodeHover, EdgeArrowProgram, EdgeRectangleProgram } from 'sigma/rendering';
import type { SigmaNodeEventPayload, SigmaStageEventPayload } from 'sigma/types';

import type {
  GraphEdgeAttributes,
  GraphNodeAttributes,
  GraphView,
  InterconnectionMode,
} from './domain';
import { INTERCONNECTIONS_LAYER, relationshipLayerKey, userLabel } from './domain';
import { reciprocalEdgePresentation } from './edgePresentation';
import type { ConnectedSelection, ConnectedSelectionOperator } from './interconnections';
import {
  analyzeInterconnections,
  connectedSelectionColor,
  connectedSelectionHiddenChordKeys,
  connectedSelectionOutlineEdgeKeys,
  connectedSelectionsFor,
  followEdgeKey,
  reciprocalEdgeKeysWithin,
} from './interconnections';
import { clearGraphAtomically } from './graphReconcile';
import type { GraphForceSettings } from './layout';
import {
  collapsePhysicsEdges,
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

const WORKER_LAYOUT_REFRESH_BATCH = 120;
const LAYOUT_CACHE_LIMIT = 8;
const EDGE_LOD_CAMERA_RATIO = 1.2;
const EDGE_BASE_SIZE = 1.35;

const COLORS = {
  subject: '#f2b84b',
  result: '#5ad0b6',
  neighbor: '#91a39d',
  selected: '#fff4d0',
  edge: '#52625e',
  outgoing: '#f2b84b',
  incoming: '#5ad0b6',
  mutual: '#4d9dff',
};

interface SelectionPresentation {
  readonly nodes: ReadonlyMap<string, string>;
  readonly edges: ReadonlyMap<string, string>;
  readonly hiddenEdges: ReadonlySet<string>;
}

function selectionPresentation(
  selections: readonly ConnectedSelection[],
  plainSelectionIds: ReadonlySet<string>,
  outlinedSelectionIds: ReadonlySet<string>,
  customColors: ReadonlyMap<string, string>,
): SelectionPresentation {
  const nodes = new Map<string, string>();
  const edges = new Map<string, string>();
  for (const selection of selections) {
    const outlined = outlinedSelectionIds.has(selection.id);
    const displayedEdges = outlined
      ? connectedSelectionOutlineEdgeKeys(selection)
      : selection.edgeKeys;
    if (plainSelectionIds.has(selection.id)) continue;
    const color = customColors.get(selection.id) ?? connectedSelectionColor(selection.colorIndex);
    for (const node of selection.nodeIds) {
      if (!nodes.has(node)) nodes.set(node, color);
    }
    for (const edge of displayedEdges) {
      if (!edges.has(edge)) edges.set(edge, color);
    }
  }
  return {
    nodes,
    edges,
    hiddenEdges: connectedSelectionHiddenChordKeys(selections, outlinedSelectionIds),
  };
}

type AppGraph = DirectedGraph<GraphNodeAttributes, GraphEdgeAttributes>;

interface LayoutController {
  isRunning(): boolean;
  start(): void;
  stop(): void;
  kill(): void;
  updateTopology?(topology: LayoutTopology): void;
}

interface LayoutTopology {
  readonly key: string;
  readonly nodeIds: ReadonlySet<string>;
  readonly edgeKeys: ReadonlySet<string>;
}

interface PositionCache {
  readonly nodeIds: readonly string[];
  readonly coordinates: Float32Array;
}

interface ExactLayoutBuffers {
  readonly topologyKey: string;
  readonly topologyNodeCount: number;
  readonly topologyEdgeCount: number;
  readonly nodes: readonly string[];
  readonly nodeIndexes: ReadonlyMap<string, number>;
  readonly edgeIndexes: Int32Array;
  readonly connectedPairs: Uint8Array;
  readonly positions: Float32Array;
  readonly velocities: Float32Array;
  readonly forces: Float32Array;
  readonly fixed: Uint8Array;
}

function buildExactLayoutBuffers(
  graph: AppGraph,
  topology: LayoutTopology,
  previous: ExactLayoutBuffers | null,
): ExactLayoutBuffers {
  const nodes = [...topology.nodeIds].filter((node) => graph.hasNode(node));
  const nodeIndexes = new Map(nodes.map((node, index) => [node, index]));
  const positions = new Float32Array(nodes.length * 2);
  const velocities = new Float32Array(nodes.length * 2);
  const forces = new Float32Array(nodes.length * 2);
  const fixed = new Uint8Array(nodes.length);

  nodes.forEach((node, index) => {
    const offset = index * 2;
    const attributes = graph.getNodeAttributes(node);
    positions[offset] = attributes.x;
    positions[offset + 1] = attributes.y;
    fixed[index] = attributes.fixed ? 1 : 0;
    const previousIndex = previous?.nodeIndexes.get(node);
    if (previous && previousIndex !== undefined) {
      velocities[offset] = previous.velocities[previousIndex * 2] ?? 0;
      velocities[offset + 1] = previous.velocities[previousIndex * 2 + 1] ?? 0;
    }
  });

  const connectedPairs = new Uint8Array(nodes.length * nodes.length);
  const edgeIndexes: number[] = [];
  for (const edge of topology.edgeKeys) {
    if (!graph.hasEdge(edge)) continue;
    const sourceIndex = nodeIndexes.get(graph.source(edge));
    const targetIndex = nodeIndexes.get(graph.target(edge));
    if (sourceIndex === undefined || targetIndex === undefined) continue;
    edgeIndexes.push(sourceIndex, targetIndex);
    connectedPairs[sourceIndex * nodes.length + targetIndex] = 1;
    connectedPairs[targetIndex * nodes.length + sourceIndex] = 1;
  }

  return {
    topologyKey: topology.key,
    topologyNodeCount: topology.nodeIds.size,
    topologyEdgeCount: topology.edgeKeys.size,
    nodes,
    nodeIndexes,
    edgeIndexes: Int32Array.from(edgeIndexes),
    connectedPairs,
    positions,
    velocities,
    forces,
    fixed,
  };
}

function exactLayoutBuffersMatch(
  buffers: ExactLayoutBuffers,
  topology: LayoutTopology,
): boolean {
  return buffers.topologyKey === topology.key &&
    buffers.topologyNodeCount === topology.nodeIds.size &&
    buffers.topologyEdgeCount === topology.edgeKeys.size;
}

function createExactLayoutController(
  graph: AppGraph,
  getTopology: () => LayoutTopology,
  settings: GraphForceSettings,
): LayoutController {
  let buffers: ExactLayoutBuffers | null = null;
  let cachedTopology: LayoutTopology | null = null;
  let observedGraphOrder = -1;
  let observedGraphSize = -1;
  let frameId: number | null = null;
  let running = false;

  const runFrame = (): void => {
    if (!running) return;
    if (
      !cachedTopology ||
      observedGraphOrder !== graph.order ||
      observedGraphSize !== graph.size
    ) {
      cachedTopology = getTopology();
      observedGraphOrder = graph.order;
      observedGraphSize = graph.size;
    }
    const topology = cachedTopology;
    if (!buffers || !exactLayoutBuffersMatch(buffers, topology)) {
      buffers = buildExactLayoutBuffers(graph, topology, buffers);
    }
    const {
      nodes,
      nodeIndexes,
      edgeIndexes,
      connectedPairs,
      positions,
      velocities,
      forces,
      fixed,
    } = buffers;
    const nodeCount = nodes.length;
    forces.fill(0);

    for (let leftIndex = 0; leftIndex < nodeCount; leftIndex += 1) {
      const leftOffset = leftIndex * 2;
      const leftX = positions[leftOffset] ?? 0;
      const leftY = positions[leftOffset + 1] ?? 0;
      for (let rightIndex = leftIndex + 1; rightIndex < nodeCount; rightIndex += 1) {
        if (!shouldRepelPair(connectedPairs, nodeCount, leftIndex, rightIndex)) continue;
        const rightOffset = rightIndex * 2;
        let dx = (positions[rightOffset] ?? 0) - leftX;
        let dy = (positions[rightOffset + 1] ?? 0) - leftY;
        let distanceSquared = dx * dx + dy * dy;
        if (distanceSquared < 1) {
          const angle = ((leftIndex + 1) * 2.399963 + rightIndex) % (Math.PI * 2);
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          distanceSquared = 1;
        }
        const distance = Math.sqrt(distanceSquared);
        const magnitude = settings.repulsion / Math.max(distanceSquared, 64);
        const forceX = (dx / distance) * magnitude;
        const forceY = (dy / distance) * magnitude;
        forces[leftOffset] = (forces[leftOffset] ?? 0) - forceX;
        forces[leftOffset + 1] = (forces[leftOffset + 1] ?? 0) - forceY;
        forces[rightOffset] = (forces[rightOffset] ?? 0) + forceX;
        forces[rightOffset + 1] = (forces[rightOffset + 1] ?? 0) + forceY;
      }
    }

    for (let edgeOffset = 0; edgeOffset < edgeIndexes.length; edgeOffset += 2) {
      const sourceIndex = edgeIndexes[edgeOffset];
      const targetIndex = edgeIndexes[edgeOffset + 1];
      if (sourceIndex === undefined || targetIndex === undefined) continue;
      const sourceOffset = sourceIndex * 2;
      const targetOffset = targetIndex * 2;
      const dx = (positions[targetOffset] ?? 0) - (positions[sourceOffset] ?? 0);
      const dy = (positions[targetOffset + 1] ?? 0) - (positions[sourceOffset + 1] ?? 0);
      const distance = Math.max(1, Math.hypot(dx, dy));
      const magnitude = Math.max(0, distance - settings.springLength) * settings.springStrength;
      const forceX = (dx / distance) * magnitude;
      const forceY = (dy / distance) * magnitude;
      forces[sourceOffset] = (forces[sourceOffset] ?? 0) + forceX;
      forces[sourceOffset + 1] = (forces[sourceOffset + 1] ?? 0) + forceY;
      forces[targetOffset] = (forces[targetOffset] ?? 0) - forceX;
      forces[targetOffset + 1] = (forces[targetOffset + 1] ?? 0) - forceY;
    }

    for (let index = 0; index < nodeCount; index += 1) {
      const offset = index * 2;
      if (fixed[index]) {
        velocities[offset] = 0;
        velocities[offset + 1] = 0;
        continue;
      }
      let velocityX = ((velocities[offset] ?? 0) + (forces[offset] ?? 0)) * settings.damping;
      let velocityY = ((velocities[offset + 1] ?? 0) + (forces[offset + 1] ?? 0)) * settings.damping;
      const speed = Math.hypot(velocityX, velocityY);
      if (speed > settings.maxMove) {
        velocityX = (velocityX / speed) * settings.maxMove;
        velocityY = (velocityY / speed) * settings.maxMove;
      }
      velocities[offset] = velocityX;
      velocities[offset + 1] = velocityY;
      positions[offset] = (positions[offset] ?? 0) + velocityX;
      positions[offset + 1] = (positions[offset + 1] ?? 0) + velocityY;
    }

    if (nodeCount === graph.order) {
      graph.updateEachNodeAttributes((node, attributes) => {
        const index = nodeIndexes.get(node);
        if (index === undefined) return attributes;
        const offset = index * 2;
        return {
          ...attributes,
          x: positions[offset] ?? attributes.x,
          y: positions[offset + 1] ?? attributes.y,
        };
      }, { attributes: ['x', 'y'] });
    } else {
      nodes.forEach((node, index) => {
        const offset = index * 2;
        graph.mergeNodeAttributes(node, {
          x: positions[offset] ?? graph.getNodeAttribute(node, 'x'),
          y: positions[offset + 1] ?? graph.getNodeAttribute(node, 'y'),
        });
      });
    }
    frameId = window.requestAnimationFrame(runFrame);
  };

  return {
    isRunning: () => running,
    start: () => {
      if (running) return;
      running = true;
      runFrame();
    },
    stop: () => {
      running = false;
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      frameId = null;
    },
    kill: () => {
      running = false;
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      frameId = null;
      buffers = null;
    },
  };
}

const FORCE_ATLAS_NODE_STRIDE = 10;
const FORCE_ATLAS_EDGE_STRIDE = 3;

interface ForceAtlasMatrices {
  readonly nodeIds: readonly string[];
  readonly nodeIndexes: ReadonlyMap<string, number>;
  readonly nodes: Float32Array;
  readonly edges: Float32Array;
}

interface ForceAtlasWorkerResponse {
  readonly generation: number;
  readonly nodes: Float32Array;
}

function buildForceAtlasMatrices(
  graph: AppGraph,
  topology: LayoutTopology,
  attraction: number,
): ForceAtlasMatrices {
  const nodeIds = [...topology.nodeIds].filter((node) => graph.hasNode(node));
  const nodeIndexes = new Map(nodeIds.map((node, index) => [node, index]));
  const nodes = new Float32Array(nodeIds.length * FORCE_ATLAS_NODE_STRIDE);

  nodeIds.forEach((node, index) => {
    const offset = index * FORCE_ATLAS_NODE_STRIDE;
    const attributes = graph.getNodeAttributes(node);
    nodes[offset] = attributes.x;
    nodes[offset + 1] = attributes.y;
    nodes[offset + 6] = 1;
    nodes[offset + 7] = 1;
    nodes[offset + 8] = attributes.size || 1;
    nodes[offset + 9] = attributes.fixed ? 1 : 0;
  });

  const renderedPairs: Array<readonly [string, string]> = [];
  for (const edge of topology.edgeKeys) {
    if (!graph.hasEdge(edge)) continue;
    const source = graph.source(edge);
    const target = graph.target(edge);
    if (!nodeIndexes.has(source) || !nodeIndexes.has(target)) continue;
    renderedPairs.push([source, target]);
  }
  const physicalEdges = collapsePhysicsEdges(renderedPairs);
  const edges = new Float32Array(physicalEdges.length * FORCE_ATLAS_EDGE_STRIDE);
  const baseWeight = forceAtlasEdgeWeight(attraction);

  physicalEdges.forEach((edge, index) => {
    const sourceIndex = nodeIndexes.get(edge.source);
    const targetIndex = nodeIndexes.get(edge.target);
    if (sourceIndex === undefined || targetIndex === undefined) return;
    const sourceOffset = sourceIndex * FORCE_ATLAS_NODE_STRIDE;
    const targetOffset = targetIndex * FORCE_ATLAS_NODE_STRIDE;
    const weight = baseWeight * edge.multiplicity;
    nodes[sourceOffset + 6] = (nodes[sourceOffset + 6] ?? 1) + weight;
    nodes[targetOffset + 6] = (nodes[targetOffset + 6] ?? 1) + weight;
    const edgeOffset = index * FORCE_ATLAS_EDGE_STRIDE;
    edges[edgeOffset] = sourceOffset;
    edges[edgeOffset + 1] = targetOffset;
    edges[edgeOffset + 2] = weight;
  });

  return { nodeIds, nodeIndexes, nodes, edges };
}

function createWorkerLayoutController(
  graph: AppGraph,
  topology: LayoutTopology,
  dispersion: number,
  attraction: number,
): LayoutController {
  let currentTopology = topology;
  let matrices = buildForceAtlasMatrices(graph, currentTopology, attraction);
  let workerNodeIds = matrices.nodeIds;
  let workerNodeIndexes = matrices.nodeIndexes;
  let nodeMatrix: Float32Array | null = matrices.nodes;
  let edgeMatrix: Float32Array | null = matrices.edges;
  let workerPositions = new Float32Array(workerNodeIds.length * 2);
  let lastSyncedPositions = new Float32Array(workerNodeIds.length * 2);
  let simulationWorker: Worker | null = null;
  let computeTimer: number | undefined;
  let syncTimer: number | undefined;
  let running = false;
  let inFlight = false;
  let generation = 0;
  let mustSendEdges = true;

  const seedPositionBuffers = (): void => {
    workerNodeIds.forEach((node, index) => {
      const attributes = graph.getNodeAttributes(node);
      const offset = index * 2;
      workerPositions[offset] = attributes.x;
      workerPositions[offset + 1] = attributes.y;
      lastSyncedPositions[offset] = attributes.x;
      lastSyncedPositions[offset + 1] = attributes.y;
    });
  };
  seedPositionBuffers();

  const syncPositions = (): number => {
    let totalMovement = 0;
    let measuredNodes = 0;
    workerNodeIds.forEach((node, index) => {
      if (!graph.hasNode(node)) return;
      const offset = index * 2;
      const attributes = graph.getNodeAttributes(node);
      const nextX = workerPositions[offset] ?? attributes.x;
      const nextY = workerPositions[offset + 1] ?? attributes.y;
      const previousX = lastSyncedPositions[offset] ?? nextX;
      const previousY = lastSyncedPositions[offset + 1] ?? nextY;
      lastSyncedPositions[offset] = nextX;
      lastSyncedPositions[offset + 1] = nextY;
      totalMovement += Math.hypot(nextX - previousX, nextY - previousY);
      measuredNodes += 1;
    });

    if (workerNodeIds.length === graph.order) {
      graph.updateEachNodeAttributes((node, attributes) => {
        const index = workerNodeIndexes.get(node);
        if (index === undefined) return attributes;
        const offset = index * 2;
        return {
          ...attributes,
          x: workerPositions[offset] ?? attributes.x,
          y: workerPositions[offset + 1] ?? attributes.y,
        };
      }, { attributes: ['x', 'y'] });
    } else {
      workerNodeIds.forEach((node, index) => {
        if (!graph.hasNode(node)) return;
        const offset = index * 2;
        graph.mergeNodeAttributes(node, {
          x: workerPositions[offset] ?? graph.getNodeAttribute(node, 'x'),
          y: workerPositions[offset + 1] ?? graph.getNodeAttribute(node, 'y'),
        });
      });
    }
    return measuredNodes > 0 ? totalMovement / measuredNodes : 0;
  };

  const scheduleSync = (averageMovement = Number.POSITIVE_INFINITY): void => {
    syncTimer = window.setTimeout(() => {
      syncTimer = undefined;
      if (!running) return;
      scheduleSync(syncPositions());
    }, workerPositionSyncMs(workerNodeIds.length, averageMovement));
  };

  const clearComputeTimer = (): void => {
    window.clearTimeout(computeTimer);
    computeTimer = undefined;
  };

  const terminateSimulationWorker = (): void => {
    clearComputeTimer();
    generation += 1;
    simulationWorker?.terminate();
    simulationWorker = null;
    inFlight = false;
  };

  const captureWorkerPositions = (returnedNodes: Float32Array): void => {
    workerNodeIds.forEach((_node, index) => {
      const matrixOffset = index * FORCE_ATLAS_NODE_STRIDE;
      const positionOffset = index * 2;
      workerPositions[positionOffset] = returnedNodes[matrixOffset] ?? 0;
      workerPositions[positionOffset + 1] = returnedNodes[matrixOffset + 1] ?? 0;
    });
  };

  const ensureSimulationWorker = (): Worker => {
    if (simulationWorker) return simulationWorker;
    const nextWorker = new Worker(new URL('./forceAtlasWorker.ts', import.meta.url), {
      type: 'module',
    });
    nextWorker.onmessage = ({ data }: MessageEvent<ForceAtlasWorkerResponse>): void => {
      if (data.generation !== generation) return;
      inFlight = false;
      nodeMatrix = data.nodes;
      captureWorkerPositions(data.nodes);
      if (!running) return;
      computeTimer = window.setTimeout(
        dispatchIterations,
        forceAtlasPublishDelayMs(workerNodeIds.length),
      );
    };
    simulationWorker = nextWorker;
    return nextWorker;
  };

  const dispatchIterations = (): void => {
    computeTimer = undefined;
    if (!running || inFlight || !nodeMatrix) return;
    const nextWorker = ensureSimulationWorker();
    const transferredNodes = nodeMatrix;
    nodeMatrix = null;
    const request = {
      generation,
      iterations: forceAtlasIterationsPerPublish(workerNodeIds.length),
      settings: forceAtlasSettings(workerNodeIds.length, dispersion),
      nodes: transferredNodes,
      ...(mustSendEdges && edgeMatrix ? { edges: edgeMatrix } : {}),
    };
    const transfers: Transferable[] = [transferredNodes.buffer];
    if (request.edges) {
      transfers.push(request.edges.buffer);
      edgeMatrix = null;
      mustSendEdges = false;
    }
    inFlight = true;
    nextWorker.postMessage(request, transfers);
  };

  const rebuildSimulation = (): void => {
    matrices = buildForceAtlasMatrices(graph, currentTopology, attraction);
    workerNodeIds = matrices.nodeIds;
    workerNodeIndexes = matrices.nodeIndexes;
    nodeMatrix = matrices.nodes;
    edgeMatrix = matrices.edges;
    workerPositions = new Float32Array(workerNodeIds.length * 2);
    lastSyncedPositions = new Float32Array(workerNodeIds.length * 2);
    mustSendEdges = true;
    seedPositionBuffers();
  };

  const updateWorkerTopology = (nextTopology: LayoutTopology): void => {
    if (
      nextTopology.key === currentTopology.key &&
      nextTopology.nodeIds.size === currentTopology.nodeIds.size &&
      nextTopology.edgeKeys.size === currentTopology.edgeKeys.size
    ) return;
    syncPositions();
    terminateSimulationWorker();
    currentTopology = nextTopology;
    rebuildSimulation();
    if (running) dispatchIterations();
  };

  return {
    isRunning: () => running,
    start: () => {
      if (running) return;
      running = true;
      if (!nodeMatrix) rebuildSimulation();
      dispatchIterations();
      scheduleSync();
    },
    stop: () => {
      if (!running) return;
      running = false;
      window.clearTimeout(syncTimer);
      syncTimer = undefined;
      syncPositions();
      terminateSimulationWorker();
      rebuildSimulation();
    },
    kill: () => {
      running = false;
      window.clearTimeout(syncTimer);
      syncTimer = undefined;
      syncPositions();
      terminateSimulationWorker();
      nodeMatrix = null;
      edgeMatrix = null;
    },
    updateTopology: updateWorkerTopology,
  };
}

function createLayoutController(
  graph: AppGraph,
  getTopology: () => LayoutTopology,
  dispersion: number,
  attraction: number,
  dynamicTopology: boolean,
): LayoutController {
  const topology = getTopology();
  return usesWorkerLayout(topology.nodeIds.size)
    ? createWorkerLayoutController(graph, topology, dispersion, attraction)
    : createExactLayoutController(
        graph,
        dynamicTopology ? getTopology : () => topology,
        forceSettings(topology.nodeIds.size, dispersion, attraction),
      );
}

export interface GraphCanvasHandle {
  zoomIn(): void;
  zoomOut(): void;
  fit(): void;
  focusNode(nodeId: string): void;
  restartLayout(): void;
  restoreNodePositions(positions: GraphPositionSnapshot): void;
  exportPng(): Promise<void>;
}

export type GraphPositionSnapshot = readonly (readonly [string, number, number])[];

interface GraphCanvasProps {
  readonly view: GraphView;
  readonly selectedId: string | null;
  readonly selectedIds: ReadonlySet<string>;
  readonly reciprocalSelectionOperator: ConnectedSelectionOperator;
  readonly activeSubjectIds: ReadonlySet<string>;
  readonly mutualSubjectIds: ReadonlySet<string>;
  readonly interconnectionMode: InterconnectionMode;
  readonly interconnectionStrength: number;
  readonly plainInterconnectionIds: ReadonlySet<string>;
  readonly outlinedInterconnectionIds: ReadonlySet<string>;
  readonly reciprocalGroupColors: ReadonlyMap<string, string>;
  readonly colorRegularInterconnections: boolean;
  readonly dispersion: number;
  readonly attraction: number;
  readonly nodeScale: number;
  readonly edgeScale: number;
  readonly usernameTolerance: number;
  readonly cleanNodeIds: ReadonlySet<string> | null;
  readonly layoutPaused: boolean;
  readonly onSelect: (
    nodeId: string | null,
    additive?: boolean,
    operator?: ConnectedSelectionOperator,
  ) => void;
  readonly onLayoutStateChange: (running: boolean) => void;
  readonly onBuildProgress: (renderedNodeCount: number) => void;
  readonly onNodeMoveStart: (positions: GraphPositionSnapshot) => void;
}

function captureNodePositions(graph: AppGraph): GraphPositionSnapshot {
  return graph.nodes().map((node) => [
    node,
    graph.getNodeAttribute(node, 'x'),
    graph.getNodeAttribute(node, 'y'),
  ] as const);
}

function roleFor(
  view: GraphView,
  id: string,
  activeSubjectIds: ReadonlySet<string>,
): GraphNodeAttributes['role'] {
  if (activeSubjectIds.has(id) || view.subjectIds.includes(id)) return 'subject';
  if (view.resultIds?.includes(id)) return 'result';
  return 'neighbor';
}

function baseSize(role: GraphNodeAttributes['role']): number {
  if (role === 'subject') return 11;
  if (role === 'result') return 8;
  return 6;
}

function fitCamera(
  renderer: Sigma<GraphNodeAttributes, GraphEdgeAttributes>,
  graph: AppGraph,
  includedNodes?: ReadonlySet<string>,
): void {
  const nodes = graph.nodes().filter((node) => !includedNodes || includedNodes.has(node));
  if (nodes.length === 0) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let graphMinX = Infinity;
  let graphMaxX = -Infinity;
  let graphMinY = Infinity;
  let graphMaxY = -Infinity;
  graph.forEachNode((_node, attributes) => {
    graphMinX = Math.min(graphMinX, attributes.x);
    graphMaxX = Math.max(graphMaxX, attributes.x);
    graphMinY = Math.min(graphMinY, attributes.y);
    graphMaxY = Math.max(graphMaxY, attributes.y);
  });
  for (const node of nodes) {
    const attributes = graph.getNodeAttributes(node);
    minX = Math.min(minX, attributes.x);
    maxX = Math.max(maxX, attributes.x);
    minY = Math.min(minY, attributes.y);
    maxY = Math.max(maxY, attributes.y);
  }
  const graphSpan = Math.max(graphMaxX - graphMinX, graphMaxY - graphMinY, 1);
  const centerX = 0.5 + ((minX + maxX) / 2 - (graphMinX + graphMaxX) / 2) / graphSpan;
  const centerY = 0.5 + ((minY + maxY) / 2 - (graphMinY + graphMaxY) / 2) / graphSpan;
  const dimensions = renderer.getDimensions();
  const availableWidth = Math.max(1, dimensions.width - 96);
  const availableHeight = Math.max(1, dimensions.height - 96);
  const ratio = Math.max(
    (maxX - minX) / availableWidth,
    (maxY - minY) / availableHeight,
    0.03,
  );
  void renderer.getCamera().animate(
    { x: centerX, y: centerY, angle: 0, ratio },
    { duration: 260 },
  );
}

export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas(
  {
    view,
    selectedId,
    selectedIds,
    reciprocalSelectionOperator,
    activeSubjectIds,
    mutualSubjectIds,
    interconnectionMode,
    interconnectionStrength,
    plainInterconnectionIds,
    outlinedInterconnectionIds,
    reciprocalGroupColors,
    colorRegularInterconnections,
    dispersion,
    attraction,
    nodeScale,
    edgeScale,
    usernameTolerance,
    cleanNodeIds,
    layoutPaused,
    onSelect,
    onLayoutStateChange,
    onBuildProgress,
    onNodeMoveStart,
  },
  ref,
) {
  const cleanMode = cleanNodeIds !== null;
  const containerRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<AppGraph>(new DirectedGraph({ allowSelfLoops: false, multi: false }));
  const rendererRef = useRef<Sigma<GraphNodeAttributes, GraphEdgeAttributes> | null>(null);
  const layoutRef = useRef<LayoutController | null>(null);
  const selectedRef = useRef<string | null>(selectedId);
  const selectedIdsRef = useRef<ReadonlySet<string>>(selectedIds);
  const reciprocalSelectionOperatorRef = useRef<ConnectedSelectionOperator>(
    reciprocalSelectionOperator,
  );
  const interconnectionModeRef = useRef<InterconnectionMode>(interconnectionMode);
  const interconnectionStrengthRef = useRef(interconnectionStrength);
  const cleanModeRef = useRef(cleanMode);
  const pausedRef = useRef(layoutPaused);
  const restartLayoutRef = useRef<() => void>(() => undefined);
  const settleTimerRef = useRef<number | undefined>(undefined);
  const buildTimerRef = useRef<number | undefined>(undefined);
  const buildingRef = useRef(false);
  const dispersionRef = useRef(dispersion);
  const attractionRef = useRef(attraction);
  const nodeScaleRef = useRef(nodeScale);
  const edgeScaleRef = useRef(edgeScale);
  const simplifiedEdgesRef = useRef(false);
  const layoutCacheRef = useRef<Map<string, PositionCache>>(new Map());
  const activeLayoutKeyRef = useRef<string | null>(null);
  const activeLayoutNodeIdsRef = useRef<ReadonlySet<string>>(new Set());
  const interconnectionAnalysis = useMemo(
    () => analyzeInterconnections(view.edges, interconnectionStrength),
    [interconnectionStrength, view.edges],
  );
  const allSelectionPresentation = useMemo(
    () => selectionPresentation(
      interconnectionAnalysis.selections,
      plainInterconnectionIds,
      outlinedInterconnectionIds,
      reciprocalGroupColors,
    ),
    [interconnectionAnalysis, outlinedInterconnectionIds, plainInterconnectionIds, reciprocalGroupColors],
  );
  const highlightedSelections = useMemo(
    () => connectedSelectionsFor(
      interconnectionAnalysis,
      selectedIds,
      reciprocalSelectionOperator,
    ),
    [interconnectionAnalysis, reciprocalSelectionOperator, selectedIds],
  );
  const highlightedSelectionPresentation = useMemo(
    () => selectionPresentation(
      highlightedSelections,
      plainInterconnectionIds,
      outlinedInterconnectionIds,
      reciprocalGroupColors,
    ),
    [highlightedSelections, outlinedInterconnectionIds, plainInterconnectionIds, reciprocalGroupColors],
  );
  const hiddenOutlineEdges = useMemo(
    () => interconnectionMode === 'none' && !cleanMode
      ? new Set<string>()
      : allSelectionPresentation.hiddenEdges,
    [allSelectionPresentation.hiddenEdges, cleanMode, interconnectionMode],
  );
  const mutualFilter = useMemo(() => {
    const layerKeys = new Set([...mutualSubjectIds].map((subjectId) =>
      relationshipLayerKey(subjectId, 'mutual')));
    const nodeIds = new Set<string>();
    const edgeKeys = new Set<string>();
    if (layerKeys.size > 0) {
      for (const edge of view.edges) {
        if (!(edge.layers ?? []).some((layer) => layerKeys.has(layer))) continue;
        edgeKeys.add(followEdgeKey(edge.followerId, edge.followedId));
        nodeIds.add(edge.followerId);
        nodeIds.add(edge.followedId);
      }
      for (const edgeKey of reciprocalEdgeKeysWithin(view.edges, nodeIds)) {
        edgeKeys.add(edgeKey);
      }
    }
    return { active: layerKeys.size > 0, nodeIds, edgeKeys };
  }, [mutualSubjectIds, view.edges]);
  const baseLayoutModeKey = cleanMode
    ? `clean:${[...cleanNodeIds].sort().join(',')}`
    : interconnectionMode === 'only'
      ? `only:${interconnectionStrength}`
      : interconnectionMode;
  const layoutModeKey = mutualFilter.active
    ? `mutual:${[...mutualSubjectIds].sort().join(',')}|${baseLayoutModeKey}`
    : baseLayoutModeKey;
  const interconnectionAnalysisRef = useRef(interconnectionAnalysis);
  const allSelectionPresentationRef = useRef(allSelectionPresentation);
  const highlightedSelectionPresentationRef = useRef(highlightedSelectionPresentation);
  const hiddenOutlineEdgesRef = useRef<ReadonlySet<string>>(hiddenOutlineEdges);
  const cleanNodeIdsRef = useRef<ReadonlySet<string>>(cleanNodeIds ?? new Set());
  const mutualFilterRef = useRef(mutualFilter);
  const colorRegularInterconnectionsRef = useRef(colorRegularInterconnections);

  selectedRef.current = selectedId;
  selectedIdsRef.current = selectedIds;
  reciprocalSelectionOperatorRef.current = reciprocalSelectionOperator;
  interconnectionModeRef.current = interconnectionMode;
  interconnectionStrengthRef.current = interconnectionStrength;
  cleanModeRef.current = cleanMode;
  pausedRef.current = layoutPaused;
  interconnectionAnalysisRef.current = interconnectionAnalysis;
  allSelectionPresentationRef.current = allSelectionPresentation;
  highlightedSelectionPresentationRef.current = highlightedSelectionPresentation;
  hiddenOutlineEdgesRef.current = hiddenOutlineEdges;
  cleanNodeIdsRef.current = cleanNodeIds ?? new Set();
  mutualFilterRef.current = mutualFilter;
  colorRegularInterconnectionsRef.current = colorRegularInterconnections;

  nodeScaleRef.current = nodeScale;
  edgeScaleRef.current = edgeScale;

  const resolveLayoutTopology = (): LayoutTopology => {
    const graph = graphRef.current;
    const analysis = interconnectionAnalysisRef.current;
    const mode = cleanModeRef.current ? 'regular' : interconnectionModeRef.current;
    const nodeIds = cleanModeRef.current
      ? new Set([...cleanNodeIdsRef.current].filter((node) => graph.hasNode(node)))
      : mode === 'only'
        ? new Set([...analysis.nodeIds].filter((node) => graph.hasNode(node)))
        : new Set(graph.nodes());
    const mutual = mutualFilterRef.current;
    if (mutual.active) {
      for (const node of nodeIds) {
        if (!mutual.nodeIds.has(node)) nodeIds.delete(node);
      }
    }
    const edgeKeys = new Set<string>();
    graph.forEachEdge((edge, attributes, source, target) => {
      if (!nodeIds.has(source) || !nodeIds.has(target)) return;
      if (mutual.active && !mutual.edgeKeys.has(edge)) return;
      const layers = attributes.layers ?? [];
      const regularConnection = mutual.active || layers.length === 0 || layers.some(
        (layer) => layer !== INTERCONNECTIONS_LAYER,
      );
      if (mode === 'only' && !analysis.edgeKeys.has(edge)) return;
      if (mode === 'none' && !regularConnection) return;
      edgeKeys.add(edge);
    });
    const baseKey = cleanModeRef.current
      ? `clean:${[...nodeIds].sort().join(',')}`
      : mode === 'only'
        ? `only:${interconnectionStrengthRef.current}`
        : mode;
    const key = mutual.active
      ? `mutual:${[...mutual.nodeIds].sort().join(',')}|${baseKey}`
      : baseKey;
    return { key, nodeIds, edgeKeys };
  };

  const rememberLayoutPositions = (key: string, nodeIds: ReadonlySet<string>): void => {
    const graph = graphRef.current;
    const cachedNodeIds: string[] = [];
    const coordinates: number[] = [];
    for (const node of nodeIds) {
      if (!graph.hasNode(node)) continue;
      cachedNodeIds.push(node);
      coordinates.push(
        graph.getNodeAttribute(node, 'x'),
        graph.getNodeAttribute(node, 'y'),
      );
    }
    const cache = layoutCacheRef.current;
    cache.delete(key);
    cache.set(key, {
      nodeIds: cachedNodeIds,
      coordinates: Float32Array.from(coordinates),
    });
    while (cache.size > LAYOUT_CACHE_LIMIT) {
      const oldest = cache.keys().next().value as string | undefined;
      if (!oldest) break;
      cache.delete(oldest);
    }
  };

  const restoreLayoutPositions = (key: string): boolean => {
    const cached = layoutCacheRef.current.get(key);
    if (!cached) return false;
    const graph = graphRef.current;
    if (cached.nodeIds.length === graph.order) {
      const indexes = new Map(cached.nodeIds.map((node, index) => [node, index]));
      graph.updateEachNodeAttributes((node, attributes) => {
        const index = indexes.get(node);
        return index === undefined ? attributes : {
          ...attributes,
          x: cached.coordinates[index * 2] ?? attributes.x,
          y: cached.coordinates[index * 2 + 1] ?? attributes.y,
        };
      }, { attributes: ['x', 'y'] });
      return true;
    }
    cached.nodeIds.forEach((node, index) => {
      if (!graph.hasNode(node)) return;
      graph.mergeNodeAttributes(node, {
        x: cached.coordinates[index * 2] ?? graph.getNodeAttribute(node, 'x'),
        y: cached.coordinates[index * 2 + 1] ?? graph.getNodeAttribute(node, 'y'),
      });
    });
    return true;
  };

  const monitorLayoutSettlement = (
    layout: LayoutController,
    topology: LayoutTopology,
  ): void => {
    window.clearTimeout(settleTimerRef.current);
    let previousPositions = new Map<string, { x: number; y: number }>();
    for (const node of topology.nodeIds) {
      if (!graphRef.current.hasNode(node)) continue;
      const attributes = graphRef.current.getNodeAttributes(node);
      previousPositions.set(node, { x: attributes.x, y: attributes.y });
    }
    let stableSamples = 0;
    const startedAt = performance.now();
    const monitorSettlement = (): void => {
      if (layoutRef.current !== layout || !layout.isRunning()) {
        settleTimerRef.current = undefined;
        return;
      }
      let totalMovement = 0;
      let measuredNodes = 0;
      const nextPositions = new Map<string, { x: number; y: number }>();
      for (const node of topology.nodeIds) {
        if (!graphRef.current.hasNode(node)) continue;
        const attributes = graphRef.current.getNodeAttributes(node);
        const next = { x: attributes.x, y: attributes.y };
        const previous = previousPositions.get(node);
        if (previous) {
          totalMovement += Math.hypot(next.x - previous.x, next.y - previous.y);
          measuredNodes += 1;
        }
        nextPositions.set(node, next);
      }
      previousPositions = nextPositions;
      const averageMovement = measuredNodes > 0 ? totalMovement / measuredNodes : 0;
      stableSamples = averageMovement < 0.003 ? stableSamples + 1 : 0;

      if (stableSamples >= 6 || performance.now() - startedAt >= 5000) {
        layout.stop();
        if (layoutRef.current === layout) {
          rememberLayoutPositions(topology.key, topology.nodeIds);
          onLayoutStateChange(false);
        }
        settleTimerRef.current = undefined;
        return;
      }
      settleTimerRef.current = window.setTimeout(monitorSettlement, 120);
    };
    settleTimerRef.current = window.setTimeout(monitorSettlement, 120);
  };

  const rebuildLayout = (monitor = true, reuseCached = false): void => {
    window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = undefined;
    layoutRef.current?.kill();
    layoutRef.current = null;
    const graph = graphRef.current;
    const previousKey = activeLayoutKeyRef.current;
    if (previousKey) {
      rememberLayoutPositions(previousKey, activeLayoutNodeIdsRef.current);
    }
    const topology = resolveLayoutTopology();
    const restored = previousKey !== topology.key && reuseCached
      ? restoreLayoutPositions(topology.key)
      : false;
    activeLayoutKeyRef.current = topology.key;
    activeLayoutNodeIdsRef.current = topology.nodeIds;
    if (topology.nodeIds.size < 2 || pausedRef.current || restored) {
      onLayoutStateChange(false);
      rendererRef.current?.refresh();
      return;
    }

    const layout = createLayoutController(
      graph,
      resolveLayoutTopology,
      dispersionRef.current,
      attractionRef.current,
      buildingRef.current,
    );
    layoutRef.current = layout;
    onLayoutStateChange(true);
    layout.start();

    if (!monitor) return;
    monitorLayoutSettlement(layout, topology);
  };
  restartLayoutRef.current = () => rebuildLayout(!buildingRef.current);

  useImperativeHandle(ref, () => ({
    zoomIn: () => { void rendererRef.current?.getCamera().animatedZoom({ duration: 180 }); },
    zoomOut: () => { void rendererRef.current?.getCamera().animatedUnzoom({ duration: 180 }); },
    fit: () => {
      const renderer = rendererRef.current;
      if (!renderer) return;
      const topology = resolveLayoutTopology();
      fitCamera(
        renderer,
        graphRef.current,
        topology.nodeIds.size < graphRef.current.order ? topology.nodeIds : undefined,
      );
    },
    focusNode: (nodeId: string) => {
      const renderer = rendererRef.current;
      if (!renderer || !graphRef.current.hasNode(nodeId)) return;
      const position = renderer.getNodeDisplayData(nodeId);
      if (!position) return;
      const camera = renderer.getCamera();
      void camera.animate(
        { x: position.x, y: position.y, ratio: Math.min(camera.getState().ratio, 0.35) },
        { duration: 320 },
      );
    },
    restartLayout: () => restartLayoutRef.current(),
    restoreNodePositions: (positions) => {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = undefined;
      layoutRef.current?.kill();
      layoutRef.current = null;
      for (const [node, x, y] of positions) {
        if (!graphRef.current.hasNode(node)) continue;
        graphRef.current.mergeNodeAttributes(node, { x, y });
      }
      layoutCacheRef.current.clear();
      if (activeLayoutKeyRef.current) {
        rememberLayoutPositions(activeLayoutKeyRef.current, activeLayoutNodeIdsRef.current);
      }
      onLayoutStateChange(false);
      rendererRef.current?.refresh();
    },
    exportPng: async () => {
      const renderer = rendererRef.current;
      if (!renderer) return;
      await downloadAsPNG(renderer as unknown as Sigma, {
        fileName: `gramsleuth-graph-${new Date().toISOString().replaceAll(':', '-')}`,
        backgroundColor: '#090d0c',
      });
    },
  }), []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const graph = graphRef.current;
    const edgeIsVisible = (
      edge: string,
      attributes: GraphEdgeAttributes,
      source: string,
      target: string,
    ): boolean => {
      if (hiddenOutlineEdgesRef.current.has(edge)) return false;
      if (mutualFilterRef.current.active && !mutualFilterRef.current.edgeKeys.has(edge)) {
        return false;
      }
      if (cleanModeRef.current && (
        !cleanNodeIdsRef.current.has(source) || !cleanNodeIdsRef.current.has(target)
      )) {
        return false;
      }
      const layers = attributes.layers ?? [];
      const triangleEdge = interconnectionAnalysisRef.current.edgeKeys.has(edge);
      const regularConnection = (
        mutualFilterRef.current.active && mutualFilterRef.current.edgeKeys.has(edge)
      ) || layers.length === 0 || layers.some(
        (layer) => layer !== INTERCONNECTIONS_LAYER,
      );
      const mode = cleanModeRef.current ? 'regular' : interconnectionModeRef.current;
      return !(
        (mode === 'only' && !triangleEdge) ||
        (mode === 'none' && !regularConnection)
      );
    };
    const renderer = new Sigma<GraphNodeAttributes, GraphEdgeAttributes>(graph, container, {
      defaultEdgeType: 'arrow',
      edgeProgramClasses: {
        arrow: EdgeArrowProgram as never,
        line: EdgeRectangleProgram as never,
      },
      minEdgeThickness: 0.6,
      antiAliasingFeather: 1,
      enableCameraRotation: false,
      minCameraRatio: 0.03,
      doubleClickZoomingRatio: 1,
      doubleClickZoomingDuration: 0,
      labelFont: 'Inter, ui-sans-serif, system-ui, sans-serif',
      labelWeight: '600',
      labelSize: 12,
      labelColor: { color: '#000000' },
      labelDensity: 1000,
      defaultDrawNodeLabel: (context, data, settings) => {
        drawDiscNodeHover(context, data, settings);
        context.fillStyle = data.color;
        context.beginPath();
        context.arc(data.x, data.y, data.size, 0, Math.PI * 2);
        context.closePath();
        context.fill();
      },
      labelRenderedSizeThreshold: usernameTolerance,
      hideEdgesOnMove: true,
      hideLabelsOnMove: true,
      stagePadding: 48,
      autoRescale: false,
      autoCenter: true,
      nodeReducer: (node, data) => {
        const mode = cleanModeRef.current ? 'regular' : interconnectionModeRef.current;
        const analysis = interconnectionAnalysisRef.current;
        if (mutualFilterRef.current.active && !mutualFilterRef.current.nodeIds.has(node)) {
          return { ...data, hidden: true };
        }
        if (cleanModeRef.current && !cleanNodeIdsRef.current.has(node)) {
          return { ...data, hidden: true };
        }
        if (mode === 'only' && !analysis.nodeIds.has(node)) {
          return { ...data, hidden: true };
        }
        const highlightedColor = highlightedSelectionPresentationRef.current.nodes.get(node);
        if (mode !== 'none' && highlightedColor !== undefined) {
          return {
            ...data,
            color: data.role === 'subject'
              ? COLORS.subject
              : highlightedColor,
            size: data.size * 1.35,
            zIndex: 3,
          };
        }
        const regularColor = allSelectionPresentationRef.current.nodes.get(node);
        if (
          mode === 'regular' &&
          colorRegularInterconnectionsRef.current &&
          selectedIdsRef.current.size === 0 &&
          regularColor !== undefined
        ) {
          return {
            ...data,
            color: data.role === 'subject'
              ? COLORS.subject
              : regularColor,
            zIndex: 2,
          };
        }
        if (mode === 'only') {
          const hasActiveSelection = selectedIdsRef.current.size > 0;
          const color = allSelectionPresentationRef.current.nodes.get(node);
          return {
            ...data,
            color: data.role === 'subject'
              ? COLORS.subject
              : hasActiveSelection
                ? '#45534f'
                : color === undefined
                  ? COLORS.neighbor
                  : color,
            zIndex: hasActiveSelection || color === undefined ? 0 : 2,
          };
        }
        const activeNodes = selectedIdsRef.current;
        if (activeNodes.size === 0) return data;
        if (activeNodes.has(node)) {
          return {
            ...data,
            color: data.role === 'subject' ? COLORS.subject : COLORS.selected,
            size: data.size * 1.35,
            highlighted: true,
            zIndex: 2,
          };
        }
        if ([...activeNodes].some((active) => graph.hasNode(active) && graph.areNeighbors(node, active))) {
          return { ...data, size: data.size * 1.35, zIndex: 1 };
        }
        return { ...data, color: '#45534f', zIndex: 0 };
      },
      edgeReducer: (edge, data) => {
        const source = graph.source(edge);
        const target = graph.target(edge);
        if (!edgeIsVisible(edge, data, source, target)) return { ...data, hidden: true };
        const reverseEdge = followEdgeKey(target, source);
        const reverseIsVisible = graph.hasEdge(reverseEdge) && edgeIsVisible(
          reverseEdge,
          graph.getEdgeAttributes(reverseEdge),
          target,
          source,
        );
        const presentation = reciprocalEdgePresentation(source, target, reverseIsVisible);
        if (presentation === 'hidden') return { ...data, hidden: true };
        const visibleData: GraphEdgeAttributes = presentation === 'mutual'
          ? { ...data, type: 'line' }
          : data;
        const mode = cleanModeRef.current ? 'regular' : interconnectionModeRef.current;
        const activeNodes = selectedIdsRef.current;
        const highlightedColor = highlightedSelectionPresentationRef.current.edges.get(edge);
        if (mode !== 'none' && highlightedColor !== undefined) {
          return {
            ...visibleData,
            color: highlightedColor,
            size: data.size * 2.2,
            zIndex: 3,
          };
        }
        const regularColor = allSelectionPresentationRef.current.edges.get(edge);
        if (
          mode === 'regular' &&
          colorRegularInterconnectionsRef.current &&
          selectedIdsRef.current.size === 0 &&
          regularColor !== undefined
        ) {
          return {
            ...visibleData,
            color: regularColor,
            size: data.size * 1.7,
            zIndex: 2,
          };
        }
        if (mode === 'only') {
          const hasActiveSelection = selectedIdsRef.current.size > 0;
          const color = allSelectionPresentationRef.current.edges.get(edge);
          return {
            ...visibleData,
            color: hasActiveSelection || color === undefined
              ? '#52625e'
              : color,
            size: data.size * (hasActiveSelection || color === undefined ? 0.7 : 1.7),
            zIndex: hasActiveSelection || color === undefined ? 0 : 2,
          };
        }
        if (activeNodes.size === 0) return visibleData;
        if (reciprocalSelectionOperatorRef.current === 'intersection') {
          return { ...visibleData, color: '#26312e', size: data.size * 0.55, zIndex: 0 };
        }
        if (presentation === 'mutual' && (activeNodes.has(source) || activeNodes.has(target))) {
          return { ...visibleData, color: COLORS.mutual, size: data.size * 1.9, zIndex: 2 };
        }
        if (activeNodes.has(source)) return { ...visibleData, color: COLORS.outgoing, size: data.size * 1.9, zIndex: 2 };
        if (activeNodes.has(target)) return { ...visibleData, color: COLORS.incoming, size: data.size * 1.9, zIndex: 2 };
        return { ...visibleData, color: '#26312e', size: data.size * 0.55, zIndex: 0 };
      },
      zIndex: true,
    });
    rendererRef.current = renderer;
    let draggedNode: string | null = null;
    let dragStartPositions: GraphPositionSnapshot | null = null;
    let nodeMoveRecorded = false;
    let resumeLayoutAfterDrag = false;

    const onClickNode = ({ node, event }: SigmaNodeEventPayload): void => {
      const original = event.original;
      const mouseEvent = original instanceof MouseEvent ? original : null;
      if (mouseEvent?.ctrlKey) {
        onSelect(node, true, 'intersection');
      } else {
        onSelect(node, Boolean(mouseEvent?.shiftKey), 'union');
      }
    };
    const onDownNode = (payload: SigmaNodeEventPayload): void => {
      const original = payload.event.original;
      if (!(original instanceof MouseEvent) || original.button !== 1) return;
      original.preventDefault();
      payload.preventSigmaDefault();
      draggedNode = payload.node;
      dragStartPositions = captureNodePositions(graph);
      nodeMoveRecorded = false;
      resumeLayoutAfterDrag = Boolean(layoutRef.current?.isRunning());
      if (resumeLayoutAfterDrag) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = undefined;
        layoutRef.current?.kill();
        layoutRef.current = null;
        onLayoutStateChange(false);
      }
      container.style.cursor = 'grabbing';
    };
    const onMoveBody = (payload: SigmaStageEventPayload): void => {
      if (!draggedNode || !graph.hasNode(draggedNode)) return;
      const original = payload.event.original;
      if (original instanceof MouseEvent) original.preventDefault();
      payload.preventSigmaDefault();
      if (!nodeMoveRecorded && dragStartPositions) {
        onNodeMoveStart(dragStartPositions);
        nodeMoveRecorded = true;
      }
      const position = renderer.viewportToGraph({
        x: payload.event.x,
        y: payload.event.y,
      });
      graph.mergeNodeAttributes(draggedNode, {
        x: position.x,
        y: position.y,
      });
    };
    const finishNodeDrag = (event: MouseEvent): void => {
      if (event.button !== 1 || !draggedNode) return;
      event.preventDefault();
      draggedNode = null;
      dragStartPositions = null;
      nodeMoveRecorded = false;
      container.style.removeProperty('cursor');
      if (resumeLayoutAfterDrag && !pausedRef.current) {
        rebuildLayout(true);
      } else if (activeLayoutKeyRef.current) {
        rememberLayoutPositions(activeLayoutKeyRef.current, activeLayoutNodeIdsRef.current);
      }
      resumeLayoutAfterDrag = false;
    };
    const onEnterNode = (): void => {
      if (!draggedNode) container.style.cursor = 'pointer';
    };
    const onLeaveNode = (): void => {
      if (!draggedNode) container.style.removeProperty('cursor');
    };
    const camera = renderer.getCamera();
    const updateEdgeDetail = (): void => {
      const simplified = camera.getState().ratio >= EDGE_LOD_CAMERA_RATIO;
      if (simplifiedEdgesRef.current === simplified) return;
      simplifiedEdgesRef.current = simplified;
      graph.updateEachEdgeAttributes((_edge, attributes) => ({
        ...attributes,
        type: simplified ? 'line' : 'arrow',
      }), { attributes: ['type'] });
    };

    renderer.on('clickNode', onClickNode);
    renderer.on('downNode', onDownNode);
    renderer.on('moveBody', onMoveBody);
    renderer.on('enterNode', onEnterNode);
    renderer.on('leaveNode', onLeaveNode);
    camera.on('updated', updateEdgeDetail);
    window.addEventListener('mouseup', finishNodeDrag);
    updateEdgeDetail();

    return () => {
      window.clearTimeout(buildTimerRef.current);
      buildTimerRef.current = undefined;
      buildingRef.current = false;
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = undefined;
      layoutRef.current?.kill();
      layoutRef.current = null;
      window.removeEventListener('mouseup', finishNodeDrag);
      camera.off('updated', updateEdgeDetail);
      renderer.kill();
      rendererRef.current = null;
    };
  }, [onLayoutStateChange, onNodeMoveStart, onSelect]);

  useEffect(() => {
    const graph = graphRef.current;
    window.clearTimeout(buildTimerRef.current);
    buildTimerRef.current = undefined;
    window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = undefined;
    buildingRef.current = false;

    if (view.users.length === 0) {
      layoutRef.current?.kill();
      layoutRef.current = null;
      layoutCacheRef.current.clear();
      activeLayoutKeyRef.current = null;
      activeLayoutNodeIdsRef.current = new Set();
      clearGraphAtomically(graph);
      onBuildProgress(0);
      onLayoutStateChange(false);
      return;
    }

    const desiredNodeIds = new Set(view.users.map((user) => user.id));
    const desiredEdges = new Map(view.edges.map((edge) => [
      followEdgeKey(edge.followerId, edge.followedId),
      edge,
    ]));
    const nodesToRemove = graph.nodes().filter((node) => !desiredNodeIds.has(node));
    const edgesToRemove = graph.edges().filter((edge) => !desiredEdges.has(edge));
    const orderedSteps = graphBuildOrder(view, selectedRef.current);
    const newNodeIds = new Set(orderedSteps
      .filter((step) => !graph.hasNode(step.user.id) || nodesToRemove.includes(step.user.id))
      .map((step) => step.user.id));
    const hasNewEdges = [...desiredEdges.keys()].some((edge) => !graph.hasEdge(edge));
    const topologyChanged = nodesToRemove.length > 0 || edgesToRemove.length > 0 ||
      newNodeIds.size > 0 || hasNewEdges;

    if (topologyChanged) {
      layoutRef.current?.kill();
      layoutRef.current = null;
      layoutCacheRef.current.clear();
      activeLayoutKeyRef.current = null;
      activeLayoutNodeIdsRef.current = new Set();
    }
    for (const node of nodesToRemove) {
      if (graph.hasNode(node)) graph.dropNode(node);
    }
    for (const edge of edgesToRemove) {
      if (graph.hasEdge(edge)) graph.dropEdge(edge);
    }

    for (const user of view.users) {
      if (!graph.hasNode(user.id)) continue;
      const role = roleFor(view, user.id, activeSubjectIds);
      graph.mergeNodeAttributes(user.id, {
        size: baseSize(role) * nodeScaleRef.current,
        color: COLORS[role],
        label: userLabel(user),
        username: user.username,
        name: user.name,
        firstSeenAt: user.firstSeenAt,
        lastSeenAt: user.lastSeenAt,
        updatedAt: user.updatedAt,
        role,
      });
    }

    const syncEdge = (edge: GraphView['edges'][number]): void => {
      if (!graph.hasNode(edge.followerId) || !graph.hasNode(edge.followedId)) return;
      const key = followEdgeKey(edge.followerId, edge.followedId);
      const attributes: GraphEdgeAttributes = {
        color: COLORS.edge,
        size: EDGE_BASE_SIZE * edgeScaleRef.current,
        followerId: edge.followerId,
        followedId: edge.followedId,
        layers: edge.layers ?? [],
        type: simplifiedEdgesRef.current ? 'line' : 'arrow',
      };
      if (graph.hasEdge(key)) graph.replaceEdgeAttributes(key, attributes);
      else graph.addDirectedEdgeWithKey(key, edge.followerId, edge.followedId, attributes);
    };
    for (const edge of view.edges) syncEdge(edge);

    const steps = orderedSteps.filter((step) => !graph.hasNode(step.user.id));
    const incidentEdges = new Map<string, typeof view.edges>();
    for (const edge of view.edges) {
      incidentEdges.set(edge.followerId, [...(incidentEdges.get(edge.followerId) ?? []), edge]);
      incidentEdges.set(edge.followedId, [...(incidentEdges.get(edge.followedId) ?? []), edge]);
    }
    onBuildProgress(graph.order);
    if (steps.length === 0) {
      rendererRef.current?.refresh();
      if (topologyChanged) rebuildLayout(true);
      return;
    }

    buildingRef.current = true;
    onLayoutStateChange(!pausedRef.current && graph.order + steps.length > 1);
    let stepIndex = 0;

    const addNextNode = (): void => {
      const step = steps[stepIndex];
      if (!step) {
        buildingRef.current = false;
        buildTimerRef.current = undefined;
        const activeLayout = layoutRef.current;
        if (!pausedRef.current && usesWorkerLayout(graph.order) && activeLayout?.updateTopology) {
          const topology = resolveLayoutTopology();
          activeLayout.updateTopology(topology);
          activeLayoutKeyRef.current = topology.key;
          activeLayoutNodeIdsRef.current = topology.nodeIds;
          if (!activeLayout.isRunning()) activeLayout.start();
          onLayoutStateChange(true);
          monitorLayoutSettlement(activeLayout, topology);
        } else {
          rebuildLayout(true);
        }
        return;
      }
      const role = roleFor(view, step.user.id, activeSubjectIds);
      const parentPosition = step.parentId && graph.hasNode(step.parentId)
        ? {
            x: graph.getNodeAttribute(step.parentId, 'x'),
            y: graph.getNodeAttribute(step.parentId, 'y'),
          }
        : null;
      const position = growthPosition(step.user.id, parentPosition, step.componentIndex);
      const attributes: GraphNodeAttributes = {
        x: position.x,
        y: position.y,
        size: baseSize(role) * nodeScaleRef.current,
        color: COLORS[role],
        label: userLabel(step.user),
        username: step.user.username,
        name: step.user.name,
        firstSeenAt: step.user.firstSeenAt,
        lastSeenAt: step.user.lastSeenAt,
        updatedAt: step.user.updatedAt,
        role,
        fixed: false,
      };
      graph.addNode(step.user.id, attributes);
      for (const edge of incidentEdges.get(step.user.id) ?? []) syncEdge(edge);
      const shouldStartLayout = graph.order >= 2 && !layoutRef.current?.isRunning();
      const shouldSwitchToWorker = graph.order === EXACT_LAYOUT_NODE_LIMIT + 1;
      const shouldIncrementWorker = (
        usesWorkerLayout(graph.order) &&
        graph.order % WORKER_LAYOUT_REFRESH_BATCH === 0
      );
      if (!pausedRef.current) {
        if (shouldStartLayout || shouldSwitchToWorker) {
          rebuildLayout(false);
        } else if (shouldIncrementWorker) {
          const topology = resolveLayoutTopology();
          const activeLayout = layoutRef.current;
          if (activeLayout?.updateTopology) {
            activeLayout.updateTopology(topology);
            activeLayoutKeyRef.current = topology.key;
            activeLayoutNodeIdsRef.current = topology.nodeIds;
          } else {
            rebuildLayout(false);
          }
        }
      }
      stepIndex += 1;
      onBuildProgress(graph.order);
      buildTimerRef.current = window.setTimeout(addNextNode, 24);
    };

    addNextNode();
    return () => {
      window.clearTimeout(buildTimerRef.current);
      buildTimerRef.current = undefined;
      buildingRef.current = false;
    };
  }, [activeSubjectIds, view]);

  useEffect(() => {
    graphRef.current.forEachNode((node, attributes) => {
      graphRef.current.setNodeAttribute(node, 'size', baseSize(attributes.role) * nodeScale);
    });
    rendererRef.current?.refresh();
  }, [nodeScale]);

  useEffect(() => {
    graphRef.current.forEachEdge((edge) => {
      graphRef.current.setEdgeAttribute(edge, 'size', EDGE_BASE_SIZE * edgeScale);
    });
    rendererRef.current?.refresh();
  }, [edgeScale]);

  useEffect(() => {
    rendererRef.current?.setSetting('labelRenderedSizeThreshold', usernameTolerance);
    rendererRef.current?.refresh();
  }, [usernameTolerance]);

  useEffect(() => {
    if (dispersionRef.current === dispersion) return;
    dispersionRef.current = dispersion;
    layoutCacheRef.current.clear();
    activeLayoutKeyRef.current = null;
    activeLayoutNodeIdsRef.current = new Set();
    rebuildLayout(!buildingRef.current);
  }, [dispersion]);

  useEffect(() => {
    if (attractionRef.current === attraction) return;
    attractionRef.current = attraction;
    layoutCacheRef.current.clear();
    activeLayoutKeyRef.current = null;
    activeLayoutNodeIdsRef.current = new Set();
    rebuildLayout(!buildingRef.current);
  }, [attraction]);

  const previousLayoutModeKeyRef = useRef(layoutModeKey);
  useEffect(() => {
    if (previousLayoutModeKeyRef.current === layoutModeKey) return;
    previousLayoutModeKeyRef.current = layoutModeKey;
    rebuildLayout(!buildingRef.current, true);
  }, [layoutModeKey]);

  useEffect(() => {
    rendererRef.current?.refresh();
  }, [allSelectionPresentation, cleanMode, cleanNodeIds, colorRegularInterconnections, hiddenOutlineEdges, highlightedSelectionPresentation, interconnectionMode, mutualFilter, outlinedInterconnectionIds, plainInterconnectionIds, reciprocalGroupColors, selectedId, selectedIds]);

  useEffect(() => {
    if (layoutPaused) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = undefined;
      layoutRef.current?.stop();
      onLayoutStateChange(false);
    } else {
      restartLayoutRef.current();
    }
  }, [layoutPaused, onLayoutStateChange]);

  return <div ref={containerRef} className="graph-canvas" aria-label="Interactive directed follower graph" />;
});
