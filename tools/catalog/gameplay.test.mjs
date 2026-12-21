import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveGameplay,
  resolveAliasId,
  resolveAliases,
  mergeGameplayValues,
  orderGameplayKeys,
} from "./gameplay.mjs";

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
