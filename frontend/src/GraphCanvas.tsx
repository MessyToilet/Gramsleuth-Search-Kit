import { downloadAsPNG } from '@sigma/export-image';
import { DirectedGraph } from 'graphology';
import ForceSupervisor from 'graphology-layout-force/worker';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import Sigma from 'sigma';
import { EdgeArrowProgram } from 'sigma/rendering';

import type {
  GraphEdgeAttributes,
  GraphNodeAttributes,
  GraphView,
} from './domain';
import { userLabel } from './domain';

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

export interface GraphCanvasHandle {
  zoomIn(): void;
  zoomOut(): void;
  fit(): void;
  restartLayout(): void;
  exportPng(): Promise<void>;
}

interface GraphCanvasProps {
  readonly view: GraphView;
  readonly selectedId: string | null;
  readonly dispersion: number;
  readonly nodeScale: number;
  readonly layoutPaused: boolean;
  readonly onSelect: (nodeId: string | null) => void;
  readonly onLayoutStateChange: (running: boolean) => void;
}

function seededPosition(id: string, subject: boolean): { x: number; y: number } {
  let hash = 2166136261;
  for (const character of id) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  const angle = ((hash >>> 0) / 4294967295) * Math.PI * 2;
  const radius = subject ? 1.5 : 3 + ((hash >>> 8) % 100) / 35;
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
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

export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas(
  {
    view,
    selectedId,
    dispersion,
    nodeScale,
    layoutPaused,
    onSelect,
    onLayoutStateChange,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<AppGraph>(new DirectedGraph({ allowSelfLoops: false, multi: false }));
  const rendererRef = useRef<Sigma<GraphNodeAttributes, GraphEdgeAttributes> | null>(null);
  const layoutRef = useRef<ForceSupervisor<GraphNodeAttributes, GraphEdgeAttributes> | null>(null);
  const selectedRef = useRef<string | null>(selectedId);
  const pausedRef = useRef(layoutPaused);
  const restartLayoutRef = useRef<() => void>(() => undefined);

  selectedRef.current = selectedId;
  pausedRef.current = layoutPaused;

  const rebuildLayout = (): void => {
    layoutRef.current?.kill();
    layoutRef.current = null;
    const graph = graphRef.current;
    if (graph.order < 2 || pausedRef.current) {
      onLayoutStateChange(false);
      return;
    }

    const normalized = Math.max(0, Math.min(100, dispersion)) / 100;
    const repulsion = 0.04 + Math.pow(normalized, 2) * 0.42;
    const layout = new ForceSupervisor<GraphNodeAttributes, GraphEdgeAttributes>(graph, {
      isNodeFixed: 'fixed',
      settings: {
        attraction: 0.00065,
        repulsion,
        gravity: 0.0008,
        inertia: 0.64,
        maxMove: 160,
      },
      onConverged: () => onLayoutStateChange(false),
    });
    layoutRef.current = layout;
    onLayoutStateChange(true);
    layout.start();
  };
  restartLayoutRef.current = rebuildLayout;

  useImperativeHandle(ref, () => ({
    zoomIn: () => { void rendererRef.current?.getCamera().animatedZoom({ duration: 180 }); },
    zoomOut: () => { void rendererRef.current?.getCamera().animatedUnzoom({ duration: 180 }); },
    fit: () => { void rendererRef.current?.getCamera().animatedReset({ duration: 240 }); },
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
      maxCameraRatio: 8,
      labelFont: 'Inter, ui-sans-serif, system-ui, sans-serif',
      labelWeight: '600',
      labelSize: 12,
      labelColor: { color: '#dbe8e3' },
      labelRenderedSizeThreshold: 8,
      hideLabelsOnMove: true,
      stagePadding: 48,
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
        if (source === active) return { ...data, color: COLORS.outgoing, size: 2.1, zIndex: 2 };
        if (target === active) return { ...data, color: COLORS.incoming, size: 2.1, zIndex: 2 };
        return { ...data, color: '#26312e', size: 0.6, zIndex: 0 };
      },
      zIndex: true,
    });
    rendererRef.current = renderer;

    let draggedNode: string | null = null;
    let dragMoved = false;
    let releaseTimer: number | undefined;
    const captor = renderer.getMouseCaptor();

    const onDownNode = ({ node, event }: { node: string; event: { preventSigmaDefault(): void } }): void => {
      draggedNode = node;
      dragMoved = false;
      graph.setNodeAttribute(node, 'fixed', true);
      event.preventSigmaDefault();
    };
    const onMove = (event: { x: number; y: number; preventSigmaDefault(): void; original: MouseEvent | TouchEvent }): void => {
      if (!draggedNode) return;
      dragMoved = true;
      const position = renderer.viewportToGraph({ x: event.x, y: event.y });
      graph.mergeNodeAttributes(draggedNode, { x: position.x, y: position.y });
      renderer.scheduleRefresh();
      event.preventSigmaDefault();
      event.original.preventDefault();
    };
    const onUp = (): void => {
      if (!draggedNode) return;
      const releasedNode = draggedNode;
      draggedNode = null;
      window.clearTimeout(releaseTimer);
      releaseTimer = window.setTimeout(() => {
        if (graph.hasNode(releasedNode)) graph.setNodeAttribute(releasedNode, 'fixed', false);
        restartLayoutRef.current();
      }, 300);
    };
    const onClickNode = ({ node }: { node: string }): void => {
      if (!dragMoved) onSelect(node);
      dragMoved = false;
    };
    const onClickStage = (): void => onSelect(null);

    renderer.on('downNode', onDownNode);
    renderer.on('clickNode', onClickNode);
    renderer.on('clickStage', onClickStage);
    captor.on('mousemovebody', onMove);
    captor.on('mouseup', onUp);

    let rightPanning = false;
    let lastX = 0;
    let lastY = 0;
    let rightPointerId: number | null = null;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 2) return;
      rightPanning = true;
      rightPointerId = event.pointerId;
      lastX = event.clientX;
      lastY = event.clientY;
      container.setPointerCapture(event.pointerId);
      event.preventDefault();
    };
    const onPointerMove = (event: PointerEvent): void => {
      if (!rightPanning || event.pointerId !== rightPointerId) return;
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      const camera = renderer.getCamera();
      const dimensions = renderer.getDimensions();
      camera.updateState((state) => ({
        x: state.x - (dx / Math.max(dimensions.width, 1)) * state.ratio,
        y: state.y - (dy / Math.max(dimensions.height, 1)) * state.ratio,
      }));
      event.preventDefault();
    };
    const stopRightPan = (event: PointerEvent): void => {
      if (event.pointerId !== rightPointerId) return;
      rightPanning = false;
      rightPointerId = null;
      if (container.hasPointerCapture(event.pointerId)) container.releasePointerCapture(event.pointerId);
    };
    const suppressContext = (event: MouseEvent): void => event.preventDefault();

    container.addEventListener('pointerdown', onPointerDown);
    container.addEventListener('pointermove', onPointerMove);
    container.addEventListener('pointerup', stopRightPan);
    container.addEventListener('pointercancel', stopRightPan);
    container.addEventListener('contextmenu', suppressContext);

    return () => {
      window.clearTimeout(releaseTimer);
      layoutRef.current?.kill();
      layoutRef.current = null;
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerup', stopRightPan);
      container.removeEventListener('pointercancel', stopRightPan);
      container.removeEventListener('contextmenu', suppressContext);
      renderer.kill();
      rendererRef.current = null;
    };
  }, [onLayoutStateChange, onSelect]);

  useEffect(() => {
    const graph = graphRef.current;
    const expectedNodes = new Set(view.users.map((user) => user.id));
    const expectedEdges = new Set(view.edges.map((edge) => edgeKey(edge.followerId, edge.followedId)));

    for (const edge of graph.edges()) {
      if (!expectedEdges.has(edge)) graph.dropEdge(edge);
    }
    for (const node of graph.nodes()) {
      if (!expectedNodes.has(node)) graph.dropNode(node);
    }

    for (const user of view.users) {
      const role = roleFor(view, user.id);
      const semanticSize = baseSize(role) * nodeScale;
      const exists = graph.hasNode(user.id);
      const position = exists
        ? {
            x: graph.getNodeAttribute(user.id, 'x'),
            y: graph.getNodeAttribute(user.id, 'y'),
          }
        : seededPosition(user.id, role === 'subject');
      const attributes: GraphNodeAttributes = {
        x: position.x,
        y: position.y,
        size: semanticSize,
        color: COLORS[role],
        label: userLabel(user),
        username: user.username,
        name: user.name,
        firstSeenAt: user.firstSeenAt,
        lastSeenAt: user.lastSeenAt,
        updatedAt: user.updatedAt,
        role,
        fixed: exists ? graph.getNodeAttribute(user.id, 'fixed') : false,
      };
      if (exists) {
        graph.mergeNodeAttributes(user.id, attributes);
      } else {
        graph.addNode(user.id, attributes);
      }
    }

    for (const edge of view.edges) {
      if (!graph.hasNode(edge.followerId) || !graph.hasNode(edge.followedId)) continue;
      const key = edgeKey(edge.followerId, edge.followedId);
      if (!graph.hasEdge(key)) {
        graph.addDirectedEdgeWithKey(key, edge.followerId, edge.followedId, {
          color: COLORS.edge,
          size: 1.1,
          followerId: edge.followerId,
          followedId: edge.followedId,
          type: 'arrow',
        });
      }
    }
    rendererRef.current?.refresh();
    rebuildLayout();
  }, [view, nodeScale, dispersion]);

  useEffect(() => {
    rendererRef.current?.refresh();
  }, [selectedId]);

  useEffect(() => {
    if (layoutPaused) {
      layoutRef.current?.stop();
      onLayoutStateChange(false);
    } else {
      restartLayoutRef.current();
    }
  }, [layoutPaused, onLayoutStateChange]);

  return <div ref={containerRef} className="graph-canvas" aria-label="Interactive directed follower graph" />;
});
