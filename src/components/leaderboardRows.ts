/** How many places from the top the leaderboard shows. */
export const LEADERBOARD_TOP = 5;

/**
 * Which places (0-based indexes into the ranked list) the leaderboard shows:
 * the top 5, plus the current user if they're below that. Their own place
 * number isn't shown (see Leaderboard), only where they stand next to the top 5.
 */
export function leaderboardIndexes(total: number, currentIndex: number): number[] {
  const top = Array.from({ length: Math.min(LEADERBOARD_TOP, total) }, (_, i) => i);
  return currentIndex >= LEADERBOARD_TOP ? [...top, currentIndex] : top;
}
