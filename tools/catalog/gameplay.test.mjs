import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveGameplay,
  resolveAliasId,
  resolveAliases,
  mergeGameplayValues,
  orderGameplayKeys,
} from "./gameplay.mjs";
import { applyGameplaySuggestion } from "./suggestion.mjs";

test("resolveGameplay merges objects, replaces scalars, merges influence, and removes null", () => {
  const categories = {
    civic: {
      defaults: {
        trip_profile: { jobs: 20, visitors: 100 },
        influence: [{ kind: "service", service: "education", radius_tiles: 10 }],
      },
    },
    "civic/education": {
      defaults: {
        trip_profile: { jobs: 60, freight: 2 },
        influence: [
          { kind: "service", service: "education", radius_tiles: 20, capacity: 900 },
          { kind: "noise", radius_tiles: 4 },
        ],
      },
    },
  };
  const resolved = resolveGameplay(
    {
      category: "civic/education",
      trip_profile: { jobs: 55, visitors: null },
      influence: [{ kind: "service", service: "education", radius_tiles: null }],
      name: { en: "School" },
    },
    categories,
  );
  assert.equal(resolved.trip_profile.jobs, 55);
  assert.equal(resolved.trip_profile.visitors, undefined);
  assert.equal(resolved.trip_profile.freight, 2);
  assert.deepEqual(resolved.influence.find((item) => item.kind === "noise"), {
    kind: "noise",
    radius_tiles: 4,
  });
  assert.equal(
    resolved.influence.find((item) => item.kind === "service").radius_tiles,
    undefined,
  );
});

test("mergeGameplayValues replaces non-influence arrays and merges influence by kind and service", () => {
  const merged = mergeGameplayValues(
    {
      tags: ["old"],
      influence: [
        { kind: "service", service: "education", radius_tiles: 10 },
        { kind: "noise", radius_tiles: 4 },
      ],
    },
    {
      tags: ["new"],
      influence: [
        { kind: "service", service: "education", radius_tiles: 20 },
        { kind: "noise", radius_tiles: null },
      ],
    },
  );
  assert.deepEqual(merged.tags, ["new"]);
  assert.equal(merged.influence.find((item) => item.kind === "service").radius_tiles, 20);
  assert.deepEqual(merged.influence.find((item) => item.kind === "noise"), {
    kind: "noise",
  });
});

test("people blocks fill trip_profile unless the building sets the value itself", () => {
  const categories = {
    office: { defaults: { trip_profile: { residents: 0, jobs: 100, visitors: 20, freight: 1 } } },
  };
  const derived = resolveGameplay({ category: "office", workers: { low: 5, high: 7 } }, categories);
  assert.deepEqual(derived.trip_profile, { residents: 0, jobs: 12, visitors: 20, freight: 1 });
  assert.equal(derived.growable, true);
  assert.deepEqual(derived.income, ["low", "medium", "high"]);
  const explicit = resolveGameplay(
    { category: "office", workers: { low: 5 }, trip_profile: { jobs: 30 }, growable: false, income: ["high"] },
    categories,
  );
  assert.equal(explicit.trip_profile.jobs, 30);
  assert.equal(explicit.growable, false);
  assert.deepEqual(explicit.income, ["high"]);
  const bare = resolveGameplay({ category: "civic", residents: { medium: 3 } }, {});
  assert.deepEqual(bare.trip_profile, { residents: 3, jobs: 0, visitors: 0, freight: 0 });
});

test("agent suggestion fills a draft and reports unknown registry values", () => {
  const { value, warnings } = applyGameplaySuggestion(
    { category: "residential", trip_profile: { residents: 40, visitors: 2 } },
    {
      schema: "building-ref-notes/1",
      masses: [{ floors: 9 }],
      gameplay: { category: "nope", residents: { low: 100 }, visitors: 20, tags: ["apartment", "castle"] },
    },
    { categories: { residential: {} }, tags: { apartment: {} } },
  );
  assert.deepEqual(value, {
    category: "residential",
    residents: { low: 100 },
    floors: 9,
    tags: ["apartment"],
    trip_profile: { visitors: 20 },
  });
  assert.equal(warnings.length, 2);
});

test("aliases are chained and cycles are detected", () => {
  const aliases = { "old:a": "middle:a", "middle:a": "new:a" };
  assert.equal(resolveAliasId("old:a", aliases), "new:a");
  assert.deepEqual(resolveAliases({ aliases }), {
    "old:a": "new:a",
    "middle:a": "new:a",
  });
  assert.throws(
    () => resolveAliasId("a", { a: "b", b: "a" }),
    /ID_ALIAS_CYCLE/,
  );
});

test("gameplay key order follows the schema property order", () => {
  const ordered = orderGameplayKeys({
    influence: [],
    id: "core:building/a",
    tags: ["residential"],
    schema: "building-gameplay/1",
  });
  assert.deepEqual(Object.keys(ordered), [
    "schema",
    "id",
    "tags",
    "influence",
  ]);
});
