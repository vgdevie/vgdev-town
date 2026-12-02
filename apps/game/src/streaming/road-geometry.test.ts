import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS, ROAD_CATALOG, ROAD_PROFILES } from "@vgdev/shared";
import {
  buildRoadGeometry,
  parseRoadRenderPlacements,
  type RoadRenderPlacement,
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

describe("chunk road geometry", () => {
  it("builds every catalog shape without missing surfaces or invalid vertices", () => {
    for (const piece of ROAD_CATALOG) {
      const geometry = buildRoadGeometry([road(piece.id)], 0, 0);
      expect(geometry.indices.length, piece.id).toBeGreaterThan(0);
      expect(geometry.positions.every(Number.isFinite), piece.id).toBe(true);
      expect(geometry.normals.every(Number.isFinite), piece.id).toBe(true);
    }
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
            : GAME_CONSTANTS.roads.meshAsphaltPaletteIndex,
        ),
      ).toBe(true);
      expect(geometry.positions.every(Number.isFinite)).toBe(true);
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
    expect(separate.textureIndices[shared]).toBe(
      GAME_CONSTANTS.roads.meshShoulderPaletteIndex,
    );
    expect(merged.textureIndices[shared]).toBe(
      GAME_CONSTANTS.roads.meshAsphaltPaletteIndex,
    );
    expect(merged.textureIndices[0]).toBe(separate.textureIndices[0]);
    expect(
      merged.textureIndices[GAME_CONSTANTS.grid.texturePixelsPerTile - 1],
    ).toBe(GAME_CONSTANTS.roads.meshMarkingPaletteIndex);
  });
});
