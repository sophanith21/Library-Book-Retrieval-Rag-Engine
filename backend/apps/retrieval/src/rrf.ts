export function reciprocalRankFusion(
  sparse: string[],
  dense: string[],
  k = 60,
  topN = 5,
): string[] {
  const scores = new Map<string, number>();

  for (const list of [sparse, dense]) {
    list.forEach((id, index) => {
      // rank starts at 1, so index + 1
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1));
    });
  }

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([id]) => id);
}