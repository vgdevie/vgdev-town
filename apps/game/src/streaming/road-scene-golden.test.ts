import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import {
  GAME_CONSTANTS,
  ROAD_CATALOG,
  isRoadResponseMessage,
  rotateRoadPiece,
  type RoadPreviewResult,
} from "@vgdev/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  FlatWorld,
  initSync,
} from "../../../../packages/sim-core/pkg/sim_core.js";
import { setRoadLevelMaterialIndices } from "../render/road-material";
import {
  resolveRoadPreviewPiece,
  roadPreviewSurface,
} from "../render/road-catalog-preview";
import {
  diagonalPreviewScenarios,
  roadPathExamples,
} from "../test-scenes/road-previews";
import type { MeshRequest, MeshResponse } from "./mesh-protocol";
import {
  buildRoadGeometry,
  type RoadGeometry,
  type RoadRenderPlacement,
  type RoadWallGeometry,
} from "./road-geometry";
import { roadMeshFixture, type RoadMeshScene } from "./road-mesh-fixture";

const goldensPath = new URL("./road-scene.golden.json", import.meta.url);
const wasmPath = new URL(
  "../../../../packages/sim-core/pkg/sim_core_bg.wasm",
  import.meta.url,
);
const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const pixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
const meters = GAME_CONSTANTS.grid.metersPerTile;
type Point = readonly [x: number, z: number];

const frames = [
  { name: "road-surfaces", scene: "road_surfaces" },
  { name: "road-lanes", scene: "road_surfaces", lanes: true },
  { name: "road-bridges", scene: "road_bridges" },
  {
    name: "road-connections-bend",
    scene: "road_connections",
    focus: [-12, -8],
  },
  {
    name: "road-connections-crossing",
    scene: "road_connections",
    focus: [-5, 6],
  },
  {
    name: "road-connections-median",
    scene: "road_connections",
    focus: [11, 0],
  },
  { name: "road-median-diagonal", scene: "road_median_diagonal" },
  { name: "road-ramp-river", scene: "road_ramp_river" },
  { name: "road-ramp-diagonal-bridge", scene: "road_ramp_diagonal_bridge" },
  { name: "road-bridge-crossing", scene: "road_bridge_crossing" },
  {
    name: "M5-19-bridge-junctions",
    scene: "road_bridge_junctions",
    lanes: true,
  },
  {
    name: "road-bridge-crossing-level-2",
    scene: "road_bridge_crossing",
    level: 2,
  },
  { name: "road-highway-mountains", scene: "road_highway_mountains" },
  { name: "road-highway-median-ramp", scene: "road_highway_median_ramp" },
  {
    name: "M5-30-highway-ramp-fork",
    scene: "road_highway_ramp_fork",
    focus: [-4, 2],
  },
  {
    name: "M5-30-highway-ramp-merge",
    scene: "road_highway_ramp_fork",
    focus: [4, 2],
  },
  { name: "road-auxiliary-lanes", scene: "road_auxiliary_lanes" },
  {
    name: "M5-29-highway-ramp-split",
    scene: "road_highway_ramp_split",
    lanes: true,
  },
  {
    name: "M5-31-highway-ramp-merge",
    scene: "road_highway_ramp_split",
    focus: [6, 1],
    lanes: true,
  },
  {
    name: "M5-31-highway-ramp-split-left",
    scene: "road_highway_ramp_split",
    focus: [-6, 1],
    lanes: true,
  },
  {
    name: "road-junction-ramp-90",
    scene: "road_junction_corners",
    focus: [-11, 3],
  },
  {
    name: "road-junction-ramp-45",
    scene: "road_junction_corners",
    focus: [-4, 3],
  },
  {
    name: "road-junction-street-turn",
    scene: "road_junction_corners",
    focus: [-6, -12],
  },
  {
    name: "road-junction-street-t",
    scene: "road_junction_corners",
    focus: [2, -12],
  },
  {
    name: "road-junction-street-regional-t",
    scene: "road_junction_corners",
    focus: [9, 2],
  },
  {
    name: "road-junction-chunk-border-turn",
    scene: "road_junction_corners",
    focus: [0, 11],
  },
  { name: "road-level-0", scene: "road_levels", level: 0 },
  { name: "road-level-1", scene: "road_levels", level: 1 },
  { name: "road-level-2", scene: "road_levels", level: 2 },
] satisfies readonly {
  name: string;
  scene: RoadMeshScene;
  focus?: Point;
  level?: number;
  lanes?: boolean;
}[];

type Frame = (typeof frames)[number];
const previewFrames = [
  "road-catalog",
  "road-paths",
  ...diagonalPreviewScenarios.map(({ id }) => id),
];
const crossingFrames = [
  ["intersection-markings-t-crosswalks", "core:street/t"],
  ["intersection-markings-x-crosswalks", "core:street/x"],
] as const;
const frameNames = [
  ...frames.map(({ name }) => name),
  ...previewFrames,
  ...crossingFrames.map(([name]) => name),
];
type Mesh = Extract<MeshResponse, { t: "mesh" }>;
type Chunk = { cx: number; cz: number; geometry: Mesh["geometry"] };

