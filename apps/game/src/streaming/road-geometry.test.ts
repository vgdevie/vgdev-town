import { describe, expect, it } from "vitest";
import {
  GAME_CONSTANTS,
  ROAD_CATALOG,
  ROAD_PROFILES,
  rotateRoadPiece,
} from "@vgdev/shared";
import {
  buildRoadGeometry,
  parseRoadRenderLaneLayouts,
  parseRoadRenderPlacements,
  parseRoadRenderSeams,
  type RoadJunctionContext,
  type RoadRenderPlacement,
  type RoadRenderSeam,
} from "./road-geometry";

function road(
  id: string,
  overrides: Partial<RoadRenderPlacement> = {},
): RoadRenderPlacement {
  return {
    id,
    x: 0,
    z: 0,
    rotMirror: 0,
    baseHeight: 0,
    flags: 0,
    ...overrides,
  };
}

function intersectionWithApproaches(
  id: string,
  crosswalks: boolean,
): RoadRenderPlacement[] {
  const intersection = ROAD_CATALOG.find((piece) => piece.id === id);
  const straight = ROAD_CATALOG.find(
    (piece) => piece.id === "core:street/straight",
  );
  if (!intersection || !straight)
    throw new Error("Missing street intersection fixture.");
  const x = 4;
  const z = 4;
  const offsets = {
    north: { x: 0, z: 1, opposite: "south" },
    east: { x: 1, z: 0, opposite: "west" },
    south: { x: 0, z: -1, opposite: "north" },
    west: { x: -1, z: 0, opposite: "east" },
  } as const;
  return [
    road(id, { x, z, crosswalks }),
    ...intersection.connectors.map((connector) => {
      const offset = offsets[connector.side];
      const rotation = [0, 1, 2, 3].find((turns) =>
        rotateRoadPiece(straight, turns).connectors.some(
          (candidate) =>
            candidate.side === offset.opposite &&
            candidate.signature.profile === connector.signature.profile,
        ),
      );
      if (rotation === undefined)
        throw new Error(`Missing street approach for ${connector.side}.`);
      return road(straight.id, {
        x: x + offset.x,
        z: z + offset.z,
        rotMirror: rotation,
      });
    }),
  ];
}

function crosswalkChangesInTile(
  enabled: Uint8Array,
  disabled: Uint8Array,
  x: number,
  z: number,
): Array<[number, number]> {
  const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const atlas = tile * GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const marking = GAME_CONSTANTS.roads.meshMarkingPaletteIndex;
  const changed: Array<[number, number]> = [];
  for (let pz = 0; pz < tile; pz++) {
    for (let px = 0; px < tile; px++) {
      const row = z * tile + tile - 1 - pz;
      const index = row * atlas + x * tile + px;
      if (enabled[index] === marking && disabled[index] !== marking)
        changed.push([px, pz]);
    }
  }
  return changed;
}

