import { createHash } from 'node:crypto';

import type {
  CompleteRelationshipList,
  InstagramSnapshot,
  SnapshotUser,
} from '../domain/snapshot.js';

const DIGIT_ONLY_ID = /^[0-9]+$/;

export class SnapshotValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotValidationError';
  }
}

function expectObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SnapshotValidationError(`${path} must be an object.`);
  }

  return value as Record<string, unknown>;
}

function rejectUnknownKeys(
  object: Record<string, unknown>,
  allowedKeys: readonly string[],
  path: string,
): void {
  const allowed = new Set(allowedKeys);
  const unknownKey = Object.keys(object).find((key) => !allowed.has(key));

  if (unknownKey) {
    throw new SnapshotValidationError(
      `${path}.${unknownKey} is not part of schema version 1.`,
    );
  }
}

function parseNullableString(
  value: unknown,
  path: string,
): string | null {
  if (value === null) {
    return null;
  }

  if (typeof value !== 'string') {
    throw new SnapshotValidationError(`${path} must be a string or null.`);
  }

  return value;
}

function parseUser(value: unknown, path: string): SnapshotUser {
  const object = expectObject(value, path);
  rejectUnknownKeys(object, ['id', 'username', 'name'], path);

  if (typeof object.id !== 'string' || !DIGIT_ONLY_ID.test(object.id)) {
    throw new SnapshotValidationError(
      `${path}.id must be a nonempty, digit-only JSON string.`,
    );
  }

  const username = parseNullableString(object.username, `${path}.username`);
  const name = parseNullableString(object.name, `${path}.name`);

  if (username !== null && username.trim() === '') {
    throw new SnapshotValidationError(
      `${path}.username must not be empty when provided.`,
    );
  }

  return {
    id: object.id,
    username,
    name,
  };
}

function usersAgree(left: SnapshotUser, right: SnapshotUser): boolean {
  return (
    left.id === right.id &&
    left.username === right.username &&
    left.name === right.name
  );
}

function parseRelationshipList(
  value: unknown,
  path: string,
): CompleteRelationshipList {
  const object = expectObject(value, path);
  rejectUnknownKeys(object, ['complete', 'users'], path);

  if (object.complete !== true) {
    throw new SnapshotValidationError(
      `${path}.complete must be true; incomplete lists cannot be imported authoritatively.`,
    );
  }

  if (!Array.isArray(object.users)) {
    throw new SnapshotValidationError(`${path}.users must be an array.`);
  }

  const usersById = new Map<string, SnapshotUser>();

  for (const [index, value] of object.users.entries()) {
    const user = parseUser(value, `${path}.users[${index}]`);
    const prior = usersById.get(user.id);

    if (prior && !usersAgree(prior, user)) {
      throw new SnapshotValidationError(
        `${path}.users contains conflicting records for ID ${user.id}.`,
      );
    }

    usersById.set(user.id, user);
  }

  return {
    complete: true,
    users: [...usersById.values()].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    ),
  };
}

function validateUserConsistency(snapshot: InstagramSnapshot): void {
  const usersById = new Map<string, SnapshotUser>();
  const idsByUsername = new Map<string, string>();
  const users = [
    snapshot.subject,
    ...snapshot.following.users,
    ...snapshot.followers.users,
  ];

  for (const user of users) {
    const prior = usersById.get(user.id);

    if (prior && !usersAgree(prior, user)) {
      throw new SnapshotValidationError(
        `Snapshot contains conflicting records for ID ${user.id}.`,
      );
    }

    usersById.set(user.id, user);

    if (user.username !== null) {
      const normalizedUsername = user.username.toLocaleLowerCase('en-US');
      const priorId = idsByUsername.get(normalizedUsername);

      if (priorId && priorId !== user.id) {
        throw new SnapshotValidationError(
          `Username ${user.username} is claimed by both ${priorId} and ${user.id}.`,
        );
      }

      idsByUsername.set(normalizedUsername, user.id);
    }
  }

  if (snapshot.following.users.some((user) => user.id === snapshot.subject.id)) {
    throw new SnapshotValidationError(
      'The subject cannot appear in its own following list.',
    );
  }

  if (snapshot.followers.users.some((user) => user.id === snapshot.subject.id)) {
    throw new SnapshotValidationError(
      'The subject cannot appear in its own followers list.',
    );
  }
}

export function validateSnapshot(input: unknown): InstagramSnapshot {
  const object = expectObject(input, 'snapshot');
  rejectUnknownKeys(
    object,
    [
      'schemaVersion',
      'importId',
      'snapshotAt',
      'subject',
      'following',
      'followers',
    ],
    'snapshot',
  );

  if (object.schemaVersion !== 1) {
    throw new SnapshotValidationError('snapshot.schemaVersion must equal 1.');
  }

  if (typeof object.importId !== 'string' || object.importId.trim() === '') {
    throw new SnapshotValidationError(
      'snapshot.importId must be a nonempty string.',
    );
  }

  if (
    typeof object.snapshotAt !== 'number' ||
    !Number.isSafeInteger(object.snapshotAt) ||
    object.snapshotAt < 0
  ) {
    throw new SnapshotValidationError(
      'snapshot.snapshotAt must be a safe, nonnegative integer.',
    );
  }

  const snapshot: InstagramSnapshot = {
    schemaVersion: 1,
    importId: object.importId,
    snapshotAt: object.snapshotAt,
    subject: parseUser(object.subject, 'snapshot.subject'),
    following: parseRelationshipList(object.following, 'snapshot.following'),
    followers: parseRelationshipList(object.followers, 'snapshot.followers'),
  };

  validateUserConsistency(snapshot);
  return snapshot;
}

export function hashSnapshot(snapshot: InstagramSnapshot): string {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}
