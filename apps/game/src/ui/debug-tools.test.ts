import { expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  centredBuildingOrigin,
  nearestWallEdge,
  nextWallType,
} from "./debug-tools";
import { buildingAnchor } from "../render/building-layer";

it("selects the nearest cardinal edge at negative and positive coordinates", () => {
  const meters = GAME_CONSTANTS.grid.metersPerTile;
  expect(nearestWallEdge(2.05 * meters, -0.5 * meters, [2, -1])).toBe("west");
  expect(nearestWallEdge(2.95 * meters, -0.5 * meters, [2, -1])).toBe("east");
  expect(nearestWallEdge(2.5 * meters, -0.95 * meters, [2, -1])).toBe("north");
  expect(nearestWallEdge(2.5 * meters, -0.05 * meters, [2, -1])).toBe("south");
});

it("cycles wall overrides through automatic selection and all wall types", () => {
  expect(nextWallType("auto", -1)).toBe("quay");
  expect(nextWallType("auto", 1)).toBe("retaining_wall");
  expect(nextWallType("quay", 1)).toBe("auto");
});

it("centres the rotated building footprint on the tapped tile", () => {
  expect(centredBuildingOrigin([10, -4], [6, 7], 0)).toEqual([7, -7]);
  expect(centredBuildingOrigin([10, -4], [6, 7], 1)).toEqual([7, -7]);
  expect(centredBuildingOrigin([10, -4], [6, 3], 1)).toEqual([9, -7]);
  const meters = GAME_CONSTANTS.grid.metersPerTile;
  const base = {
    assetId: "core:a",
    originX: 7,
    originZ: -7,
    width: 6,
    depth: 3,
    baseHeight: 2,
  };
  expect(buildingAnchor({ ...base, rotation: 0 }, 0, 0)).toEqual({
    x: 10 * meters,
    y: 2 * GAME_CONSTANTS.terrain.heightStepMeters,
    z: -5.5 * meters,
    rotationY: 0,
  });
  expect(buildingAnchor({ ...base, rotation: 3 }, meters, 0)).toMatchObject({
    x: 7.5 * meters,
    z: -4 * meters,
    rotationY: (3 * Math.PI) / 2,
  });
});