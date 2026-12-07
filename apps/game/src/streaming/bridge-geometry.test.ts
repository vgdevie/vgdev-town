import { expect, it } from "vitest";
import { GAME_CONSTANTS, ROAD_PROFILES } from "@vgdev/shared";
import {
  buildBridgeGeometry,
  findUnconnectedBridgeEnds,
  parseBridgeRenderParts,
} from "./bridge-geometry";
import { buildRoadGeometry, type RoadRenderPlacement } from "./road-geometry";

const bridge: RoadRenderPlacement = {
  id: "core:street/straight",
  x: 0,
  z: 0,
  rotMirror: 0,
  baseHeight: GAME_CONSTANTS.terrain.bridgeLevelSteps,
  flags: GAME_CONSTANTS.roads.bridgeFlag,
};
const empty = { piers: [], abutments: [] };

it("keeps every bridge profile separate from ground roads, with a solid slab and guardrails", () => {
  for (const profile of Object.keys(ROAD_PROFILES)) {
    const placement = { ...bridge, id: `core:${profile}/straight` };
    const geometry = buildBridgeGeometry([placement], 0, 0, [], empty);
    expect(buildRoadGeometry([placement], 0, 0).indices).toHaveLength(0);
    expect(geometry.surface.indices).toHaveLength(12);
    const top =
      GAME_CONSTANTS.terrain.bridgeLevelMeters +
      GAME_CONSTANTS.roads.meshSurfaceOffsetMeters;
    const heights = geometry.structure.positions.filter(
      (_, index) => index % 3 === 1,
    );
    expect(Math.min(...heights)).toBeCloseTo(
      top -
        GAME_CONSTANTS.terrain.heightStepMeters *
          GAME_CONSTANTS.roads.bridgeSlabThicknessSteps,
    );
    expect(Math.max(...heights)).toBeCloseTo(
      top +
        GAME_CONSTANTS.roads.bridgeRailHeightPixels *
          GAME_CONSTANTS.grid.metersPerPixel,
    );
    expect(geometry.structure.normals.every(Number.isFinite)).toBe(true);
    expect(geometry.structure.normals[1]).toBeCloseTo(-1);
  }
});

it("adds guardrails along the diagonal edges of a ramp bridge", () => {
  const placement = { ...bridge, id: "core:ramp/diag" };
  const geometry = buildBridgeGeometry([placement], 0, 0, [], empty);
  expect(geometry.surface.indices.length).toBeGreaterThan(0);
  const top =
    GAME_CONSTANTS.terrain.bridgeLevelMeters +
    GAME_CONSTANTS.roads.meshSurfaceOffsetMeters;
  const heights = geometry.structure.positions.filter(
    (_, index) => index % 3 === 1,
  );
  const railTop =
    top +
    GAME_CONSTANTS.roads.bridgeRailHeightPixels *
      GAME_CONSTANTS.grid.metersPerPixel;
  expect(Math.max(...heights)).toBeCloseTo(railTop);
  const inner = GAME_CONSTANTS.grid.metersPerTile / 4;
  const positions = geometry.structure.positions;
  const diagonalRail = Array.from(
    { length: positions.length / 3 },
    (_, vertex) => positions.slice(vertex * 3, vertex * 3 + 3),
  ).some(
    ([x, y, z]) =>
      Math.abs(y - railTop) < 1e-6 &&
      x > inner &&
      x < GAME_CONSTANTS.grid.metersPerTile - inner &&
      z > inner &&
      z < GAME_CONSTANTS.grid.metersPerTile - inner,
  );
  expect(diagonalRail).toBe(true);
});

it("deforms the slab and rails with a ramp, and extends shared piers down to the bed", () => {
  const geometry = buildBridgeGeometry(
    [{ ...bridge, id: "core:street/slope" }],
    0,
    0,
    [],
    {
      piers: [
        {
          x: 1,
          z: 0,
          deckX: 0,
          deckZ: 0,
          topSteps: bridge.baseHeight + 0.5,
          bottomSteps: -3,
          column: true,
          beam: true,
        },
      ],
      abutments: [],
    },
  );
  const heights = geometry.structure.positions.filter(
    (_, index) => index % 3 === 1,
  );
  expect(Math.min(...heights)).toBe(
    -3 * GAME_CONSTANTS.terrain.heightStepMeters,
  );
  expect(Math.max(...heights)).toBeCloseTo(
    (bridge.baseHeight + 1) * GAME_CONSTANTS.terrain.heightStepMeters +
      GAME_CONSTANTS.roads.meshSurfaceOffsetMeters +
      GAME_CONSTANTS.roads.bridgeRailHeightPixels *
        GAME_CONSTANTS.grid.metersPerPixel,
  );
  expect(
    geometry.structure.positions
      .filter((_, index) => index % 3 === 0)
      .some((x) => x > GAME_CONSTANTS.grid.metersPerTile),
  ).toBe(true);
});

