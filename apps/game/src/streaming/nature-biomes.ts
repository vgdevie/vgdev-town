/** Nature tables: prop species per biome and layer, densities and placement order. */
import { GAME_CONSTANTS } from "@vgdev/shared";

const { vegetation } = GAME_CONSTANTS;
const prop = (name: string) => `core:prop/${name}`;

/** Catalog prop ids per biome and nature layer (trees, shrubs, grass, flowers, boulders). */
export const BIOME_SPECIES: readonly (readonly (readonly string[])[])[] = [
  [
    [prop("tree_oak"), prop("tree_birch")],
    [prop("shrub_round"), prop("shrub_blossom")],
    [prop("grass_tuft")],
    [prop("flower_daisy"), prop("flower_poppy"), prop("flower_lavender")],
    [prop("boulder_glacial")],
  ],
  [
    [prop("tree_oak"), prop("tree_birch")],
    [prop("shrub_round"), prop("shrub_blossom")],
    [prop("grass_fern"), prop("grass_tuft")],
    [prop("flower_daisy")],
    [prop("boulder_glacial")],
  ],
  [
    [prop("tree_spruce"), prop("tree_pine")],
    [prop("shrub_round")],
    [prop("grass_fern")],
    [],
    [prop("boulder_glacial"), prop("boulder_cluster")],
  ],
  [
    [prop("tree_pine")],
    [prop("shrub_round")],
    [prop("grass_tuft")],
    [prop("flower_lavender")],
    [prop("boulder_glacial"), prop("boulder_slab"), prop("boulder_cluster")],
  ],
  [
    [prop("tree_poplar"), prop("tree_birch")],
    [prop("shrub_round")],
    [prop("grass_reeds")],
    [prop("flower_daisy")],
    [],
  ],
];

/** Maximum expected instances per tile for each biome and nature layer. */
export const BIOME_LAYER_MAX_PER_TILE: readonly (readonly number[])[] = [
  vegetation.meadowLayerMaxPerTile,
  vegetation.deciduousLayerMaxPerTile,
  vegetation.coniferLayerMaxPerTile,
  vegetation.rockyLayerMaxPerTile,
  vegetation.wetlandLayerMaxPerTile,
];

/** Large footprints are placed first so they still find free subgrid cells. */
export const NATURE_LAYER_ORDER: readonly number[] = [
  vegetation.natureLayerBoulders,
  vegetation.natureLayerTrees,
  vegetation.natureLayerShrubs,
  vegetation.natureLayerGrass,
  vegetation.natureLayerFlowers,
];

export const NATURE_PROP_IDS: readonly string[] = [
  ...new Set(BIOME_SPECIES.flat(2)),
].sort();
