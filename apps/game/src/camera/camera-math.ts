/** Pure camera math: target clamping, zoom, ortho bounds, pan and rotation deltas. */
import { GAME_CONSTANTS, type WorldBounds } from "@vgdev/shared";

export function clampCameraTarget(
  x: number,
  z: number,
  bounds: WorldBounds,
): [number, number] {
  const tile = GAME_CONSTANTS.grid.metersPerTile;
  return [
    Math.min((bounds.maxX + 1) * tile, Math.max(bounds.minX * tile, x)),
    Math.min((bounds.maxZ + 1) * tile, Math.max(bounds.minZ * tile, z)),
  ];
}

export interface OrthographicBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface WorldPanDelta {
  x: number;
  z: number;
}

export function clampCameraViewHeight(viewHeight: number): number {
  if (!Number.isFinite(viewHeight)) {
    throw new RangeError("Camera view height must be finite.");
  }
  return Math.min(
    GAME_CONSTANTS.grid.metersPerSimulationRegionEdge,
    Math.max(GAME_CONSTANTS.grid.metersPerTile, viewHeight),
  );
}

export function cameraViewHeightFromZoom(zoom: number): number {
  const defaultHeight = GAME_CONSTANTS.grid.metersPerChunkEdge;
  const height = defaultHeight / zoom;
  // Older saves wrote the camera's orbital radius, outside the zoom range.
  return height >= GAME_CONSTANTS.grid.metersPerTile &&
    height <= GAME_CONSTANTS.grid.metersPerSimulationRegionEdge
    ? height
    : defaultHeight;
}

export function getOrthographicBounds(
  viewHeight: number,
  aspectRatio: number,
): OrthographicBounds {
  if (!Number.isFinite(viewHeight) || viewHeight <= 0) {
    throw new RangeError("Camera view height must be finite and positive.");
  }
  if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) {
    throw new RangeError("Camera aspect ratio must be finite and positive.");
  }
  const halfHeight = viewHeight / 2;
  const halfWidth = halfHeight * aspectRatio;
  return {
    left: -halfWidth,
    right: halfWidth,
    top: halfHeight,
    bottom: -halfHeight,
  };
}

export function snapToTexelGrid(coordinate: number): number {
  const step = GAME_CONSTANTS.grid.metersPerPixel;
  return Math.round(coordinate / step) * step;
}

export function getNorthFacingAlpha(): number {
  const { northDirectionX, northDirectionZ } = GAME_CONSTANTS.camera;
  return Math.atan2(-northDirectionZ, -northDirectionX);
}

export function getMouseRotationDelta(
  deltaX: number,
  viewportWidth: number,
): number {
  if (
    !Number.isFinite(deltaX) ||
    !Number.isFinite(viewportWidth) ||
    viewportWidth <= 0
  ) {
    throw new RangeError(
      "Mouse rotation dimensions must be finite and positive.",
    );
  }
  return (deltaX / viewportWidth) * Math.PI * 2;
}

export function getWheelZoomViewHeight(
  viewHeight: number,
  deltaY: number,
  viewportHeight: number,
): number {
  if (
    !Number.isFinite(deltaY) ||
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0
  ) {
    throw new RangeError("Wheel zoom dimensions must be finite and positive.");
  }

  const currentViewHeight = clampCameraViewHeight(viewHeight);
  const minExponent = Math.log(
    GAME_CONSTANTS.grid.metersPerTile / currentViewHeight,
  );
  const maxExponent = Math.log(
    GAME_CONSTANTS.grid.metersPerSimulationRegionEdge / currentViewHeight,
  );
  const exponent = Math.min(
    maxExponent,
    Math.max(minExponent, deltaY / viewportHeight),
  );
  return currentViewHeight * Math.exp(exponent);
}

export function getWorldPanDelta(
  deltaX: number,
  deltaY: number,
  viewHeight: number,
  viewportHeight: number,
  cameraAlpha: number,
): WorldPanDelta {
  if (
    !Number.isFinite(viewHeight) ||
    viewHeight <= 0 ||
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0
  ) {
    throw new RangeError("Camera pan dimensions must be finite and positive.");
  }

  const worldUnitsPerScreenPixel = viewHeight / viewportHeight;
  const pitchRadians = (GAME_CONSTANTS.camera.pitchDegrees * Math.PI) / 180;
  const pitchSine = Math.sin(pitchRadians);
  const radialX = Math.cos(cameraAlpha);
  const radialZ = Math.sin(cameraAlpha);
  const rightX = -radialZ;
  const rightZ = radialX;

  return {
    x:
      -deltaX * worldUnitsPerScreenPixel * rightX -
      (deltaY * worldUnitsPerScreenPixel * radialX) / pitchSine,
    z:
      -deltaX * worldUnitsPerScreenPixel * rightZ -
      (deltaY * worldUnitsPerScreenPixel * radialZ) / pitchSine,
  };
}
