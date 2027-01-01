import { expect, it } from "vitest";
import { GROWTH_CATALOG_JSON, growthAssets } from "./growth-catalog";

it("maps catalog gameplay fields for the simulation", () => {
  expect(
    growthAssets([
      {
        id: "core:building/x",
        category: "office/low",
        footprint: [2, 2],
        status: "draft",
        trip_profile: { jobs: 4 },
      },
    ]),
  ).toEqual([
    {
      id: "core:building/x",
      category: "office/low",
      footprint: [2, 2],
      growable: true,
      approved: false,
      income: [],
      residents: 0,
      jobs: 4,
      homesByIncome: [0, 0, 0],
      jobsByIncome: [0, 0, 0],
      tripProfile: { jobs: 4 },
    },
  ]);
});

it("offers approved homes from the real catalog", () => {
  const assets = JSON.parse(GROWTH_CATALOG_JSON) as ReturnType<
    typeof growthAssets
  >;
  expect(
    assets.some(
      (asset) =>
        asset.approved &&
        asset.category === "residential/low" &&
        asset.residents > 0,
    ),
  ).toBe(true);
  expect(
    assets.find((asset) => asset.category === "filler/residential")?.decor,
  ).toMatchObject({ kind: "decor", radius_tiles: 2, strength: 5 });
  for (const zone of [
    "residential",
    "commercial",
    "office",
    "industrial",
    "logistics",
  ])
    expect(
      assets.some(
        (asset) =>
          asset.approved &&
          asset.category === `filler/${zone}` &&
          asset.footprint[0] * asset.footprint[1] === 1,
      ),
    ).toBe(true);
});

it("passes approved school seats without duplicate visitor demand", () => {
  const assets = JSON.parse(GROWTH_CATALOG_JSON) as ReturnType<
    typeof growthAssets
  >;
  for (const [slug, seats] of [
    ["school_large", 900],
    ["senior_school_c49", 600],
  ] as const) {
    expect(assets.find((a) => a.id === "core:building/" + slug)).toMatchObject({
      approved: true,
      category: "civic/education/school",
      students: seats,
      tripProfile: { visitors: 0 },
    });
  }
});
