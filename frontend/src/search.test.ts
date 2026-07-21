import { describe, expect, it } from 'vitest';

import {
  INTERCONNECTIONS_LAYER,
  REGULAR_CONNECTIONS_LAYER,
  relationshipEdge,
} from './domain';
import { buildSqlExport } from './exportSql';
import {
  addDisplayedInterconnections,
  mergeGraphViews,
  normalizeGraphView,
  pruneSetResultView,
  removeGraphEdgeLayer,
  removeGraphLayer,
} from './graphView';
import { moveSuggestionIndex, parseSetExpression } from './search';

describe('set equation parser', () => {
  it('parses outgoing intersection aliases', () => {
    expect(parseSetExpression('following(@alice) & outgoing(12345678901234567890)')).toEqual({
      direction: 'outgoing',
      operation: 'intersection',
      references: ['@alice', '12345678901234567890'],
      source: 'following(@alice) & outgoing(12345678901234567890)',
    });
  });

  it('parses ordered difference', () => {
    const result = parseSetExpression('followers(@alice) except incoming(@bob)');
    expect(result.direction).toBe('incoming');
    expect(result.operation).toBe('difference');
  });

  it('rejects mixed directions and operators', () => {
    expect(() => parseSetExpression('following(@alice) & followers(@bob)')).toThrow(/one relationship direction/);
    expect(() => parseSetExpression('following(@alice) & following(@bob) | following(@carol)')).toThrow(/one operator/);
  });
});

describe('search suggestion keyboard navigation', () => {
  it('wraps in both arrow-key directions', () => {
    expect(moveSuggestionIndex(-1, 3, 1)).toBe(0);
    expect(moveSuggestionIndex(2, 3, 1)).toBe(0);
    expect(moveSuggestionIndex(0, 3, -1)).toBe(2);
    expect(moveSuggestionIndex(1, 3, -1)).toBe(0);
    expect(moveSuggestionIndex(0, 0, 1)).toBe(-1);
  });
});

describe('relationship layers', () => {
  const subject = {
    id: '100', username: 'subject', name: 'Subject', metadata: null,
    firstSeenAt: 1, lastSeenAt: 1, updatedAt: 1,
  };
  const queryResult = {
    id: '200', username: 'result', name: 'Result', metadata: null,
    firstSeenAt: 1, lastSeenAt: 1, updatedAt: 1,
  };
  const expanded = {
    id: '300', username: 'expanded', name: 'Expanded', metadata: null,
    firstSeenAt: 1, lastSeenAt: 1, updatedAt: 1,
  };

  it('keeps following and follower edge directions distinct', () => {
    expect(relationshipEdge(subject.id, queryResult.id, 'following')).toEqual({
      followerId: subject.id,
      followedId: queryResult.id,
      layers: ['relationship:100:following'],
    });
    expect(relationshipEdge(subject.id, queryResult.id, 'followers')).toEqual({
      followerId: queryResult.id,
      followedId: subject.id,
      layers: ['relationship:100:followers'],
    });
  });

  it('adds a one-way displayed interconnection with its direction intact', () => {
    const current = {
      users: [subject, queryResult],
      edges: [],
      subjectIds: [subject.id],
      resultIds: [],
      description: 'current view',
    };
    const complete = {
      ...current,
      edges: [{ followerId: subject.id, followedId: queryResult.id }],
      description: 'complete view',
    };

    expect(addDisplayedInterconnections(current, complete).edges).toEqual([{
      followerId: subject.id,
      followedId: queryResult.id,
      layers: [INTERCONNECTIONS_LAYER],
    }]);
  });

  it('marks an existing one-way edge as both regular and interconnected', () => {
    const current = {
      users: [subject, queryResult],
      edges: [{ followerId: subject.id, followedId: queryResult.id }],
      subjectIds: [subject.id],
      resultIds: [],
      description: 'current view',
    };

    expect(addDisplayedInterconnections(current, current).edges[0]?.layers).toEqual([
      REGULAR_CONNECTIONS_LAYER,
      INTERCONNECTIONS_LAYER,
    ]);
  });

  it('removes one toggled layer without removing query evidence', () => {
    const base = {
      users: [subject, queryResult],
      edges: [{ followerId: subject.id, followedId: queryResult.id }],
      subjectIds: [subject.id],
      resultIds: [queryResult.id],
      description: 'query',
    };
    const merged = mergeGraphViews(base, {
      users: [subject, expanded],
      edges: [{
        followerId: expanded.id,
        followedId: subject.id,
        layers: ['relationship:100:followers'],
      }],
      subjectIds: [subject.id],
      resultIds: [],
      description: 'expanded followers',
    });
    const collapsed = removeGraphLayer(merged, 'relationship:100:followers');

    expect(collapsed.users.map((user) => user.id)).toEqual([subject.id, queryResult.id]);
    expect(collapsed.edges).toEqual([{ followerId: subject.id, followedId: queryResult.id }]);
  });

  it('keeps a shared edge while another relationship layer still owns it', () => {
    const firstLayer = {
      users: [subject, queryResult],
      edges: [{
        followerId: subject.id,
        followedId: queryResult.id,
        layers: ['relationship:100:following'],
      }],
      subjectIds: [subject.id],
      resultIds: [],
      description: 'first layer',
    };
    const shared = mergeGraphViews(firstLayer, {
      users: [subject, queryResult],
      edges: [{
        followerId: subject.id,
        followedId: queryResult.id,
        layers: ['relationship:200:followers'],
      }],
      subjectIds: [queryResult.id],
      resultIds: [],
      description: 'second layer',
    });
    const collapsed = removeGraphLayer(shared, 'relationship:200:followers');

    expect(collapsed.edges).toEqual([{
      followerId: subject.id,
      followedId: queryResult.id,
      layers: ['relationship:100:following'],
    }]);
  });

  it('hides an edge layer without removing displayed users', () => {
    const view = {
      users: [subject, queryResult, expanded],
      edges: [{
        followerId: subject.id,
        followedId: expanded.id,
        layers: ['relationship:displayed:interconnections'],
      }],
      subjectIds: [subject.id],
      resultIds: [],
      description: 'built graph',
    };

    const collapsed = removeGraphEdgeLayer(view, 'relationship:displayed:interconnections');

    expect(collapsed.users.map((user) => user.id)).toEqual([subject.id, queryResult.id, expanded.id]);
    expect(collapsed.edges).toEqual([]);
  });
});

