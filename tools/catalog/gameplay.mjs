export const INCOME_LEVELS = ["low", "medium", "high"];

const GAMEPLAY_KEYS = [
  "schema",
  "id",
  "name",
  "status",
  "category",
  "tags",
  "floors",
  "growable",
  "income",
  "residents",
  "workers",
  "capacity",
  "trip_profile",
  "influence",
];

const TRIP_KEYS = ["residents", "jobs", "visitors", "freight"];

// Trip sources that the building's own people blocks feed.
const PEOPLE_TRIPS = { residents: "residents", workers: "jobs" };

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPlainObject(value) {
  return isObject(value);
}

function deepMerge(base, override) {
  if (override === null) return undefined;
  if (!isPlainObject(base) || !isPlainObject(override)) return structuredClone(override);
  const result = structuredClone(base);
  for (const [key, value] of Object.entries(override)) {
    if (value === null) {
      delete result[key];
      continue;
    }
    if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = deepMerge(result[key], value);
      if (result[key] === undefined) delete result[key];
    } else {
      result[key] = structuredClone(value);
    }
  }
  return result;
}

function influenceMerge(base, override) {
  if (!Array.isArray(base) || !Array.isArray(override)) return structuredClone(override);
  const result = structuredClone(base);
  for (const item of override) {
    if (!isPlainObject(item) || item.kind === undefined) {
      result.push(structuredClone(item));
      continue;
    }
    const index = result.findIndex((candidate) =>
      isPlainObject(candidate) &&
      candidate.kind === item.kind &&
      (item.service === undefined || candidate.service === item.service),
    );
    if (index < 0) result.push(structuredClone(item));
    else {
      const merged = deepMerge(result[index], item);
      if (merged === undefined) result.splice(index, 1);
      else result[index] = merged;
    }
  }
  return result;
}

export function resolveGameplay(gameplayOrOptions, categoriesOrRegistry) {
  let gameplay;
  let categoryRegistry;
  if (
    isPlainObject(gameplayOrOptions) &&
    Object.hasOwn(gameplayOrOptions, "gameplay")
  ) {
    gameplay = gameplayOrOptions.gameplay;
    categoryRegistry =
      gameplayOrOptions.categories ?? gameplayOrOptions.categoryRegistry;
  } else {
    gameplay = gameplayOrOptions;
    categoryRegistry = categoriesOrRegistry;
  }
  const registry = categoryRegistry?.categories
    ? categoryRegistry.categories
    : categoryRegistry;
  if (!isPlainObject(gameplay)) return {};
  if (!isPlainObject(registry)) return stripNulls(gameplay);

  let resolved = {};
  const category = typeof gameplay.category === "string" ? gameplay.category : "";
  const parts = category ? category.split("/") : [];
  const chain = [];
  for (let index = 1; index <= parts.length; index += 1) {
    chain.push(parts.slice(0, index).join("/"));
  }
  for (const key of chain) {
    const defaults = registry[key]?.defaults;
    if (isPlainObject(defaults)) resolved = mergeGameplayValues(resolved, defaults);
  }
  resolved = mergeGameplayValues(resolved, gameplay);
  return applyDerived(stripNulls(resolved), gameplay);
}

export function peopleTotal(block) {
  return INCOME_LEVELS.reduce((sum, level) => sum + (block?.[level] ?? 0), 0);
}

// Explicit trip_profile values of the building win over its residents/workers totals.
function applyDerived(resolved, gameplay) {
  resolved.growable ??= true;
  resolved.income ??= [...INCOME_LEVELS];
  for (const [block, key] of Object.entries(PEOPLE_TRIPS)) {
    if (!isPlainObject(resolved[block])) continue;
    if (gameplay.trip_profile?.[key] !== undefined && gameplay.trip_profile?.[key] !== null) continue;
    resolved.trip_profile ??= Object.fromEntries(TRIP_KEYS.map((name) => [name, 0]));
    resolved.trip_profile[key] = peopleTotal(resolved[block]);
  }
  return resolved;
}

export function mergeGameplayValues(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return structuredClone(override);
  }
  const result = deepMerge(base, override) ?? {};
  if (Object.hasOwn(override, "influence")) {
    if (override.influence === null) {
      delete result.influence;
    } else if (Array.isArray(override.influence) && Array.isArray(base.influence)) {
    result.influence = influenceMerge(base.influence, override.influence);
    }
  }
  return stripNulls(result);
}

function stripNulls(value) {
  if (Array.isArray(value)) {
    return value.filter((item) => item !== null).map(stripNulls);
  }
  if (!isPlainObject(value)) return structuredClone(value);
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== null) result[key] = stripNulls(item);
  }
  return result;
}

export function resolveAliasId(id, aliasesOrRegistry) {
  const aliases = aliasesOrRegistry?.aliases
    ? aliasesOrRegistry.aliases
    : (aliasesOrRegistry ?? {});
  let current = id;
  const visited = new Set();
  while (Object.hasOwn(aliases, current)) {
    if (visited.has(current)) throw new Error(`ID_ALIAS_CYCLE: ${current}`);
    visited.add(current);
    current = aliases[current];
  }
  return current;
}

export function resolveAliases(aliasesOrRegistry) {
  const aliases = aliasesOrRegistry?.aliases
    ? aliasesOrRegistry.aliases
    : (aliasesOrRegistry ?? {});
  const resolved = {};
  for (const id of Object.keys(aliases)) {
    resolved[id] = resolveAliasId(id, aliases);
  }
  return resolved;
}

export function orderGameplayKeys(gameplay) {
  const ordered = {};
  for (const key of GAMEPLAY_KEYS) {
    if (Object.hasOwn(gameplay, key)) ordered[key] = structuredClone(gameplay[key]);
  }
  for (const [key, value] of Object.entries(gameplay)) {
    if (!Object.hasOwn(ordered, key)) ordered[key] = structuredClone(value);
  }
  return ordered;
}
