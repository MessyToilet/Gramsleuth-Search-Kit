export type UserId = string;

export interface SnapshotUser {
  readonly id: UserId;
  readonly username: string | null;
  readonly name: string | null;
}

export interface CompleteRelationshipList {
  readonly complete: true;
  readonly users: readonly SnapshotUser[];
}

export interface InstagramSnapshot {
  readonly schemaVersion: 1;
  readonly importId: string;
  readonly snapshotAt: number;
  readonly subject: SnapshotUser;
  readonly following: CompleteRelationshipList;
  readonly followers: CompleteRelationshipList;
}
