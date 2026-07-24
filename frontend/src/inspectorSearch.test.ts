import { describe, expect, it } from 'vitest';

import type { User } from './domain';
import { filterUsersByInfo } from './inspectorSearch';

const USERS: readonly User[] = [
  {
    id: '100001',
    username: 'Alice.Example',
    name: 'Alice Adams',
    metadata: null,
    firstSeenAt: 1,
    lastSeenAt: 1,
    updatedAt: 1,
  },
  {
    id: '200002',
    username: 'bob',
    name: 'Robert Brown',
    metadata: null,
    firstSeenAt: 1,
    lastSeenAt: 1,
    updatedAt: 1,
  },
];

describe('user inspector list search', () => {
  it('matches usernames case-insensitively and accepts an @ prefix', () => {
    expect(filterUsersByInfo(USERS, '@ALICE')).toEqual([USERS[0]]);
  });

  it('matches Instagram IDs and display names', () => {
    expect(filterUsersByInfo(USERS, '0002')).toEqual([USERS[1]]);
    expect(filterUsersByInfo(USERS, 'adams')).toEqual([USERS[0]]);
  });

  it('returns the original complete list for an empty query', () => {
    expect(filterUsersByInfo(USERS, '   ')).toBe(USERS);
  });
});
