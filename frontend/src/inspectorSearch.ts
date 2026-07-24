import type { User } from './domain';

export function filterUsersByInfo(
  users: readonly User[],
  query: string,
): readonly User[] {
  const normalized = query.trim().replace(/^@/, '').toLocaleLowerCase();
  if (!normalized) return users;

  return users.filter((user) => (
    user.id.toLocaleLowerCase().includes(normalized) ||
    user.username?.toLocaleLowerCase().includes(normalized) ||
    user.name?.toLocaleLowerCase().includes(normalized)
  ));
}
