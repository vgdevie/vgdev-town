import { expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { nearestWallEdge, nextWallType } from "./debug-tools";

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
