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

export function planChunks(
  camera: CameraFootprint,
  mapTiles: number,
): ChunkZone[] {
  const { metersPerChunkEdge, tilesPerChunkEdge } = GAME_CONSTANTS.grid;
  if (
    !Number.isInteger(mapTiles) ||
    mapTiles <= 0 ||
    mapTiles % (tilesPerChunkEdge * 2) !== 0 ||
    !Object.values(camera).every(Number.isFinite) ||
    camera.width <= 0 ||
    camera.height <= 0
  ) {
    throw new RangeError("Invalid map size or camera footprint.");
  }
  const pitch = (GAME_CONSTANTS.camera.pitchDegrees * Math.PI) / 180;
  const horizontal = camera.width / 2;
  const vertical = camera.height / (2 * Math.sin(pitch));
  const extentX =
    Math.abs(Math.sin(camera.alpha)) * horizontal +
    Math.abs(Math.cos(camera.alpha)) * vertical;
  const extentZ =
    Math.abs(Math.cos(camera.alpha)) * horizontal +
    Math.abs(Math.sin(camera.alpha)) * vertical;
  const minX = Math.floor((camera.x - extentX) / metersPerChunkEdge);
  const maxX = Math.floor((camera.x + extentX) / metersPerChunkEdge);
  const minZ = Math.floor((camera.z - extentZ) / metersPerChunkEdge);
  const maxZ = Math.floor((camera.z + extentZ) / metersPerChunkEdge);
  const mapHalfChunks =
    mapTiles / tilesPerChunkEdge / 2 +
    GAME_CONSTANTS.mapGenerator.fogRingChunks;
  const ring = GAME_CONSTANTS.streaming.preloadChunkRings;
  const result: ChunkZone[] = [];
  for (
    let cz = Math.max(-mapHalfChunks, minZ - ring);
    cz <= Math.min(mapHalfChunks - 1, maxZ + ring);
    cz++
  ) {
    for (
      let cx = Math.max(-mapHalfChunks, minX - ring);
      cx <= Math.min(mapHalfChunks - 1, maxX + ring);
      cx++
    ) {
      result.push({
        cx,
        cz,
        visible: cx >= minX && cx <= maxX && cz >= minZ && cz <= maxZ,
      });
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
