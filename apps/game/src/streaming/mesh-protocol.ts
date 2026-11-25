import type { TerrainGeometry } from "./terrain-geometry";

export type MeshRequest =
  | { t: "store"; cx: number; cz: number; buffer: ArrayBuffer }
  | { t: "remove"; cx: number; cz: number }
  | { t: "build"; cx: number; cz: number; requestId: number };

export type MeshResponse =
  | { t: "mesh"; requestId: number; geometry: TerrainGeometry }
  | { t: "error"; message: string };
