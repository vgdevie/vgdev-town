/** Buildings that the debug tools can place and the world renderer can draw. */
// spec: 16#отображение
export interface BuildingCatalogEntry {
  assetId: string;
  /** Directory with `model.glb`, textures and `preview.json` built by `pnpm building:game-assets`. */
  directory: string;
  /** Footprint at rotation 0, as in the building description. */
  size: readonly [width: number, depth: number];
}

export const BUILDING_CATALOG: readonly BuildingCatalogEntry[] = [
  {
    assetId: "core:building/school_4x4",
    directory: `${import.meta.env.BASE_URL}buildings/school_4x4`,
    size: [6, 7],
  },
];

export function buildingCatalogEntry(
  assetId: string,
): BuildingCatalogEntry | undefined {
  return BUILDING_CATALOG.find((entry) => entry.assetId === assetId);
}