function intersectionWithApproaches(id: string): RoadRenderPlacement[] {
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
    { id, x, z, rotMirror: 0, baseHeight: 0, flags: 0, crosswalks: true },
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
      return {
        id: straight.id,
        x: x + offset.x,
        z: z + offset.z,
        rotMirror: rotation,
        baseHeight: 0,
        flags: 0,
      };
    }),
  ];
}

const round = (value: number) => Math.round(value * 10_000);

function addGeometry(
  hash: ReturnType<typeof createHash>,
  mesh: RoadGeometry | RoadWallGeometry,
  chunk: Pick<Chunk, "cx" | "cz">,
  frame: Pick<Frame, "focus" | "level">,
): number {
  const { focus, level = 0 } = frame;
  const radius = 2;
  const inside = (x: number, z: number) =>
    !focus ||
    (x >= focus[0] - radius &&
      x < focus[0] + radius + 1 &&
      z >= focus[1] - radius &&
      z < focus[1] + radius + 1);
  const materials = mesh.levelGroups.map(() => ({ materialIndex: 0 }));
  setRoadLevelMaterialIndices(materials, mesh.levelGroups, level);
  const triangles: number[][] = [];
  mesh.levelGroups.forEach(({ indexStart, indexCount }, group) => {
    const vertices = new Map<number, number>();
    for (let i = indexStart; i < indexStart + indexCount; i += 3) {
      const face = mesh.indices.subarray(i, i + 3);
      let centerX = 0;
      let centerZ = 0;
      for (const index of face) {
        centerX += mesh.positions[index * 3];
        centerZ += mesh.positions[index * 3 + 2];
      }
      if (
        !inside(
          chunk.cx * side + centerX / (3 * meters),
          chunk.cz * side + centerZ / (3 * meters),
        )
      )
        continue;
      const triangle = [materials[group].materialIndex];
      for (const index of face) {
        const vertex = vertices.get(index) ?? vertices.size;
        vertices.set(index, vertex);
        triangle.push(
          vertex,
          ...Array.from(
            mesh.positions.subarray(index * 3, index * 3 + 3),
            round,
          ),
          ...Array.from(mesh.normals.subarray(index * 3, index * 3 + 3), round),
          ...Array.from(mesh.uvs.subarray(index * 2, index * 2 + 2), round),
        );
        if ("colors" in mesh)
          triangle.push(
            ...Array.from(
              mesh.colors.subarray(index * 4, index * 4 + 4),
              round,
            ),
          );
      }
      triangles.push(triangle);
    }
  });
  hash.update(JSON.stringify(triangles));
  if ("textureIndices" in mesh) {
    const width = side * pixels;
    if (focus) {
      const minX = Math.max(0, focus[0] - radius - chunk.cx * side) * pixels;
      const maxX =
        Math.min(side, focus[0] + radius + 1 - chunk.cx * side) * pixels;
      const minZ = Math.max(0, focus[1] - radius - chunk.cz * side) * pixels;
      const maxZ =
        Math.min(side, focus[1] + radius + 1 - chunk.cz * side) * pixels;
      if (minX < maxX)
        for (let z = minZ; z < maxZ; z++)
          hash.update(
            mesh.textureIndices.subarray(z * width + minX, z * width + maxX),
          );
    } else {
      hash.update(mesh.textureIndices);
    }
  }
  return triangles.length;
}

function readPreview(serialized: string): RoadPreviewResult {
  const result: unknown = JSON.parse(serialized);
  const response = { t: "preview", result };
  if (!isRoadResponseMessage(response) || response.t !== "preview")
    throw new Error("WASM returned an invalid road preview.");
  return response.result;
}

