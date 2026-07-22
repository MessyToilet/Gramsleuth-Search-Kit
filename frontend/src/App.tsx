import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  ApiError,
  combineAllGraph,
  getAllGraph,
  getAllRelationships,
  getReadiness,
  getUserById,
  getUserByUsername,
  importSnapshot,
  searchUsers,
} from './api';
import type { GraphCanvasHandle } from './GraphCanvas';
import { GraphCanvas } from './GraphCanvas';
import type { GraphView, InterconnectionMode, RelationshipLabel, SnapshotPreview, User } from './domain';
import { INTERCONNECTIONS_LAYER, relationshipEdge, relationshipLayerKey, userLabel } from './domain';
import { buildSqlExport, downloadTextFile } from './exportSql';
import {
  emptyGraphView,
  addDisplayedInterconnections,
  mergeGraphViews,
  normalizeGraphView,
  pruneGraphOrphans,
  pruneSetResultView,
  removeGraphEdgeLayer,
} from './graphView';
import {
  looksLikeSetExpression,
  moveSuggestionIndex,
  parseSetExpression,
  resolveReferences,
} from './search';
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

interface GraphHistoryEntry {
  readonly view: GraphView;
  readonly selectedId: string | null;
  readonly selectedIds: readonly string[];
  readonly expandedLayers: readonly string[];
}

type CommandMode = 'search' | 'build';

const INTERCONNECTION_MODE_LABELS: Record<InterconnectionMode, string> = {
  regular: 'Regular view',
  only: 'Only interconnections',
  none: 'No interconnections',
};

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

function utcFileStamp(): string {
  return new Date().toISOString().replaceAll(':', '-');
}

function uniqueUsers(users: readonly User[]): readonly User[] {
  return [...new Map(users.map((user) => [user.id, user])).values()];
}

function relationshipIsVisible(
  subjectId: string,
  label: RelationshipLabel,
  expandedLayers: ReadonlySet<string>,
): boolean {
  return expandedLayers.has(relationshipLayerKey(subjectId, label));
}

function relationshipSelectionState(
  users: readonly User[],
  label: RelationshipLabel,
  expandedLayers: ReadonlySet<string>,
): 'active' | 'partial' | '' {
  if (users.length === 0) return '';
  const visibleCount = users.filter((user) => relationshipIsVisible(user.id, label, expandedLayers)).length;
  if (visibleCount === users.length) return 'active';
  return visibleCount > 0 ? 'partial' : '';
}

