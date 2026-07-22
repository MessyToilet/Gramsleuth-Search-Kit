import type { UserId } from './snapshot.js';

export interface User {
  readonly id: UserId;
  readonly username: string | null;
  readonly name: string | null;
  readonly metadata: Record<string, unknown> | null;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
  readonly updatedAt: number;
}

export interface FollowPeriod {
  readonly periodId: number;
  readonly followerId: UserId;
  readonly followedId: UserId;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
  readonly endedAt: number | null;
}

export interface PageRequest {
  readonly limit?: number;
  readonly offset?: number;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
}

export interface DirectedGraphEdge {
  readonly followerId: UserId;
  readonly followedId: UserId;
}

export interface GraphSnapshot {
  readonly users: readonly User[];
  readonly edges: readonly DirectedGraphEdge[];
}

export interface GraphPage extends Page<User> {
  readonly edges: readonly DirectedGraphEdge[];
}

export interface FollowerChanges {
  readonly previousSnapshotAt: number | null;
  readonly currentSnapshotAt: number | null;
  readonly followedBy: readonly User[];
  readonly unfollowedBy: readonly User[];
}

export type RelationshipDirection = 'incoming' | 'outgoing';
export type SetOperation = 'union' | 'intersection' | 'difference';
