import { GAME_CONSTANTS } from "@vgdev/shared";

export interface ChunkZone {
  cx: number;
  cz: number;
  visible: boolean;
}

export interface CameraFootprint {
  x: number;
  z: number;
  alpha: number;
  width: number;
  height: number;
}

/**
 * Chunks touching the camera's rotated ground footprint, grown by `rings`
 * chunk edges for preloading. Squares are tested against the oriented
 * rectangle itself, not its axis-aligned bounds, so diagonal views do not pull
 * in the empty corners.
 */
export function planChunks(
  camera: CameraFootprint,
  mapTiles: number,
  rings: number = GAME_CONSTANTS.streaming.preloadChunkRings,
): ChunkZone[] {
  const { metersPerChunkEdge, tilesPerChunkEdge } = GAME_CONSTANTS.grid;
  if (
    !Number.isInteger(mapTiles) ||
    mapTiles <= 0 ||
    mapTiles % (tilesPerChunkEdge * 2) !== 0 ||
    !Number.isInteger(rings) ||
    rings < 0 ||
    !Object.values(camera).every(Number.isFinite) ||
    camera.width <= 0 ||
    camera.height <= 0
  ) {
    throw new RangeError("Invalid map size or camera footprint.");
  }
  const pitch = (GAME_CONSTANTS.camera.pitchDegrees * Math.PI) / 180;
  const horizontal = camera.width / 2;
  const vertical = camera.height / (2 * Math.sin(pitch));
  const cos = Math.cos(camera.alpha);
  const sin = Math.sin(camera.alpha);
  const half = metersPerChunkEdge / 2;
  // Half-width of a chunk square projected on either rotated footprint axis.
  const chunkRadius = (Math.abs(cos) + Math.abs(sin)) * half;
  const touches = (cx: number, cz: number, margin: number): boolean => {
    const dx = cx * metersPerChunkEdge + half - camera.x;
    const dz = cz * metersPerChunkEdge + half - camera.z;
    const h = horizontal + margin;
    const v = vertical + margin;
    return (
      Math.abs(dx) <= half + Math.abs(sin) * h + Math.abs(cos) * v &&
      Math.abs(dz) <= half + Math.abs(cos) * h + Math.abs(sin) * v &&
      Math.abs(dx * cos + dz * sin) <= v + chunkRadius &&
      Math.abs(dz * cos - dx * sin) <= h + chunkRadius
    );
  };
  const margin = rings * metersPerChunkEdge;
  const extentX =
    Math.abs(sin) * (horizontal + margin) + Math.abs(cos) * (vertical + margin);
  const extentZ =
    Math.abs(cos) * (horizontal + margin) + Math.abs(sin) * (vertical + margin);
  const mapHalfChunks =
    mapTiles / tilesPerChunkEdge / 2 +
    GAME_CONSTANTS.mapGenerator.fogRingChunks;
  const result: ChunkZone[] = [];
  for (
    let cz = Math.max(
      -mapHalfChunks,
      Math.floor((camera.z - extentZ) / metersPerChunkEdge),
    );
    cz <=
    Math.min(
      mapHalfChunks - 1,
      Math.floor((camera.z + extentZ) / metersPerChunkEdge),
    );
    cz++
  ) {
    for (
      let cx = Math.max(
        -mapHalfChunks,
        Math.floor((camera.x - extentX) / metersPerChunkEdge),
      );
      cx <=
      Math.min(
        mapHalfChunks - 1,
        Math.floor((camera.x + extentX) / metersPerChunkEdge),
      );
      cx++
    ) {
      if (!touches(cx, cz, margin)) continue;
      result.push({ cx, cz, visible: touches(cx, cz, 0) });
    }
  }
  return result;
}

export function shiftedOrigin(
  globalX: number,
  globalZ: number,
  originX: number,
  originZ: number,
): [number, number] | undefined {
  const distance = Math.hypot(globalX - originX, globalZ - originZ);
  if (distance <= GAME_CONSTANTS.streaming.originShiftDistanceMeters) {
    return undefined;
  }
  const chunkSize = GAME_CONSTANTS.grid.metersPerChunkEdge;
  return [
    Math.floor(globalX / chunkSize) * chunkSize,
    Math.floor(globalZ / chunkSize) * chunkSize,
  ];
}
