import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  cameraViewHeightFromZoom,
  clampCameraTarget,
  clampCameraViewHeight,
  getMouseRotationDelta,
  getNorthFacingAlpha,
  getOrthographicBounds,
  getWheelZoomViewHeight,
  getWorldPanDelta,
  snapToTexelGrid,
} from "./camera-math";

describe("camera math", () => {
  it("clamps the global camera centre to playable edges, not the fog ring", () => {
    const bounds = { minX: -64, minZ: -32, maxX: 63, maxZ: 31 };
    expect(clampCameraTarget(-900, 600, bounds)).toEqual([-640, 320]);
    expect(clampCameraTarget(900, -600, bounds)).toEqual([640, -320]);
    expect(clampCameraTarget(100, -200, bounds)).toEqual([100, -200]);
  });
  it("limits the orthographic view to a tile through one simulation region", () => {
    expect(clampCameraViewHeight(0)).toBe(GAME_CONSTANTS.grid.metersPerTile);
    expect(() => clampCameraViewHeight(Number.POSITIVE_INFINITY)).toThrow(
      RangeError,
    );
    expect(
      clampCameraViewHeight(GAME_CONSTANTS.grid.metersPerSimulationRegionEdge),
    ).toBe(GAME_CONSTANTS.grid.metersPerSimulationRegionEdge);
    expect(clampCameraViewHeight(GAME_CONSTANTS.grid.metersPerChunkEdge)).toBe(
      GAME_CONSTANTS.grid.metersPerChunkEdge,
    );
  });

  it("builds symmetric orthographic bounds for the viewport", () => {
    const bounds = getOrthographicBounds(
      GAME_CONSTANTS.grid.metersPerChunkEdge,
      GAME_CONSTANTS.grid.chunksPerOpeningBlockEdge,
    );

    expect(bounds).toEqual({
      left: -GAME_CONSTANTS.grid.metersPerChunkEdge,
      right: GAME_CONSTANTS.grid.metersPerChunkEdge,
      top: GAME_CONSTANTS.grid.metersPerChunkEdge / 2,
      bottom: -GAME_CONSTANTS.grid.metersPerChunkEdge / 2,
    });
  });

  it("restores the saved orthographic zoom but keeps the initial view for legacy radii", () => {
    const defaultHeight = GAME_CONSTANTS.grid.metersPerChunkEdge;
    const legacyRadius = GAME_CONSTANTS.grid.metersPerSimulationRegionEdge;
    expect(cameraViewHeightFromZoom(2)).toBe(defaultHeight / 2);
    expect(cameraViewHeightFromZoom(defaultHeight / legacyRadius)).toBe(
      legacyRadius,
    );
    expect(cameraViewHeightFromZoom(legacyRadius)).toBe(defaultHeight);
  });

  it("snaps camera coordinates to texture-texel spacing", () => {
    expect(snapToTexelGrid(GAME_CONSTANTS.grid.metersPerPixel / 2)).toBe(
      GAME_CONSTANTS.grid.metersPerPixel,
    );
    expect(snapToTexelGrid(0)).toBe(0);
  });

  it("faces the camera opposite the configured north direction", () => {
    const alpha = getNorthFacingAlpha();
    const cameraX = Math.cos(alpha);
    const cameraZ = Math.sin(alpha);

    expect(cameraX).toBeCloseTo(-GAME_CONSTANTS.camera.northDirectionX);
    expect(cameraZ).toBeCloseTo(-GAME_CONSTANTS.camera.northDirectionZ);
  });

  it("rotates the camera proportionally to horizontal middle-button drags", () => {
    expect(getMouseRotationDelta(640, 640)).toBeCloseTo(Math.PI * 2);
    expect(getMouseRotationDelta(-320, 640)).toBeCloseTo(-Math.PI);
    expect(() => getMouseRotationDelta(1, 0)).toThrow(RangeError);
  });

  it("zooms with the wheel and clamps at camera limits", () => {
    const viewHeight = GAME_CONSTANTS.grid.metersPerChunkEdge;
    const viewportHeight = GAME_CONSTANTS.grid.metersPerChunkEdge;

    expect(
      getWheelZoomViewHeight(viewHeight, -viewportHeight, viewportHeight),
    ).toBeCloseTo(viewHeight / Math.E);
    expect(
      getWheelZoomViewHeight(viewHeight, viewportHeight, viewportHeight),
    ).toBeCloseTo(viewHeight * Math.E);
    expect(
      getWheelZoomViewHeight(viewHeight, -Number.MAX_VALUE, viewportHeight),
    ).toBeCloseTo(GAME_CONSTANTS.grid.metersPerTile);
  });

  it("rejects invalid wheel zoom viewport dimensions", () => {
    expect(() =>
      getWheelZoomViewHeight(GAME_CONSTANTS.grid.metersPerChunkEdge, 1, 0),
    ).toThrow(RangeError);
  });

  it("pans opposite the screen drag while keeping north at the top", () => {
    const delta = getWorldPanDelta(
      GAME_CONSTANTS.grid.metersPerPixel,
      0,
      GAME_CONSTANTS.grid.metersPerChunkEdge,
      GAME_CONSTANTS.grid.metersPerChunkEdge,
      getNorthFacingAlpha(),
    );

    expect(delta.x).toBeCloseTo(-GAME_CONSTANTS.grid.metersPerPixel);
    expect(delta.z).toBeCloseTo(0);
  });
});
