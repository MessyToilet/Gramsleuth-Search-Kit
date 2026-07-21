import { downloadAsPNG } from '@sigma/export-image';
import { DirectedGraph } from 'graphology';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import Sigma from 'sigma';
import { EdgeArrowProgram } from 'sigma/rendering';

import type {
  GraphEdgeAttributes,
  GraphNodeAttributes,
  GraphView,
} from './domain';
import { userLabel } from './domain';
import type { GraphForceSettings } from './layout';
import { forceSettings, graphBuildOrder, growthPosition } from './layout';

const COLORS = {
  subject: '#f2b84b',
  result: '#5ad0b6',
  neighbor: '#91a39d',
  selected: '#fff4d0',
  edge: '#52625e',
  outgoing: '#f2b84b',
  incoming: '#5ad0b6',
};

type AppGraph = DirectedGraph<GraphNodeAttributes, GraphEdgeAttributes>;

interface LayoutController {
  isRunning(): boolean;
  start(): void;
  stop(): void;
  kill(): void;
}

interface Velocity {
  x: number;
  y: number;
}

function createLayoutController(
  graph: AppGraph,
  settings: GraphForceSettings,
): LayoutController {
  const velocities = new Map<string, Velocity>();
  let frameId: number | null = null;
  let running = false;

  const runFrame = (): void => {
    if (!running) return;
    const nodes = graph.nodes();
    const forces = new Map<string, Velocity>();
    for (const node of nodes) forces.set(node, { x: 0, y: 0 });

    for (let leftIndex = 0; leftIndex < nodes.length; leftIndex += 1) {
      const left = nodes[leftIndex];
      if (!left) continue;
      const leftX = graph.getNodeAttribute(left, 'x');
      const leftY = graph.getNodeAttribute(left, 'y');
      for (let rightIndex = leftIndex + 1; rightIndex < nodes.length; rightIndex += 1) {
        const right = nodes[rightIndex];
        if (!right) continue;
        let dx = graph.getNodeAttribute(right, 'x') - leftX;
        let dy = graph.getNodeAttribute(right, 'y') - leftY;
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
        const leftForce = forces.get(left);
        const rightForce = forces.get(right);
        if (leftForce) {
          leftForce.x -= forceX;
          leftForce.y -= forceY;
        }
        if (rightForce) {
          rightForce.x += forceX;
          rightForce.y += forceY;
        }
      }
    }

    graph.forEachEdge((_edge, _attributes, source, target) => {
      const dx = graph.getNodeAttribute(target, 'x') - graph.getNodeAttribute(source, 'x');
      const dy = graph.getNodeAttribute(target, 'y') - graph.getNodeAttribute(source, 'y');
      const distance = Math.max(1, Math.hypot(dx, dy));
      const magnitude = (distance - settings.springLength) * settings.springStrength;
      const forceX = (dx / distance) * magnitude;
      const forceY = (dy / distance) * magnitude;
      const sourceForce = forces.get(source);
      const targetForce = forces.get(target);
      if (sourceForce) {
        sourceForce.x += forceX;
        sourceForce.y += forceY;
      }
      if (targetForce) {
        targetForce.x -= forceX;
        targetForce.y -= forceY;
      }
    });

    graph.updateEachNodeAttributes((node, attributes) => {
      const previous = velocities.get(node) ?? { x: 0, y: 0 };
      const force = forces.get(node) ?? { x: 0, y: 0 };
      let velocityX = (previous.x + force.x) * settings.damping;
      let velocityY = (previous.y + force.y) * settings.damping;
      const speed = Math.hypot(velocityX, velocityY);
      if (speed > settings.maxMove) {
        velocityX = (velocityX / speed) * settings.maxMove;
        velocityY = (velocityY / speed) * settings.maxMove;
      }
      velocities.set(node, { x: velocityX, y: velocityY });
      return {
        ...attributes,
        x: attributes.x + velocityX,
        y: attributes.y + velocityY,
      };
    }, { attributes: ['x', 'y'] });

    for (const node of velocities.keys()) {
      if (!graph.hasNode(node)) velocities.delete(node);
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
      velocities.clear();
    },
  };
}