describe("road scene frame goldens", () => {
  let receive: (event: { data: MeshRequest }) => void;
  let reply: ((message: MeshResponse) => void) | undefined;
  const scenes = new Map<RoadMeshScene, { chunks: Chunk[]; graph?: string }>();
  const update = process.env.UPDATE_ROAD_GOLDENS === "1";
  const expected: Record<string, string> = JSON.parse(
    readFileSync(goldensPath, "utf8"),
  );
  const actual: Record<string, string> = {};
  const previews = new Map<
    boolean,
    Awaited<ReturnType<typeof roadPathExamples>>
  >();

  function verify(name: string, hash: ReturnType<typeof createHash>) {
    actual[name] = hash.digest("hex");
    if (!update) expect(actual[name]).toBe(expected[name]);
  }

  beforeAll(async () => {
    initSync({ module: readFileSync(wasmPath) });
    vi.stubGlobal(
      "addEventListener",
      (_type: string, handler: typeof receive) => {
        receive = handler;
      },
    );
    vi.stubGlobal("postMessage", (message: MeshResponse) => {
      const handler = reply;
      reply = undefined;
      if (!handler)
        throw new Error(`Unexpected mesh worker message: ${message.t}`);
      handler(message);
    });
    await import("./mesh-worker");
    receive({
      data: {
        t: "configure",
        bounds: { minX: -side, minZ: -side, maxX: side - 1, maxZ: side - 1 },
      },
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    if (update) {
      for (const [name, value] of Object.entries(actual)) {
        if (expected[name] !== value)
          console.log(`${name}: ${expected[name] ?? "<missing>"} -> ${value}`);
      }
      for (const name of Object.keys(expected)) {
        if (!(name in actual)) console.log(`${name}: removed`);
      }
      if (Object.keys(actual).length === frameNames.length)
        writeFileSync(goldensPath, `${JSON.stringify(actual, null, 2)}\n`);
    }
  });

  for (const frame of frames) {
    it(frame.name, async () => {
      let scene = scenes.get(frame.scene);
      if (!scene) {
        let graph: string | undefined;
        const fixture = await roadMeshFixture(frame.scene, (graphJson) => {
          graph = graphJson;
        });
        for (const { cx, cz, buffer } of fixture)
          receive({
            data: {
              t: "store",
              cx,
              cz,
              buffer,
              buildingMask: new ArrayBuffer(side ** 2 / 8),
            },
          });
        const chunks: Chunk[] = [];
        for (const { cx, cz } of fixture) {
          const mesh = await new Promise<Mesh>((resolve, reject) => {
            reply = (message) => {
              if (message.t === "error") reject(new Error(message.message));
              else resolve(message);
            };
            receive({ data: { t: "build", cx, cz, requestId: 0 } });
          });
          chunks.push({ cx, cz, geometry: mesh.geometry });
        }
        scenes.set(frame.scene, (scene = { chunks, graph }));
      }
      const hash = createHash("sha256");
      let triangles = 0;
      for (const chunk of scene.chunks) {
        const { roads, bridges } = chunk.geometry;
        hash.update(`${chunk.cx},${chunk.cz}`);
        if (roads) {
          triangles += addGeometry(hash, roads, chunk, frame);
          triangles += addGeometry(hash, roads.medianBarrier, chunk, frame);
        }
        if (bridges) {
          triangles += addGeometry(hash, bridges.surface, chunk, frame);
          triangles += addGeometry(
            hash,
            bridges.surface.medianBarrier,
            chunk,
            frame,
          );
          triangles += addGeometry(hash, bridges.structure, chunk, frame);
        }
      }
      expect(triangles, "the frame must contain road geometry").toBeGreaterThan(
        0,
      );
      if (frame.lanes) {
        if (!scene.graph)
          throw new Error("Road lane overlay has no lane graph.");
        hash.update(JSON.stringify(JSON.parse(scene.graph)));
      }
      verify(frame.name, hash);
    });
  }

  for (const name of previewFrames) {
    it(name, async () => {
      const hash = createHash("sha256");
      const addPiece = (
        piece: (typeof ROAD_CATALOG)[number],
        x: number,
        z: number,
      ) => {
        const { positions, indices, normals } = roadPreviewSurface(
          piece,
          x * meters,
          z * meters,
        );
        hash.update(
          JSON.stringify({
            id: piece.id,
            lanes: piece.lanes,
            positions: positions.map(round),
            normals: normals.map(round),
            indices,
            triangles: indices.length / 3,
          }),
        );
      };
      if (name === "road-catalog") {
        for (const piece of ROAD_CATALOG) addPiece(piece, 0, 0);
      } else {
        const diagonal = name !== "road-paths";
        let data = previews.get(diagonal);
        if (!data) {
          const half = GAME_CONSTANTS.grid.tilesPerSimulationRegionEdge / 2;
          const world = new FlatWorld(-half, -half, half - 1, half - 1);
          try {
            data = await roadPathExamples(
              diagonal,
              async (path, profile) =>
                readPreview(
                  world.previewRoadLevels(
                    Int32Array.from(path.flat()),
                    profile,
                    0,
                    0,
                    false,
                    true,
                  ),
                ),
              async (path, profile) => {
                world.buildRoadPathLevels(
                  Int32Array.from(path.flat()),
                  profile,
                  0,
                  0,
                  false,
                  true,
                );
              },
            );
            previews.set(diagonal, data);
          } finally {
            world.free();
          }
        }
        const example = diagonalPreviewScenarios.find(({ id }) => id === name);
        const examples = example
          ? data.examples.filter(({ label }) => label === example.label)
          : data.examples;
        expect(examples.length).toBeGreaterThan(0);
        hash.update(JSON.stringify(examples));
        for (const { result } of examples) {
          expect(result.status).not.toBe("red");
          expect(result.pieces.length).toBeGreaterThan(0);
          for (const value of result.pieces) {
            const { road, piece } = resolveRoadPreviewPiece(value);
            addPiece(piece, road.x, road.z);
          }
        }
      }
      verify(name, hash);
    });
  }

  for (const [name, intersectionId] of crossingFrames) {
    it(name, () => {
      const geometry = buildRoadGeometry(
        intersectionWithApproaches(intersectionId),
        0,
        0,
      );
      const hash = createHash("sha256");
      expect(addGeometry(hash, geometry, { cx: 0, cz: 0 }, {})).toBeGreaterThan(
        0,
      );
      verify(name, hash);
    });
  }

  if (!update) {
    it("has exactly the golden frames", () => {
      expect(Object.keys(expected).sort()).toEqual([...frameNames].sort());
    });
  }
});
