/** activeTrafficRegions: simulation regions covered by the camera view plus a margin ring. */
import {
  GAME_CONSTANTS,
  type WorldBounds,
} from "@vgdev/shared/worker-runtime";

export function activeTrafficRegions(
  frustum: Float32Array,
  height: number,
  origin: readonly [number, number],
  bounds: WorldBounds,
): Int32Array {
  const {
    metersPerSimulationRegionEdge: meters,
    tilesPerSimulationRegionEdge: tiles,
  } = GAME_CONSTANTS.grid;
  const ring = GAME_CONSTANTS.traffic.activeRegionRings;
  const xs: number[] = [];
  const zs: number[] = [];
  // Intersect orthographic left/right and top/bottom planes at the camera target height.
  for (const side of [8, 12]) {
    for (const vertical of [16, 20]) {
      const a = frustum[side];
      const b = frustum[side + 2];
      const c = frustum[vertical];
      const d = frustum[vertical + 2];
      const det = a * d - b * c;
      if (Math.abs(det) < Number.EPSILON) {
        throw new Error("Traffic view has degenerate side planes.");
      }
      const s = -frustum[side + 3] - frustum[side + 1] * height;
      const t = -frustum[vertical + 3] - frustum[vertical + 1] * height;
      xs.push((s * d - b * t) / det + origin[0]);
      zs.push((a * t - s * c) / det + origin[1]);
    }
  }
  const minX = Math.max(
    Math.floor(Math.min(...xs) / meters) - ring,
    Math.floor(bounds.minX / tiles),
  );
  const maxX = Math.min(
    Math.floor(Math.max(...xs) / meters) + ring,
    Math.floor(bounds.maxX / tiles),
  );
  const minZ = Math.max(
    Math.floor(Math.min(...zs) / meters) - ring,
    Math.floor(bounds.minZ / tiles),
  );
  const maxZ = Math.min(
    Math.floor(Math.max(...zs) / meters) + ring,
    Math.floor(bounds.maxZ / tiles),
  );
  const regions: number[] = [];
  for (let z = minZ; z <= maxZ; z++) {
    for (let x = minX; x <= maxX; x++) regions.push(x, z);
  }
  return Int32Array.from(regions);
}