export interface GraphCanvasHandle {
  zoomIn(): void;
  zoomOut(): void;
  fit(): void;
  center(): void;
  focusNode(nodeId: string): void;
  restartLayout(): void;
  exportPng(): Promise<void>;
}

interface GraphCanvasProps {
  readonly view: GraphView;
  readonly selectedId: string | null;
  readonly dispersion: number;
  readonly nodeScale: number;
  readonly edgeScale: number;
  readonly layoutPaused: boolean;
  readonly onSelect: (nodeId: string | null) => void;
  readonly onLayoutStateChange: (running: boolean) => void;
  readonly onBuildProgress: (renderedNodeCount: number) => void;
}

function roleFor(view: GraphView, id: string): GraphNodeAttributes['role'] {
  if (view.subjectIds.includes(id)) return 'subject';
  if (view.resultIds?.includes(id)) return 'result';
  return 'neighbor';
}

function baseSize(role: GraphNodeAttributes['role']): number {
  if (role === 'subject') return 11;
  if (role === 'result') return 8;
  return 6;
}

function edgeKey(followerId: string, followedId: string): string {
  return `follow:${followerId}:${followedId}`;
}

function fitCamera(
  renderer: Sigma<GraphNodeAttributes, GraphEdgeAttributes>,
  graph: AppGraph,
): void {
  if (graph.order === 0) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  graph.forEachNode((_node, attributes) => {
    minX = Math.min(minX, attributes.x);
    maxX = Math.max(maxX, attributes.x);
    minY = Math.min(minY, attributes.y);
    maxY = Math.max(maxY, attributes.y);
  });
  const dimensions = renderer.getDimensions();
  const availableWidth = Math.max(1, dimensions.width - 96);
  const availableHeight = Math.max(1, dimensions.height - 96);
  const ratio = Math.max(
    (maxX - minX) / availableWidth,
    (maxY - minY) / availableHeight,
    0.03,
  );
  void renderer.getCamera().animate(
    { x: 0.5, y: 0.5, angle: 0, ratio },
    { duration: 260 },
  );
}