it("keeps ramp slabs, rails and supports in both adjacent road levels", () => {
  const geometry = buildBridgeGeometry(
    [{ ...bridge, id: "core:street/slope" }],
    0,
    0,
    [],
    {
      piers: [
        {
          x: 0,
          z: 0,
          deckX: 0,
          deckZ: 0,
          topSteps: bridge.baseHeight + 0.5,
          bottomSteps: 0,
          column: true,
          beam: false,
        },
      ],
      abutments: [
        {
          x: 0,
          z: 0,
          dx: 0,
          dz: 1,
          groundSteps: 0,
          deckSteps: bridge.baseHeight,
        },
      ],
    },
    [],
    () => 0,
  );
  const rampMask = (1 << 1) | (1 << 2);
  expect(geometry.surface.levelGroups.map((group) => group.levelMask)).toEqual([
    rampMask,
  ]);
  expect(
    geometry.structure.levelGroups.map((group) => group.levelMask),
  ).toEqual([rampMask]);
  expect(geometry.structure.levelGroups[0].indexCount).toBe(
    geometry.structure.indices.length,
  );
});

it("fills dry bridge ramps down to the unchanged terrain without filling water", () => {
  const ramp = { ...bridge, id: "core:street/slope" };
  const terrain = { corners: [1, 1, 1, 1] as const, water: false };
  const build = (water: boolean) =>
    buildBridgeGeometry(
      [ramp],
      0,
      0,
      [],
      empty,
      [],
      () => 1,
      () => ({ ...terrain, water }),
    );
  const dry = build(false);
  const wet = build(true);
  expect(dry.structure.indices.length).toBeGreaterThan(
    wet.structure.indices.length,
  );
  const addedHeights = Array.from(dry.structure.positions).filter(
    (_, index) => index % 3 === 1,
  );
  expect(addedHeights).toContain(GAME_CONSTANTS.terrain.heightStepMeters);
  expect(dry.structure.levelGroups.map((group) => group.levelMask)).toEqual([
    (1 << 0) | (1 << 1),
  ]);

  const elevated = { ...ramp, baseHeight: 3 };
  const crossing = { ...bridge, baseHeight: 0, flags: 0 };
  const aboveRoad = buildBridgeGeometry(
    [elevated, crossing],
    0,
    0,
    [],
    empty,
    [],
    () => 0,
    () => ({ corners: [0, 0, 0, 0], water: false }),
  );
  const aboveWater = buildBridgeGeometry(
    [elevated, crossing],
    0,
    0,
    [],
    empty,
    [],
    () => 0,
    () => ({ corners: [0, 0, 0, 0], water: true }),
  );
  expect(aboveRoad.structure.indices).toEqual(aboveWater.structure.indices);
});

it("caps only open bridge connectors", () => {
  expect(
    findUnconnectedBridgeEnds([bridge]).map(({ connector }) => connector.side),
  ).toEqual(["north", "south"]);
  expect(
    findUnconnectedBridgeEnds([bridge, { ...bridge, z: 1 }]).map(
      ({ placement, connector }) => `${placement.z}:${connector.side}`,
    ),
  ).toEqual(["0:south", "1:north"]);
});

it("parses derived supports and rejects invalid geometry data", () => {
  expect(parseBridgeRenderParts(JSON.stringify(empty))).toEqual(empty);
  expect(() =>
    parseBridgeRenderParts('{"piers":null,"abutments":[]}'),
  ).toThrow();
  expect(() =>
    parseBridgeRenderParts(
      JSON.stringify({
        piers: [],
        abutments: [{ x: 0, z: 0, dx: 1, dz: 1, groundSteps: 0, deckSteps: 2 }],
      }),
    ),
  ).toThrow(/cardinal/);
});

it("joins a ground ramp and the bridge abutment at an actual chunk boundary", () => {
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const ground = buildRoadGeometry(
    [
      {
        ...bridge,
        id: "core:street/slope",
        x: side - 1,
        rotMirror: 1,
        baseHeight: bridge.baseHeight - 1,
        flags: 0,
      },
    ],
    0,
    0,
  );
  const deck = buildBridgeGeometry(
    [
      {
        ...bridge,
        x: side,
        rotMirror: 1,
      },
    ],
    1,
    0,
    [],
    {
      piers: [],
      abutments: [
        {
          x: side,
          z: 0,
          dx: -1,
          dz: 0,
          groundSteps: 0,
          deckSteps: bridge.baseHeight,
        },
      ],
    },
  );
  const boundary = GAME_CONSTANTS.grid.metersPerChunkEdge;
  const groundEdge: number[] = [];
  const bridgeEdge: number[] = [];
  for (let index = 0; index < ground.positions.length; index += 3)
    if (ground.positions[index] === boundary)
      groundEdge.push(ground.positions[index + 1]);
  for (let index = 0; index < deck.surface.positions.length; index += 3)
    if (deck.surface.positions[index] === 0)
      bridgeEdge.push(deck.surface.positions[index + 1]);
  expect(new Set(groundEdge)).toEqual(new Set(bridgeEdge));
  expect(groundEdge.length).toBeGreaterThan(0);
});
