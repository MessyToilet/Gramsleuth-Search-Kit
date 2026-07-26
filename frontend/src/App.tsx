import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  ApiError,
  combineAllGraph,
  getAllGraph,
  getReadiness,
  getUserById,
  getUserByUsername,
  importSnapshot,
  searchUsers,
} from './api';
import type { GraphCanvasHandle, GraphPositionSnapshot } from './GraphCanvas';
import { GraphCanvas } from './GraphCanvas';
import type { GraphView, InterconnectionMode, RelationshipLayerLabel, SnapshotPreview, User } from './domain';
import { INTERCONNECTIONS_LAYER, relationshipLayerKey, userLabel } from './domain';
import {
  emptyGraphView,
  addDisplayedInterconnections,
  mergeGraphViews,
  normalizeGraphView,
  pruneGraphOrphans,
  pruneSetResultView,
  recursiveBuildView,
  relationshipLayerView,
  relationshipSubjectsAfterExpansion,
  removeGraphEdgeLayer,
} from './graphView';
import {
  looksLikeSetExpression,
  moveSuggestionIndex,
  parseSetExpression,
  resolveReferences,
} from './search';
import {
  analyzeInterconnections,
  type ConnectedSelectionOperator,
  connectedSelectionColor,
  connectedSelectionsFor,
} from './interconnections';
import { UserInspector } from './UserInspector';

interface Notice {
  readonly kind: 'success' | 'error' | 'info';
  readonly message: string;
  readonly requestId?: string;
}

interface SnapshotCandidate {
  readonly fileName: string;
  readonly value: SnapshotPreview;
}

interface GraphStateHistoryEntry {
  readonly kind: 'graph-state';
  readonly view: GraphView;
  readonly selectedId: string | null;
  readonly selectedIds: readonly string[];
  readonly reciprocalSelectionOperator: ConnectedSelectionOperator;
  readonly expandedLayers: readonly string[];
  readonly cleanNodeIds: readonly string[] | null;
  readonly plainInterconnectionIds: readonly string[];
  readonly reciprocalGroupNames: readonly (readonly [string, string])[];
  readonly outlinedInterconnectionIds: readonly string[];
  readonly reciprocalGroupColors: readonly (readonly [string, string])[];
  readonly colorRegularInterconnections: boolean;
  readonly interconnectionMode: InterconnectionMode;
  readonly interconnectionStrength: number;
  readonly recursionDepth: number;
  readonly activeLayerSubjectIds: readonly string[];
}

interface NodeMoveHistoryEntry {
  readonly kind: 'node-move';
  readonly positions: GraphPositionSnapshot;
}

type GraphHistoryEntry = GraphStateHistoryEntry | NodeMoveHistoryEntry;

type CommandMode = 'search' | 'build';

const SET_EQUATION_EXAMPLES = [
  'following(@alice) & following(@bob)',
  'followers(@alice) - followers(@bob)',
] as const;

function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (
    target.matches('input, textarea, select, button, [contenteditable="true"]') ||
    Boolean(target.closest('[role="dialog"]'))
  );
}

function isTextEditingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (
    target.matches('input, textarea, select, [contenteditable="true"]') ||
    Boolean(target.closest('[contenteditable="true"]'))
  );
}

function previewCount(value: unknown, key: 'following' | 'followers'): number | null {
  if (typeof value !== 'object' || value === null) return null;
  const section = (value as Record<string, unknown>)[key];
  if (typeof section !== 'object' || section === null) return null;
  const users = (section as Record<string, unknown>).users;
  return Array.isArray(users) ? users.length : null;
}

function previewSubject(value: unknown): string {
  if (typeof value !== 'object' || value === null) return 'Unknown subject';
  const subject = (value as Record<string, unknown>).subject;
  if (typeof subject !== 'object' || subject === null) return 'Unknown subject';
  const record = subject as Record<string, unknown>;
  if (typeof record.username === 'string') return `@${record.username}`;
  if (typeof record.name === 'string') return record.name;
  return typeof record.id === 'string' ? record.id : 'Unknown subject';
}

function uniqueUsers(users: readonly User[]): readonly User[] {
  return [...new Map(users.map((user) => [user.id, user])).values()];
}

function relationshipIsVisible(
  subjectId: string,
  label: RelationshipLayerLabel,
  expandedLayers: ReadonlySet<string>,
): boolean {
  return expandedLayers.has(relationshipLayerKey(subjectId, label));
}

function relationshipSelectionState(
  users: readonly User[],
  label: RelationshipLayerLabel,
  expandedLayers: ReadonlySet<string>,
): 'active' | 'partial' | '' {
  if (users.length === 0) return '';
  const visibleCount = users.filter((user) => relationshipIsVisible(user.id, label, expandedLayers)).length;
  if (visibleCount === users.length) return 'active';
  return visibleCount > 0 ? 'partial' : '';
}

function relationshipSubjectFromLayer(layer: string): string | null {
  const match = /^relationship:([^:]+):(followers|following|mutual)$/.exec(layer);
  return match?.[1] ?? null;
}

function cleanScopeForSelection(
  view: GraphView,
  selectedIds: ReadonlySet<string>,
  interconnectionStrength: number,
  currentScope: ReadonlySet<string> | null,
  operator: ConnectedSelectionOperator = 'union',
): ReadonlySet<string> {
  const availableIds = currentScope ?? new Set(view.users.map((user) => user.id));
  const scopedSelection = new Set([...selectedIds].filter((id) => availableIds.has(id)));
  const scopedEdges = view.edges.filter((edge) =>
    availableIds.has(edge.followerId) && availableIds.has(edge.followedId));
  const analysis = analyzeInterconnections(scopedEdges, interconnectionStrength);
  const cleanedIds = new Set(scopedSelection);
  for (const selection of connectedSelectionsFor(analysis, scopedSelection, operator)) {
    for (const nodeId of selection.nodeIds) cleanedIds.add(nodeId);
  }
  return cleanedIds;
}

