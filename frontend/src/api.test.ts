import { afterEach, describe, expect, it, vi } from 'vitest';

import { combineAllGraph, getAllRelationships } from './api';
import type { User } from './domain';

function user(id: string): User {
  return {
    id,
    username: `user${id}`,
    name: `User ${id}`,
    metadata: null,
    firstSeenAt: 1,
    lastSeenAt: 1,
    updatedAt: 1,
  };
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('complete paginated API reads', () => {
  it('loads every relationship page', async () => {
    const first = Array.from({ length: 200 }, (_, index) => user(String(index + 1)));
    const final = [user('201')];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://localhost');
      const offset = Number(url.searchParams.get('offset'));
      return jsonResponse({
        items: offset === 0 ? first : final,
        limit: 200,
        offset,
        hasMore: offset === 0,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const users = await getAllRelationships('999', 'following');

    expect(users).toHaveLength(201);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('offset=200');
  });

  it('combines every set-result page and its evidence edges', async () => {
    const first = Array.from({ length: 200 }, (_, index) => user(String(index + 1)));
    const final = [user('201')];
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { offset: number };
      const items = body.offset === 0 ? first : final;
      return jsonResponse({
        items,
        edges: items.map((item) => ({ followerId: '999', followedId: item.id })),
        limit: 200,
        offset: body.offset,
        hasMore: body.offset === 0,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const page = await combineAllGraph(['999'], 'outgoing', 'union');

    expect(page.items).toHaveLength(201);
    expect(page.edges).toHaveLength(201);
    expect(page.hasMore).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
