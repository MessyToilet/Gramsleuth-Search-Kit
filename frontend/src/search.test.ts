import { describe, expect, it } from 'vitest';

import { buildSqlExport } from './exportSql';
import { parseSetExpression } from './search';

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