export default function App() {
  const graphRef = useRef<GraphCanvasHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const commandInputRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<GraphView>(() => emptyGraphView());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [reciprocalSelectionOperator, setReciprocalSelectionOperator] =
    useState<ConnectedSelectionOperator>('union');
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandMode, setCommandMode] = useState<CommandMode>('search');
  const [command, setCommand] = useState('');
  const [searchHistory, setSearchHistory] = useState<readonly string[]>([]);
  const [suggestions, setSuggestions] = useState<readonly User[]>([]);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const [suggestionLoading, setSuggestionLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [provider, setProvider] = useState<'sqlite' | 'postgresql' | null>(null);
  const [connected, setConnected] = useState(false);
  const [dispersion, setDispersion] = useState(() => Number(localStorage.getItem('gramsleuth.dispersion') ?? 52));
  const [attraction, setAttraction] = useState(() => Number(localStorage.getItem('gramsleuth.attraction') ?? 100));
  const [nodeScale, setNodeScale] = useState(() => Number(localStorage.getItem('gramsleuth.nodeScale') ?? 1));
  const [edgeScale, setEdgeScale] = useState(() => Number(localStorage.getItem('gramsleuth.edgeScale') ?? 1));
  const [usernameTolerance, setUsernameTolerance] = useState(() => Number(localStorage.getItem('gramsleuth.usernameTolerance') ?? 8));
  const [layoutPaused, setLayoutPaused] = useState(false);
  const [layoutRunning, setLayoutRunning] = useState(false);
  const [snapshotCandidate, setSnapshotCandidate] = useState<SnapshotCandidate | null>(null);
  const [expandedLayers, setExpandedLayers] = useState<ReadonlySet<string>>(() => new Set());
  const [interconnectionMode, setInterconnectionMode] = useState<InterconnectionMode>('regular');
  const [interconnectionStrength, setInterconnectionStrength] = useState(3);
  const [recursionDepth, setRecursionDepth] = useState(1);
  const [initialGraphLoading, setInitialGraphLoading] = useState(true);
  const [databaseUserCount, setDatabaseUserCount] = useState(0);
  const [renderedNodeCount, setRenderedNodeCount] = useState(0);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [cleanNodeIds, setCleanNodeIds] = useState<ReadonlySet<string> | null>(null);
  const [plainInterconnectionIds, setPlainInterconnectionIds] = useState<ReadonlySet<string>>(() => new Set());
  const [reciprocalGroupNames, setReciprocalGroupNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [outlinedInterconnectionIds, setOutlinedInterconnectionIds] = useState<ReadonlySet<string>>(() => new Set());
  const [reciprocalGroupColors, setReciprocalGroupColors] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [colorRegularInterconnections, setColorRegularInterconnections] = useState(false);
  const [activeLayerSubjectIds, setActiveLayerSubjectIds] = useState<ReadonlySet<string>>(() => new Set());
  const viewRef = useRef(view);
  const selectedIdRef = useRef(selectedId);
  const selectedIdsRef = useRef<ReadonlySet<string>>(selectedIds);
  const reciprocalSelectionOperatorRef = useRef<ConnectedSelectionOperator>(reciprocalSelectionOperator);
  const expandedLayersRef = useRef(expandedLayers);
  const historyRef = useRef<GraphHistoryEntry[]>([]);
  const allGraphRef = useRef<GraphView | null>(null);
  const cleanNodeIdsRef = useRef<ReadonlySet<string> | null>(cleanNodeIds);
  const plainInterconnectionIdsRef = useRef<ReadonlySet<string>>(plainInterconnectionIds);
  const reciprocalGroupNamesRef = useRef<ReadonlyMap<string, string>>(reciprocalGroupNames);
  const outlinedInterconnectionIdsRef = useRef<ReadonlySet<string>>(outlinedInterconnectionIds);
  const reciprocalGroupColorsRef = useRef<ReadonlyMap<string, string>>(reciprocalGroupColors);
  const colorRegularInterconnectionsRef = useRef(colorRegularInterconnections);
  const interconnectionModeRef = useRef(interconnectionMode);
  const interconnectionStrengthRef = useRef(interconnectionStrength);
  const recursionDepthRef = useRef(recursionDepth);
  const activeLayerSubjectIdsRef = useRef<ReadonlySet<string>>(activeLayerSubjectIds);

  viewRef.current = view;
  selectedIdRef.current = selectedId;
  selectedIdsRef.current = selectedIds;
  reciprocalSelectionOperatorRef.current = reciprocalSelectionOperator;
  expandedLayersRef.current = expandedLayers;
  cleanNodeIdsRef.current = cleanNodeIds;
  plainInterconnectionIdsRef.current = plainInterconnectionIds;
  reciprocalGroupNamesRef.current = reciprocalGroupNames;
  outlinedInterconnectionIdsRef.current = outlinedInterconnectionIds;
  reciprocalGroupColorsRef.current = reciprocalGroupColors;
  colorRegularInterconnectionsRef.current = colorRegularInterconnections;
  interconnectionModeRef.current = interconnectionMode;
  interconnectionStrengthRef.current = interconnectionStrength;
  recursionDepthRef.current = recursionDepth;
  activeLayerSubjectIdsRef.current = activeLayerSubjectIds;

  const selectedUser = useMemo(
    () => view.users.find((user) => user.id === selectedId) ?? null,
    [selectedId, view.users],
  );
  const selectedUsers = useMemo(
    () => view.users.filter((user) => selectedIds.has(user.id)),
    [selectedIds, view.users],
  );
  const activeRelationshipSubjectIds = activeLayerSubjectIds;
  const activeMutualSubjectIds = useMemo(
    () => new Set(view.users
      .filter((user) => relationshipIsVisible(user.id, 'mutual', expandedLayers))
      .map((user) => user.id)),
    [expandedLayers, view.users],
  );
  const interconnectionAnalysis = useMemo(
    () => analyzeInterconnections(view.edges, interconnectionStrength),
    [interconnectionStrength, view.edges],
  );
  const reciprocalGroups = useMemo(() => {
    if (!selectedUser) return [];
    const usersById = new Map(view.users.map((user) => [user.id, user]));
    return interconnectionAnalysis.selections
      .filter((selection) => selection.nodeIds.includes(selectedUser.id))
      .map((selection) => {
        const members = selection.nodeIds
          .map((id) => usersById.get(id))
          .filter((user): user is User => Boolean(user));
        return {
          id: selection.id,
          name: reciprocalGroupNames.get(selection.id) ?? null,
          members,
          memberCount: selection.nodeIds.length,
          color: reciprocalGroupColors.get(selection.id) ?? connectedSelectionColor(selection.colorIndex),
          colored: !plainInterconnectionIds.has(selection.id),
          outlined: outlinedInterconnectionIds.has(selection.id),
        };
      });
  }, [interconnectionAnalysis.selections, outlinedInterconnectionIds, plainInterconnectionIds, reciprocalGroupColors, reciprocalGroupNames, selectedUser, view.users]);

  const pushHistory = useCallback((): void => {
    historyRef.current = [
      ...historyRef.current.slice(-49),
      {
        kind: 'graph-state',
        view: viewRef.current,
        selectedId: selectedIdRef.current,
        selectedIds: [...selectedIdsRef.current],
        reciprocalSelectionOperator: reciprocalSelectionOperatorRef.current,
        expandedLayers: [...expandedLayersRef.current],
        cleanNodeIds: cleanNodeIdsRef.current ? [...cleanNodeIdsRef.current] : null,
        plainInterconnectionIds: [...plainInterconnectionIdsRef.current],
        reciprocalGroupNames: [...reciprocalGroupNamesRef.current],
        outlinedInterconnectionIds: [...outlinedInterconnectionIdsRef.current],
        reciprocalGroupColors: [...reciprocalGroupColorsRef.current],
        colorRegularInterconnections: colorRegularInterconnectionsRef.current,
        interconnectionMode: interconnectionModeRef.current,
        interconnectionStrength: interconnectionStrengthRef.current,
        recursionDepth: recursionDepthRef.current,
        activeLayerSubjectIds: [...activeLayerSubjectIdsRef.current],
      },
    ];
  }, []);

  const rememberNodeMovement = useCallback((positions: GraphPositionSnapshot): void => {
    if (positions.length === 0) return;
    historyRef.current = [
      ...historyRef.current.slice(-49),
      { kind: 'node-move', positions },
    ];
  }, []);

  const commitGraphView = useCallback((
    nextView: GraphView,
    nextSelectedId?: string | null,
    nextExpandedLayers?: ReadonlySet<string>,
    nextSelectedIds?: ReadonlySet<string>,
  ): void => {
    pushHistory();
    const displayView = allGraphRef.current
      ? addDisplayedInterconnections(nextView, allGraphRef.current)
      : nextView;
    viewRef.current = displayView;
    setView(displayView);
    if (nextSelectedId !== undefined || nextSelectedIds !== undefined) {
      const primary = nextSelectedId === undefined ? selectedIdRef.current : nextSelectedId;
      const ids = nextSelectedIds
        ? new Set(nextSelectedIds)
        : new Set(primary ? [primary] : []);
      selectedIdRef.current = primary;
      selectedIdsRef.current = ids;
      setSelectedId(primary);
      setSelectedIds(ids);
    }
    if (nextExpandedLayers) {
      const layers = new Set(nextExpandedLayers);
      expandedLayersRef.current = layers;
      setExpandedLayers(layers);
    }
  }, [pushHistory]);

  const undoGraphOperation = useCallback((): void => {
    const previous = historyRef.current.pop();
    if (!previous) return;
    if (previous.kind === 'node-move') {
      graphRef.current?.restoreNodePositions(previous.positions);
      setNotice({ kind: 'info', message: 'Undid the last node movement.' });
      return;
    }
    viewRef.current = previous.view;
    selectedIdRef.current = previous.selectedId;
    const selected = new Set(previous.selectedIds);
    selectedIdsRef.current = selected;
    reciprocalSelectionOperatorRef.current = previous.reciprocalSelectionOperator;
    const layers = new Set(previous.expandedLayers);
    expandedLayersRef.current = layers;
    const previousClean = previous.cleanNodeIds ? new Set(previous.cleanNodeIds) : null;
    cleanNodeIdsRef.current = previousClean;
    const previousPlain = new Set(previous.plainInterconnectionIds);
    plainInterconnectionIdsRef.current = previousPlain;
    const previousNames = new Map(previous.reciprocalGroupNames);
    reciprocalGroupNamesRef.current = previousNames;
    const previousOutlined = new Set(previous.outlinedInterconnectionIds);
    outlinedInterconnectionIdsRef.current = previousOutlined;
    const previousGroupColors = new Map(previous.reciprocalGroupColors);
    reciprocalGroupColorsRef.current = previousGroupColors;
    colorRegularInterconnectionsRef.current = previous.colorRegularInterconnections;
    interconnectionModeRef.current = previous.interconnectionMode;
    interconnectionStrengthRef.current = previous.interconnectionStrength;
    recursionDepthRef.current = previous.recursionDepth;
    const previousLayerSubjects = new Set(previous.activeLayerSubjectIds);
    activeLayerSubjectIdsRef.current = previousLayerSubjects;
    setView(previous.view);
    setSelectedId(previous.selectedId);
    setSelectedIds(selected);
    setReciprocalSelectionOperator(previous.reciprocalSelectionOperator);
    setExpandedLayers(layers);
    setCleanNodeIds(previousClean);
    setPlainInterconnectionIds(previousPlain);
    setReciprocalGroupNames(previousNames);
    setOutlinedInterconnectionIds(previousOutlined);
    setReciprocalGroupColors(previousGroupColors);
    setColorRegularInterconnections(previous.colorRegularInterconnections);
    setInterconnectionMode(previous.interconnectionMode);
    setInterconnectionStrength(previous.interconnectionStrength);
    setRecursionDepth(previous.recursionDepth);
    setActiveLayerSubjectIds(previousLayerSubjects);
    setNotice({ kind: 'info', message: 'Undid the last graph operation.' });
  }, []);

  const mergeView = useCallback((addition: GraphView): void => {
    const layers = new Set(expandedLayersRef.current);
    const layerSubjects = new Set(activeLayerSubjectIdsRef.current);
    for (const edge of addition.edges) {
      for (const layer of edge.layers ?? []) {
        layers.add(layer);
        const subjectId = relationshipSubjectFromLayer(layer);
        if (subjectId) layerSubjects.add(subjectId);
      }
    }
    commitGraphView(mergeGraphViews(viewRef.current, addition), undefined, layers);
    activeLayerSubjectIdsRef.current = layerSubjects;
    setActiveLayerSubjectIds(layerSubjects);
    if (cleanNodeIdsRef.current) {
      const expandedClean = new Set(cleanNodeIdsRef.current);
      for (const user of addition.users) expandedClean.add(user.id);
      cleanNodeIdsRef.current = expandedClean;
      setCleanNodeIds(expandedClean);
    }
  }, [commitGraphView]);
  const selectNode = useCallback((
    nodeId: string | null,
    additive = false,
    operator: ConnectedSelectionOperator = 'union',
  ): void => {
    pushHistory();
    if (nodeId === null) {
      const empty = new Set<string>();
      selectedIdRef.current = null;
      selectedIdsRef.current = empty;
      reciprocalSelectionOperatorRef.current = 'union';
      setSelectedId(null);
      setSelectedIds(empty);
      setReciprocalSelectionOperator('union');
      return;
    }
    setInspectorOpen(true);
    if (!additive) {
      const single = new Set([nodeId]);
      selectedIdRef.current = nodeId;
      selectedIdsRef.current = single;
      reciprocalSelectionOperatorRef.current = 'union';
      setSelectedId(nodeId);
      setSelectedIds(single);
      setReciprocalSelectionOperator('union');
      if (cleanNodeIdsRef.current) {
        const nextClean = cleanScopeForSelection(
          viewRef.current,
          single,
          interconnectionStrengthRef.current,
          cleanNodeIdsRef.current,
        );
        cleanNodeIdsRef.current = nextClean;
        setCleanNodeIds(nextClean);
      }
      return;
    }
    const next = new Set(selectedIdsRef.current);
    const removing = next.has(nodeId);
    if (removing) next.delete(nodeId);
    else next.add(nodeId);
    const primary = removing && selectedIdRef.current === nodeId
      ? [...next].at(-1) ?? null
      : removing ? selectedIdRef.current : nodeId;
    selectedIdRef.current = primary;
    selectedIdsRef.current = next;
    reciprocalSelectionOperatorRef.current = operator;
    setSelectedId(primary);
    setSelectedIds(next);
    setReciprocalSelectionOperator(operator);
    if (cleanNodeIdsRef.current && next.size > 0) {
      const nextClean = cleanScopeForSelection(
        viewRef.current,
        next,
        interconnectionStrengthRef.current,
        cleanNodeIdsRef.current,
        operator,
      );
      cleanNodeIdsRef.current = nextClean;
      setCleanNodeIds(nextClean);
    }
  }, [pushHistory]);
  const selectAllSubjects = useCallback((): void => {
    const subjectIds = new Set([
      ...viewRef.current.subjectIds,
      ...activeLayerSubjectIdsRef.current,
    ]);
    const orderedSubjectIds = viewRef.current.users
      .filter((user) => subjectIds.has(user.id))
      .map((user) => user.id);
    const next = new Set(orderedSubjectIds);
    const primary = orderedSubjectIds[0] ?? null;
    pushHistory();
    selectedIdRef.current = primary;
    selectedIdsRef.current = next;
    reciprocalSelectionOperatorRef.current = 'union';
    setSelectedId(primary);
    setSelectedIds(next);
    setReciprocalSelectionOperator('union');
    if (primary) setInspectorOpen(true);
  }, [pushHistory]);
  const toggleReciprocalGroupColor = useCallback((selectionId: string): void => {
    pushHistory();
    const next = new Set(plainInterconnectionIdsRef.current);
    if (next.has(selectionId)) next.delete(selectionId);
    else next.add(selectionId);
    plainInterconnectionIdsRef.current = next;
    setPlainInterconnectionIds(next);
  }, [pushHistory]);
  const renameReciprocalGroup = useCallback((selectionId: string, value: string): void => {
    const name = value.trim().slice(0, 80);
    const current = reciprocalGroupNamesRef.current.get(selectionId) ?? '';
    if (name === current) return;
    pushHistory();
    const next = new Map(reciprocalGroupNamesRef.current);
    if (name) next.set(selectionId, name);
    else next.delete(selectionId);
    reciprocalGroupNamesRef.current = next;
    setReciprocalGroupNames(next);
  }, [pushHistory]);
  const toggleReciprocalGroupOutline = useCallback((selectionId: string): void => {
    pushHistory();
    const next = new Set(outlinedInterconnectionIdsRef.current);
    if (next.has(selectionId)) next.delete(selectionId);
    else next.add(selectionId);
    outlinedInterconnectionIdsRef.current = next;
    setOutlinedInterconnectionIds(next);
  }, [pushHistory]);
  const changeReciprocalGroupColor = useCallback((selectionId: string, value: string): void => {
    const color = value.trim().toLocaleLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(color)) return;
    if (reciprocalGroupColorsRef.current.get(selectionId) === color) return;
    pushHistory();
    const next = new Map(reciprocalGroupColorsRef.current);
    next.set(selectionId, color);
    reciprocalGroupColorsRef.current = next;
    setReciprocalGroupColors(next);
  }, [pushHistory]);
  const toggleRegularInterconnectionColors = useCallback((): void => {
    pushHistory();
    const next = !colorRegularInterconnectionsRef.current;
    colorRegularInterconnectionsRef.current = next;
    setColorRegularInterconnections(next);
  }, [pushHistory]);
  const changeInterconnectionMode = useCallback((mode: InterconnectionMode): void => {
    if (mode === interconnectionModeRef.current) return;
    pushHistory();
    interconnectionModeRef.current = mode;
    setInterconnectionMode(mode);
  }, [pushHistory]);
  const changeInterconnectionStrength = useCallback((value: number): void => {
    const next = Number.isFinite(value) ? Math.max(3, Math.floor(value)) : 3;
    if (next === interconnectionStrengthRef.current) return;
    pushHistory();
    interconnectionStrengthRef.current = next;
    setInterconnectionStrength(next);
  }, [pushHistory]);
  const changeRecursionDepth = useCallback((value: number): void => {
    const next = Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
    if (next === recursionDepthRef.current) return;
    pushHistory();
    recursionDepthRef.current = next;
    setRecursionDepth(next);
  }, [pushHistory]);
  const onLayoutStateChange = useCallback((running: boolean): void => setLayoutRunning(running), []);
  const onBuildProgress = useCallback((rendered: number): void => setRenderedNodeCount(rendered), []);
  const openCommand = useCallback((mode: CommandMode): void => {
    if (mode === 'build' && viewRef.current.users.length > 0) {
      commitGraphView(emptyGraphView(), null, new Set(), new Set());
      cleanNodeIdsRef.current = null;
      setCleanNodeIds(null);
      activeLayerSubjectIdsRef.current = new Set();
      setActiveLayerSubjectIds(new Set());
      setRenderedNodeCount(0);
    }
    setCommandMode(mode);
    setCommand('');
    setSuggestions([]);
    setActiveSuggestionIndex(-1);
    setCommandOpen(true);
    setNotice(null);
  }, [commitGraphView]);
  const rememberSearch = useCallback((value: string): void => {
    const normalized = value.trim();
    if (!normalized) return;
    setSearchHistory((current) => {
      return [normalized, ...current.filter(
        (candidate) => candidate.toLocaleLowerCase() !== normalized.toLocaleLowerCase(),
      )].slice(0, 10);
    });
  }, []);

  const installAllGraph = useCallback((snapshot: {
    readonly users: readonly User[];
    readonly edges: GraphView['edges'];
  }): void => {
    const completeView = normalizeGraphView({
      users: snapshot.users,
      edges: snapshot.edges,
      subjectIds: [],
      resultIds: [],
      hasMore: false,
      description: 'All current users and connections',
    });
    allGraphRef.current = completeView;
    setDatabaseUserCount(completeView.users.length);
    historyRef.current = [];
    const initialView = emptyGraphView();
    viewRef.current = initialView;
    selectedIdRef.current = null;
    selectedIdsRef.current = new Set();
    reciprocalSelectionOperatorRef.current = 'union';
    expandedLayersRef.current = new Set();
    cleanNodeIdsRef.current = null;
    activeLayerSubjectIdsRef.current = new Set();
    setView(initialView);
    setRenderedNodeCount(0);
    setSelectedId(null);
    setSelectedIds(new Set());
    setReciprocalSelectionOperator('union');
    setExpandedLayers(new Set());
    setCleanNodeIds(null);
    setActiveLayerSubjectIds(new Set());
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void getReadiness(controller.signal)
      .then(async (ready) => {
        setProvider(ready.provider);
        setConnected(true);
        const snapshot = await getAllGraph(controller.signal);
        installAllGraph(snapshot);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setConnected(false);
        setApiNotice(error, 'The complete graph could not be loaded.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setInitialGraphLoading(false);
      });
    return () => controller.abort();
  }, [installAllGraph]);

  useEffect(() => {
    localStorage.setItem('gramsleuth.dispersion', String(dispersion));
  }, [dispersion]);
  useEffect(() => {
    localStorage.setItem('gramsleuth.attraction', String(attraction));
  }, [attraction]);
  useEffect(() => {
    localStorage.setItem('gramsleuth.nodeScale', String(nodeScale));
  }, [nodeScale]);
  useEffect(() => {
    localStorage.setItem('gramsleuth.edgeScale', String(edgeScale));
  }, [edgeScale]);
  useEffect(() => {
    localStorage.setItem('gramsleuth.usernameTolerance', String(usernameTolerance));
  }, [usernameTolerance]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'a' &&
        !commandOpen &&
        !snapshotCandidate &&
        !isEditableTarget(event.target)
      ) {
        event.preventDefault();
        selectAllSubjects();
        return;
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'z' &&
        !commandOpen &&
        !snapshotCandidate &&
        !isTextEditingTarget(event.target)
      ) {
        event.preventDefault();
        undoGraphOperation();
        return;
      }
      if (
        event.key === 'Tab' &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !commandOpen &&
        !snapshotCandidate &&
        !isEditableTarget(event.target)
      ) {
        event.preventDefault();
        setInspectorOpen((open) => !open);
        return;
      }
      if (event.key === 'Escape' && !commandOpen && !snapshotCandidate) {
        event.preventDefault();
        selectNode(null);
        return;
      }
      if (!commandOpen && !snapshotCandidate && !isEditableTarget(event.target)) {
        if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.key === '+' || event.code === 'NumpadAdd')) {
          event.preventDefault();
          graphRef.current?.zoomIn();
          return;
        }
        if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.key === '-' || event.code === 'NumpadSubtract')) {
          event.preventDefault();
          graphRef.current?.zoomOut();
          return;
        }
        if (event.key === 'Backspace') {
          event.preventDefault();
          graphRef.current?.fit();
          return;
        }
      }
      if (event.code !== 'Space' || commandOpen || isEditableTarget(event.target)) return;
      event.preventDefault();
      openCommand('search');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [commandOpen, openCommand, selectAllSubjects, selectNode, snapshotCandidate, undoGraphOperation]);

  useEffect(() => {
    if (!commandOpen || looksLikeSetExpression(command) || command.trim().length < 2) {
      setSuggestions([]);
      setActiveSuggestionIndex(-1);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSuggestionLoading(true);
      void searchUsers(command, controller.signal)
        .then((users) => {
          setSuggestions(users);
          setActiveSuggestionIndex(users.length > 0 ? 0 : -1);
        })
        .catch(() => {
          setSuggestions([]);
          setActiveSuggestionIndex(-1);
        })
        .finally(() => setSuggestionLoading(false));
    }, 180);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [command, commandOpen]);

  useEffect(() => {
    if (activeSuggestionIndex < 0) return;
    document
      .getElementById(`user-suggestion-${activeSuggestionIndex}`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeSuggestionIndex]);

  const setApiNotice = (error: unknown, fallback: string): void => {
    if (error instanceof ApiError) {
      setNotice({ kind: 'error', message: error.message, ...(error.requestId ? { requestId: error.requestId } : {}) });
    } else {
      setNotice({ kind: 'error', message: error instanceof Error ? error.message : fallback });
    }
  };

  const finishCommand = (): void => {
    setCommandOpen(false);
    setCommand('');
    setSuggestions([]);
    setActiveSuggestionIndex(-1);
  };

  const buildFromRoot = async (user: User): Promise<void> => {
    const completeView = allGraphRef.current;
    if (!completeView) throw new Error('The complete graph is not available yet.');
    const build = recursiveBuildView(completeView, user, recursionDepth);
    const nextView = normalizeGraphView(build.view);
    commitGraphView(
      nextView,
      user.id,
      build.expandedLayers,
    );
    activeLayerSubjectIdsRef.current = new Set();
    setActiveLayerSubjectIds(new Set());
    setInspectorOpen(true);
    finishCommand();
    setNotice({
      kind: 'success',
      message: `Building from ${userLabel(user)} to depth ${recursionDepth} with ${nextView.users.length - 1} connected users.`,
    });
    window.setTimeout(() => graphRef.current?.focusNode(user.id), 80);
  };

  const focusUser = async (user: User): Promise<void> => {
    if (!viewRef.current.users.some((candidate) => candidate.id === user.id)) {
      await buildFromRoot(user);
      return;
    }
    selectNode(user.id);
    finishCommand();
    window.setTimeout(() => graphRef.current?.focusNode(user.id), 80);
  };

  const chooseSuggestedUser = async (user: User): Promise<void> => {
    const historyEntry = user.username ? `@${user.username}` : user.id;
    setBusy(true);
    setNotice(null);
    try {
      if (commandMode === 'build') await buildFromRoot(user);
      else await focusUser(user);
      rememberSearch(historyEntry);
    } catch (error) {
      setApiNotice(error, commandMode === 'build'
        ? 'The root network could not be built.'
        : 'Search could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const executeEquation = async (sourceCommand = command): Promise<void> => {
    const expression = parseSetExpression(sourceCommand);
    const subjects = await resolveReferences(expression.references, getUserById, getUserByUsername);
    const page = await combineAllGraph(
      subjects.map((subject) => subject.id),
      expression.direction,
      expression.operation,
    );
    const nextView = pruneSetResultView({
      users: uniqueUsers([...subjects, ...page.items]),
      edges: page.edges,
      subjectIds: subjects.map((subject) => subject.id),
      resultIds: page.items.map((user) => user.id),
      hasMore: page.hasMore,
      description: expression.source,
    });
    commitGraphView(
      nextView,
      nextView.subjectIds[0] ?? nextView.resultIds?.[0] ?? null,
      new Set(),
    );
    cleanNodeIdsRef.current = null;
    setCleanNodeIds(null);
    activeLayerSubjectIdsRef.current = new Set();
    setActiveLayerSubjectIds(new Set());
    setInspectorOpen(true);
    setCommandOpen(false);
    setCommand('');
    setSuggestions([]);
    setActiveSuggestionIndex(-1);
    setNotice({
      kind: 'success',
      message: `Loaded ${page.items.length} set result${page.items.length === 1 ? '' : 's'}.`,
    });
  };

  const executeCommand = async (
    sourceCommand = command,
    useHighlightedSuggestion = true,
  ): Promise<void> => {
    const searchText = sourceCommand.trim();
    if (!searchText) return;
    setBusy(true);
    setNotice(null);
    try {
      if (looksLikeSetExpression(sourceCommand)) {
        await executeEquation(sourceCommand);
        rememberSearch(searchText);
        return;
      }
      const activeSuggestion = useHighlightedSuggestion && activeSuggestionIndex >= 0
        ? suggestions[activeSuggestionIndex]
        : undefined;
      const results = activeSuggestion
        ? [activeSuggestion]
        : useHighlightedSuggestion && suggestions.length > 0
          ? suggestions
          : await searchUsers(sourceCommand);
      const first = results[0];
      if (!first) throw new Error('No matching user was found. Try an exact @username, Instagram ID, or name prefix.');
      if (commandMode === 'build') await buildFromRoot(first);
      else await focusUser(first);
      rememberSearch(first.username ? `@${first.username}` : first.id);
    } catch (error) {
      setApiNotice(error, 'Search could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const toggleRelationships = (label: RelationshipLayerLabel): void => {
    const targets = selectedUsers.length > 0 ? selectedUsers : viewRef.current.users;
    if (targets.length === 0) return;
    const allVisible = targets.every((user) =>
      relationshipIsVisible(user.id, label, expandedLayersRef.current));
    if (allVisible) {
      const layers = new Set(expandedLayersRef.current);
      const layerSubjects = new Set(activeLayerSubjectIdsRef.current);
      let nextView = removeGraphEdgeLayer(viewRef.current, INTERCONNECTIONS_LAYER);
      for (const user of targets) {
        const layer = relationshipLayerKey(user.id, label);
        layers.delete(layer);
        nextView = removeGraphEdgeLayer(nextView, layer);
      }
      for (const user of targets) {
        const ownsAnotherLayer = (['followers', 'following', 'mutual'] as const).some((candidate) =>
          relationshipIsVisible(user.id, candidate, layers));
        if (!ownsAnotherLayer) layerSubjects.delete(user.id);
      }
      const retainedIds = selectedUsers.length > 0
        ? selectedIdsRef.current
        : new Set(targets.map((user) => user.id));
      nextView = pruneGraphOrphans(nextView, retainedIds);
      commitGraphView(nextView, undefined, layers);
      activeLayerSubjectIdsRef.current = layerSubjects;
      setActiveLayerSubjectIds(layerSubjects);
      setNotice({
        kind: 'info',
        message: selectedUsers.length === 0
          ? `Collapsed ${label} for all displayed users.`
          : targets.length === 1
            ? `Collapsed ${label} for ${userLabel(targets[0] as User)}.`
            : `Collapsed ${label} for ${targets.length} selected users.`,
      });
      return;
    }

    const completeView = allGraphRef.current;
    if (!completeView) {
      setNotice({ kind: 'error', message: 'The complete graph is not available yet.' });
      return;
    }
    const missing = targets.filter((user) =>
      !relationshipIsVisible(user.id, label, expandedLayersRef.current));
    const addition = relationshipLayerView(completeView, missing, label);
    const layers = new Set(expandedLayersRef.current);
    let baseView = viewRef.current;
    if (label === 'mutual') {
      baseView = removeGraphEdgeLayer(baseView, INTERCONNECTIONS_LAYER);
      for (const user of targets) {
        for (const direction of ['followers', 'following'] as const) {
          const directionLayer = relationshipLayerKey(user.id, direction);
          layers.delete(directionLayer);
          baseView = removeGraphEdgeLayer(baseView, directionLayer);
        }
      }
      baseView = pruneGraphOrphans(baseView, selectedIdsRef.current);
    }
    for (const user of missing) layers.add(relationshipLayerKey(user.id, label));
    commitGraphView(mergeGraphViews(baseView, addition), undefined, layers);
    const layerSubjects = relationshipSubjectsAfterExpansion(
      activeLayerSubjectIdsRef.current,
      targets.map((user) => user.id),
      selectedUsers.length > 0,
    );
    activeLayerSubjectIdsRef.current = layerSubjects;
    setActiveLayerSubjectIds(layerSubjects);
    if (cleanNodeIdsRef.current) {
      const expandedClean = new Set(cleanNodeIdsRef.current);
      for (const user of addition.users) expandedClean.add(user.id);
      cleanNodeIdsRef.current = expandedClean;
      setCleanNodeIds(expandedClean);
    }
    const targetIds = new Set(missing.map((user) => user.id));
    const relatedCount = addition.users.filter((user) => !targetIds.has(user.id)).length;
    setNotice({
      kind: 'success',
      message: selectedUsers.length === 0
        ? `Expanded ${label} for all displayed users.`
        : targets.length === 1
          ? `Expanded ${relatedCount} ${label} connection${relatedCount === 1 ? '' : 's'} for ${userLabel(targets[0] as User)}.`
          : `Expanded ${label} for ${targets.length} selected users.`,
    });
  };

  const handleSnapshotFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setNotice(null);
    if (file.size > 5 * 1024 * 1024) {
      setNotice({ kind: 'error', message: 'This file is larger than the backend’s default 5 MiB request limit.' });
      return;
    }
    try {
      const parsed = JSON.parse(await file.text()) as SnapshotPreview;
      setSnapshotCandidate({ fileName: file.name, value: parsed });
    } catch {
      setNotice({ kind: 'error', message: 'The selected file is not valid JSON.' });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const confirmSnapshotImport = async (): Promise<void> => {
    if (!snapshotCandidate) return;
    setBusy(true);
    try {
      const result = await importSnapshot(snapshotCandidate.value);
      const snapshot = await getAllGraph();
      installAllGraph(snapshot);
      setSnapshotCandidate(null);
      setNotice({
        kind: 'success',
        message: result.status === 'replayed'
          ? `Snapshot ${result.importId} was already imported; no data changed.`
          : `Snapshot ${result.importId} imported successfully.`,
      });
    } catch (error) {
      setApiNotice(error, 'The snapshot could not be imported.');
    } finally {
      setBusy(false);
    }
  };

  const showAllGraph = (): void => {
    const completeView = allGraphRef.current;
    if (!completeView) return;
    const completeIds = new Set(completeView.users.map((user) => user.id));
    const retainedSelections = new Set(
      [...selectedIdsRef.current].filter((id) => completeIds.has(id)),
    );
    const retainedSelection = selectedIdRef.current && retainedSelections.has(selectedIdRef.current)
      ? selectedIdRef.current
      : [...retainedSelections][0] ?? null;
    commitGraphView(
      completeView,
      retainedSelection,
      new Set(),
      retainedSelections,
    );
    cleanNodeIdsRef.current = null;
    setCleanNodeIds(null);
    activeLayerSubjectIdsRef.current = new Set();
    setActiveLayerSubjectIds(new Set());
    setNotice({ kind: 'info', message: 'Restored all current users and connections.' });
  };

  const clearDisplayedGraph = (): void => {
    if (viewRef.current.users.length === 0) return;
    commitGraphView(emptyGraphView(), null, new Set(), new Set());
    cleanNodeIdsRef.current = null;
    setCleanNodeIds(null);
    activeLayerSubjectIdsRef.current = new Set();
    setActiveLayerSubjectIds(new Set());
    setRenderedNodeCount(0);
  };

  const cleanDisplayedGraph = (): void => {
    if (selectedIdsRef.current.size === 0) return;
    pushHistory();
    const nextClean = cleanScopeForSelection(
      viewRef.current,
      selectedIdsRef.current,
      interconnectionStrengthRef.current,
      cleanNodeIdsRef.current,
      reciprocalSelectionOperatorRef.current,
    );
    cleanNodeIdsRef.current = nextClean;
    setCleanNodeIds(nextClean);
    window.requestAnimationFrame(() => graphRef.current?.fit());
  };

  const builtPercentage = databaseUserCount > 0
    ? Math.min(100, Math.round((renderedNodeCount / databaseUserCount) * 100))
    : 0;
  const renderedPercentage = view.users.length > 0
    ? Math.min(100, Math.round((renderedNodeCount / view.users.length) * 100))
    : 0;
  const showingAllConnections = view.description === 'All current users and connections' &&
    view.users.length === databaseUserCount;
  const relationshipTargets = selectedUsers.length > 0 ? selectedUsers : view.users;
  const followersLayerState = relationshipSelectionState(relationshipTargets, 'followers', expandedLayers);
  const followingLayerState = relationshipSelectionState(relationshipTargets, 'following', expandedLayers);
  const mutualLayerState = relationshipSelectionState(relationshipTargets, 'mutual', expandedLayers);
  const relationshipScope = selectedUsers.length === 0
    ? 'All nodes'
    : selectedUsers.length === 1 && selectedUser
      ? userLabel(selectedUser)
      : `${selectedUsers.length} selected`;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand" aria-label="Gramsleuth Social Network Analyzer">
            <div>
              <strong>Gramsleuth</strong>
              <span>Social Network Analyzer</span>
            </div>
          </div>
          <div className="topbar-primary-actions">
            <button
              className="topbar-button"
              type="button"
              onClick={() => openCommand('build')}
              disabled={!allGraphRef.current}
            >
              Build
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(event) => void handleSnapshotFile(event.target.files?.[0])}
            />
            <button className="topbar-button" type="button" onClick={() => fileInputRef.current?.click()}>Import snapshot</button>
          </div>
        </div>
        <div className="topbar-show-all">
          <button
            className="topbar-button"
            type="button"
            onClick={showAllGraph}
            disabled={!allGraphRef.current || showingAllConnections}
          >
            Show all
          </button>
        </div>
        <div className="topbar-search-center">
          <button className="topbar-button search-action" type="button" onClick={() => openCommand('search')}>
            <span>Search graph</span><kbd>Space</kbd>
          </button>
        </div>
        <div className="header-layout-actions" aria-label="Layout actions">
          <button className="topbar-button" type="button" onClick={() => setLayoutPaused((paused) => !paused)}>
            {layoutPaused ? 'Resume' : 'Pause'}
          </button>
          <button className="topbar-button" type="button" onClick={() => graphRef.current?.restartLayout()}>Re-run</button>
          <button
            className="topbar-button"
            type="button"
            onClick={() => { setDispersion(52); setAttraction(100); setNodeScale(1); setEdgeScale(1); setUsernameTolerance(8); }}
          >
            Reset
          </button>
        </div>
        <div className="topbar-right-actions">
          <div className="relationship-layer-toolbar" aria-label={`Relationship layer for ${relationshipScope}`}>
            <span className="relationship-layer-scope"><b>Relationship layer</b>{relationshipScope}</span>
            <button
              type="button"
              className={`topbar-button relationship-button followers ${followersLayerState}`}
              aria-pressed={followersLayerState === 'partial' ? 'mixed' : followersLayerState === 'active'}
              onClick={() => toggleRelationships('followers')}
              disabled={busy || relationshipTargets.length === 0}
            >
              <i className="relationship-dot incoming" aria-hidden="true" />
              Followers
            </button>
            <button
              type="button"
              className={`topbar-button relationship-button following ${followingLayerState}`}
              aria-pressed={followingLayerState === 'partial' ? 'mixed' : followingLayerState === 'active'}
              onClick={() => toggleRelationships('following')}
              disabled={busy || relationshipTargets.length === 0}
            >
              <i className="relationship-dot outgoing" aria-hidden="true" />
              Following
            </button>
            <button
              type="button"
              className={`topbar-button relationship-button mutual ${mutualLayerState}`}
              aria-pressed={mutualLayerState === 'partial' ? 'mixed' : mutualLayerState === 'active'}
              title="Show only relationships where both users follow each other"
              onClick={() => toggleRelationships('mutual')}
              disabled={busy || relationshipTargets.length === 0}
            >
              <i className="relationship-dot mutual" aria-hidden="true" />
              Mutual
            </button>
          </div>
          <button className="topbar-button" type="button" onClick={clearDisplayedGraph} disabled={view.users.length === 0}>Clear</button>
          <button
            className={`topbar-button ${cleanNodeIds ? 'active' : ''}`}
            type="button"
            aria-pressed={Boolean(cleanNodeIds)}
            title={cleanNodeIds ? 'Clean the current graph again using the selection' : 'Show only the selection and its reciprocal groups'}
            onClick={cleanDisplayedGraph}
            disabled={view.users.length === 0 || selectedIds.size === 0}
          >
            Clean
          </button>
          <button className="topbar-button" type="button" onClick={() => void graphRef.current?.exportPng()} disabled={view.users.length === 0}>Save image</button>
        </div>
      </header>

      <main className={`workspace ${inspectorOpen ? '' : 'inspector-closed'}`}>
        <section className="graph-pane" aria-label="Graph workspace">
          <GraphCanvas
            ref={graphRef}
            view={view}
            selectedId={selectedId}
            selectedIds={selectedIds}
            reciprocalSelectionOperator={reciprocalSelectionOperator}
            activeSubjectIds={activeRelationshipSubjectIds}
            mutualSubjectIds={activeMutualSubjectIds}
            interconnectionMode={interconnectionMode}
            interconnectionStrength={interconnectionStrength}
            plainInterconnectionIds={plainInterconnectionIds}
            outlinedInterconnectionIds={outlinedInterconnectionIds}
            reciprocalGroupColors={reciprocalGroupColors}
            colorRegularInterconnections={colorRegularInterconnections}
            dispersion={dispersion}
            attraction={attraction}
            nodeScale={nodeScale}
            edgeScale={edgeScale}
            usernameTolerance={usernameTolerance}
            cleanNodeIds={cleanNodeIds}
            layoutPaused={layoutPaused}
            onSelect={selectNode}
            onLayoutStateChange={onLayoutStateChange}
            onBuildProgress={onBuildProgress}
            onNodeMoveStart={rememberNodeMovement}
          />

          {view.users.length === 0 && (
            <div className="empty-state">
              <div className="eyebrow">{initialGraphLoading ? 'Loading database' : databaseUserCount > 0 ? 'Start an investigation' : 'No graph data'}</div>
              {(initialGraphLoading || databaseUserCount === 0) && (
                <h1>{initialGraphLoading ? 'Preparing the network…' : 'No users have been imported yet.'}</h1>
              )}
              <p>{initialGraphLoading ? 'Reading the current users and connections.' : databaseUserCount > 0 ? 'Choose a root user to reveal their network, then select nodes to inspect or expand the next connection layer.' : 'Import a snapshot to populate the graph.'}</p>
              {!initialGraphLoading && databaseUserCount > 0 && (
                <div className="empty-actions">
                  <button className="primary-button" type="button" onClick={() => openCommand('build')}>Choose a root user</button>
                  <button className="secondary-button" type="button" onClick={showAllGraph}>Show all</button>
                </div>
              )}
              {!initialGraphLoading && databaseUserCount === 0 && <button className="primary-button" type="button" onClick={() => fileInputRef.current?.click()}>Import a snapshot</button>}
            </div>
          )}

        </section>

        {inspectorOpen && (
          <UserInspector
            user={selectedUser}
            onMerge={mergeView}
            onSelect={selectNode}
            interconnectionMode={interconnectionMode}
            interconnectionStrength={interconnectionStrength}
            recursionDepth={recursionDepth}
            colorRegularInterconnections={colorRegularInterconnections}
            reciprocalGroups={reciprocalGroups}
            dispersion={dispersion}
            attraction={attraction}
            nodeScale={nodeScale}
            edgeScale={edgeScale}
            usernameTolerance={usernameTolerance}
            onSetInterconnectionMode={changeInterconnectionMode}
            onSetInterconnectionStrength={changeInterconnectionStrength}
            onSetRecursionDepth={changeRecursionDepth}
            onToggleRegularInterconnectionColors={toggleRegularInterconnectionColors}
            onToggleReciprocalGroupColor={toggleReciprocalGroupColor}
            onToggleReciprocalGroupOutline={toggleReciprocalGroupOutline}
            onSetReciprocalGroupColor={changeReciprocalGroupColor}
            onRenameReciprocalGroup={renameReciprocalGroup}
            onSetDispersion={setDispersion}
            onSetAttraction={setAttraction}
            onSetNodeScale={setNodeScale}
            onSetEdgeScale={setEdgeScale}
            onSetUsernameTolerance={setUsernameTolerance}
          />
        )}
      </main>

      <footer className="statusbar">
        <span className={connected ? 'connection connected' : 'connection'}>
          <i /> {connected ? `${provider === 'postgresql' ? 'PostgreSQL' : 'SQLite'} ready` : 'Backend unavailable'}
        </span>
        <span className="status-nodes">{renderedNodeCount.toLocaleString()} nodes <b className="built-percentage">{builtPercentage}%</b></span>
        <span className="status-edges">{view.edges.length.toLocaleString()} directed edges</span>
        <span className="status-layout">
          {layoutRunning ? 'Layout running' : layoutPaused ? 'Layout paused' : 'Layout settled'}
          <b className="render-progress">{renderedPercentage}% rendered</b>
        </span>
        {view.hasMore && <span className="truncated status-truncated">Bounded result — more data available</span>}
        <div className="footer-relation-key" aria-label="Graph relationship legend">
          <span className="footer-key-item subject-text"><i className="footer-key-dot subject" aria-hidden="true" />Subject</span>
          <span>·</span>
          <span className="footer-key-item result-text"><i className="footer-key-dot result" aria-hidden="true" />Result</span>
          <span>·</span>
          <span className="footer-key-item connected-text"><i className="footer-key-dot connected" aria-hidden="true" />Connected Selection</span>
          <span>·</span>
          <span className="follows-text">→ Follows</span>
        </div>
        <span className="status-hint">+ − zoom · Backspace fit · Middle-drag node · Shift+click union · Ctrl+click intersection · Ctrl+A select Subjects · Ctrl+Z undo · Esc deselect · Tab panel</span>
      </footer>

      {commandOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCommandOpen(false); }}>
          <section className="command-palette" role="dialog" aria-modal="true" aria-label={commandMode === 'build' ? 'Choose a root user' : 'Graph search'}>
            <div className="command-input-row">
              <span className="prompt-mark">›</span>
              <input
                ref={commandInputRef}
                autoFocus
                value={command}
                onChange={(event) => {
                  setCommand(event.target.value);
                  setSuggestions([]);
                  setActiveSuggestionIndex(-1);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setCommandOpen(false);
                    return;
                  }
                  if (event.key === 'ArrowDown' && suggestions.length > 0) {
                    event.preventDefault();
                    setActiveSuggestionIndex((current) => moveSuggestionIndex(current, suggestions.length, 1));
                    return;
                  }
                  if (event.key === 'ArrowUp' && suggestions.length > 0) {
                    event.preventDefault();
                    setActiveSuggestionIndex((current) => moveSuggestionIndex(current, suggestions.length, -1));
                    return;
                  }
                  if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && suggestions.length === 0 && !command.trim() && searchHistory.length > 0) {
                    event.preventDefault();
                    const recent = searchHistory[0];
                    if (recent) void executeCommand(recent, false);
                    return;
                  }
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void executeCommand();
                  }
                }}
                placeholder={commandMode === 'build' ? 'Choose root or enter a set equation…' : 'Search @username, Instagram ID, name, or set equation…'}
                aria-label={commandMode === 'build' ? 'Choose a root user or enter a set equation' : 'Search users or enter a set equation'}
                aria-controls="user-search-results"
                aria-activedescendant={activeSuggestionIndex >= 0 ? `user-suggestion-${activeSuggestionIndex}` : undefined}
              />
              {busy || suggestionLoading ? <span className="command-spinner" /> : <kbd>Esc</kbd>}
            </div>
            {suggestions.length > 0 && !looksLikeSetExpression(command) && (
              <ul className="suggestion-list" id="user-search-results" role="listbox">
                {suggestions.map((user, index) => (
                  <li
                    key={user.id}
                    id={`user-suggestion-${index}`}
                    role="option"
                    aria-selected={index === activeSuggestionIndex}
                  >
                    <button
                      type="button"
                      tabIndex={-1}
                      className={index === activeSuggestionIndex ? 'active' : ''}
                      onMouseEnter={() => setActiveSuggestionIndex(index)}
                      onClick={() => void chooseSuggestedUser(user)}
                    >
                      <span className="suggestion-avatar">{(user.username || user.name || '?')[0]?.toUpperCase()}</span>
                      <span><strong>{userLabel(user)}</strong><small>{user.name || user.id}</small></span>
                      <code>{user.id}</code>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!command.trim() && searchHistory.length > 0 && (
              <div className="search-history" aria-label="Recent searches">
                <span>Recent searches</span>
                <div>
                  {searchHistory.map((entry) => (
                    <button type="button" key={entry} onClick={() => void executeCommand(entry, false)}>{entry}</button>
                  ))}
                </div>
              </div>
            )}
            <div className="command-help">
              <div><b>Set equation examples</b></div>
              {SET_EQUATION_EXAMPLES.map((example) => (
                <button
                  type="button"
                  key={example}
                  onClick={() => {
                    setCommand(example);
                    setSuggestions([]);
                    setActiveSuggestionIndex(-1);
                    window.requestAnimationFrame(() => commandInputRef.current?.focus());
                  }}
                >
                  <code>{example}</code>
                </button>
              ))}
              <p>Use one direction and one operator per Version 1 equation: <b>| union</b>, <b>& intersection</b>, or <b>− difference</b>.</p>
            </div>
          </section>
        </div>
      )}

      {snapshotCandidate && (
        <div className="modal-backdrop">
          <section className="snapshot-dialog" role="dialog" aria-modal="true" aria-labelledby="snapshot-title">
            <div className="eyebrow">Transactional import</div>
            <h2 id="snapshot-title">Review snapshot</h2>
            <p>The backend will validate the complete snapshot again and import both relationship directions in one transaction.</p>
            <dl className="snapshot-summary">
              <div><dt>File</dt><dd>{snapshotCandidate.fileName}</dd></div>
              <div><dt>Subject</dt><dd>{previewSubject(snapshotCandidate.value)}</dd></div>
              <div><dt>Schema</dt><dd>{String(snapshotCandidate.value.schemaVersion ?? 'Unknown')}</dd></div>
              <div><dt>Following</dt><dd>{previewCount(snapshotCandidate.value, 'following') ?? 'Unknown'}</dd></div>
              <div><dt>Followers</dt><dd>{previewCount(snapshotCandidate.value, 'followers') ?? 'Unknown'}</dd></div>
              <div><dt>Snapshot time</dt><dd>{typeof snapshotCandidate.value.snapshotAt === 'number' ? new Date(snapshotCandidate.value.snapshotAt).toLocaleString() : 'Unknown'}</dd></div>
            </dl>
            <div className="dialog-actions">
              <button className="secondary-button" type="button" onClick={() => setSnapshotCandidate(null)} disabled={busy}>Cancel</button>
              <button className="primary-button" type="button" onClick={() => void confirmSnapshotImport()} disabled={busy}>{busy ? 'Importing…' : 'Confirm import'}</button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
