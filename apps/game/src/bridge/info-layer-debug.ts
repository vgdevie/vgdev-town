/** Artificial values of the debug information layers, deterministic per place and phase. */
// spec: 38#как-показываются-данные
import { GAME_CONSTANTS } from "@vgdev/shared/worker-runtime";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;

/** 1…255, smooth over the map and shifting with the phase. */
function wave(x: number, z: number, phase: number): number {
  const value = Math.sin(x / 9 + phase * 0.7) + Math.cos(z / 7 - phase * 0.4);
  return 1 + Math.round(((value + 2) / 4) * 254);
}

/** One `u8` per tile of a chunk; some blocks have no data. */
export function debugField(cx: number, cz: number, phase: number): Uint8Array {
  const values = new Uint8Array(side * side);
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const tx = cx * side + x;
      const tz = cz * side + z;
      const empty = ((((tx >> 3) + (tz >> 3)) % 5) + 5) % 5 === 0;
      values[z * side + x] = empty ? 0 : wave(tx, tz, phase);
    }
  }
  return values;
}

/** Value of a building by its origin tile; every seventh has no data. */
export function debugBuildingValue(
  originX: number,
  originZ: number,
  phase: number,
): number {
  const hash =
    (Math.imul(originX, 73856093) ^ Math.imul(originZ, 19349663)) >>> 0;
  if (hash % 7 === 0) return 0;
  return 1 + ((hash + phase * 31) % 255);
}

export interface LayerLaneGraph {
  lanes: { id?: string; points: { x: number; y: number; z: number }[] }[];
  /** Road sections of the traffic data. */
  segments?: { id: string; laneIds: string[] }[];
}

/**
 * Line segments of the lanes whose midpoint lies in the chunk, in the layout of
 * `LayerChunkData.lines`. Heights come from the lanes, so bridges stay on top.
 */
export function debugLines(
  graph: LayerLaneGraph,
  cx: number,
  cz: number,
  phase: number,
): Float32Array {
  const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
  const minX = cx * size;
  const minZ = cz * size;
  const out: number[] = [];
  for (const lane of graph.lanes) {
    for (let index = 1; index < lane.points.length; index++) {
      const from = lane.points[index - 1]!;
      const to = lane.points[index]!;
      const midX = (from.x + to.x) / 2;
      const midZ = (from.z + to.z) / 2;
      if (
        midX < minX ||
        midX >= minX + size ||
        midZ < minZ ||
        midZ >= minZ + size
      )
        continue;
      const tile = GAME_CONSTANTS.grid.metersPerTile;
      out.push(
        from.x - minX,
        from.y,
        from.z - minZ,
        to.x - minX,
        to.y,
        to.z - minZ,
        wave(Math.floor(midX / tile), Math.floor(midZ / tile), phase),
      );
    }
  }
  return Float32Array.from(out);
}
