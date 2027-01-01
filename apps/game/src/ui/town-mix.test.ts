import { describe, expect, it, vi } from "vitest";
import { TOWN_AUDIO } from "@vgdev/shared";
import { BUILDING_CATALOG } from "../render/building-catalog";
import { buildingSound, townMix, type TownWorld } from "./town-mix";

const home = {
  assetId: "core:building/01_quince",
  originX: 0,
  originZ: 0,
  width: 1,
  depth: 1,
  rotation: 0,
  baseHeight: 0,
};
const focus = { x: 0, z: 0, zoom: 0 };
function lots(...items: (typeof home)[]): TownWorld {
  return {
    meshes: undefined,
    roads: undefined,
    buildings: {
      instancesAt: (x, z) => (x === 0 && z === 0 ? items : undefined),
    },
  };
}

describe("town mix", () => {
  it("maps the catalogue but never plays fillers", () => {
    for (const { assetId, category } of BUILDING_CATALOG) {
      if (category?.startsWith("filler/"))
        expect(buildingSound(assetId)).toBeUndefined();
      else expect(buildingSound(assetId), assetId).toBeDefined();
    }
    expect(
      buildingSound("core:building/office_industry_5_11_energy_station"),
    ).toBe("power");
    expect(buildingSound("core:building/commercial_glass_2x2")).toBe("office");
    expect(buildingSound("core:building/school_large")).toBe("school");
    expect(buildingSound("core:building/solar_market_3x3")).toBe("shops");
  });
  it("crossfades near, city and cloud plans without reading terrain in the sky", () => {
    const world = lots(home);
    const near = townMix(focus, world);
    const mid = townMix({ ...focus, zoom: 1.16 }, world);
    const high = townMix({ ...focus, zoom: 2.05 }, world);
    expect(near.get("residential")).toBe(TOWN_AUDIO.local);
    expect(mid.get("residential")).toBe(0);
    expect(mid.get("city")).toBeGreaterThan(near.get("city")!);
    expect(high.get("city")).toBeCloseTo(TOWN_AUDIO.city / 2);
    expect(high.get("wind")).toBeCloseTo(TOWN_AUDIO.wind / 2);
    const instancesAt = vi.fn();
    expect([
      ...townMix(
        { ...focus, zoom: 3 },
        { ...world, buildings: { instancesAt } },
      ),
    ]).toEqual([["wind", TOWN_AUDIO.wind]]);
    expect(instancesAt).not.toHaveBeenCalled();
  });
  it("uses distance to a rotated lot even when the origin is in another chunk", () => {
    const world = lots({ ...home, originX: 15, depth: 16, rotation: 1 });
    expect(townMix({ ...focus, x: 30 }, world).get("residential")).toBe(
      TOWN_AUDIO.local,
    );
    expect(
      townMix({ ...focus, x: 35.5 }, world).get("residential"),
    ).toBeCloseTo(TOWN_AUDIO.local / 2);
    expect(
      townMix({ ...focus, x: 40 }, world).get("residential"),
    ).toBeUndefined();
  });
  it("favours dominant areas, groups identical uses and limits local voices", () => {
    const world = lots(
      home,
      {
        ...home,
        assetId: "core:building/industry_small",
        originX: 1,
        width: 4,
        depth: 4,
      },
      { ...home, assetId: "core:building/school_large", originZ: 2 },
      { ...home, assetId: "core:building/solar_market_3x3", originZ: 3 },
    );
    const mix = townMix({ ...focus, x: 1 }, world);
    expect(mix.get("industry")).toBeGreaterThan(mix.get("residential")!);
    expect(mix.has("shops")).toBe(false);
    expect(
      mix.get("industry")! + mix.get("residential")! + mix.get("school")!,
    ).toBeCloseTo(TOWN_AUDIO.local);
  });
  it("uses loaded roads and tree tiles at negative coordinates and ignores grass", () => {
    const tree = {
      x: 155,
      y: 0,
      z: 155,
      prop: "tree",
      scale: 1,
      tint: [1, 1, 1] as const,
      sizeBand: 0,
      groundCover: false,
    };
    const world: TownWorld = {
      ...lots(),
      roads: { hasRoad: (x, z) => x === -2 && z === -1 },
      meshes: {
        natureAt: (cx, cz) =>
          cx === -1 && cz === -1 ? [tree, tree] : undefined,
      },
    };
    const camera = { ...focus, x: -1, z: -1 };
    const mix = townMix(camera, world);
    expect(mix.get("nature")).toBeGreaterThan(0);
    expect(mix.get("nature")).toBe(mix.get("roads"));
    world.meshes = { natureAt: () => [{ ...tree, groundCover: true }] };
    expect(townMix(camera, world).get("nature")).toBe(0);
    world.meshes = undefined;
    expect(townMix(camera, world).get("city")).toBe(0);
  });
});
