import { describe, expect, it } from 'vitest';

import { reciprocalEdgePresentation } from './edgePresentation';

describe('edge presentation', () => {
  it('shows one mutual line only when both directions remain visible', () => {
    expect(reciprocalEdgePresentation('100', '200', false)).toBe('directed');
    expect(reciprocalEdgePresentation('100', '200', true)).toBe('mutual');
    expect(reciprocalEdgePresentation('200', '100', true)).toBe('hidden');
  });
});