describe("chunk road geometry", () => {
  it("keeps eyedropper profiles aligned with triangle indices when level groups reorder surfaces", () => {
    const geometry = buildRoadGeometry(
      [
        road("core:highway/straight", { x: 2, baseHeight: 2 }),
        road("core:street/straight"),
      ],
      0,
      0,
      [],
      "ground",
      [],
      () => 0,
    );
    expect(geometry.faceProfiles).toHaveLength(geometry.indices.length / 3);
    for (let face = 0; face < geometry.faceProfiles.length; face++) {
      const vertex = geometry.indices[face * 3];
      const height = geometry.positions[vertex * 3 + 1];
      expect(geometry.faceProfiles[face]).toBe(
        height > 1 ? "highway" : "street",
      );
    }
  });
  it.each(ROAD_CATALOG)(
    "builds $id without missing surfaces or invalid vertices",
    (piece) => {
      const geometry = buildRoadGeometry([road(piece.id)], 0, 0);
      expect(geometry.indices.length, piece.id).toBeGreaterThan(0);
      expect(geometry.positions.every(Number.isFinite), piece.id).toBe(true);
      expect(geometry.normals.every(Number.isFinite), piece.id).toBe(true);
      expect(
        geometry.textureIndices.includes(
          GAME_CONSTANTS.roads.meshShoulderPaletteIndex,
        ),
        piece.id,
      ).toBe(false);
    },
  );

  it("uses the same smooth path geometry for both ramp directions", () => {
    const pieces = ROAD_CATALOG.filter(
      (piece) =>
        piece.profile === "highway" &&
        piece.shape === "t" &&
        piece.connectors.some(
          (connector) => connector.signature.profile === "ramp",
        ),
    );
    expect(pieces.length).toBeGreaterThan(0);
    const directions = new Set<string>();
    for (const piece of pieces) {
      const connectorFor = (id: string) => {
        const connector = piece.connectors.find((item) => item.id === id);
        if (!connector) throw new Error(`Missing ${id} in ${piece.id}.`);
        return connector;
      };
      const branchLanes = piece.lanes.filter((lane) => {
        const from = connectorFor(lane.from);
        const to = connectorFor(lane.to);
        const profiles = [from.signature.profile, to.signature.profile];
        const fromVertical = from.side === "north" || from.side === "south";
        const toVertical = to.side === "north" || to.side === "south";
        return (
          profiles.includes("highway") &&
          profiles.includes("ramp") &&
          fromVertical !== toVertical
        );
      });
      expect(branchLanes.length, piece.id).toBeGreaterThan(0);
      for (const lane of branchLanes) {
        const from = connectorFor(lane.from);
        const to = connectorFor(lane.to);
        directions.add(`${from.signature.profile}->${to.signature.profile}`);
        expect(lane.segments.length, `${piece.id}:${lane.id}`).toBeGreaterThan(
          2,
        );
        for (const [index, segment] of lane.segments.entries()) {
          expect(Number.isFinite(segment.start.x)).toBe(true);
          expect(Number.isFinite(segment.start.z)).toBe(true);
          expect(Number.isFinite(segment.end.x)).toBe(true);
          expect(Number.isFinite(segment.end.z)).toBe(true);
          if (index > 0) {
            expect(segment.start).toEqual(lane.segments[index - 1].end);
          }
        }
        const first = lane.segments[0];
        const last = lane.segments.at(-1);
        if (!first || !last) throw new Error(`Missing path for ${lane.id}.`);
        const inward = {
          north: [0, 1],
          east: [-1, 0],
          south: [0, -1],
          west: [1, 0],
        }[from.side];
        const outward = {
          north: [0, -1],
          east: [1, 0],
          south: [0, 1],
          west: [-1, 0],
        }[to.side];
        expect(
          ((first.end.x - first.start.x) * inward[0] +
            (first.end.z - first.start.z) * inward[1]) /
            Math.hypot(
              first.end.x - first.start.x,
              first.end.z - first.start.z,
            ),
        ).toBeGreaterThan(0.999);
        expect(
          ((last.end.x - last.start.x) * outward[0] +
            (last.end.z - last.start.z) * outward[1]) /
            Math.hypot(last.end.x - last.start.x, last.end.z - last.start.z),
        ).toBeGreaterThan(0.999);
      }
    }
    expect(directions).toEqual(new Set(["highway->ramp", "ramp->highway"]));
  });

  it("renders all eight profiles with upward normals and pixel textures", () => {
    for (const profile of Object.keys(ROAD_PROFILES)) {
      const geometry = buildRoadGeometry(
        [road(`core:${profile}/straight`)],
        0,
        0,
      );
      expect(geometry.indices.length).toBe(12);
      expect(
        geometry.normals
          .filter((_, index) => index % 3 === 1)
          .every((y) => y > 0),
      ).toBe(true);
      const used = new Set(
        geometry.textureIndices.filter((index) => index !== 0),
      );
      expect(
        used.has(
          profile === "dirt"
            ? GAME_CONSTANTS.roads.meshDirtPaletteIndex
            : profile === "highway" || profile === "ramp"
              ? GAME_CONSTANTS.roads.meshHighwayAsphaltPaletteIndex
              : profile === "regional" || profile.startsWith("transit")
                ? GAME_CONSTANTS.roads.meshRegionalAsphaltPaletteIndex
                : GAME_CONSTANTS.roads.meshAsphaltPaletteIndex,
        ),
      ).toBe(true);
      expect(geometry.positions.every(Number.isFinite)).toBe(true);
      expect(geometry.textureIndices).toContain(
        GAME_CONSTANTS.roads.meshSidewalkJointPaletteIndex,
      );
      const bridge = buildRoadGeometry(
        [
          road(`core:${profile}/straight`, {
            flags: GAME_CONSTANTS.roads.bridgeFlag,
          }),
        ],
        0,
        0,
        [],
        "bridge",
      );
      expect(bridge.textureIndices).not.toContain(
        GAME_CONSTANTS.roads.meshShoulderPaletteIndex,
      );
      expect(bridge.textureIndices).toContain(
        GAME_CONSTANTS.roads.meshSidewalkJointPaletteIndex,
      );
    }
  });

  it("deforms a slope to connector heights without changing texel coordinates", () => {
    const placement = road("core:street/slope", { baseHeight: 3 });
    const geometry = buildRoadGeometry([placement], 0, 0);
    const heights = geometry.positions.filter((_, index) => index % 3 === 1);
    expect(Math.max(...heights) - Math.min(...heights)).toBeCloseTo(
      GAME_CONSTANTS.terrain.heightStepMeters,
    );
    expect(Math.min(...heights)).toBeCloseTo(
      placement.baseHeight * GAME_CONSTANTS.terrain.heightStepMeters +
        GAME_CONSTANTS.roads.meshSurfaceOffsetMeters,
    );
    expect(geometry.uvs.every((uv) => uv >= 0 && uv <= 1)).toBe(true);
  });

  it("groups road triangles by terrain-relative level and keeps ramps in both levels", () => {
    const levelOne = buildRoadGeometry(
      [
        road("core:street/straight", {
          baseHeight: GAME_CONSTANTS.terrain.bridgeLevelSteps,
          flags: GAME_CONSTANTS.roads.bridgeFlag,
        }),
      ],
      0,
      0,
      [],
      "bridge",
      [],
      () => 0,
    );
    expect(levelOne.levelGroups.map(({ levelMask }) => levelMask)).toEqual([
      1 << 1,
    ]);

    const stepsPerLevel = GAME_CONSTANTS.terrain.bridgeLevelSteps;
    for (const [baseHeight, lowLevel] of [
      [0, 0],
      [stepsPerLevel - 1, 0],
      [stepsPerLevel, 1],
      [stepsPerLevel * 2 - 1, 1],
    ]) {
      const ramp = buildRoadGeometry(
        [
          road("core:street/slope", {
            baseHeight,
            flags: GAME_CONSTANTS.roads.bridgeFlag,
          }),
        ],
        0,
        0,
        [],
        "bridge",
        [],
        () => 0,
      );
      expect(ramp.levelGroups.map(({ levelMask }) => levelMask)).toEqual([
        (1 << lowLevel) | (1 << (lowLevel + 1)),
      ]);
      expect(ramp.levelGroups[0].indexCount).toBe(ramp.indices.length);
    }

    const groundSlope = buildRoadGeometry(
      [road("core:street/slope", { baseHeight: 4 })],
      0,
      0,
      [],
      "ground",
      [],
      () => 5,
    );
    expect(groundSlope.levelGroups.map(({ levelMask }) => levelMask)).toEqual([
      1,
    ]);
  });

  it("requires loaded terrain when level metadata is requested", () => {
    expect(() =>
      buildRoadGeometry(
        [road("core:street/straight")],
        0,
        0,
        [],
        "ground",
        [],
        () => undefined,
      ),
    ).toThrow("Road level is missing terrain height");
  });

  it("renders and clips the median barrier for opposing highways across chunks", () => {
    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const first = road("core:highway/straight", { x: side - 1 });
    const second = road("core:highway/straight", {
      x: side,
    });
    const seam: RoadRenderSeam = {
      first,
      second,
      normal: [1, 0],
      seamType: "median_barrier",
      auxStart: false,
      auxEnd: false,
      gore: false,
    };
    const seams = parseRoadRenderSeams(JSON.stringify([seam]));
    const unchangedSurface = buildRoadGeometry([first, second], 0, 0);
    const west = buildRoadGeometry([first, second], 0, 0, seams).medianBarrier;
    expect(
      buildRoadGeometry([first, second], 0, 0, seams).textureIndices,
    ).toEqual(unchangedSurface.textureIndices);
    const east = buildRoadGeometry([first, second], 1, 0, seams).medianBarrier;
    const chunkSize = GAME_CONSTANTS.grid.metersPerChunkEdge;
    expect(west.indices.length).toBeGreaterThan(0);
    expect(east.indices.length).toBeGreaterThan(0);
    expect(
      Math.max(...west.positions.filter((_, index) => index % 3 === 0)),
    ).toBeCloseTo(chunkSize);
    expect(
      Math.min(...east.positions.filter((_, index) => index % 3 === 0)),
    ).toBe(0);
    for (const geometry of [west, east]) {
      const heights = geometry.positions.filter((_, index) => index % 3 === 1);
      expect(Math.min(...heights)).toBeCloseTo(
        GAME_CONSTANTS.roads.meshSurfaceOffsetMeters,
      );
      expect(Math.max(...heights)).toBeCloseTo(
        GAME_CONSTANTS.roads.meshSurfaceOffsetMeters +
          GAME_CONSTANTS.roads.medianBarrierHeightPixels *
            GAME_CONSTANTS.grid.metersPerPixel,
      );
      expect(geometry.normals.every(Number.isFinite)).toBe(true);
    }

    const bridgeSeam: RoadRenderSeam = {
      ...seam,
      first: {
        ...first,
        baseHeight: GAME_CONSTANTS.terrain.bridgeLevelSteps,
        flags: GAME_CONSTANTS.roads.bridgeFlag,
      },
      second: {
        ...second,
        baseHeight: GAME_CONSTANTS.terrain.bridgeLevelSteps,
        flags: GAME_CONSTANTS.roads.bridgeFlag,
      },
    };
    const bridgeBarrier = buildRoadGeometry(
      [bridgeSeam.first, bridgeSeam.second],
      0,
      0,
      [bridgeSeam],
      "bridge",
      [],
      () => 0,
    ).medianBarrier;
    const bridgeBarrierNextChunk = buildRoadGeometry(
      [bridgeSeam.first, bridgeSeam.second],
      1,
      0,
      [bridgeSeam],
      "bridge",
      [],
      () => 0,
    ).medianBarrier;
    for (const barrier of [bridgeBarrier, bridgeBarrierNextChunk]) {
      expect(barrier.levelGroups.map(({ levelMask }) => levelMask)).toEqual([
        1 << 1,
      ]);
    }
    const bridgeHeights = bridgeBarrier.positions.filter(
      (_, index) => index % 3 === 1,
    );
    expect(Math.min(...bridgeHeights)).toBeCloseTo(
      GAME_CONSTANTS.terrain.bridgeLevelMeters +
        GAME_CONSTANTS.roads.meshSurfaceOffsetMeters,
    );
  });

  it("keeps median barriers on both ends of a sloped highway", () => {
    const tile = GAME_CONSTANTS.grid.metersPerTile;
    for (const [rotation, dx, dz] of [
      [0, 1, 0],
      [1, 0, -1],
      [2, -1, 0],
      [3, 0, 1],
    ]) {
      const first = road("core:highway/slope", {
        x: 2,
        z: 2,
        rotMirror: rotation,
      });
      const second = road("core:highway/slope", {
        x: 2 + dx,
        z: 2 + dz,
        rotMirror: rotation,
      });
      const barrier = buildRoadGeometry([first, second], 0, 0, [
        {
          first,
          second,
          normal: [dx, dz],
          seamType: "median_barrier",
          auxStart: false,
          auxEnd: false,
          gore: false,
        },
      ]).medianBarrier;
      const alongAxis = rotation % 2 === 0 ? 2 : 0;
      const endpointHeights = [2 * tile, 3 * tile].map((coordinate) => {
        const heights: number[] = [];
        for (let index = 0; index < barrier.positions.length; index += 3) {
          if (
            Math.abs(barrier.positions[index + alongAxis] - coordinate) < 0.001
          )
            heights.push(barrier.positions[index + 1]);
        }
        expect(heights.length).toBeGreaterThan(0);
        return Math.min(...heights);
      });
      expect(Math.abs(endpointHeights[1] - endpointHeights[0])).toBeCloseTo(
        GAME_CONSTANTS.terrain.heightStepMeters,
      );
    }
  });

  it("keeps opposing highway barriers continuous from a slope onto a bridge ramp across chunks", () => {
    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const bridgeFlag = GAME_CONSTANTS.roads.bridgeFlag;
    const pieces = [
      { z: side - 3, id: "straight", baseHeight: 0, bridge: false },
      { z: side - 2, id: "slope", baseHeight: 0, bridge: false },
      { z: side - 1, id: "straight", baseHeight: 1, bridge: false },
      { z: side, id: "slope", baseHeight: 1, bridge: true },
      {
        z: side + 1,
        id: "straight",
        baseHeight: GAME_CONSTANTS.terrain.bridgeLevelSteps,
        bridge: true,
      },
    ] as const;
    const placements = pieces.flatMap(({ z, id, baseHeight, bridge }) => [
      road(`core:highway/${id}`, {
        x: 2,
        z,
        baseHeight,
        flags: bridge ? bridgeFlag : 0,
      }),
      road(`core:highway/${id}`, {
        x: 3,
        z,
        baseHeight,
        flags: bridge ? bridgeFlag : 0,
      }),
    ]);
    const seams: RoadRenderSeam[] = pieces.map((_, index) => {
      const first = placements[index * 2];
      const second = placements[index * 2 + 1];
      if (!first || !second)
        throw new Error("Missing opposing highway placement.");
      return {
        first,
        second,
        normal: [1, 0],
        seamType: "median_barrier",
        auxStart: false,
        auxEnd: false,
        gore: false,
      };
    });
    const expectedHeight =
      GAME_CONSTANTS.terrain.heightStepMeters +
      GAME_CONSTANTS.roads.meshSurfaceOffsetMeters;
    const seamZ = side * GAME_CONSTANTS.grid.metersPerTile;
    const bottomAt = (
      geometry: ReturnType<typeof buildRoadGeometry>["medianBarrier"],
      position: number,
    ) => {
      const heights: number[] = [];
      for (let index = 0; index < geometry.positions.length; index += 3) {
        if (
          Math.abs(geometry.positions[index + 2] - position) <
          GAME_CONSTANTS.roads.meshSurfaceOffsetMeters / 2
        ) {
          heights.push(geometry.positions[index + 1]);
        }
      }
      expect(heights.length).toBeGreaterThan(0);
      return Math.min(...heights);
    };

    const ground = buildRoadGeometry(
      placements,
      0,
      0,
      seams,
      "ground",
      [],
      () => 0,
    ).medianBarrier;
    const bridge = buildRoadGeometry(
      placements,
      0,
      1,
      seams,
      "bridge",
      [],
      () => 0,
    ).medianBarrier;
    expect(ground.indices.length).toBeGreaterThan(0);
    expect(bridge.indices.length).toBeGreaterThan(0);
    expect(
      Math.max(...ground.positions.filter((_, index) => index % 3 === 2)),
    ).toBeCloseTo(GAME_CONSTANTS.grid.metersPerChunkEdge);
    expect(
      Math.min(...bridge.positions.filter((_, index) => index % 3 === 2)),
    ).toBe(0);
    expect(bottomAt(ground, seamZ)).toBeCloseTo(expectedHeight);
    expect(bottomAt(bridge, 0)).toBeCloseTo(expectedHeight);
  });

  it("extends diagonal and transition barriers to both tile corners in every rotation", () => {
    const tile = GAME_CONSTANTS.grid.metersPerTile;
    const normals = [
      [1, -1],
      [-1, -1],
      [-1, 1],
      [1, 1],
      [-1, -1],
      [-1, 1],
      [1, 1],
      [1, -1],
    ] as const;
    for (const shape of ["diag", "diag_in"]) {
      for (const [rotation, normal] of normals.entries()) {
        const first = road(`core:highway/${shape}`, {
          x: 1,
          z: 1,
          rotMirror: rotation,
        });
        const second = road(`core:highway/${shape}`, {
          x: 1,
          z: 1,
          rotMirror: (rotation & 4) | ((rotation + 2) % 4),
        });
        const barrier = buildRoadGeometry([first, second], 0, 0, [
          {
            first,
            second,
            normal,
            seamType: "median_barrier",
            auxStart: false,
            auxEnd: false,
            gore: false,
          },
        ]).medianBarrier;
        const projections: number[] = [];
        for (let index = 0; index < barrier.positions.length; index += 3) {
          const x = barrier.positions[index] - tile * 1.5;
          const z = barrier.positions[index + 2] - tile * 1.5;
          projections.push((-normal[1] * x + normal[0] * z) / Math.SQRT2);
        }
        expect(
          Math.min(...projections),
          `${shape}, rotation ${rotation}`,
        ).toBeCloseTo(-tile / Math.SQRT2);
        expect(
          Math.max(...projections),
          `${shape}, rotation ${rotation}`,
        ).toBeCloseTo(tile / Math.SQRT2);
      }
    }
  });

  it("joins straight and diagonal median barriers without a gap at the transition", () => {
    const tile = GAME_CONSTANTS.grid.metersPerTile;
    const straight = road("core:highway/straight", {
      x: 5,
      z: 0,
      rotMirror: 1,
    });
    const straightOpposite = road("core:highway/straight", {
      x: 5,
      z: 1,
      rotMirror: 1,
    });
    const diagonal = road("core:highway/diag", { x: 6, z: 0, rotMirror: 1 });
    const diagonalOpposite = road("core:highway/diag_in", {
      x: 6,
      z: 0,
      rotMirror: 3,
    });
    const seams: RoadRenderSeam[] = [
      {
        first: straight,
        second: straightOpposite,
        normal: [0, 1],
        seamType: "median_barrier",
        auxStart: false,
        auxEnd: false,
        gore: false,
      },
      {
        first: diagonal,
        second: diagonalOpposite,
        normal: [-1, -1],
        seamType: "median_barrier",
        auxStart: false,
        auxEnd: false,
        gore: false,
      },
    ];
    const barrier = buildRoadGeometry(
      [straight, straightOpposite, diagonal, diagonalOpposite],
      0,
      0,
      seams,
    ).medianBarrier;
    const halfWidth =
      (GAME_CONSTANTS.roads.medianBarrierWidthPixels *
        GAME_CONSTANTS.grid.metersPerPixel) /
      2;
    const point = [6 * tile + halfWidth / 4, tile + halfWidth / 2];
    const cross = (a: number[], b: number[]) =>
      (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
    let covered = false;
    for (let index = 0; index < barrier.indices.length; index += 3) {
      const vertices = Array.from(barrier.indices.slice(index, index + 3));
      if (!vertices.every((vertex) => barrier.normals[vertex * 3 + 1] === 1))
        continue;
      const points = vertices.map((vertex) => [
        barrier.positions[vertex * 3],
        barrier.positions[vertex * 3 + 2],
      ]);
      const sides = [
        cross(points[0], points[1]),
        cross(points[1], points[2]),
        cross(points[2], points[0]),
      ];
      if (sides.every((side) => side >= 0) || sides.every((side) => side <= 0))
        covered = true;
    }
    expect(covered).toBe(true);
  });

  it("keeps diagonal median barriers continuous across chunk corners", () => {
    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const alongDiagonal = (positions: Float32Array) => {
      const values: number[] = [];
      for (let index = 0; index < positions.length; index += 3)
        values.push(positions[index] + positions[index + 2]);
      return values;
    };
    for (const firstTile of [-1, side - 1]) {
      const seams: RoadRenderSeam[] = [firstTile, firstTile + 1].map(
        (coordinate) => ({
          first: road("core:highway/diag", { x: coordinate, z: coordinate }),
          second: road("core:highway/diag_in", {
            x: coordinate,
            z: coordinate,
            rotMirror: 2,
          }),
          normal: [1, -1],
          seamType: "median_barrier",
          auxStart: false,
          auxEnd: false,
          gore: false,
        }),
      );
      const placements = seams.flatMap(({ first, second }) => [first, second]);
      const chunk = Math.floor(firstTile / side);
      const before = buildRoadGeometry(
        placements,
        chunk,
        chunk,
        seams,
      ).medianBarrier;
      const after = buildRoadGeometry(
        placements,
        chunk + 1,
        chunk + 1,
        seams,
      ).medianBarrier;
      expect(before.indices.length).toBeGreaterThan(0);
      expect(after.indices.length).toBeGreaterThan(0);
      expect(Math.max(...alongDiagonal(before.positions))).toBeCloseTo(
        2 * GAME_CONSTANTS.grid.metersPerChunkEdge,
      );
      expect(Math.min(...alongDiagonal(after.positions))).toBeCloseTo(0);
    }
  });

  it("aligns both pixel columns of straight dashed markings in every rotation", () => {
    const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
    const atlas = tile * GAME_CONSTANTS.grid.tilesPerChunkEdge;
    for (const rotMirror of [0, 1, 2, 3]) {
      const { textureIndices } = buildRoadGeometry(
        [road("core:street/straight", { rotMirror })],
        0,
        0,
      );
      let markingCount = 0;
      for (let along = 0; along < tile; along++) {
        const first =
          rotMirror % 2 === 0
            ? along * atlas + tile / 2 - 1
            : (tile / 2 - 1) * atlas + along;
        const second = first + (rotMirror % 2 === 0 ? 1 : atlas);
        const marked =
          textureIndices[first] ===
          GAME_CONSTANTS.roads.meshMarkingPaletteIndex;
        expect(
          textureIndices[second] ===
            GAME_CONSTANTS.roads.meshMarkingPaletteIndex,
        ).toBe(marked);
        if (marked) markingCount++;
      }
      expect(markingCount).toBeGreaterThan(0);
      expect(markingCount).toBeLessThan(tile);
    }
  });

  it("uses longer, sparser dashes on one-way streets and highways", () => {
    const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
    const atlas = tile * GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const marking = GAME_CONSTANTS.roads.meshMarkingPaletteIndex;
    for (const profile of [
      "street",
      "regional",
      "street_oneway",
      "transit_oneway",
      "highway",
    ]) {
      for (const rotMirror of [0, 1, 2, 3]) {
        const { textureIndices } = buildRoadGeometry(
          [road(`core:${profile}/straight`, { rotMirror })],
          0,
          0,
        );
        const pattern = Array.from({ length: tile }, (_, along) => {
          const index =
            rotMirror % 2 === 0
              ? along * atlas + tile / 2 - 1
              : (tile / 2 - 1) * atlas + along;
          return textureIndices[index] === marking;
        });
        const long = profile === "highway" || profile.endsWith("_oneway");
        expect(pattern.filter(Boolean)).toHaveLength(
          long ? GAME_CONSTANTS.roads.meshLongMarkingDashPixels : tile / 2,
        );
        const doubled = [...pattern, ...pattern];
        let run = 0;
        let longest = 0;
        for (const value of doubled) {
          run = value ? run + 1 : 0;
          longest = Math.max(longest, run);
        }
        expect(longest).toBe(
          long
            ? GAME_CONSTANTS.roads.meshLongMarkingDashPixels
            : GAME_CONSTANTS.roads.meshMarkingDashPixels,
        );
      }
    }
  });

  it("rounds the asphalt at dead ends and retains concrete joints and curbs", () => {
    const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
    const atlas = tile * GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const style = GAME_CONSTANTS.roads;
    const { textureIndices } = buildRoadGeometry(
      [road("core:street/dead_end")],
      0,
      0,
    );
    expect(textureIndices[(tile - 1) * atlas + tile / 2]).toBe(
      style.meshAsphaltPaletteIndex,
    );
    expect(textureIndices[(tile - 1) * atlas + 6]).not.toBe(
      style.meshAsphaltPaletteIndex,
    );
    expect(textureIndices[6]).toBe(style.meshAsphaltPaletteIndex);
    expect(textureIndices).toContain(style.meshCurbPaletteIndex);
    expect(textureIndices).toContain(style.meshSidewalkJointPaletteIndex);
  });

  it("paints zebra crossings on T and X approaches, not on intersections", () => {
    for (const id of ["core:street/t", "core:street/x"]) {
      const enabled = buildRoadGeometry(
        intersectionWithApproaches(id, true),
        0,
        0,
      );
      const disabled = buildRoadGeometry(
        intersectionWithApproaches(id, false),
        0,
        0,
      );
      const intersection = ROAD_CATALOG.find((piece) => piece.id === id)!;
      expect(
        crosswalkChangesInTile(
          enabled.textureIndices,
          disabled.textureIndices,
          4,
          4,
        ),
        id,
      ).toHaveLength(0);
      for (const connector of intersection.connectors) {
        const offset = {
          north: [0, 1],
          east: [1, 0],
          south: [0, -1],
          west: [-1, 0],
        }[connector.side]!;
        const [x, z] = [4 + offset[0]!, 4 + offset[1]!];
        const changed = crosswalkChangesInTile(
          enabled.textureIndices,
          disabled.textureIndices,
          x,
          z,
        );
        const stripes = new Set(
          changed.map(([px, pz]) =>
            connector.side === "north" || connector.side === "south" ? pz : px,
          ),
        );
        expect(stripes.size, `${id} ${connector.side}`).toBe(
          GAME_CONSTANTS.roads.meshCrosswalkStripeCount,
        );
        expect(changed.length, `${id} ${connector.side}`).toBeGreaterThan(
          GAME_CONSTANTS.roads.laneWidthPixels,
        );
      }
      expect(enabled.textureIndices).not.toEqual(disabled.textureIndices);
    }
  });

  it("skips only the approach with a bend or a second junction one tile away", () => {
    for (const bend of [true, false]) {
      const render = (enabled: boolean) => {
        const placements = intersectionWithApproaches("core:street/x", enabled);
        if (bend) {
          const turn = ROAD_CATALOG.find(
            (piece) => piece.id === "core:street/turn_90",
          )!;
          const rotation = [0, 1, 2, 3].find((r) =>
            rotateRoadPiece(turn, r).connectors.some((c) => c.side === "south"),
          )!;
          placements[placements.findIndex((p) => p.z === 5)] = road(turn.id, {
            x: 4,
            z: 5,
            rotMirror: rotation,
          });
        } else {
          placements.push(
            road("core:street/x", { x: 4, z: 6, crosswalks: enabled }),
          );
        }
        return buildRoadGeometry(placements, 0, 0).textureIndices;
      };
      const on = render(true);
      const off = render(false);
      expect(crosswalkChangesInTile(on, off, 4, 5)).toHaveLength(0);
      expect(crosswalkChangesInTile(on, off, 4, 3).length).toBeGreaterThan(0);
    }
  });

  it("omits crosswalks from regional intersections", () => {
    const marking = GAME_CONSTANTS.roads.meshMarkingPaletteIndex;
    const regional = buildRoadGeometry(
      [road("core:regional/x", { crosswalks: false })],
      0,
      0,
    );
    expect(regional.textureIndices).not.toContain(marking);
  });

  it("keeps stop lines when crosswalks are disabled", () => {
    const junction = ROAD_CATALOG.find((piece) => {
      const metadata = piece.mesh_hints.junction;
      return (
        piece.shape === "x" &&
        typeof metadata === "object" &&
        metadata !== null &&
        "stopLines" in metadata &&
        Array.isArray(metadata.stopLines) &&
        metadata.stopLines.length > 0
      );
    });
    expect(junction).toBeDefined();
    const geometry = buildRoadGeometry(
      [road(junction!.id, { crosswalks: false })],
      0,
      0,
    );
    expect(geometry.textureIndices).toContain(
      GAME_CONSTANTS.roads.meshMarkingPaletteIndex,
    );
  });

  it("renders a one-way terminal without adding a return lane", () => {
    const geometry = buildRoadGeometry(
      [road("core:street_oneway/dead_end")],
      0,
      0,
    );
    expect(geometry.indices.length).toBe(12);
    expect(
      geometry.textureIndices.some(
        (index) => index === GAME_CONSTANTS.roads.meshAsphaltPaletteIndex,
      ),
    ).toBe(true);
  });

  it("clips a rotated two-tile junction into negative and non-negative chunks", () => {
    const placement = road("core:street/diag_t_dirt_main_straight_00", {
      rotMirror: 1,
    });
    const north = buildRoadGeometry([placement], 0, 0);
    const south = buildRoadGeometry([placement], 0, -1);
    expect(north.indices.length).toBe(12);
    expect(south.indices.length).toBe(12);
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    for (const geometry of [north, south]) {
      expect(
        geometry.positions
          .filter((_, index) => index % 3 !== 1)
          .every((coordinate) => coordinate >= 0 && coordinate <= size),
      ).toBe(true);
    }
    const northEdge = north.positions.filter((_, index) => index % 3 === 2);
    const southEdge = south.positions.filter((_, index) => index % 3 === 2);
    expect(Math.min(...northEdge)).toBe(0);
    expect(Math.max(...southEdge)).toBe(size);
  });

  it("keeps the unoccupied half of a diagonal free of road geometry and texture", () => {
    const placement = road("core:street/diag");
    const original = ROAD_CATALOG.find((piece) => piece.id === placement.id);
    expect(original?.footprint.triangles?.length).toBe(2);
    const geometry = buildRoadGeometry([placement], 0, 0);
    expect(geometry.indices.length).toBe(6);
    expect(
      geometry.textureIndices.filter((index) => index !== 0).length,
    ).toBeLessThan(GAME_CONSTANTS.grid.texturePixelsPerTile ** 2);
  });

  it("renders a straight diagonal surface and continuous dashed marking in every rotation", () => {
    const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
    const atlas = tile * GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const style = GAME_CONSTANTS.roads;
    const placements = [
      road("core:street/diag", { x: 1, z: 0 }),
      road("core:street/diag", { x: 1, z: 1, rotMirror: 2 }),
      road("core:street/diag", { x: 2, z: 1 }),
      road("core:street/diag", { x: 2, z: 2, rotMirror: 2 }),
      road("core:street/diag", { x: 3, z: 2 }),
      road("core:street/diag", { x: 3, z: 3, rotMirror: 2 }),
    ];
    for (let rotation = 0; rotation < 4; rotation++) {
      const rotate = (x: number, z: number, size: number): [number, number] => {
        for (let turn = 0; turn < rotation; turn++) [x, z] = [z, -x - size];
        return [x, z];
      };
      const transformed = placements.map((placement) => {
        const [x, z] = rotate(placement.x, placement.z, 1);
        return {
          ...placement,
          x: x + 8,
          z: z + 8,
          rotMirror: (placement.rotMirror + rotation) % 4,
        };
      });
      const { textureIndices } = buildRoadGeometry(transformed, 0, 0);
      for (let x = 40; x <= 90; x++) {
        for (const offset of [-14, -10, 0, 10, 14]) {
          const [px, pz] = rotate(x, x - 16 - offset, 1);
          const color = textureIndices[(pz + 8 * tile) * atlas + px + 8 * tile];
          if (Math.abs(offset) === 14) {
            expect([
              style.meshSidewalkPaletteIndex,
              style.meshSidewalkJointPaletteIndex,
            ]).toContain(color);
            continue;
          }
          const expected =
            offset === 0 &&
            (px + 8 * tile) % (style.meshMarkingDashPixels * 2) <
              style.meshMarkingDashPixels
              ? style.meshMarkingPaletteIndex
              : style.meshAsphaltPaletteIndex;
          expect(color, `rotation ${rotation}, x ${x}, offset ${offset}`).toBe(
            expected,
          );
        }
      }
    }
  });

  it("uses diagonal profile markings only for paved roads with multiple lanes", () => {
    for (const profile of Object.keys(ROAD_PROFILES)) {
      const { textureIndices } = buildRoadGeometry(
        [road(`core:${profile}/diag`)],
        0,
        0,
      );
      const hasMarking = textureIndices.includes(
        GAME_CONSTANTS.roads.meshMarkingPaletteIndex,
      );
      expect(hasMarking, profile).toBe(
        profile !== "dirt" && profile !== "ramp",
      );
    }
  });

  it("keeps diagonal markings aligned across positive and negative chunk boundaries", () => {
    const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
    const atlas = tile * GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const style = GAME_CONSTANTS.roads;
    for (const [shiftX, shiftZ] of [
      [-2, -2],
      [14, 15],
    ]) {
      const placements = [
        road("core:street/diag", { x: 1 + shiftX, z: shiftZ }),
        road("core:street/diag", {
          x: 1 + shiftX,
          z: 1 + shiftZ,
          rotMirror: 2,
        }),
        road("core:street/diag", { x: 2 + shiftX, z: 1 + shiftZ }),
        road("core:street/diag", {
          x: 2 + shiftX,
          z: 2 + shiftZ,
          rotMirror: 2,
        }),
        road("core:street/diag", { x: 3 + shiftX, z: 2 + shiftZ }),
        road("core:street/diag", {
          x: 3 + shiftX,
          z: 3 + shiftZ,
          rotMirror: 2,
        }),
      ];
      const chunks = new Map<string, Uint8Array>();
      for (let x = 40; x <= 90; x++) {
        const worldX = x + shiftX * tile;
        const worldZ = x - 16 + shiftZ * tile;
        const cx = Math.floor(worldX / atlas);
        const cz = Math.floor(worldZ / atlas);
        const key = `${cx},${cz}`;
        if (!chunks.has(key))
          chunks.set(key, buildRoadGeometry(placements, cx, cz).textureIndices);
        const px = worldX - cx * atlas;
        const pz = worldZ - cz * atlas;
        const color = chunks.get(key)?.[pz * atlas + px];
        const marked =
          x % (style.meshMarkingDashPixels * 2) < style.meshMarkingDashPixels;
        expect(color, `${key}, world pixel ${worldX},${worldZ}`).toBe(
          marked
            ? style.meshMarkingPaletteIndex
            : style.meshAsphaltPaletteIndex,
        );
      }
      expect(chunks.size).toBeGreaterThan(1);
    }
  });

  it("rejects malformed or unknown road data", () => {
    expect(() => parseRoadRenderPlacements('{"id":"wrong"}')).toThrow();
    expect(() =>
      parseRoadRenderPlacements('[{"id":"core:street/straight"}]'),
    ).toThrow();
    expect(() => buildRoadGeometry([road("missing")], 0, 0)).toThrow(
      /Unknown road/,
    );
    expect(
      parseRoadRenderPlacements(JSON.stringify([road("core:street/straight")])),
    ).toEqual([road("core:street/straight")]);
  });

  it("replaces only the shared shoulder with asphalt and dashed markings", () => {
    const first = road("core:highway/straight");
    const second = road("core:highway/straight", { x: 1 });
    const separate = buildRoadGeometry([first, second], 0, 0);
    const merged = buildRoadGeometry([first, second], 0, 0, [
      {
        first,
        second,
        normal: [1, 0],
        seamType: "lane_divider",
        auxStart: false,
        auxEnd: false,
        gore: false,
      },
    ]);
    const width =
      GAME_CONSTANTS.grid.texturePixelsPerTile *
      GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const shared =
      width * GAME_CONSTANTS.roads.meshMarkingDashPixels +
      GAME_CONSTANTS.grid.texturePixelsPerTile -
      1;
    expect([
      GAME_CONSTANTS.roads.meshSidewalkPaletteIndex,
      GAME_CONSTANTS.roads.meshSidewalkJointPaletteIndex,
    ]).toContain(separate.textureIndices[shared]);
    expect(merged.textureIndices[shared]).toBe(
      GAME_CONSTANTS.roads.meshHighwayAsphaltPaletteIndex,
    );
    expect(merged.textureIndices[0]).toBe(separate.textureIndices[0]);
    expect(merged.textureIndices).toContain(
      GAME_CONSTANTS.roads.meshMarkingPaletteIndex,
    );
  });

  it("renders auxiliary-lane dashes, an asphalt gore, and a single-tile taper", () => {
    const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
    const width = tile * GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const sidewalk = GAME_CONSTANTS.roads.meshSidewalkPaletteIndex;
    const highways = [0, 1, 2, 3, 4].map((z) =>
      road("core:highway/straight", { z }),
    );
    const ramps = [0, 1, 2, 3, 4].map((z) =>
      road("core:ramp/straight", { x: 1, z }),
    );
    const seams: RoadRenderSeam[] = [0, 1, 2, 3, 4].map((z) => ({
      first: highways[z],
      second: ramps[z],
      normal: [1, 0],
      seamType: "aux_lane",
      auxStart: z === 0,
      auxEnd: z === 4,
      gore: z === 4,
    }));
    const separate = buildRoadGeometry([...highways, ...ramps], 0, 0);
    // Count only concrete introduced by the seam, not the ramp's own shoulders.
    const sidewalkRows = (placements: RoadRenderPlacement[]) => {
      const geometry = buildRoadGeometry(placements, 0, 0, seams);
      return Array.from({ length: tile * 5 }, (_, row) => {
        const texels = geometry.textureIndices.subarray(
          row * width + tile,
          row * width + tile * 2,
        );
        const baseline = separate.textureIndices.subarray(
          row * width + tile,
          row * width + tile * 2,
        );
        const isSidewalk = (index: number) =>
          index === sidewalk ||
          index === GAME_CONSTANTS.roads.meshSidewalkJointPaletteIndex;
        const introduced = texels.map((index, x) =>
          isSidewalk(index) && !isSidewalk(baseline[x]) ? 1 : 0,
        );
        return introduced.reduce((sum, value) => sum + value, 0);
      });
    };
    const merged = buildRoadGeometry([...highways, ...ramps], 0, 0, seams);
    const concrete = (index: number) =>
      index === sidewalk ||
      index === GAME_CONSTANTS.roads.meshSidewalkJointPaletteIndex;
    const plain = sidewalkRows([...highways, ...ramps]);
    expect(plain.slice(tile, tile * 4).every((count) => count === 0)).toBe(
      true,
    );
    const taper = plain.slice(0, tile);
    expect(Math.max(...taper)).toBeGreaterThan(1);
    expect(Math.max(...taper) - Math.min(...taper)).toBeGreaterThan(3);
    for (let row = 1; row < taper.length; row++) {
      expect(taper[row]).toBeLessThanOrEqual(taper[row - 1]);
      expect(Math.abs(taper[row] - taper[row - 1])).toBeLessThanOrEqual(1);
    }

    const gorePixels = Array.from({ length: tile }, (_, row) =>
      merged.textureIndices.subarray(
        (tile * 4 + row) * width + tile,
        (tile * 4 + row) * width + tile * 2,
      ),
    ).flatMap((pixels) => Array.from(pixels));
    const goreBaseline = Array.from({ length: tile }, (_, row) =>
      separate.textureIndices.subarray(
        (tile * 4 + row) * width + tile,
        (tile * 4 + row) * width + tile * 2,
      ),
    ).flatMap((pixels) => Array.from(pixels));
    const goreConcrete = gorePixels.filter(
      (pixel, index) => concrete(pixel) && !concrete(goreBaseline[index]),
    );
    expect(goreConcrete).toHaveLength(0);
    const rampSegments = ROAD_CATALOG.find((piece) => piece.id === ramps[4].id)!
      .lanes.filter((lane) => lane.type === "drive")
      .flatMap((lane) => lane.segments);
    const highwaySegments = ROAD_CATALOG.find(
      (piece) => piece.id === highways[4].id,
    )!
      .lanes.filter((lane) => lane.type === "drive")
      .flatMap((lane) => lane.segments);
    const laneCenterX = (
      placement: RoadRenderPlacement,
      segments: typeof rampSegments,
    ) =>
      placement.x * tile +
      segments.reduce(
        (sum, segment) => sum + (segment.start.x + segment.end.x) / 2,
        0,
      ) /
        segments.length;
    const goreSeamX =
      (laneCenterX(ramps[4], rampSegments) +
        laneCenterX(highways[4], highwaySegments)) /
      2;
    const goreWidth = Math.max(
      ROAD_PROFILES.ramp.sidewalkPixelsPerSide,
      (ROAD_PROFILES.ramp.shoulderPixelsTotal +
        ROAD_PROFILES.ramp.barrierPixelsTotal) /
        2,
    );
    const goreWedge = Array.from(
      { length: tile / 2 },
      (_, row) => tile * 4 + tile / 2 + row,
    )
      .flatMap((row) =>
        Array.from(
          {
            length: Math.ceil(goreSeamX + goreWidth) - Math.floor(goreSeamX),
          },
          (_, offset) => {
            const x = Math.floor(goreSeamX) + offset;
            const signedAcross = x + 0.5 - goreSeamX;
            return signedAcross > 0 && signedAcross <= goreWidth
              ? merged.textureIndices[row * width + x]
              : undefined;
          },
        ),
      )
      .filter((index) => index !== undefined);
    expect(goreWedge.length).toBeGreaterThan(0);
    expect(goreWedge.some(concrete)).toBe(false);
    const goreMarks = Array.from(
      { length: tile },
      (_, row) =>
        merged.textureIndices
          .subarray(
            (tile * 4 + row) * width + tile,
            (tile * 4 + row) * width + tile * 2,
          )
          .filter(
            (index) => index === GAME_CONSTANTS.roads.meshMarkingPaletteIndex,
          ).length,
    );
    expect(Math.max(...goreMarks)).toBeGreaterThan(0);

    const marking = GAME_CONSTANTS.roads.meshMarkingPaletteIndex;
    const dash = GAME_CONSTANTS.roads.meshAuxLaneDashPixels;
    const gap = GAME_CONSTANTS.roads.meshAuxLaneGapPixels;
    const seamColumn = Array.from(
      { length: tile * 5 },
      (_, z) => merged.textureIndices[z * width + tile] === marking,
    );
    const middle = seamColumn.slice(tile, tile * 4);
    expect(middle.filter(Boolean)).toHaveLength(
      (middle.length * dash) / (dash + gap),
    );
    const runs = middle
      .map((marked) => (marked ? "1" : "0"))
      .join("")
      .split("0")
      .filter((run) => run.length > 0)
      .map((run) => run.length);
    expect(runs.length).toBeGreaterThan(3);
    expect(runs.every((length) => length === dash)).toBe(true);
    expect(dash).toBeLessThan(GAME_CONSTANTS.roads.meshLongMarkingDashPixels);
    // The taper edge line meets the seam only at its tip; no dash continues into it.
    expect(seamColumn.slice(tile / 2, tile).some(Boolean)).toBe(false);
  });

  it("draws the taper on a merged ramp dead end instead of a separate cap", () => {
    const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
    const width = tile * GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const highways = [0, 1, 2, 3].map((z) =>
      road("core:highway/straight", { z }),
    );
    const layout = (end: RoadRenderPlacement) => {
      const ramps = [
        end,
        ...[1, 2, 3].map((z) => road("core:ramp/straight", { x: 1, z })),
      ];
      const seams: RoadRenderSeam[] = ramps.map((ramp, z) => ({
        first: highways[z],
        second: ramp,
        normal: [1, 0],
        seamType: "aux_lane",
        auxStart: z === 0,
        auxEnd: z === 3,
        gore: z === 3,
      }));
      const texels = buildRoadGeometry(
        [...highways, ...ramps],
        0,
        0,
        seams,
      ).textureIndices;
      return Array.from({ length: tile * 4 }, (_, row) =>
        Array.from(texels.subarray(row * width, row * width + tile * 2)),
      );
    };
    const deadEnd = layout(
      road("core:ramp/dead_end", { x: 1, rotMirror: 2, flags: 4 }),
    );
    const straight = layout(
      road("core:ramp/straight", { x: 1, rotMirror: 2, flags: 4 }),
    );
    expect(deadEnd).toEqual(straight);
  });

  it("keeps highway lane markings and omits crosswalks at side joins", () => {
    const join = ROAD_CATALOG.find(
      (piece) => piece.id === "core:highway/side_join_street_00",
    );
    expect(join).toBeDefined();
    const marking = GAME_CONSTANTS.roads.meshMarkingPaletteIndex;
    const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
    const width = tile * GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const geometry = buildRoadGeometry(
      [road(join!.id, { crosswalks: true })],
      0,
      0,
    );
    const straight = buildRoadGeometry([road("core:highway/straight")], 0, 0);
    const markedRows = (texels: Uint8Array) =>
      Array.from({ length: tile }, (_, z) =>
        texels.subarray(z * width, z * width + tile / 2).includes(marking),
      ).filter(Boolean).length;
    expect(markedRows(straight.textureIndices)).toBeGreaterThan(tile / 4);
    expect(markedRows(geometry.textureIndices)).toBe(
      markedRows(straight.textureIndices),
    );
  });

  it("paints glued lanes from the shared even layout instead of the seam overlay", () => {
    const first = road("core:highway/straight");
    const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
    const [layout] = parseRoadRenderLaneLayouts(
      JSON.stringify([
        {
          road: first,
          lanes: [
            {
              start: [12.5, 32],
              end: [12.5, 0],
              startAxis: [1, 0],
              endAxis: [1, 0],
              startHalfWidth: 6.5,
              endHalfWidth: 6.5,
            },
            {
              start: [25.5, 32],
              end: [25.5, 0],
              startAxis: [1, 0],
              endAxis: [1, 0],
              startHalfWidth: 6.5,
              endHalfWidth: 6.5,
            },
            {
              start: [38.5, 32],
              end: [38.5, 0],
              startAxis: [1, 0],
              endAxis: [1, 0],
              startHalfWidth: 6.5,
              endHalfWidth: 6.5,
            },
          ],
          dividers: [
            { start: [19, 32], end: [19, 0] },
            { start: [32, 32], end: [32, 0] },
          ],
        },
      ]),
    );
    const geometry = buildRoadGeometry([first], 0, 0, [], "ground", [layout]);
    const row = (tile - 1) * tile * GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const roads = GAME_CONSTANTS.roads;
    expect([
      roads.meshSidewalkPaletteIndex,
      roads.meshSidewalkJointPaletteIndex,
    ]).toContain(geometry.textureIndices[row + 5]);
    expect(geometry.textureIndices[row + 6]).toBe(
      roads.meshHighwayAsphaltPaletteIndex,
    );
    expect(geometry.textureIndices[row + 18]).toBe(
      roads.meshMarkingPaletteIndex,
    );
    expect(geometry.textureIndices[row + 25]).toBe(
      roads.meshHighwayAsphaltPaletteIndex,
    );
    expect(geometry.textureIndices[row + tile - 1]).toBe(
      roads.meshMarkingPaletteIndex,
    );
    expect(() =>
      parseRoadRenderLaneLayouts(
        JSON.stringify([
          { road: first, lanes: [{ start: [0] }], dividers: [] },
        ]),
      ),
    ).toThrow();
  });
});

describe("junction corner overlay", () => {
  const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
  const px = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const open: RoadJunctionContext = {
    flatTerrainSteps: () => 0,
    blocked: () => false,
  };
  // Street turn at (6, 6) joined by straights from +x and −z: its inner corner
  // touches the empty diagonal tile (7, 5).
  const turn = (dx = 0, dz = 0) => [
    road("core:street/turn_90", { x: 6 + dx, z: 6 + dz }),
    road("core:street/straight", { x: 7 + dx, z: 6 + dz, rotMirror: 1 }),
    road("core:street/straight", { x: 6 + dx, z: 5 + dz }),
  ];
  const tilePixels = (indices: Uint8Array, localX: number, localZ: number) =>
    Array.from({ length: px * px }, (_, i) => {
      const row = localZ * px + Math.floor(i / px);
      return indices[row * side * px + localX * px + (i % px)];
    });
  const build = (
    placements: RoadRenderPlacement[],
    junction?: RoadJunctionContext,
    chunkX = 0,
    chunkZ = 0,
  ) =>
    buildRoadGeometry(
      placements,
      chunkX,
      chunkZ,
      [],
      "ground",
      [],
      () => 0,
      junction,
    );

  it("extends the corner onto an open flat neighbour tile with its own triangles", () => {
    const placements = turn();
    const before = structuredClone(placements);
    const plain = build(turn());
    const smoothed = build(placements, open);
    expect(placements).toEqual(before);
    expect(smoothed.indices.length).toBe(plain.indices.length + 6);
    expect(tilePixels(plain.textureIndices, 7, 5).every((v) => v === 0)).toBe(
      true,
    );
    expect(tilePixels(smoothed.textureIndices, 7, 5)).toContain(
      GAME_CONSTANTS.roads.meshSidewalkPaletteIndex,
    );
  });

  it("never draws on a neighbour tile with a building, water, other terrain or another road", () => {
    const cases: [string, RoadRenderPlacement[], RoadJunctionContext][] = [
      ["blocked", turn(), { ...open, blocked: (x, z) => x === 7 && z === 5 }],
      ["uneven", turn(), { ...open, flatTerrainSteps: () => undefined }],
      ["other level", turn(), { ...open, flatTerrainSteps: () => 1 }],
      [
        "bridge road",
        [
          ...turn(),
          road("core:street/straight", {
            x: 7,
            z: 5,
            baseHeight: 2,
            flags: GAME_CONSTANTS.roads.bridgeFlag,
          }),
        ],
        open,
      ],
    ];
    for (const [name, placements, junction] of cases) {
      const plain = build(placements);
      const smoothed = build(placements, junction);
      expect(smoothed.indices.length, name).toBe(plain.indices.length);
      expect(
        tilePixels(smoothed.textureIndices, 7, 5).every((v) => v === 0),
        name,
      ).toBe(true);
    }
  });

  it("draws identical pixels when the corner lands in a neighbouring chunk", () => {
    const local = tilePixels(build(turn(), open).textureIndices, 7, 5);
    // Turn at (15, 16) in chunk (0, 1); the open diagonal tile (16, 15) is in chunk (1, 0).
    const placements = turn(9, 10);
    const across = build(placements, open, 1, 0);
    expect(across.indices.length).toBe(6);
    expect(tilePixels(across.textureIndices, 0, 15)).toEqual(local);
  });

  it("marks only empty pixels inside drawn triangles as transparent", () => {
    const transparent = GAME_CONSTANTS.roads.meshTransparentTextureIndex;
    const { textureIndices } = build(turn(), open);
    expect(textureIndices).toContain(transparent);
    expect(tilePixels(textureIndices, 6, 6)).not.toContain(
      GAME_CONSTANTS.roads.meshEmptyPaletteIndex,
    );
    expect(tilePixels(textureIndices, 2, 2).every((v) => v === 0)).toBe(true);
  });
});
