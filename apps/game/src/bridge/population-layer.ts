/** Read-only projection of the last completed population matching into 1…255.
 * Zero is reserved for buildings without an applicable measurement. */
import { educationCounts, sum } from "../population-display";

export interface LayerPeople {
  origin: readonly [number, number];
  residents: readonly (readonly number[])[];
  ratings: readonly number[];
  school: number | null;
  capacity: number;
  levels: readonly boolean[];
  coverage: readonly number[] | null;
  waiting: number | null;
  enrolled: number | null;
}

const encode = (fraction: number) =>
  1 + Math.round(Math.max(0, Math.min(1, fraction)) * 254);

export function populationValue(id: string, p: LayerPeople) {
  const counts = p.residents.map(sum);
  const total = sum(counts);
  const school = id === "schools";
  if (id === "higher-education" || school) {
    if (p.school !== null) {
      if ((p.school === 0) !== school || !p.capacity || p.enrolled === null)
        return 0;
      return encode(p.waiting ? 1 : p.enrolled / p.capacity);
    }
    // Coverage already accounts for rejected applicants and travel falloff.
    if (!total || !p.coverage) return 0;
    const values = p.coverage.filter(
      (_, i) => p.levels[i] && (i === 0) === school,
    );
    return values.length ? encode(1 - sum(values) / values.length) : 0;
  }
  if (!total) return 0;
  if (id === "satisfaction")
    return encode(
      1 - sum(counts.map((n, i) => n * p.ratings[i])) / total / 100,
    );
  const buckets = id === "income" ? counts : educationCounts(p.residents);
  return encode(
    sum(buckets.map((n, i) => n * i)) / total / (buckets.length - 1),
  );
}

export function populationSummary(id: string, city: Float64Array) {
  if (city.length < 44) return [];
  const percent = (n: number, total: number) =>
    total ? Math.round((100 * n) / total) : 0;
  const add = (from: number, to: number) =>
    city.slice(from, to).reduce((a, b) => a + b, 0);
  switch (id) {
    case "satisfaction":
      return [city[4]];
    case "income":
      return [percent(city[41], add(41, 44)), percent(city[43], add(41, 44))];
    case "education":
      return [percent(add(29, 31), add(27, 31))];
    case "schools":
      return [city[35], city[38]];
    default:
      return [add(36, 38), add(39, 41)];
  }
}
