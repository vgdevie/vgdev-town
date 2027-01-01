/** Counts stay in fixed-point units until the last display rounding. */
export const sum = (values: readonly number[]) =>
  values.reduce((a, b) => a + b, 0);
export function educationCounts(residents: readonly (readonly number[])[]) {
  return residents[0].map((_, i) => sum(residents.map((row) => row[i])));
}
/** Rounding the running total preserves the displayed total, including 100%. */
export function splitTotal(values: readonly number[], total: number) {
  const count = sum(values);
  let accumulated = 0;
  return values.map((value) => {
    if (!count) return 0;
    const before = Math.round((accumulated / count) * total);
    accumulated += value;
    return Math.round((accumulated / count) * total) - before;
  });
}
export function distribution(
  names: readonly string[],
  counts: readonly number[],
  suffix = "",
) {
  return counts
    .flatMap((n, i) => (n ? [names[i] + " " + n + suffix] : []))
    .join(", ");
}
