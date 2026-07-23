import { useEffect, useState } from 'react';

import { ApiError, getAllRelationships, getFollowerChanges } from './api';
import type { FollowerChanges, GraphView, InterconnectionMode, RelationshipLabel, User } from './domain';
import { formatTimestamp, relationshipEdge, userLabel } from './domain';

interface RelationshipState {
  readonly items: readonly User[];
  readonly loading: boolean;
  readonly error: string | null;
}

const EMPTY_RELATIONSHIPS: RelationshipState = {
  items: [],
  loading: false,
  error: null,
};

interface ChangesState {
  readonly value: FollowerChanges | null;
  readonly loading: boolean;
  readonly error: string | null;
}

export interface ReciprocalGroupOption {
  readonly id: string;
  readonly label: string;
  readonly memberCount: number;
  readonly color: string;
  readonly colored: boolean;
}

const EMPTY_CHANGES: ChangesState = { value: null, loading: false, error: null };

function ChangeList({
  title,
  users,
  tone,
}: {
  readonly title: string;
  readonly users: readonly User[];
  readonly tone: 'followed' | 'unfollowed';
}) {
  return (
    <div className={`change-group ${tone}`}>
      <h3>{title} <span>{users.length}</span></h3>
      {users.length === 0 ? (
        <p className="muted">No users {tone === 'followed' ? 'followed' : 'unfollowed'} this account.</p>
      ) : (
        <ul className="relationship-list change-list">
          {users.map((changedUser) => (
            <li key={changedUser.id}>
              <span>{userLabel(changedUser)}</span>
              <small>{changedUser.name || changedUser.id}</small>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface UserInspectorProps {
  readonly user: User | null;
  readonly onMerge: (view: GraphView) => void;
  readonly onSelect: (userId: string) => void;
  readonly interconnectionMode: InterconnectionMode;
  readonly interconnectionStrength: number;
  readonly recursionDepth: number;
  readonly colorRegularInterconnections: boolean;
  readonly reciprocalGroups: readonly ReciprocalGroupOption[];
  readonly dispersion: number;
  readonly attraction: number;
  readonly nodeScale: number;
  readonly edgeScale: number;
  readonly usernameTolerance: number;
  readonly onSetInterconnectionMode: (mode: InterconnectionMode) => void;
  readonly onSetInterconnectionStrength: (value: number) => void;
  readonly onSetRecursionDepth: (value: number) => void;
  readonly onToggleRegularInterconnectionColors: () => void;
  readonly onToggleReciprocalGroupColor: (selectionId: string) => void;
  readonly onSetDispersion: (value: number) => void;
  readonly onSetAttraction: (value: number) => void;
  readonly onSetNodeScale: (value: number) => void;
  readonly onSetEdgeScale: (value: number) => void;
  readonly onSetUsernameTolerance: (value: number) => void;
}

export function UserInspector({
  user,
  onMerge,
  onSelect,
  interconnectionMode,
  interconnectionStrength,
  recursionDepth,
  colorRegularInterconnections,
  reciprocalGroups,
  dispersion,
  attraction,
  nodeScale,
  edgeScale,
  usernameTolerance,
  onSetInterconnectionMode,
  onSetInterconnectionStrength,
  onSetRecursionDepth,
  onToggleRegularInterconnectionColors,
  onToggleReciprocalGroupColor,
  onSetDispersion,
  onSetAttraction,
  onSetNodeScale,
  onSetEdgeScale,
  onSetUsernameTolerance,
}: UserInspectorProps) {
  const [openSection, setOpenSection] = useState<RelationshipLabel | 'changes' | 'reciprocal' | null>(null);
  const [emptyLayoutOpen, setEmptyLayoutOpen] = useState(false);
  const [following, setFollowing] = useState<RelationshipState>(EMPTY_RELATIONSHIPS);
  const [followers, setFollowers] = useState<RelationshipState>(EMPTY_RELATIONSHIPS);
  const [changes, setChanges] = useState<ChangesState>(EMPTY_CHANGES);
  const stateFor = (label: RelationshipLabel): RelationshipState => label === 'following' ? following : followers;
  const setStateFor = (label: RelationshipLabel, value: RelationshipState): void => {
    if (label === 'following') setFollowing(value);
    else setFollowers(value);
  };

  useEffect(() => {
    setOpenSection(null);
    setFollowing(EMPTY_RELATIONSHIPS);
    setFollowers(EMPTY_RELATIONSHIPS);
    setChanges(EMPTY_CHANGES);
  }, [user?.id]);

  const load = async (label: RelationshipLabel): Promise<void> => {
    if (!user) return;
    const current = stateFor(label);
    setStateFor(label, { ...current, loading: true, error: null });
    try {
      const users = await getAllRelationships(user.id, label);
      setStateFor(label, {
        items: users,
        loading: false,
        error: null,
      });
    } catch (error) {
      setStateFor(label, {
        ...current,
        loading: false,
        error: error instanceof Error ? error.message : 'Unable to load relationships.',
      });
    }
  };

  const toggle = (label: RelationshipLabel): void => {
    const next = openSection === label ? null : label;
    setOpenSection(next);
    if (next && stateFor(label).items.length === 0 && !stateFor(label).loading) void load(label);
  };

  const toggleChanges = (): void => {
    const next = openSection === 'changes' ? null : 'changes';
    setOpenSection(next);
    if (next && !changes.value && !changes.loading) {
      if (!user) return;
      setChanges({ value: null, loading: true, error: null });
      void getFollowerChanges(user.id)
        .then((value) => setChanges({ value, loading: false, error: null }))
        .catch((error: unknown) => setChanges({
          value: null,
          loading: false,
          error: error instanceof ApiError && error.code === 'route_not_found'
            ? 'Changes requires the updated backend. Restart the backend, then reopen this section.'
            : error instanceof Error ? error.message : 'Unable to load follower changes.',
        }));
    }
  };

  const addUsers = (label: RelationshipLabel, users: readonly User[]): void => {
    if (!user) return;
    onMerge({
      users: [user, ...users],
      edges: users.map((related) => relationshipEdge(user.id, related.id, label)),
      subjectIds: [],
      resultIds: [],
      description: `${userLabel(user)} ${label}`,
    });
  };

  const exportUsers = (label: RelationshipLabel, users: readonly User[]): void => {
    if (!user) return;
    const rows = [
      'Username\tName\tInstagram ID',
      ...users.map((related) => [
        related.username ? `@${related.username}` : '',
        related.name ?? '',
        related.id,
      ].join('\t')),
    ];
    const blob = new Blob([`${rows.join('\n')}\n`], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    const subject = (user.username || user.id).replace(/[^a-zA-Z0-9._-]+/g, '-');
    anchor.href = url;
    anchor.download = `${subject}-${label}.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  if (!user) {
    return (
      <aside className="inspector inspector-empty" aria-label="User inspector">
        <div className="inspector-heading">
          <h2>Select User</h2>
        </div>
        <p>Click any user in the graph to inspect identity details and expand their relationships.</p>
        <div className="empty-inspector-controls">
          <button
            className="secondary-button full-button"
            type="button"
            aria-expanded={emptyLayoutOpen}
            onClick={() => setEmptyLayoutOpen((open) => !open)}
          >
            Layout
          </button>
          {emptyLayoutOpen && (
            <div className="inspector-layout-controls">
              <label>
                <span>Dispersion <b>{dispersion}</b></span>
                <input type="range" min="0" max="300" value={dispersion} onChange={(event) => onSetDispersion(Number(event.target.value))} />
              </label>
              <label>
                <span>Attraction <b>{attraction}</b></span>
                <input type="range" min="0" max="200" value={attraction} onChange={(event) => onSetAttraction(Number(event.target.value))} />
                <small>Connected users pull together; unrelated users repel. Default: 100.</small>
              </label>
              <label>
                <span>Node size <b>{Math.round(nodeScale * 100)}%</b></span>
                <input type="range" min="50" max="300" value={nodeScale * 100} onChange={(event) => onSetNodeScale(Number(event.target.value) / 100)} />
              </label>
              <label>
                <span>Line thickness <b>{Math.round(edgeScale * 100)}%</b></span>
                <input type="range" min="25" max="400" value={edgeScale * 100} onChange={(event) => onSetEdgeScale(Number(event.target.value) / 100)} />
              </label>
              <label>
                <span>Username Tolerance <b>{usernameTolerance === 0 ? 'Always' : usernameTolerance}</b></span>
                <input type="range" min="0" max="30" value={usernameTolerance} onChange={(event) => onSetUsernameTolerance(Number(event.target.value))} />
                <small>Lower values keep usernames visible farther out.</small>
              </label>
            </div>
          )}
          <div className="inspector-mode-buttons" aria-label="Interconnection display mode">
            {([
              ['regular', 'Regular View'],
              ['none', 'No Interconnections'],
              ['only', 'Only Interconnections'],
            ] as const).map(([mode, label]) => (
              <button
                type="button"
                key={mode}
                className={interconnectionMode === mode ? 'selected' : ''}
                aria-pressed={interconnectionMode === mode}
                onClick={() => onSetInterconnectionMode(mode)}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="regular-color-control">
            <input
              type="checkbox"
              checked={colorRegularInterconnections}
              onChange={onToggleRegularInterconnectionColors}
            />
            <span>Color reciprocal groups in Regular View</span>
          </label>
          <label className="interconnection-strength-control">
            <span>Interconnection Strength</span>
            <input
              type="number"
              min="3"
              step="1"
              value={interconnectionStrength}
              onChange={(event) => onSetInterconnectionStrength(Number(event.target.value))}
            />
            <small>Minimum size of a fully reciprocal group. Default: 3.</small>
          </label>
          <label className="interconnection-strength-control">
            <span>Depth of Recursion</span>
            <input
              type="number"
              min="1"
              step="1"
              value={recursionDepth}
              onChange={(event) => onSetRecursionDepth(Number(event.target.value))}
            />
            <small>How many relationship levels Build follows. Default: 1.</small>
          </label>
        </div>
        <div className="direction-key">
          <span><i className="key-line outgoing" /> Selected user follows</span>
          <span><i className="key-line incoming" /> Follows selected user</span>
        </div>
      </aside>
    );
  }

  return (
    <aside className="inspector inspector-selected" aria-label={`User inspector for ${userLabel(user)}`}>
      <div className="inspector-heading">
        <div className="eyebrow">Selected User</div>
      </div>

      <div className="identity-card">
        <p><span>Username:</span> {user.username || 'Unknown'}</p>
        <p><span>Name:</span> {user.name || 'Unknown'}</p>
        <p><span>Instagram ID:</span> <code>{user.id}</code></p>
      </div>

      <div className="relationship-sections">
        <section className="relationship-section">
          <button
            type="button"
            className="relationship-toggle"
            aria-expanded={openSection === 'reciprocal'}
            onClick={() => setOpenSection((current) => current === 'reciprocal' ? null : 'reciprocal')}
          >
            <span className="relationship-title"><b>Reciprocal Groups</b><small>Triangle groups containing this user</small></span>
            <span className="loaded-count">
              {reciprocalGroups.length} total
              <b>{openSection === 'reciprocal' ? '−' : '+'}</b>
            </span>
          </button>
          {openSection === 'reciprocal' && (
            <div className="relationship-content reciprocal-groups-content">
              {reciprocalGroups.length === 0 ? (
                <p className="muted">This user is not in a reciprocal group at the current strength.</p>
              ) : (
                <ul className="reciprocal-group-list">
                  {reciprocalGroups.map((group) => (
                    <li key={group.id}>
                      <button
                        type="button"
                        className={group.colored ? 'colored' : 'plain'}
                        aria-pressed={group.colored}
                        onClick={() => onToggleReciprocalGroupColor(group.id)}
                      >
                        <i style={{ background: group.colored ? group.color : '#52625e' }} aria-hidden="true" />
                        <span><b>{group.memberCount} users</b><small>{group.label}</small></span>
                        <em>{group.colored ? 'Color on' : 'Plain'}</em>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
        {(['following', 'followers'] as const).map((label) => {
          const relationshipState = stateFor(label);
          const open = openSection === label;
          const title = label === 'followers' ? 'Followers' : 'Following';
          const description = label === 'followers'
            ? 'Users who follow this account'
            : 'Users this account follows';
          return (
            <section className="relationship-section" key={label}>
              <button
                type="button"
                className="relationship-toggle"
                aria-expanded={open}
                onClick={() => toggle(label)}
              >
                <span className="relationship-title"><b>{title}</b><small>{description}</small></span>
                <span className="loaded-count">
                  {relationshipState.items.length > 0 ? `${relationshipState.items.length} total` : ''}
                  <b>{open ? '−' : '+'}</b>
                </span>
              </button>
              {open && (
                <div className="relationship-content">
                  {relationshipState.error && <p className="inline-error">{relationshipState.error}</p>}
                  {relationshipState.items.length > 0 && (
                    <>
                      <div className="relationship-content-actions">
                        <button className="secondary-button" type="button" onClick={() => addUsers(label, relationshipState.items)}>
                          Add all users to graph
                        </button>
                        <button className="secondary-button" type="button" onClick={() => exportUsers(label, relationshipState.items)}>
                          Export .txt
                        </button>
                      </div>
                      <ul className="relationship-list">
                        {relationshipState.items.map((related) => (
                          <li key={related.id}>
                            <button
                              type="button"
                              onClick={() => {
                                addUsers(label, [related]);
                                onSelect(related.id);
                              }}
                            >
                              <span>{userLabel(related)}</span>
                              <small>{related.name || related.id}</small>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {!relationshipState.loading && !relationshipState.error && relationshipState.items.length === 0 && (
                    <p className="muted">No current {label} found.</p>
                  )}
                  {relationshipState.loading && <p className="loading-line">Loading {label}…</p>}
                </div>
              )}
            </section>
          );
        })}
        <section className="relationship-section">
          <button
            type="button"
            className="relationship-toggle"
            aria-expanded={openSection === 'changes'}
            onClick={toggleChanges}
          >
            <span className="relationship-title"><b>Changes</b><small>Follower changes since the previous snapshot</small></span>
            <span className="loaded-count">
              {changes.value ? `${changes.value.followedBy.length + changes.value.unfollowedBy.length} total` : ''}
              <b>{openSection === 'changes' ? '−' : '+'}</b>
            </span>
          </button>
          {openSection === 'changes' && (
            <div className="relationship-content changes-content">
              {changes.error && <p className="inline-error">{changes.error}</p>}
              {changes.loading && <p className="loading-line">Loading changes…</p>}
              {changes.value && changes.value.previousSnapshotAt === null && (
                <p className="muted">A second follower snapshot is needed before changes can be compared.</p>
              )}
              {changes.value && changes.value.previousSnapshotAt !== null && changes.value.currentSnapshotAt !== null && (
                <>
                  <p className="change-period">
                    {formatTimestamp(changes.value.previousSnapshotAt)} to {formatTimestamp(changes.value.currentSnapshotAt)}
                  </p>
                  <ChangeList title="Followed" users={changes.value.followedBy} tone="followed" />
                  <ChangeList title="Unfollowed" users={changes.value.unfollowedBy} tone="unfollowed" />
                </>
              )}
            </div>
          )}
        </section>
      </div>

      <dl className="observation-details">
        <div><dt>First seen</dt><dd>{formatTimestamp(user.firstSeenAt)}</dd></div>
        <div><dt>Last seen</dt><dd>{formatTimestamp(user.lastSeenAt)}</dd></div>
        <div><dt>Profile updated</dt><dd>{formatTimestamp(user.updatedAt)}</dd></div>
      </dl>
    </aside>
  );
}
