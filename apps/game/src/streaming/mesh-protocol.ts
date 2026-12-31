/** MeshRequest and MeshResponse message types of the terrain mesh worker. */
import type { WorldBounds } from "@vgdev/shared";
import type { TerrainGeometry } from "./terrain-geometry";
import type { WaterGeometry } from "./water-geometry";

import type {
  TerrainArt,
  ChunkTerrainTexture,
} from "../render/terrain-texture";

export interface TerrainTextureConfig {
  art: TerrainArt;
  seed: bigint;
}

export type MeshRequest =
  | {
      t: "configure";
      bounds: WorldBounds;
      seaLevelSteps?: number;
      terrainTexture?: TerrainTextureConfig;
    }
  | {
      t: "store";
      cx: number;
      cz: number;
      buffer: ArrayBuffer;
      buildingMask: ArrayBuffer;
    }
  | { t: "remove"; cx: number; cz: number }
  | { t: "build"; cx: number; cz: number; requestId: number };

export type MeshResponse =
  | {
      t: "mesh";
      requestId: number;
      geometry: TerrainGeometry;
      water: WaterGeometry;
      texture?: ChunkTerrainTexture;
      textureMs?: number;
    }
  | { t: "error"; message: string };
