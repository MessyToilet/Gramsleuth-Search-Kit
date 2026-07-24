export type ReciprocalEdgePresentation = 'directed' | 'mutual' | 'hidden';

/**
 * Collapses two visible opposite directions to one deterministic mutual line.
 * If filtering removes the reverse direction, the remaining edge stays an arrow.
 */
export function reciprocalEdgePresentation(
  followerId: string,
  followedId: string,
  reverseIsVisible: boolean,
): ReciprocalEdgePresentation {
  if (!reverseIsVisible || followerId === followedId) return 'directed';
  return followerId.localeCompare(followedId) < 0 ? 'mutual' : 'hidden';
}
