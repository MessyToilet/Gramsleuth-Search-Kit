import type { RelationshipDirection, SetOperation, User } from './domain';
import { isInstagramId } from './domain';

export interface SetExpression {
  readonly direction: RelationshipDirection;
  readonly operation: SetOperation;
  readonly references: readonly string[];
  readonly source: string;
}

const ATOM = /(following|outgoing|followers|incoming)\(\s*(@?[A-Za-z0-9._]+)\s*\)/y;
const OPERATOR = /(\||&|-|\bunion\b|\bintersect(?:ion)?\b|\bexcept\b|\bdifference\b)/iy;

function normalizeDirection(value: string): RelationshipDirection {
  return value === 'followers' || value === 'incoming' ? 'incoming' : 'outgoing';
}

function normalizeOperation(value: string): SetOperation {
  const normalized = value.toLowerCase();
  if (normalized === '|' || normalized === 'union') return 'union';
  if (normalized === '&' || normalized.startsWith('intersect')) return 'intersection';
  return 'difference';
}

function skipWhitespace(source: string, cursor: number): number {
  let next = cursor;
  while (/\s/.test(source[next] ?? '')) next += 1;
  return next;
}

export function looksLikeSetExpression(value: string): boolean {
  return /\b(following|outgoing|followers|incoming)\s*\(/i.test(value);
}

export function moveSuggestionIndex(
  current: number,
  count: number,
  direction: 1 | -1,
): number {
  if (count <= 0) return -1;
  if (direction === 1) return (current + 1 + count) % count;
  return current <= 0 ? count - 1 : current - 1;
}

export function parseSetExpression(value: string): SetExpression {
  const source = value.trim();
  if (!source) throw new Error('Enter a user or set equation.');
  if (source.length > 2048) throw new Error('The equation is longer than 2,048 characters.');

  const references: string[] = [];
  const operations: SetOperation[] = [];
  let direction: RelationshipDirection | undefined;
  let cursor = 0;

  while (cursor < source.length) {
    cursor = skipWhitespace(source, cursor);
    ATOM.lastIndex = cursor;
    const atom = ATOM.exec(source);
    if (!atom || atom.index !== cursor || !atom[1] || !atom[2]) {
      throw new Error(`Expected following(@user) or followers(@user) near character ${cursor + 1}.`);
    }

    const atomDirection = normalizeDirection(atom[1].toLowerCase());
    if (direction && atomDirection !== direction) {
      throw new Error('Version 1 equations must use one relationship direction.');
    }
    direction = atomDirection;
    references.push(atom[2]);
    cursor = skipWhitespace(source, ATOM.lastIndex);
    if (cursor >= source.length) break;

    OPERATOR.lastIndex = cursor;
    const operator = OPERATOR.exec(source);
    if (!operator || operator.index !== cursor || !operator[1]) {
      throw new Error(`Expected |, &, or - near character ${cursor + 1}.`);
    }
    operations.push(normalizeOperation(operator[1]));
    cursor = OPERATOR.lastIndex;
  }

  if (!direction) throw new Error('The equation does not contain a relationship set.');
  if (references.length > 20) throw new Error('Set equations support at most 20 users.');
  const uniqueOperations = new Set(operations);
  if (uniqueOperations.size > 1) {
    throw new Error('Version 1 supports one operator per equation. Split mixed equations into separate searches.');
  }

  const operation = operations[0] ?? 'union';
  if (operation !== 'union' && references.length < 2) {
    throw new Error(`${operation} requires at least two users.`);
  }

  return { direction, operation, references, source };
}

export async function resolveReferences(
  references: readonly string[],
  findById: (id: string) => Promise<User>,
  findByUsername: (username: string) => Promise<User>,
): Promise<readonly User[]> {
  const resolved = await Promise.all(references.map((reference) => {
    const value = reference.replace(/^@/, '');
    return isInstagramId(value) ? findById(value) : findByUsername(value);
  }));

  if (new Set(resolved.map((user) => user.id)).size !== resolved.length) {
    throw new Error('Every equation subject must resolve to a different Instagram user.');
  }
  return resolved;
}