export default function App() {
  const graphRef = useRef<GraphCanvasHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<GraphView>(() => emptyGraphView());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dispersion, setDispersion] = useState(() => Number(localStorage.getItem('gramsleuth.dispersion') ?? 52));
  const [nodeScale, setNodeScale] = useState(() => Number(localStorage.getItem('gramsleuth.nodeScale') ?? 1));
  const [edgeScale, setEdgeScale] = useState(() => Number(localStorage.getItem('gramsleuth.edgeScale') ?? 1));
  const [layoutPaused, setLayoutPaused] = useState(false);
  const [layoutRunning, setLayoutRunning] = useState(false);
  const [snapshotCandidate, setSnapshotCandidate] = useState<SnapshotCandidate | null>(null);
  const [expandedLayers, setExpandedLayers] = useState<ReadonlySet<string>>(() => new Set());
  const [interconnectionMode, setInterconnectionMode] = useState<InterconnectionMode>('regular');
  const [interconnectionStrength, setInterconnectionStrength] = useState(3);
  const [interconnectionMenuOpen, setInterconnectionMenuOpen] = useState(false);
  const [initialGraphLoading, setInitialGraphLoading] = useState(true);
  const [databaseUserCount, setDatabaseUserCount] = useState(0);
  const [renderedNodeCount, setRenderedNodeCount] = useState(0);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const viewRef = useRef(view);
  const selectedIdRef = useRef(selectedId);
  const selectedIdsRef = useRef<ReadonlySet<string>>(selectedIds);
  const expandedLayersRef = useRef(expandedLayers);
  const historyRef = useRef<GraphHistoryEntry[]>([]);
  const allGraphRef = useRef<GraphView | null>(null);
  const ctrlCenterPendingRef = useRef(false);

  viewRef.current = view;
  selectedIdRef.current = selectedId;
  selectedIdsRef.current = selectedIds;
  expandedLayersRef.current = expandedLayers;

  const selectedUser = useMemo(
    () => view.users.find((user) => user.id === selectedId) ?? null,
    [selectedId, view.users],
  );
  const selectedUsers = useMemo(
    () => view.users.filter((user) => selectedIds.has(user.id)),
    [selectedIds, view.users],
  );
  const activeRelationshipSubjectIds = useMemo(
    () => new Set(view.users
      .filter((user) =>
        relationshipIsVisible(user.id, 'followers', expandedLayers) ||
        relationshipIsVisible(user.id, 'following', expandedLayers))
      .map((user) => user.id)),
    [expandedLayers, view.users],
  );

  const commitGraphView = useCallback((
    nextView: GraphView,
    nextSelectedId?: string | null,
    nextExpandedLayers?: ReadonlySet<string>,
    nextSelectedIds?: ReadonlySet<string>,
  ): void => {
    historyRef.current = [
      ...historyRef.current.slice(-49),
      {
        view: viewRef.current,
        selectedId: selectedIdRef.current,
        selectedIds: [...selectedIdsRef.current],
        expandedLayers: [...expandedLayersRef.current],
      },
    ];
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
  }, []);

  const undoGraphOperation = useCallback((): void => {
    const previous = historyRef.current.pop();
    if (!previous) return;
    viewRef.current = previous.view;
    selectedIdRef.current = previous.selectedId;
    const selected = new Set(previous.selectedIds);
    selectedIdsRef.current = selected;
    const layers = new Set(previous.expandedLayers);
    expandedLayersRef.current = layers;
    setView(previous.view);
    setSelectedId(previous.selectedId);
    setSelectedIds(selected);
    setExpandedLayers(layers);
    setNotice({ kind: 'info', message: 'Undid the last graph operation.' });
  }, []);

  const mergeView = useCallback((addition: GraphView): void => {
    const layers = new Set(expandedLayersRef.current);
    for (const edge of addition.edges) {
      for (const layer of edge.layers ?? []) layers.add(layer);
    }
    commitGraphView(mergeGraphViews(viewRef.current, addition), undefined, layers);
  }, [commitGraphView]);
  const selectNode = useCallback((nodeId: string | null, additive = false): void => {
    if (nodeId === null) {
      const empty = new Set<string>();
      selectedIdRef.current = null;
      selectedIdsRef.current = empty;
      setSelectedId(null);
      setSelectedIds(empty);
      return;
    }
    setInspectorOpen(true);
    if (!additive) {
      const single = new Set([nodeId]);
      selectedIdRef.current = nodeId;
      selectedIdsRef.current = single;
      setSelectedId(nodeId);
      setSelectedIds(single);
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
    setSelectedId(primary);
    setSelectedIds(next);
  }, []);
  const onLayoutStateChange = useCallback((running: boolean): void => setLayoutRunning(running), []);
  const onBuildProgress = useCallback((rendered: number): void => setRenderedNodeCount(rendered), []);
  const openCommand = useCallback((mode: CommandMode): void => {
    if (mode === 'build' && viewRef.current.users.length > 0) {
      commitGraphView(emptyGraphView(), null, new Set(), new Set());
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
    expandedLayersRef.current = new Set();
    setView(initialView);
    setRenderedNodeCount(0);
    setSelectedId(null);
    setSelectedIds(new Set());
    setExpandedLayers(new Set());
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
    localStorage.setItem('gramsleuth.nodeScale', String(nodeScale));
  }, [nodeScale]);
  useEffect(() => {
    localStorage.setItem('gramsleuth.edgeScale', String(edgeScale));
  }, [edgeScale]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Control' && event.ctrlKey) ctrlCenterPendingRef.current = false;
      if (
        event.key === 'Control' &&
        !event.repeat &&
        !commandOpen &&
        !snapshotCandidate &&
        !isEditableTarget(event.target)
      ) {
        ctrlCenterPendingRef.current = true;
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
        setSettingsOpen(false);
        setInterconnectionMenuOpen(false);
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
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key !== 'Control') return;
      if (
        ctrlCenterPendingRef.current &&
        !commandOpen &&
        !snapshotCandidate &&
        !isEditableTarget(event.target)
      ) {
        event.preventDefault();
        graphRef.current?.center();
      }
      ctrlCenterPendingRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [commandOpen, openCommand, selectNode, snapshotCandidate, undoGraphOperation]);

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
    const [followers, following] = await Promise.all([
      getAllRelationships(user.id, 'followers'),
      getAllRelationships(user.id, 'following'),
    ]);
    const followersLayer = relationshipLayerKey(user.id, 'followers');
    const followingLayer = relationshipLayerKey(user.id, 'following');
    const nextView = normalizeGraphView({
      users: uniqueUsers([user, ...followers, ...following]),
      edges: [
        ...followers
          .filter((related) => related.id !== user.id)
          .map((related) => relationshipEdge(user.id, related.id, 'followers')),
        ...following
          .filter((related) => related.id !== user.id)
          .map((related) => relationshipEdge(user.id, related.id, 'following')),
      ],
      subjectIds: [user.id],
      resultIds: [],
      hasMore: false,
      description: `Built from ${userLabel(user)}`,
    });
    commitGraphView(
      nextView,
      user.id,
      new Set([followersLayer, followingLayer]),
    );
    setInspectorOpen(true);
    finishCommand();
    setNotice({
      kind: 'success',
      message: `Building from ${userLabel(user)} with ${nextView.users.length - 1} connected users.`,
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
        if (commandMode === 'build') {
          throw new Error('Build mode needs one user. Choose a username, Instagram ID, or name.');
        }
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

  const toggleRelationships = async (label: RelationshipLabel): Promise<void> => {
    if (selectedUsers.length === 0) return;
    const targets = selectedUsers;
    const allVisible = targets.every((user) =>
      relationshipIsVisible(user.id, label, expandedLayersRef.current));
    if (allVisible) {
      const layers = new Set(expandedLayersRef.current);
      let nextView = removeGraphEdgeLayer(viewRef.current, INTERCONNECTIONS_LAYER);
      for (const user of targets) {
        const layer = relationshipLayerKey(user.id, label);
        layers.delete(layer);
        nextView = removeGraphEdgeLayer(nextView, layer);
      }
      nextView = pruneGraphOrphans(nextView, selectedIdsRef.current);
      commitGraphView(nextView, undefined, layers);
      setNotice({
        kind: 'info',
        message: targets.length === 1
          ? `Collapsed ${label} for ${userLabel(targets[0] as User)}.`
          : `Collapsed ${label} for ${targets.length} selected users.`,
      });
      return;
    }

    setBusy(true);
    try {
      const missing = targets.filter((user) =>
        !relationshipIsVisible(user.id, label, expandedLayersRef.current));
      const results = await Promise.all(missing.map(async (user) => ({
        user,
        related: await getAllRelationships(user.id, label),
      })));
      const users = uniqueUsers(results.flatMap(({ user, related }) => [user, ...related]));
      const edges = results.flatMap(({ user, related }) => {
        return related.map((candidate) => relationshipEdge(user.id, candidate.id, label));
      });
      const layers = new Set(expandedLayersRef.current);
      for (const user of missing) layers.add(relationshipLayerKey(user.id, label));
      commitGraphView(mergeGraphViews(viewRef.current, {
        users,
        edges,
        subjectIds: [],
        resultIds: [],
        hasMore: false,
        description: targets.length === 1
          ? `${userLabel(targets[0] as User)} ${label}`
          : `${label} for ${targets.length} selected users`,
      }), undefined, layers);
      setNotice({
        kind: 'success',
        message: targets.length === 1
          ? `Expanded all ${results[0]?.related.length ?? 0} ${label}.`
          : `Expanded ${label} for ${targets.length} selected users.`,
      });
    } catch (error) {
      setApiNotice(error, `Unable to load ${label}.`);
    } finally {
      setBusy(false);
    }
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
    setNotice({ kind: 'info', message: 'Restored all current users and connections.' });
  };

  const builtPercentage = databaseUserCount > 0
    ? Math.min(100, Math.round((renderedNodeCount / databaseUserCount) * 100))
    : 0;
  const showingAllConnections = view.description === 'All current users and connections' &&
    view.users.length === databaseUserCount;
  const followersLayerState = relationshipSelectionState(selectedUsers, 'followers', expandedLayers);
  const followingLayerState = relationshipSelectionState(selectedUsers, 'following', expandedLayers);

  const exportSql = (): void => {
    if (view.users.length === 0) return;
    downloadTextFile(
      buildSqlExport(view),
      `gramsleuth-graph-${utcFileStamp()}.sql`,
      'text/sql;charset=utf-8',
    );
    setNotice({ kind: 'success', message: `Exported ${view.users.length} nodes and ${view.edges.length} edges as SQL.` });
  };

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
              onClick={showAllGraph}
              disabled={!allGraphRef.current || showingAllConnections}
            >
              Show all
            </button>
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
            <button className="topbar-button" type="button" onClick={exportSql} disabled={view.users.length === 0}>Export SQL</button>
            <button className="topbar-button" type="button" onClick={() => void graphRef.current?.exportPng()} disabled={view.users.length === 0}>Save image</button>
          </div>
        </div>
        <div className="topbar-search-center">
          <button className="topbar-button search-action" type="button" onClick={() => openCommand('search')}>
            <span>Search graph</span><kbd>Space</kbd>
          </button>
        </div>
        <div className="topbar-actions">
          <div className="interconnection-picker">
            <button
              type="button"
              className={`topbar-button interconnection-button ${interconnectionMode !== 'none' ? 'active' : ''}`}
              aria-expanded={interconnectionMenuOpen}
              onClick={() => setInterconnectionMenuOpen((open) => !open)}
              disabled={busy || view.users.length < 2}
            >
              <i className="relationship-dot interconnections" aria-hidden="true" />
              {INTERCONNECTION_MODE_LABELS[interconnectionMode]}
            </button>
            {interconnectionMenuOpen && (
              <div className="layer-mode-menu" role="menu" aria-label="Interconnection display mode">
                {(Object.keys(INTERCONNECTION_MODE_LABELS) as InterconnectionMode[]).map((mode) => (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={interconnectionMode === mode}
                    className={interconnectionMode === mode ? 'selected' : ''}
                    key={mode}
                    onClick={() => {
                      setInterconnectionMode(mode);
                      setInterconnectionMenuOpen(false);
                    }}
                  >
                    {INTERCONNECTION_MODE_LABELS[mode]}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="settings-anchor">
            <button className="topbar-button" type="button" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}>Layout</button>
            {settingsOpen && (
              <div className="settings-popover">
                <label>
                  <span>Dispersion <b>{dispersion}</b></span>
                  <input type="range" min="0" max="200" value={dispersion} onChange={(event) => setDispersion(Number(event.target.value))} />
                </label>
                <label>
                  <span>Node size <b>{Math.round(nodeScale * 100)}%</b></span>
                  <input type="range" min="50" max="300" value={nodeScale * 100} onChange={(event) => setNodeScale(Number(event.target.value) / 100)} />
                </label>
                <label>
                  <span>Line thickness <b>{Math.round(edgeScale * 100)}%</b></span>
                  <input type="range" min="25" max="400" value={edgeScale * 100} onChange={(event) => setEdgeScale(Number(event.target.value) / 100)} />
                </label>
                <div className="popover-actions">
                  <button type="button" className="secondary-button" onClick={() => setLayoutPaused((paused) => !paused)}>{layoutPaused ? 'Resume' : 'Pause'}</button>
                  <button type="button" className="secondary-button" onClick={() => graphRef.current?.restartLayout()}>Re-run</button>
                  <button type="button" className="secondary-button" onClick={() => { setDispersion(52); setNodeScale(1); setEdgeScale(1); }}>Reset</button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className={`workspace ${inspectorOpen ? '' : 'inspector-closed'}`}>
        <section className="graph-pane" aria-label="Graph workspace">
          <GraphCanvas
            ref={graphRef}
            view={view}
            selectedId={selectedId}
            selectedIds={selectedIds}
            activeSubjectIds={activeRelationshipSubjectIds}
            interconnectionMode={interconnectionMode}
            interconnectionStrength={interconnectionStrength}
            dispersion={dispersion}
            nodeScale={nodeScale}
            edgeScale={edgeScale}
            layoutPaused={layoutPaused}
            onSelect={selectNode}
            onLayoutStateChange={onLayoutStateChange}
            onBuildProgress={onBuildProgress}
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

          {selectedUsers.length > 0 && (
            <div className="quick-expand">
              <span>{selectedUsers.length === 1 && selectedUser
                ? `Relationship layers for ${userLabel(selectedUser)}`
                : `Relationship layers for ${selectedUsers.length} selected users`}</span>
              <button
                type="button"
                className={`relationship-button followers ${followersLayerState}`}
                aria-pressed={followersLayerState === 'partial' ? 'mixed' : followersLayerState === 'active'}
                onClick={() => void toggleRelationships('followers')}
                disabled={busy}
              >
                <i className="relationship-dot incoming" aria-hidden="true" />
                Followers
              </button>
              <button
                type="button"
                className={`relationship-button following ${followingLayerState}`}
                aria-pressed={followingLayerState === 'partial' ? 'mixed' : followingLayerState === 'active'}
                onClick={() => void toggleRelationships('following')}
                disabled={busy}
              >
                <i className="relationship-dot outgoing" aria-hidden="true" />
                Following
              </button>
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
            dispersion={dispersion}
            nodeScale={nodeScale}
            edgeScale={edgeScale}
            layoutPaused={layoutPaused}
            onSetInterconnectionMode={(mode) => {
              setInterconnectionMode(mode);
              setInterconnectionMenuOpen(false);
            }}
            onSetInterconnectionStrength={(value) => setInterconnectionStrength(
              Number.isFinite(value) ? Math.max(3, Math.floor(value)) : 3)}
            onSetDispersion={setDispersion}
            onSetNodeScale={setNodeScale}
            onSetEdgeScale={setEdgeScale}
            onToggleLayoutPaused={() => setLayoutPaused((paused) => !paused)}
            onRestartLayout={() => graphRef.current?.restartLayout()}
            onResetLayout={() => { setDispersion(52); setNodeScale(1); setEdgeScale(1); }}
          />
        )}
      </main>

      <footer className="statusbar">
        <span className={connected ? 'connection connected' : 'connection'}>
          <i /> {connected ? `${provider === 'postgresql' ? 'PostgreSQL' : 'SQLite'} ready` : 'Backend unavailable'}
        </span>
        <span>{renderedNodeCount.toLocaleString()} nodes <b className="built-percentage">{builtPercentage}%</b></span>
        <span>{view.edges.length.toLocaleString()} directed edges</span>
        <span>{layoutRunning ? 'Layout running' : layoutPaused ? 'Layout paused' : 'Layout settled'}</span>
        {view.hasMore && <span className="truncated">Bounded result — more data available</span>}
        <div className="footer-relation-key" aria-label="Graph relationship legend">
          <span className="footer-key-item subject-text"><i className="footer-key-dot subject" aria-hidden="true" />Subject</span>
          <span>·</span>
          <span className="footer-key-item result-text"><i className="footer-key-dot result" aria-hidden="true" />Result</span>
          <span>·</span>
          <span className="footer-key-item connected-text"><i className="footer-key-dot connected" aria-hidden="true" />Connected Selection</span>
          <span>·</span>
          <span className="follows-text">→ Follows</span>
        </div>
        <span className="status-hint">+ − zoom · Backspace fit · Shift-click multi-select · Ctrl+Z undo · Esc deselect · Ctrl center · Tab panel</span>
      </footer>

      {commandOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCommandOpen(false); }}>
          <section className="command-palette" role="dialog" aria-modal="true" aria-label={commandMode === 'build' ? 'Choose a root user' : 'Graph search'}>
            <div className="command-input-row">
              <span className="prompt-mark">›</span>
              <input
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
                placeholder={commandMode === 'build' ? 'Choose root by @username, Instagram ID, or name…' : 'Search @username, Instagram ID, name, or set equation…'}
                aria-label={commandMode === 'build' ? 'Choose a root user' : 'Search users or enter a set equation'}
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
            {commandMode === 'search' && <div className="command-help">
              <div><b>Set equation examples</b></div>
              <code>following(@alice) & following(@bob)</code>
              <code>followers(@alice) - followers(@bob)</code>
              <p>Use one direction and one operator per Version 1 equation: <b>| union</b>, <b>& intersection</b>, or <b>− difference</b>.</p>
            </div>}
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
