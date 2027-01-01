// Applies the external agent's gameplay suggestion (notes.json "gameplay" block)
// to a gameplay.json draft. Used by the reference importer and by Asset Studio.

const COPIED = ["floors", "growable", "income", "residents", "workers"];
const PEOPLE_TRIPS = { residents: "residents", workers: "jobs" };

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function applyGameplaySuggestion(draft, input, { categories, tags } = {}) {
  const warnings = [];
  const value = structuredClone(draft);
  const isNotes = input?.schema === "building-ref-notes/1";
  const suggestion = isNotes ? (input.gameplay ?? {}) : input;
  if (!isObject(suggestion)) return { value, warnings: ["No gameplay suggestion found."] };

  if (suggestion.category !== undefined) {
    if (categories && !Object.hasOwn(categories, suggestion.category))
      warnings.push(`Unknown suggested category: ${suggestion.category}.`);
    else value.category = suggestion.category;
  }
  for (const key of COPIED) {
    if (suggestion[key] !== undefined) value[key] = structuredClone(suggestion[key]);
  }
  if (value.floors === undefined && isNotes && input.masses?.length) {
    value.floors = Math.max(...input.masses.map((mass) => mass.floors));
  }
  if (suggestion.name) value.name = { ...value.name, ...suggestion.name };
  if (suggestion.capacity) value.capacity = { ...value.capacity, ...suggestion.capacity };
  if (Array.isArray(suggestion.tags)) {
    const known = suggestion.tags.filter((tag) => !tags || Object.hasOwn(tags, tag));
    const unknown = suggestion.tags.filter((tag) => !known.includes(tag));
    if (unknown.length) warnings.push(`Unknown suggested tags: ${unknown.join(", ")}.`);
    value.tags = [...new Set(known)];
  }
  const trips = { ...value.trip_profile };
  for (const [block, key] of Object.entries(PEOPLE_TRIPS)) {
    if (suggestion[block] !== undefined) delete trips[key];
  }
  for (const key of ["visitors", "freight"]) {
    if (suggestion[key] !== undefined) trips[key] = suggestion[key];
  }
  if (Object.keys(trips).length) value.trip_profile = trips;
  else delete value.trip_profile;
  return { value, warnings };
}

export function defaultCategory(classification, floors) {
  const tall = floors ?? 0;
  if (classification === "civic") return "civic/education/school";
  if (classification === "industrial") return tall ? "industrial/light" : "industrial";
  if (classification === "commercial")
    return tall ? (tall > 4 ? "commercial/high" : "commercial/low") : "commercial";
  if (!tall) return "residential";
  return tall <= 3 ? "residential/low" : tall <= 9 ? "residential/medium" : "residential/high";
}
