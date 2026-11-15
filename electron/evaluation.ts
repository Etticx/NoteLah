/** Retrieval metrics over a ranked list of labels (for example "note:section"), with duplicates counted once. */
export function recallAtK(ranked: string[], relevant: string[], k: number): number {
  if (!relevant.length) throw new Error("A case needs at least one relevant label.");
  const top = new Set(ranked.slice(0, k));
  return relevant.filter((label) => top.has(label)).length / relevant.length;
}

export function reciprocalRank(ranked: string[], relevant: string[]): number {
  const first = ranked.findIndex((label) => relevant.includes(label));
  return first < 0 ? 0 : 1 / (first + 1);
}

export function mean(values: number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}
