import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  ApiError,
  combineGraph,
  getReadiness,
  getRelationships,
  getUserById,
  getUserByUsername,
  importSnapshot,
  searchUsers,
} from './api';
import type { GraphCanvasHandle } from './GraphCanvas';
import { GraphCanvas } from './GraphCanvas';
import type { GraphView, SnapshotPreview, User } from './domain';
import { userLabel } from './domain';
import { buildSqlExport, downloadTextFile } from './exportSql';
import { emptyGraphView, mergeGraphViews } from './graphView';
import { looksLikeSetExpression, parseSetExpression, resolveReferences } from './search';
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

function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (
    target.matches('input, textarea, select, button, [contenteditable="true"]') ||
    Boolean(target.closest('[role="dialog"]'))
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

export default function App() {
  const graphRef = useRef<GraphCanvasHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<GraphView>(() => emptyGraphView());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [command, setCommand] = useState('');
  const [suggestions, setSuggestions] = useState<readonly User[]>([]);
  const [suggestionLoading, setSuggestionLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [provider, setProvider] = useState<'sqlite' | 'postgresql' | null>(null);
  const [connected, setConnected] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dispersion, setDispersion] = useState(() => Number(localStorage.getItem('gramsleuth.dispersion') ?? 52));
  const [nodeScale, setNodeScale] = useState(() => Number(localStorage.getItem('gramsleuth.nodeScale') ?? 1));
  const [layoutPaused, setLayoutPaused] = useState(false);
  const [layoutRunning, setLayoutRunning] = useState(false);
  const [snapshotCandidate, setSnapshotCandidate] = useState<SnapshotCandidate | null>(null);

  const selectedUser = useMemo(
    () => view.users.find((user) => user.id === selectedId) ?? null,
    [selectedId, view.users],
  );

  const mergeView = useCallback((addition: GraphView): void => {
    setView((current) => mergeGraphViews(current, addition));
  }, []);
  const selectNode = useCallback((nodeId: string | null): void => setSelectedId(nodeId), []);
  const onLayoutStateChange = useCallback((running: boolean): void => setLayoutRunning(running), []);

  useEffect(() => {
    const controller = new AbortController();
    void getReadiness(controller.signal)
      .then((ready) => {
        setProvider(ready.provider);
        setConnected(true);
      })
      .catch(() => {
        setConnected(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    localStorage.setItem('gramsleuth.dispersion', String(dispersion));
  }, [dispersion]);
  useEffect(() => {
    localStorage.setItem('gramsleuth.nodeScale', String(nodeScale));
  }, [nodeScale]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.code !== 'Space' || commandOpen || isEditableTarget(event.target)) return;
      event.preventDefault();
      setCommandOpen(true);
      setNotice(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandOpen]);

  useEffect(() => {
    if (!commandOpen || looksLikeSetExpression(command) || command.trim().length < 2) {
      setSuggestions([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSuggestionLoading(true);
      void searchUsers(command, controller.signal)
        .then(setSuggestions)
        .catch(() => setSuggestions([]))
        .finally(() => setSuggestionLoading(false));
    }, 180);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [command, commandOpen]);

  const setApiNotice = (error: unknown, fallback: string): void => {
    if (error instanceof ApiError) {
      setNotice({ kind: 'error', message: error.message, ...(error.requestId ? { requestId: error.requestId } : {}) });
    } else {
      setNotice({ kind: 'error', message: error instanceof Error ? error.message : fallback });
    }
  };

  const focusUser = (user: User): void => {
    setView({
      users: [user],
      edges: [],
      subjectIds: [user.id],
      resultIds: [],
      hasMore: false,
      description: `Focused on ${userLabel(user)}`,
    });
    setSelectedId(user.id);
    setCommandOpen(false);
    setCommand('');
    setSuggestions([]);
  };

  const executeEquation = async (): Promise<void> => {
    const expression = parseSetExpression(command);
    const subjects = await resolveReferences(expression.references, getUserById, getUserByUsername);
    const page = await combineGraph(
      subjects.map((subject) => subject.id),
      expression.direction,
      expression.operation,
    );
    setView({
      users: uniqueUsers([...subjects, ...page.items]),
      edges: page.edges,
      subjectIds: subjects.map((subject) => subject.id),
      resultIds: page.items.map((user) => user.id),
      hasMore: page.hasMore,
      description: expression.source,
    });
    setSelectedId(subjects[0]?.id ?? null);
    setCommandOpen(false);
    setCommand('');
    setSuggestions([]);
    setNotice({
      kind: 'success',
      message: `Loaded ${page.items.length} set result${page.items.length === 1 ? '' : 's'}.`,
    });
  };

  const executeCommand = async (): Promise<void> => {
    if (!command.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      if (looksLikeSetExpression(command)) {
        await executeEquation();
        return;
      }
      const results = suggestions.length > 0 ? suggestions : await searchUsers(command);
      const first = results[0];
      if (!first) throw new Error('No matching user was found. Try an exact @username, Instagram ID, or name prefix.');
      focusUser(first);
    } catch (error) {
      setApiNotice(error, 'Search could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const addFirstRelationships = async (label: 'followers' | 'following'): Promise<void> => {
    if (!selectedUser) return;
    setBusy(true);
    try {
      const page = await getRelationships(selectedUser.id, label, 0, 100);
      const edges = page.items.map((user) => label === 'following'
        ? { followerId: selectedUser.id, followedId: user.id }
        : { followerId: user.id, followedId: selectedUser.id });
      mergeView({
        users: [selectedUser, ...page.items],
        edges,
        subjectIds: [selectedUser.id],
        resultIds: page.items.map((user) => user.id),
        hasMore: page.hasMore,
        description: `${userLabel(selectedUser)} ${label}`,
      });
      setNotice({ kind: 'success', message: `Added ${page.items.length} ${label}.` });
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
        <div className="brand" aria-label="Gramsleuth Graph Explorer">
          <div className="brand-mark">G</div>
          <div>
            <strong>Gramsleuth</strong>
            <span>Graph Explorer</span>
          </div>
        </div>
        <div className="topbar-actions">
          <button className="topbar-button search-action" type="button" onClick={() => setCommandOpen(true)}>
            <span>Search graph</span><kbd>Space</kbd>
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
          <div className="settings-anchor">
            <button className="topbar-button" type="button" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}>Layout</button>
            {settingsOpen && (
              <div className="settings-popover">
                <label>
                  <span>Dispersion <b>{dispersion}</b></span>
                  <input type="range" min="0" max="100" value={dispersion} onChange={(event) => setDispersion(Number(event.target.value))} />
                </label>
                <label>
                  <span>Node size <b>{Math.round(nodeScale * 100)}%</b></span>
                  <input type="range" min="50" max="300" value={nodeScale * 100} onChange={(event) => setNodeScale(Number(event.target.value) / 100)} />
                </label>
                <div className="popover-actions">
                  <button type="button" className="secondary-button" onClick={() => setLayoutPaused((paused) => !paused)}>{layoutPaused ? 'Resume' : 'Pause'}</button>
                  <button type="button" className="secondary-button" onClick={() => graphRef.current?.restartLayout()}>Re-run</button>
                  <button type="button" className="secondary-button" onClick={() => { setDispersion(52); setNodeScale(1); }}>Reset</button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="workspace">
        <section className="graph-pane" aria-label="Graph workspace">
          <GraphCanvas
            ref={graphRef}
            view={view}
            selectedId={selectedId}
            dispersion={dispersion}
            nodeScale={nodeScale}
            layoutPaused={layoutPaused}
            onSelect={selectNode}
            onLayoutStateChange={onLayoutStateChange}
          />

          {view.users.length === 0 && (
            <div className="empty-state">
              <div className="empty-orbit"><span /><span /><span /></div>
              <div className="eyebrow">Start an investigation</div>
              <h1>Find the shape of a network.</h1>
              <p>Search for an Instagram user, then expand their followers and following as a directed, interactive graph.</p>
              <button className="primary-button" type="button" onClick={() => setCommandOpen(true)}>Search users or enter a set equation</button>
              <small>Tip: press Space from anywhere on the graph.</small>
            </div>
          )}

          <div className="camera-controls" aria-label="Graph camera controls">
            <button type="button" onClick={() => graphRef.current?.zoomIn()} aria-label="Zoom in">+</button>
            <button type="button" onClick={() => graphRef.current?.zoomOut()} aria-label="Zoom out">−</button>
            <button type="button" className="fit-button" onClick={() => graphRef.current?.fit()}>Fit</button>
          </div>

          <div className="graph-legend">
            <span><i className="legend-dot subject" /> Subject</span>
            <span><i className="legend-dot result" /> Result</span>
            <span><i className="legend-arrow">→</i> follows</span>
          </div>

          {selectedUser && view.edges.length === 0 && (
            <div className="quick-expand">
              <span>Expand {userLabel(selectedUser)}</span>
              <button type="button" onClick={() => void addFirstRelationships('followers')} disabled={busy}>Followers</button>
              <button type="button" onClick={() => void addFirstRelationships('following')} disabled={busy}>Following</button>
            </div>
          )}
        </section>

        <UserInspector
          user={selectedUser}
          onMerge={mergeView}
          onSelect={(id) => setSelectedId(id)}
          onClose={() => setSelectedId(null)}
        />
      </main>

      <footer className="statusbar">
        <span className={connected ? 'connection connected' : 'connection'}>
          <i /> {connected ? `${provider === 'postgresql' ? 'PostgreSQL' : 'SQLite'} ready` : 'Backend unavailable'}
        </span>
        <span>{view.users.length.toLocaleString()} nodes</span>
        <span>{view.edges.length.toLocaleString()} directed edges</span>
        <span>{layoutRunning ? 'Layout running' : layoutPaused ? 'Layout paused' : 'Layout settled'}</span>
        {view.hasMore && <span className="truncated">Bounded result — more data available</span>}
        <span className="status-hint">Drag nodes · drag empty space to pan · scroll to zoom</span>
      </footer>

      {notice && (
        <div className={`notice ${notice.kind}`} role="status">
          <span>{notice.message}</span>
          {notice.requestId && <small>Request {notice.requestId}</small>}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message">×</button>
        </div>
      )}

      {commandOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCommandOpen(false); }}>
          <section className="command-palette" role="dialog" aria-modal="true" aria-label="Graph search">
            <div className="command-input-row">
              <span className="prompt-mark">›</span>
              <input
                autoFocus
                value={command}
                onChange={(event) => setCommand(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setCommandOpen(false);
                  if (event.key === 'Enter') void executeCommand();
                }}
                placeholder="Search @username, Instagram ID, name, or set equation…"
                aria-label="Search users or enter a set equation"
              />
              {busy || suggestionLoading ? <span className="command-spinner" /> : <kbd>Esc</kbd>}
            </div>
            {suggestions.length > 0 && !looksLikeSetExpression(command) && (
              <ul className="suggestion-list">
                {suggestions.map((user, index) => (
                  <li key={user.id}>
                    <button type="button" className={index === 0 ? 'active' : ''} onClick={() => focusUser(user)}>
                      <span className="suggestion-avatar">{(user.username || user.name || '?')[0]?.toUpperCase()}</span>
                      <span><strong>{userLabel(user)}</strong><small>{user.name || user.id}</small></span>
                      <code>{user.id}</code>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="command-help">
              <div><b>Set equation examples</b></div>
              <code>following(@alice) & following(@bob)</code>
              <code>followers(@alice) - followers(@bob)</code>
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
