export type InstagramId = string;
export type RelationshipDirection = 'incoming' | 'outgoing';
export type RelationshipLabel = 'followers' | 'following';
export type RelationshipLayerLabel = RelationshipLabel | 'mutual';
export type SetOperation = 'union' | 'intersection' | 'difference';
export type InterconnectionMode = 'regular' | 'only' | 'none';

export const INTERCONNECTIONS_LAYER = 'relationship:displayed:interconnections';
export const REGULAR_CONNECTIONS_LAYER = 'relationship:displayed:regular';

export interface User {
  readonly id: InstagramId;
  readonly username: string | null;
  readonly name: string | null;
  readonly metadata: Record<string, unknown> | null;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
  readonly updatedAt: number;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
}

export interface GraphEdge {
  readonly followerId: InstagramId;
  readonly followedId: InstagramId;
  readonly layers?: readonly string[];
}

export interface GraphView {
  readonly users: readonly User[];
  readonly edges: readonly GraphEdge[];
  readonly subjectIds: readonly InstagramId[];
  readonly resultIds?: readonly InstagramId[];
  readonly hasMore?: boolean;
  readonly description: string;
}

export interface SnapshotPreview {
  readonly schemaVersion: unknown;
  readonly importId: unknown;
  readonly snapshotAt: unknown;
  readonly subject: unknown;
  readonly following: unknown;
  readonly followers: unknown;
}

export interface SnapshotImportResult {
  readonly status: 'imported' | 'replayed';
  readonly importId: string;
  readonly snapshotAt: number;
  readonly payloadHash: string;
  readonly usersUpserted?: number;
  readonly relationshipsRefreshed?: number;
  readonly relationshipsStarted?: number;
  readonly relationshipsEnded?: number;
}

export interface FollowerChanges {
  readonly previousSnapshotAt: number | null;
  readonly currentSnapshotAt: number | null;
  readonly followedBy: readonly User[];
  readonly unfollowedBy: readonly User[];
}

export interface ApiProblem {
  readonly code: string;
  readonly message: string;
  readonly requestId?: string;
}

export interface GraphNodeAttributes extends Record<string, unknown> {
  x: number;
  y: number;
  size: number;
  color: string;
  label: string;
  username: string | null;
  name: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
  updatedAt: number;
  role: 'subject' | 'result' | 'neighbor';
  fixed: boolean;
}

export interface GraphEdgeAttributes extends Record<string, unknown> {
  color: string;
  size: number;
  followerId: InstagramId;
  followedId: InstagramId;
  layers: readonly string[];
  type: 'arrow' | 'line';
}

export function isInstagramId(value: string): boolean {
  return /^[0-9]+$/.test(value);
}

export function userLabel(user: Pick<User, 'id' | 'username' | 'name'>): string {
  return user.username ? `@${user.username}` : user.name || user.id;
}

export function relationshipLayerKey(
  subjectId: InstagramId,
  label: RelationshipLayerLabel,
): string {
  return `relationship:${subjectId}:${label}`;
}

export function relationshipEdge(
  subjectId: InstagramId,
  relatedId: InstagramId,
  label: RelationshipLabel,
): GraphEdge {
  const layers = [relationshipLayerKey(subjectId, label)];
  return label === 'following'
    ? { followerId: subjectId, followedId: relatedId, layers }
    : { followerId: relatedId, followedId: subjectId, layers };
}

export function formatTimestamp(value: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}
