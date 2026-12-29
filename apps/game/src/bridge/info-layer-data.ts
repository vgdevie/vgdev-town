/** Data of the zone and traffic layers, computed from the state of the worker. */
// spec: 38#данные
import { GAME_CONSTANTS } from "@vgdev/shared/worker-runtime";
import { ZONE_OCCUPIED_BIT } from "../render/info-layers/registry";
import type { LayerLaneGraph } from "./info-layer-debug";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;

/** One `u8` per tile: zone code, plus `ZONE_OCCUPIED_BIT` under a building. */
export function zoneField(
  codes: Uint8Array,
  occupancy: Uint8Array | undefined,
): Uint8Array {
  const values = new Uint8Array(side * side);
  for (let tile = 0; tile < values.length; tile++) {
    const code = codes[tile] ?? 0;
    if (code === 0) continue;
    const occupied =
      occupancy !== undefined && (occupancy[tile >> 3]! >> (tile & 7)) & 1;
    values[tile] = occupied ? code | ZONE_OCCUPIED_BIT : code;
  }
  return values;
}

/** `[zoned tiles, percent of them built up]` over the given chunk fields. */
export function zoneSummary(fields: Iterable<Uint8Array>): [number, number] {
  let zoned = 0;
  let built = 0;
  for (const field of fields)
    for (const value of field) {
      if (value === 0) continue;
      zoned++;
      if (value >= ZONE_OCCUPIED_BIT) built++;
    }
  return [zoned, zoned ? Math.round((built / zoned) * 100) : 0];
}

export interface SegmentSpeed {
  id: string;
  speedRatio: number;
  vehicleCount: number;
}

/** 1 (free flow) … 255 (standstill). */
export function trafficValue(speedRatio: number): number {
  return 1 + Math.round((1 - Math.min(1, Math.max(0, speedRatio))) * 254);
}

/** `[percent of the free flow speed, jammed sections]`, weighted by vehicles. */
export function trafficSummary(
  segments: readonly SegmentSpeed[],
): [number, number] {
  let vehicles = 0;
  let speed = 0;
  let jammed = 0;
  for (const { speedRatio, vehicleCount } of segments) {
    if (vehicleCount <= 0) continue;
    vehicles += vehicleCount;
    speed += Math.min(1, speedRatio) * vehicleCount;
    if (speedRatio < GAME_CONSTANTS.traffic.congestionSpeedRatioModerate)
      jammed++;
  }
  return [vehicles ? Math.round((speed / vehicles) * 100) : 100, jammed];
}

/**
 * Lane pieces of the road sections whose midpoint lies in the chunk, in the
 * layout of `LayerChunkData.lines`; lanes without traffic data are left out.
 */
export function trafficLines(
  graph: LayerLaneGraph,
  cx: number,
  cz: number,
  speeds: ReadonlyMap<string, number>,
): Float32Array {
  const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
  const minX = cx * size;
  const minZ = cz * size;
  const values = new Map<string, number>();
  for (const segment of graph.segments ?? []) {
    const speed = speeds.get(segment.id);
    if (speed === undefined) continue;
    for (const lane of segment.laneIds) values.set(lane, trafficValue(speed));
  }
  const out: number[] = [];
  for (const lane of graph.lanes) {
    const value = lane.id === undefined ? undefined : values.get(lane.id);
    if (value === undefined) continue;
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
      out.push(
        from.x - minX,
        from.y,
        from.z - minZ,
        to.x - minX,
        to.y,
        to.z - minZ,
        value,
      );
    }
  }
  return Float32Array.from(out);
}
