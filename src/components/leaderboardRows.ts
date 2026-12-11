/** How many rows the leaderboard shows, and how many from the top always show. */
export const LEADERBOARD_ROWS = 6;
export const LEADERBOARD_TOP = 3;

/**
 * Which places (0-based indexes into the ranked list) the leaderboard shows:
 * the top 3, then the current user with one place above and one below. When
 * they're near the top, or not on the board, it's simply the top 6. When
 * they're last, it shows two places above them instead, so it stays 6 rows.
 */
export function leaderboardIndexes(total: number, currentIndex: number): number[] {
  const firstRows = (n: number) => Array.from({ length: Math.min(n, total) }, (_, i) => i);

  // Not on the board, or close enough that the top 6 already includes them.
  if (currentIndex < 0 || currentIndex < LEADERBOARD_ROWS - 1) return firstRows(LEADERBOARD_ROWS);

  const aroundCount = LEADERBOARD_ROWS - LEADERBOARD_TOP; // 3: above, you, below
  const end = Math.min(total - 1, currentIndex + 1);
  const start = Math.max(LEADERBOARD_TOP, end - aroundCount + 1);
  const around = Array.from({ length: end - start + 1 }, (_, i) => start + i);
  return [...firstRows(LEADERBOARD_TOP), ...around];
}
