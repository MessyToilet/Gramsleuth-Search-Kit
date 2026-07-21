import { useEffect, useState } from 'react';

import { getRelationships } from './api';
import type { GraphEdge, GraphView, RelationshipLabel, User } from './domain';
import { formatTimestamp, userLabel } from './domain';

interface RelationshipState {
  readonly items: readonly User[];
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly error: string | null;
}

const EMPTY_RELATIONSHIPS: RelationshipState = {
  items: [],
  hasMore: false,
  loading: false,
  error: null,
};

interface UserInspectorProps {
  readonly user: User | null;
  readonly onMerge: (view: GraphView) => void;
  readonly onSelect: (userId: string) => void;
  readonly onClose: () => void;
}

function relationEdge(subjectId: string, relatedId: string, label: RelationshipLabel): GraphEdge {
  return label === 'following'
    ? { followerId: subjectId, followedId: relatedId }
    : { followerId: relatedId, followedId: subjectId };
}

export function UserInspector({ user, onMerge, onSelect, onClose }: UserInspectorProps) {
  const [openSection, setOpenSection] = useState<RelationshipLabel | null>(null);
  const [following, setFollowing] = useState<RelationshipState>(EMPTY_RELATIONSHIPS);
  const [followers, setFollowers] = useState<RelationshipState>(EMPTY_RELATIONSHIPS);
  const stateFor = (label: RelationshipLabel): RelationshipState => label === 'following' ? following : followers;
  const setStateFor = (label: RelationshipLabel, value: RelationshipState): void => {
    if (label === 'following') setFollowing(value);
    else setFollowers(value);
  };

  useEffect(() => {
    setOpenSection(null);
    setFollowing(EMPTY_RELATIONSHIPS);
    setFollowers(EMPTY_RELATIONSHIPS);
  }, [user?.id]);

  const load = async (label: RelationshipLabel, append: boolean): Promise<void> => {
    if (!user) return;
    const current = stateFor(label);
    setStateFor(label, { ...current, loading: true, error: null });
    try {
      const page = await getRelationships(user.id, label, append ? current.items.length : 0, 100);
      setStateFor(label, {
        items: append ? [...current.items, ...page.items] : page.items,
        hasMore: page.hasMore,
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
    if (next && stateFor(label).items.length === 0 && !stateFor(label).loading) void load(label, false);
  };

  const addUsers = (label: RelationshipLabel, users: readonly User[]): void => {
    if (!user) return;
    onMerge({
      users: [user, ...users],
      edges: users.map((related) => relationEdge(user.id, related.id, label)),
      subjectIds: [user.id],
      resultIds: users.map((related) => related.id),
      description: `${userLabel(user)} ${label}`,
    });
  };

  if (!user) {
    return (
      <aside className="inspector inspector-empty" aria-label="User inspector">
        <div className="eyebrow">Investigation focus</div>
        <h2>Select a node</h2>
        <p>Click any user in the graph to inspect identity details and expand their relationships.</p>
        <div className="direction-key">
          <span><i className="key-line outgoing" /> Selected user follows</span>
          <span><i className="key-line incoming" /> Follows selected user</span>
        </div>
      </aside>
    );
  }

  return (
    <aside className="inspector" aria-label={`User inspector for ${userLabel(user)}`}>
      <div className="inspector-heading">
        <div>
          <div className="eyebrow">Selected user</div>
          <h2>{user.username ? `@${user.username}` : user.name || 'Unknown user'}</h2>
        </div>
        <button className="icon-button" type="button" onClick={onClose} aria-label="Close inspector">×</button>
      </div>

      <dl className="identity-grid">
        <div>
          <dt>Username</dt>
          <dd>{user.username ? `@${user.username}` : 'Unknown'}</dd>
        </div>
        <div>
          <dt>Name</dt>
          <dd>{user.name || 'Unknown'}</dd>
        </div>
        <div className="full-row">
          <dt>Instagram ID</dt>
          <dd className="id-value">
            <code>{user.id}</code>
            <button type="button" className="copy-button" onClick={() => void navigator.clipboard.writeText(user.id)}>Copy</button>
          </dd>
        </div>
      </dl>

      <div className="relationship-sections">
        {(['followers', 'following'] as const).map((label) => {
          const relationshipState = stateFor(label);
          const open = openSection === label;
          const title = label === 'followers' ? 'Followers' : 'Following';
          return (
            <section className="relationship-section" key={label}>
              <button
                type="button"
                className="relationship-toggle"
                aria-expanded={open}
                onClick={() => toggle(label)}
              >
                <span>{title}</span>
                <span className="loaded-count">
                  {relationshipState.items.length > 0 ? `${relationshipState.items.length} loaded` : ''}
                  <b>{open ? '−' : '+'}</b>
                </span>
              </button>
              {open && (
                <div className="relationship-content">
                  {relationshipState.error && <p className="inline-error">{relationshipState.error}</p>}
                  {relationshipState.items.length > 0 && (
                    <>
                      <button className="secondary-button full-button" type="button" onClick={() => addUsers(label, relationshipState.items)}>
                        Add loaded users to graph
                      </button>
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
                  {relationshipState.hasMore && !relationshipState.loading && (
                    <button className="secondary-button full-button" type="button" onClick={() => void load(label, true)}>
                      Load 100 more
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>

      <details className="observation-details">
        <summary>Observation details</summary>
        <dl>
          <div><dt>First seen</dt><dd>{formatTimestamp(user.firstSeenAt)}</dd></div>
          <div><dt>Last seen</dt><dd>{formatTimestamp(user.lastSeenAt)}</dd></div>
          <div><dt>Profile updated</dt><dd>{formatTimestamp(user.updatedAt)}</dd></div>
        </dl>
      </details>
    </aside>
  );
}
