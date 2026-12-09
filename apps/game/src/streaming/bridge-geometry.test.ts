import { expect, it } from "vitest";
import { GAME_CONSTANTS, ROAD_PROFILES } from "@vgdev/shared";
import {
  buildBridgeGeometry,
  findUnconnectedBridgeEnds,
  parseBridgeRenderParts,
} from "./bridge-geometry";
import {
  buildRoadGeometry,
  roadPieceForPlacement,
  type RoadRenderPlacement,
} from "./road-geometry";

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

it("keeps ramp approaches open underneath and uses the selected pier", () => {
  const ramp = { ...bridge, id: "core:street/slope" };
  const withoutPier = buildBridgeGeometry([ramp], 0, 0, [], empty, [], () => 0);
  const withPier = buildBridgeGeometry(
    [ramp],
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
      abutments: [],
    },
    [],
    () => 0,
  );
  expect(
    withPier.structure.indices.length - withoutPier.structure.indices.length,
  ).toBe(36);
  const lowVertices = Array.from(withPier.structure.positions).filter(
    (_, index) => index % 3 === 1 && withPier.structure.positions[index] === 0,
  );
  expect(lowVertices.length).toBeGreaterThan(0);
  const groundXs: number[] = [];
  for (let index = 0; index < withPier.structure.positions.length; index += 3)
    if (withPier.structure.positions[index + 1] === 0)
      groundXs.push(withPier.structure.positions[index]);
  expect(Math.max(...groundXs) - Math.min(...groundXs)).toBeCloseTo(
    GAME_CONSTANTS.roads.bridgePierWidthPixels *
      GAME_CONSTANTS.grid.metersPerPixel,
  );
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

const railSides = (
  placements: RoadRenderPlacement[],
  target: RoadRenderPlacement,
) => {
  const { grid, terrain, roads } = GAME_CONSTANTS;
  const { positions, indices } = buildBridgeGeometry(
    placements,
    0,
    0,
    [],
    empty,
  ).structure;
  const railTop =
    target.baseHeight * terrain.heightStepMeters +
    roads.meshSurfaceOffsetMeters +
    roads.bridgeRailHeightPixels * grid.metersPerPixel;
  const railWidth = roads.bridgeRailWidthPixels * grid.metersPerPixel + 1e-6;
  const tile = grid.metersPerTile;
  const minX = target.x * tile;
  const minZ = target.z * tile;
  const spans: Record<string, [number, number][]> = {
    east: [],
    north: [],
    south: [],
    west: [],
  };
  for (let index = 0; index < indices.length; index += 3) {
    const points = [0, 1, 2].map((offset) =>
      Array.from(
        positions.slice(
          indices[index + offset] * 3,
          indices[index + offset] * 3 + 3,
        ),
      ),
    );
    if (points.some(([, y]) => Math.abs(y - railTop) > 1e-5)) continue;
    const xs = points.map(([x]) => x - minX);
    const zs = points.map(([, , z]) => z - minZ);
    const inside = (values: number[]) =>
      Math.min(...values) >= -railWidth &&
      Math.max(...values) <= tile + railWidth;
    const along = (values: number[]): [number, number] => [
      Math.min(...values),
      Math.max(...values),
    ];
    const near = (values: number[], line: number) =>
      values.every((value) => Math.abs(value - line) <= railWidth);
    if (!inside(xs) || !inside(zs)) continue;
    if (near(xs, 0)) spans.west.push(along(zs));
    if (near(xs, tile)) spans.east.push(along(zs));
    if (near(zs, 0)) spans.south.push(along(xs));
    if (near(zs, tile)) spans.north.push(along(xs));
  }
  return Object.keys(spans)
    .filter((side) => {
      const ranges = spans[side];
      return (
        ranges.length > 0 &&
        Math.min(...ranges.map(([low]) => low)) <= railWidth &&
        Math.max(...ranges.map(([, high]) => high)) >= tile - railWidth
      );
    })
    .sort();
};
it("rails every outer side of a 90 degree ramp bridge turn in all rotations and both directions", () => {
  const offsets = {
    north: [0, 1],
    south: [0, -1],
    east: [1, 0],
    west: [-1, 0],
  } as const;
  const opposite = {
    north: "south",
    south: "north",
    east: "west",
    west: "east",
  } as const;
  for (const [level, rotMirror] of [1, 2].flatMap((level) =>
    [0, 1, 2, 3, 4, 5, 6, 7].map((variant) => [level, variant]),
  )) {
    const baseHeight = GAME_CONSTANTS.terrain.bridgeLevelSteps * level;
    const turn: RoadRenderPlacement = {
      ...bridge,
      baseHeight,
      id: "core:ramp/turn_90",
      x: 1,
      z: 1,
      rotMirror,
    };
    const connected = roadPieceForPlacement(turn).connectors.map(
      ({ side }) => side,
    );
    const neighbours = connected.map((side): RoadRenderPlacement => {
      const straight = {
        ...bridge,
        baseHeight,
        id: "core:ramp/straight",
        x: 1 + offsets[side][0],
        z: 1 + offsets[side][1],
      };
      const variant = [0, 1].find((rotation) =>
        roadPieceForPlacement({
          ...straight,
          rotMirror: rotation,
        }).connectors.some((connector) => connector.side === opposite[side]),
      );
      return { ...straight, rotMirror: variant ?? 0 };
    });
    const outer = (["east", "north", "south", "west"] as const).filter(
      (side) => !connected.includes(side),
    );
    expect(
      railSides([turn, ...neighbours], turn),
      `level ${level}, rotMirror ${rotMirror}`,
    ).toEqual(outer);
  }
});

it("stands diagonal ramp bridges on plain columns under the deck axis", () => {
  const { grid, roads, terrain } = GAME_CONSTANTS;
  const deck = { ...bridge, id: "core:ramp/diag" };
  const next = { ...deck, z: 1, rotMirror: 2 };
  const topSteps = bridge.baseHeight;
  const pier = { deckX: 0, deckZ: 0, topSteps, bottomSteps: 0 };
  const geometry = buildBridgeGeometry([deck, next], 0, 0, [], {
    piers: [
      { ...pier, x: 0, z: 0, column: true, beam: false },
      { ...pier, x: 0, z: 1, column: true, beam: false },
    ],
    abutments: [],
  });
  const vertices = Array.from(
    { length: geometry.structure.positions.length / 3 },
    (_, vertex) =>
      Array.from(
        geometry.structure.positions.slice(vertex * 3, vertex * 3 + 3),
      ),
  );
  // Only the two column bases reach the ground.
  const bases = vertices.filter(([, y]) => y === 0);
  const half = (roads.bridgePierWidthPixels * grid.metersPerPixel) / 2;
  const columns = [
    [grid.metersPerTile / 4, (grid.metersPerTile * 3) / 4],
    [(grid.metersPerTile * 3) / 4, (grid.metersPerTile * 5) / 4],
  ];
  for (const [centerX, centerZ] of columns) {
    const corners = bases.filter(
      ([x, , z]) =>
        Math.abs(x - centerX) <= half + 1e-6 &&
        Math.abs(z - centerZ) <= half + 1e-6,
    );
    expect(corners.length).toBeGreaterThan(0);
    for (const [x, , z] of corners) {
      expect(Math.abs(Math.abs(x - centerX) - half)).toBeLessThan(1e-6);
      expect(Math.abs(Math.abs(z - centerZ) - half)).toBeLessThan(1e-6);
      // Every column corner stays inside the 45° deck whose axis runs along
      // x - z = centerX - centerZ.
      const deckHalfWidth =
        (Number(roadPieceForPlacement(deck).mesh_hints.diagonalWidthPixels) *
          grid.metersPerPixel) /
        2;
      const across = Math.abs(x - z - (centerX - centerZ)) / Math.SQRT2;
      expect(across).toBeLessThanOrEqual(deckHalfWidth);
    }
  }
  expect(bases).toHaveLength(2 * 4 * 3);
  // No beam: nothing sits below the slab except the columns themselves.
  const slabBottom =
    topSteps * terrain.heightStepMeters +
    roads.meshSurfaceOffsetMeters -
    terrain.heightStepMeters * roads.bridgeSlabThicknessSteps;
  const pierVertices = vertices.filter(([, y]) => y < slabBottom - 1e-6);
  expect(
    pierVertices.every(([x, , z]) =>
      columns.some(
        ([centerX, centerZ]) =>
          Math.abs(x - centerX) <= half + 1e-6 &&
          Math.abs(z - centerZ) <= half + 1e-6,
      ),
    ),
  ).toBe(true);
});
