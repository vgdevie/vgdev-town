import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";

export const materialRoles = [
  "wall_main",
  "wall_accent",
  "glass",
  "frame",
  "plinth",
  "roof",
  "parapet",
  "canopy",
  "door",
  "roof_unit",
];

const { building, grid } = GAME_CONSTANTS;

export const modelCheckRules = {
  step: grid.metersPerPixel,
  tile: grid.metersPerTile,
  floor: building.defaultFloorHeightMeters,
  minSide: building.minMassSidePixels * grid.metersPerPixel,
  maxTiles: building.maxFootprintTiles,
  maxTriangles: building.referenceModelMaxTriangles,
  epsilon: building.blenderEpsilonMeters,
  snapTolerance: building.blenderSnapToleranceMeters,
  minWall: building.modelMinWallMeters,
  minWallAngleDeg: building.modelMinWallAngleDeg,
  maxPolygonVertices: building.modelMaxPolygonVertices,
  maxMasses: building.shapeSketchMaxMasses,
  materialRoles,
  pitches: building.shapeRoofPitchRatios,
};