describe('set-result graph pruning', () => {
  it('keeps results and evidence participants while removing unrelated operands', () => {
    const subject = {
      id: '100', username: 'subject', name: 'Subject', metadata: null,
      firstSeenAt: 1, lastSeenAt: 1, updatedAt: 1,
    };
    const unrelatedSubject = {
      id: '200', username: 'unrelated', name: 'Unrelated', metadata: null,
      firstSeenAt: 1, lastSeenAt: 1, updatedAt: 1,
    };
    const result = {
      id: '300', username: 'result', name: 'Result', metadata: null,
      firstSeenAt: 1, lastSeenAt: 1, updatedAt: 1,
    };

    const view = pruneSetResultView({
      users: [subject, unrelatedSubject, result],
      edges: [{ followerId: subject.id, followedId: result.id }],
      subjectIds: [subject.id, unrelatedSubject.id],
      resultIds: [result.id],
      description: 'following(@subject) - following(@unrelated)',
    });

    expect(view.users.map((user) => user.id)).toEqual([subject.id, result.id]);
    expect(view.subjectIds).toEqual([subject.id]);
    expect(view.resultIds).toEqual([result.id]);
  });
});

describe('graph identity normalization', () => {
  it('renders a chosen user and each directed connection only once', () => {
    const root = {
      id: '100', username: 'root', name: 'Root', metadata: null,
      firstSeenAt: 1, lastSeenAt: 1, updatedAt: 1,
    };
    const neighbor = {
      id: '200', username: 'neighbor', name: 'Neighbor', metadata: null,
      firstSeenAt: 1, lastSeenAt: 1, updatedAt: 1,
    };
    const view = normalizeGraphView({
      users: [root, neighbor, root],
      edges: [
        { followerId: root.id, followedId: neighbor.id },
        { followerId: root.id, followedId: neighbor.id },
      ],
      subjectIds: [root.id, root.id],
      description: 'duplicate input',
    });

    expect(view.users.map((user) => user.id)).toEqual([root.id, neighbor.id]);
    expect(view.edges).toHaveLength(1);
    expect(view.subjectIds).toEqual([root.id]);
  });
});

describe('SQL export', () => {
  it('keeps large IDs as quoted text and escapes names', () => {
    const sql = buildSqlExport({
      users: [{
        id: '12345678901234567890',
        username: 'gramsleuth',
        name: "O'Connor",
        metadata: null,
        firstSeenAt: 1,
        lastSeenAt: 2,
        updatedAt: 2,
      }],
      edges: [],
      subjectIds: ['12345678901234567890'],
      description: "O'Connor view",
    }, 3);

    expect(sql).toContain("'12345678901234567890'");
    expect(sql).toContain("O''Connor");
    expect(sql).not.toContain('12345678901234567000');
  });
});
