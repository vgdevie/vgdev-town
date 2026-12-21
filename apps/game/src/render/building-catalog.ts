/** Buildings that the build tools can place and the world renderer can draw. */
// spec: 16#отображение
import { GENERATED_BUILDING_CATALOG } from "./building-catalog.generated";

export interface BuildingCatalogEntry {
  assetId: string;
  /** Directory with `model.glb`, textures and `preview.json` built by `pnpm building:game-assets`. */
  directory: string;
  /** Isometric preview shown in the tools panel, same render as the review gallery. */
  thumbnail: string;
  /** Footprint at rotation 0, as in the building description. */
  size: readonly [width: number, depth: number];
  /** Name of the approved asset folder, used as the tool label. */
  label: string;
  name?: { en: string; uk?: string };
  status?: "draft" | "approved" | "hidden";
  category?: string;
  tags?: readonly string[];
}

/** Filled from `assets/buildings/catalog.json` by `pnpm building:game-assets`. */
export const BUILDING_CATALOG: readonly BuildingCatalogEntry[] =
  GENERATED_BUILDING_CATALOG;

export function buildingCatalogEntry(
  assetId: string,
): BuildingCatalogEntry | undefined {
  return BUILDING_CATALOG.find((entry) => entry.assetId === assetId);
}
