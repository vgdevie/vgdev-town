// Регрессия M5-14: мост уровня 2 над мостом уровня 1 на общем тайле — каждый
// уровень рисуется своей текстурой, независимо от порядка постройки и
// предпросмотра.
import { readFileSync } from "node:fs";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { beforeAll, describe, expect, it } from "vitest";
import {
  FlatWorld,
  decodeRoadRenderPieces,
  initSync,
  roadRenderMergeSeams,
} from "../../../../packages/sim-core/pkg/sim_core.js";
import { buildBridgeGeometry } from "./bridge-geometry";
import {
  parseRoadRenderPlacements,
  parseRoadRenderSeams,
  roadAtlasV,
  type RoadGeometry,
  type RoadRenderPlacement,
} from "./road-geometry";

const wasmPath = new URL(
  "../../../../packages/sim-core/pkg/sim_core_bg.wasm",
  import.meta.url,
);
const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const tilePixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
const tileMeters = GAME_CONSTANTS.grid.metersPerTile;
const chunkMeters = GAME_CONSTANTS.grid.metersPerChunkEdge;
const levelSteps = GAME_CONSTANTS.terrain.bridgeLevelSteps;
const stepMeters = GAME_CONSTANTS.terrain.heightStepMeters;
const atlasWidth = side * tilePixels;
const crossing = [3, 3] as const;

type Path = readonly number[];
const alongX: Path = [-4, 3, 10, 3];
const alongZ: Path = [3, -4, 3, 10];

function surfaceOf(world: FlatWorld): {
  placements: RoadRenderPlacement[];
  surface: RoadGeometry;
} {
  const encoded = new Uint8Array(world.getChunk(0, 0));
  const placements = parseRoadRenderPlacements(
    decodeRoadRenderPieces(0, 0, encoded),
  );
  const serialized = JSON.stringify(placements);
  const { surface } = buildBridgeGeometry(
    placements,
    0,
    0,
    parseRoadRenderSeams(roadRenderMergeSeams(serialized)),
    { piers: [], abutments: [] },
  );
  return { placements, surface };
}

function build(
  bridges: readonly { path: Path; level: number }[],
  preview?: { path: Path; level: number },
) {
  const world = new FlatWorld(-side, -side, side - 1, side - 1);
  try {
    for (const { path, level } of bridges)
      world.buildRoadPathLevels(
        Int32Array.from(path),
        "street",
        level,
        level,
        true,
        true,
      );
    if (preview) {
      const before = surfaceOf(world);
      const result: { status: string } = JSON.parse(
        world.previewRoadLevels(
          Int32Array.from(preview.path),
          "street",
          preview.level,
          preview.level,
          true,
          true,
        ),
      );
      expect(result.status).not.toBe("red");
      const after = surfaceOf(world);
      expect(after.placements).toEqual(before.placements);
      expect(after.surface.textureIndices).toEqual(
        before.surface.textureIndices,
      );
      expect(after.surface.uvs).toEqual(before.surface.uvs);
      return after;
    }
    return surfaceOf(world);
  } finally {
    world.free();
  }
}

/** Тексели тайла, которые сэмплирует грань полотна на заданной высоте. */
function sampledTile(
  surface: RoadGeometry,
  tile: readonly [number, number],
  heightMeters: number,
): Uint8Array {
  const layers = surface.textureIndices.length / atlasWidth ** 2;
  expect(Number.isInteger(layers)).toBe(true);
  const found = new Set<number>();
  for (let face = 0; face < surface.indices.length; face += 3) {
    const vertices = [...surface.indices.subarray(face, face + 3)];
    const centerX =
      vertices.reduce((sum, index) => sum + surface.positions[index * 3], 0) /
      3;
    const centerZ =
      vertices.reduce(
        (sum, index) => sum + surface.positions[index * 3 + 2],
        0,
      ) / 3;
    if (
      Math.floor(centerX / tileMeters) !== tile[0] ||
      Math.floor(centerZ / tileMeters) !== tile[1]
    )
      continue;
    for (const index of vertices) {
      if (
        Math.abs(surface.positions[index * 3 + 1] - heightMeters) >
        stepMeters / 2
      )
        continue;
      const v = surface.positions[index * 3 + 2] / chunkMeters;
      const matching = Array.from(
        { length: layers },
        (_, layer) => layer,
      ).filter(
        (layer) =>
          Math.abs(roadAtlasV(v, layer, layers) - surface.uvs[index * 2 + 1]) <
          1e-6,
      );
      expect(matching).toHaveLength(1);
      found.add(matching[0]);
    }
  }
  expect([...found]).toHaveLength(1);
  const [layer] = found;
  const texels = new Uint8Array(tilePixels * tilePixels);
  for (let row = 0; row < tilePixels; row++) {
    const start =
      layer * atlasWidth ** 2 +
      (tile[1] * tilePixels + row) * atlasWidth +
      tile[0] * tilePixels;
    texels.set(
      surface.textureIndices.subarray(start, start + tilePixels),
      row * tilePixels,
    );
  }
  return texels;
}

const deckHeight = (level: number) =>
  level * levelSteps * stepMeters +
  GAME_CONSTANTS.roads.meshSurfaceOffsetMeters;

describe("crossing bridges of levels 1 and 2", () => {
  beforeAll(() => {
    initSync({ module: readFileSync(wasmPath) });
  });

  for (const [axis, upper, lower] of [
    ["X", alongX, alongZ],
    ["Z", alongZ, alongX],
  ] as const) {
    describe(`level 2 along ${axis}`, () => {
      const reference = (path: Path, level: number) =>
        sampledTile(
          build([{ path, level }]).surface,
          crossing,
          deckHeight(level),
        );

      it("keeps both decks on the crossing tile", () => {
        const { placements } = build([
          { path: upper, level: 2 },
          { path: lower, level: 1 },
        ]);
        const onTile = placements.filter(
          ({ x, z }) => x === crossing[0] && z === crossing[1],
        );
        expect(onTile.map(({ baseHeight }) => baseHeight).sort()).toEqual([
          levelSteps,
          2 * levelSteps,
        ]);
        expect(new Set(onTile.map(({ rotMirror }) => rotMirror)).size).toBe(2);
      });

      for (const [order, bridges] of [
        [
          "upper first",
          [
            { path: upper, level: 2 },
            { path: lower, level: 1 },
          ],
        ],
        [
          "lower first",
          [
            { path: lower, level: 1 },
            { path: upper, level: 2 },
          ],
        ],
      ] as const) {
        it(`draws each level with its own texture (${order})`, () => {
          const { surface } = build(bridges);
          expect(surface.textureIndices).toHaveLength(2 * atlasWidth ** 2);
          const upperTexels = sampledTile(surface, crossing, deckHeight(2));
          const lowerTexels = sampledTile(surface, crossing, deckHeight(1));
          expect(upperTexels).toEqual(reference(upper, 2));
          expect(lowerTexels).toEqual(reference(lower, 1));
          expect(upperTexels).not.toEqual(lowerTexels);
        });
      }

      it("keeps the upper deck texture while previewing the lower bridge", () => {
        const { surface } = build([{ path: upper, level: 2 }], {
          path: lower,
          level: 1,
        });
        expect(sampledTile(surface, crossing, deckHeight(2))).toEqual(
          reference(upper, 2),
        );
      });
    });
  }
});
