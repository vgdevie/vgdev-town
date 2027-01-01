/** Camera-relative mix adapted from the supplied VGDevTown-Audio module. */
import { GAME_CONSTANTS, TOWN_AUDIO as audio } from "@vgdev/shared";
import { BUILDING_CATALOG } from "../render/building-catalog";
import type { ChunkMeshSet } from "../streaming/chunk-meshes";
import type { StreamedBuildings } from "../streaming/streamed-buildings";
import type { MiniMap } from "./mini-map";

type Zone =
  | "residential"
  | "shops"
  | "industry"
  | "office"
  | "logistics"
  | "school"
  | "roads"
  | "nature";
export type Loop = Zone | "city" | "wind";
export type Selection =
  Zone | "power" | "transport" | "fire" | "police" | "water";
export interface TownWorld {
  meshes: Pick<ChunkMeshSet, "natureAt"> | undefined;
  buildings: Pick<StreamedBuildings, "instancesAt"> | undefined;
  roads: Pick<MiniMap, "hasRoad"> | undefined;
}
export interface Listener {
  x: number;
  z: number;
  zoom: number;
}

const categories: Partial<Record<string, Selection>> = {
  residential: "residential",
  commercial: "shops",
  industrial: "industry",
  office: "office",
  logistics: "logistics",
  "civic/education": "school",
  "utility/power": "power",
  "utility/water": "water",
  "civic/fire": "fire",
  "civic/police": "police",
  transport: "transport",
  "leisure/parks": "nature",
};
const sounds = new Map(
  BUILDING_CATALOG.map(({ assetId, category }) => {
    const [group, kind] = category?.split("/") ?? [];
    const sound =
      assetId === "core:building/office_industry_5_11_energy_station"
        ? "power"
        : (categories[group + "/" + kind] ?? categories[group]);
    return [assetId, sound] as const;
  }),
);
export const buildingSound = (assetId: string) => sounds.get(assetId);
function zoneOf(sound: Selection | undefined): Zone | undefined {
  switch (sound) {
    case "power":
      return "industry";
    case "transport":
      return "roads";
    case "water":
    case "police":
    case "fire":
      return undefined;
    default:
      return sound;
  }
}

const smooth = (value: number) => {
  const x = Math.max(0, Math.min(1, value));
  return x * x * (3 - 2 * x);
};
const { tilesPerChunkEdge: side, metersPerTile } = GAME_CONSTANTS.grid;
const maxExtent = Math.max(
  ...BUILDING_CATALOG.map((entry) => Math.max(...entry.size)),
);
const trees = new WeakMap<object, Set<number>>();
function treeTiles(
  placements: NonNullable<ReturnType<ChunkMeshSet["natureAt"]>>,
) {
  let tiles = trees.get(placements);
  if (!tiles) {
    tiles = new Set<number>();
    for (const { x, z, groundCover } of placements) {
      if (!groundCover)
        tiles.add(
          Math.floor(x / metersPerTile) + side * Math.floor(z / metersPerTile),
        );
    }
    trees.set(placements, tiles);
  }
  return tiles;
}

/** Count occupied tiles, not props. Include lots rooted across a chunk boundary. */
export function townMix(
  { x, z, zoom }: Listener,
  world: TownWorld,
): Map<Loop, number> {
  const sky = smooth((zoom - audio.skyStart) / audio.skySpan);
  const mix = new Map<Loop, number>([["wind", audio.wind * sky]]);
  if (sky === 1) return mix;
  const close = 1 - smooth((zoom - audio.closeStart) / audio.closeSpan);
  const radius = audio.radiusTiles;
  const minX = Math.floor(x - radius),
    maxX = Math.floor(x + radius);
  const minZ = Math.floor(z - radius),
    maxZ = Math.floor(z + radius);
  const zones = new Map<Zone, { peak: number; area: number }>();
  function tile(zone: Zone, tx: number, tz: number) {
    const distance = Math.hypot(
      Math.max(tx - x, 0, x - tx - 1),
      Math.max(tz - z, 0, z - tz - 1),
    );
    if (distance >= radius) return;
    const weight = 1 - smooth(distance / radius);
    const entry = zones.get(zone) ?? { peak: 0, area: 0 };
    entry.peak = Math.max(entry.peak, weight);
    entry.area += weight;
    zones.set(zone, entry);
  }
  for (
    let cz = Math.floor((minZ - maxExtent + 1) / side);
    cz <= Math.floor(maxZ / side);
    cz++
  ) {
    for (
      let cx = Math.floor((minX - maxExtent + 1) / side);
      cx <= Math.floor(maxX / side);
      cx++
    ) {
      for (const lot of world.buildings?.instancesAt(cx, cz) ?? []) {
        const zone = zoneOf(buildingSound(lot.assetId));
        if (!zone) continue;
        const w = lot.rotation % 2 ? lot.depth : lot.width;
        const d = lot.rotation % 2 ? lot.width : lot.depth;
        for (
          let tz = Math.max(minZ, lot.originZ);
          tz < lot.originZ + d && tz <= maxZ;
          tz++
        )
          for (
            let tx = Math.max(minX, lot.originX);
            tx < lot.originX + w && tx <= maxX;
            tx++
          )
            tile(zone, tx, tz);
      }
      const left = cx * side,
        top = cz * side;
      if (left + side <= minX || top + side <= minZ) continue;
      const placements = world.meshes?.natureAt(cx, cz);
      if (!placements) continue;
      const green = treeTiles(placements);
      for (let tz = Math.max(minZ, top); tz < top + side && tz <= maxZ; tz++) {
        for (
          let tx = Math.max(minX, left);
          tx < left + side && tx <= maxX;
          tx++
        ) {
          if (world.roads?.hasRoad(tx, tz)) tile("roads", tx, tz);
          if (green.has(tx - left + (tz - top) * side)) tile("nature", tx, tz);
        }
      }
    }
  }

  const total = Array.from(zones.values()).reduce((sum, v) => sum + v.area, 0);
  let urban = 0;
  const ranked = Array.from(zones, ([zone, { peak, area }]) => {
    if (zone !== "nature") urban = Math.max(urban, peak);
    return {
      zone,
      weight:
        peak * (1 - audio.coverageShare + (audio.coverageShare * area) / total),
    };
  })
    .sort((a, b) => b.weight - a.weight)
    .slice(0, audio.localLimit);
  const norm = Math.max(
    1,
    ranked.reduce((sum, v) => sum + v.weight, 0),
  );
  mix.set("city", (1 - sky) * urban * (audio.city - audio.cityDuck * close));
  mix.set(
    "nature",
    audio.nature * (zones.get("nature")?.peak ?? 0) * (1 - close) * (1 - sky),
  );
  for (const { zone, weight } of ranked)
    mix.set(zone, (mix.get(zone) ?? 0) + (close * audio.local * weight) / norm);
  return mix;
}