export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas(
  {
    view,
    selectedId,
    dispersion,
    nodeScale,
    edgeScale,
    layoutPaused,
    onSelect,
    onLayoutStateChange,
    onBuildProgress,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<AppGraph>(new DirectedGraph({ allowSelfLoops: false, multi: false }));
  const rendererRef = useRef<Sigma<GraphNodeAttributes, GraphEdgeAttributes> | null>(null);
  const layoutRef = useRef<LayoutController | null>(null);
  const selectedRef = useRef<string | null>(selectedId);
  const pausedRef = useRef(layoutPaused);
  const restartLayoutRef = useRef<() => void>(() => undefined);
  const settleTimerRef = useRef<number | undefined>(undefined);
  const buildTimerRef = useRef<number | undefined>(undefined);
  const buildingRef = useRef(false);
  const dispersionRef = useRef(dispersion);
  const nodeScaleRef = useRef(nodeScale);
  const edgeScaleRef = useRef(edgeScale);

  selectedRef.current = selectedId;
  pausedRef.current = layoutPaused;

  nodeScaleRef.current = nodeScale;
  edgeScaleRef.current = edgeScale;

  const rebuildLayout = (monitor = true): void => {
    window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = undefined;
    layoutRef.current?.kill();
    layoutRef.current = null;
    const graph = graphRef.current;
    if (graph.order < 2 || pausedRef.current) {
      onLayoutStateChange(false);
      return;
    }

    const layout = createLayoutController(graph, forceSettings(graph.order, dispersion));
    layoutRef.current = layout;
    onLayoutStateChange(true);
    layout.start();

    if (!monitor) return;

    let previousPositions = new Map<string, { x: number; y: number }>();
    graph.forEachNode((node, attributes) => {
      previousPositions.set(node, { x: attributes.x, y: attributes.y });
    });
    let stableSamples = 0;
    const startedAt = performance.now();
    const monitorSettlement = (): void => {
      if (layoutRef.current !== layout || !layout.isRunning()) return;
      let totalMovement = 0;
      let measuredNodes = 0;
      const nextPositions = new Map<string, { x: number; y: number }>();
      graph.forEachNode((node, attributes) => {
        const next = { x: attributes.x, y: attributes.y };
        const previous = previousPositions.get(node);
        if (previous) {
          totalMovement += Math.hypot(next.x - previous.x, next.y - previous.y);
          measuredNodes += 1;
        }
        nextPositions.set(node, next);
      });
      previousPositions = nextPositions;
      const averageMovement = measuredNodes > 0 ? totalMovement / measuredNodes : 0;
      stableSamples = averageMovement < 0.003 ? stableSamples + 1 : 0;

      if (stableSamples >= 6 || performance.now() - startedAt >= 5000) {
        layout.stop();
        if (layoutRef.current === layout) onLayoutStateChange(false);
        settleTimerRef.current = undefined;
        return;
      }
      settleTimerRef.current = window.setTimeout(monitorSettlement, 120);
    };
    settleTimerRef.current = window.setTimeout(monitorSettlement, 120);
  };
  restartLayoutRef.current = () => rebuildLayout(!buildingRef.current);

  useImperativeHandle(ref, () => ({
    zoomIn: () => { void rendererRef.current?.getCamera().animatedZoom({ duration: 180 }); },
    zoomOut: () => { void rendererRef.current?.getCamera().animatedUnzoom({ duration: 180 }); },
    fit: () => {
      const renderer = rendererRef.current;
      if (renderer) fitCamera(renderer, graphRef.current);
    },
    center: () => {
      const renderer = rendererRef.current;
      const camera = renderer?.getCamera();
      if (!renderer || !camera) return;
      const selected = selectedRef.current;
      const position = selected && graphRef.current.hasNode(selected)
        ? renderer.getNodeDisplayData(selected)
        : null;
      void camera.animate(
        {
          x: position?.x ?? 0.5,
          y: position?.y ?? 0.5,
          angle: 0,
          ratio: camera.getState().ratio,
        },
        { duration: 220 },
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
    const renderer = new Sigma<GraphNodeAttributes, GraphEdgeAttributes>(graph, container, {
      defaultEdgeType: 'arrow',
      edgeProgramClasses: { arrow: EdgeArrowProgram as never },
      enableCameraRotation: false,
      minCameraRatio: 0.03,
      labelFont: 'Inter, ui-sans-serif, system-ui, sans-serif',
      labelWeight: '600',
      labelSize: 12,
      labelColor: { color: '#dbe8e3' },
      labelRenderedSizeThreshold: 8,
      hideLabelsOnMove: true,
      stagePadding: 48,
      autoRescale: false,
      autoCenter: true,
      nodeReducer: (node, data) => {
        const active = selectedRef.current;
        if (!active) return data;
        if (node === active) {
          return { ...data, color: COLORS.selected, size: data.size * 1.35, highlighted: true, zIndex: 2 };
        }
        if (graph.areNeighbors(node, active)) return { ...data, zIndex: 1 };
        return { ...data, color: '#45534f', label: '', zIndex: 0 };
      },
      edgeReducer: (edge, data) => {
        const active = selectedRef.current;
        if (!active) return data;
        const source = graph.source(edge);
        const target = graph.target(edge);
        if (source === active) return { ...data, color: COLORS.outgoing, size: data.size * 1.9, zIndex: 2 };
        if (target === active) return { ...data, color: COLORS.incoming, size: data.size * 1.9, zIndex: 2 };
        return { ...data, color: '#26312e', size: data.size * 0.55, zIndex: 0 };
      },
      zIndex: true,
    });
    rendererRef.current = renderer;

    const onClickNode = ({ node }: { node: string }): void => onSelect(node);
    const onClickStage = (): void => onSelect(null);
    const onEnterNode = (): void => { container.style.cursor = 'pointer'; };
    const onLeaveNode = (): void => { container.style.removeProperty('cursor'); };

    renderer.on('clickNode', onClickNode);
    renderer.on('clickStage', onClickStage);
    renderer.on('enterNode', onEnterNode);
    renderer.on('leaveNode', onLeaveNode);

    return () => {
      window.clearTimeout(buildTimerRef.current);
      buildTimerRef.current = undefined;
      buildingRef.current = false;
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = undefined;
      layoutRef.current?.kill();
      layoutRef.current = null;
      renderer.kill();
      rendererRef.current = null;
    };
  }, [onLayoutStateChange, onSelect]);

  useEffect(() => {
    const graph = graphRef.current;
    window.clearTimeout(buildTimerRef.current);
    buildTimerRef.current = undefined;
    window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = undefined;
    layoutRef.current?.kill();
    layoutRef.current = null;
    graph.clear();
    onBuildProgress(0);

    const steps = graphBuildOrder(view, selectedRef.current);
    const incidentEdges = new Map<string, typeof view.edges>();
    for (const edge of view.edges) {
      incidentEdges.set(edge.followerId, [...(incidentEdges.get(edge.followerId) ?? []), edge]);
      incidentEdges.set(edge.followedId, [...(incidentEdges.get(edge.followedId) ?? []), edge]);
    }
    buildingRef.current = steps.length > 0;
    onLayoutStateChange(steps.length > 1 && !pausedRef.current);
    let stepIndex = 0;

    const addNextNode = (): void => {
      const step = steps[stepIndex];
      if (!step) {
        buildingRef.current = false;
        buildTimerRef.current = undefined;
        rebuildLayout(true);
        return;
      }
      const role = roleFor(view, step.user.id);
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
      for (const edge of incidentEdges.get(step.user.id) ?? []) {
        if (!graph.hasNode(edge.followerId) || !graph.hasNode(edge.followedId)) continue;
        const key = edgeKey(edge.followerId, edge.followedId);
        if (graph.hasEdge(key)) continue;
        graph.addDirectedEdgeWithKey(key, edge.followerId, edge.followedId, {
          color: COLORS.edge,
          size: 1.1 * edgeScaleRef.current,
          followerId: edge.followerId,
          followedId: edge.followedId,
          type: 'arrow',
        });
      }
      if (graph.order === 2 && !pausedRef.current) rebuildLayout(false);
      stepIndex += 1;
      onBuildProgress(stepIndex);
      buildTimerRef.current = window.setTimeout(addNextNode, 24);
    };

    addNextNode();
    return () => {
      window.clearTimeout(buildTimerRef.current);
      buildTimerRef.current = undefined;
      buildingRef.current = false;
    };
  }, [view]);

  useEffect(() => {
    graphRef.current.forEachNode((node, attributes) => {
      graphRef.current.setNodeAttribute(node, 'size', baseSize(attributes.role) * nodeScale);
    });
    rendererRef.current?.refresh();
  }, [nodeScale]);

  useEffect(() => {
    graphRef.current.forEachEdge((edge) => {
      graphRef.current.setEdgeAttribute(edge, 'size', 1.1 * edgeScale);
    });
    rendererRef.current?.refresh();
  }, [edgeScale]);

  useEffect(() => {
    if (dispersionRef.current === dispersion) return;
    dispersionRef.current = dispersion;
    rebuildLayout(!buildingRef.current);
  }, [dispersion]);

  useEffect(() => {
    rendererRef.current?.refresh();
  }, [selectedId]);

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
