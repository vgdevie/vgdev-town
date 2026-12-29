/** Decoration LOD selection and size bands for culling small props by zoom. */
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { GAME_CONSTANTS } from "@vgdev/shared";

export type DecorationLod = 0 | 1 | 2;

export function decorationLod(
  viewHeight: number,
  current: DecorationLod,
  threshold: number,
): DecorationLod {
  const { lodHysteresisFraction, billboardLodMultiplier } =
    GAME_CONSTANTS.vegetation;
  const release = 1 - lodHysteresisFraction;
  if (
    viewHeight >=
    threshold * billboardLodMultiplier * (current === 2 ? release : 1)
  )
    return 2;
  return viewHeight >= threshold * (current >= 1 ? release : 1) ? 1 : 0;
}

/** Round up a rotation-independent size bound so borderline props stay visible. */
export function decorationSizeBand(mesh: AbstractMesh, scale = 1): number {
  const halfSize = mesh.getBoundingInfo().boundingBox.extendSize;
  return Math.ceil(
    (2 * halfSize.length() * scale) / GAME_CONSTANTS.grid.metersPerPixel,
  );
}

/** Quantize to world texels so visibility doesn't scan chunks on every zoom frame. */
export function decorationCullBand(
  viewHeight: number,
  viewportHeight: number,
  current: number,
): number {
  const { smallPropCullPixels, lodHysteresisFraction } =
    GAME_CONSTANTS.vegetation;
  const threshold =
    (smallPropCullPixels * viewHeight) /
    (viewportHeight * GAME_CONSTANTS.grid.metersPerPixel);
  return Math.max(
    Math.floor(threshold),
    Math.min(current, Math.floor(threshold / (1 - lodHysteresisFraction))),
  );
}
