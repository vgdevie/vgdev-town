import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  buildRoadGeometry,
  type RoadGeometry,
  type RoadRenderPlacement,
  type RoadRenderSeam,
} from "./road-geometry";

const goldenPath = new URL("./road-geometry.golden.json", import.meta.url);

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

function meshData(mesh: {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
}) {
  const round = (value: number) => Math.round(value * 10_000) / 10_000;
  return {
    positions: Array.from(mesh.positions, round),
    normals: Array.from(mesh.normals, round),
    indices: Array.from(mesh.indices),
    uvs: Array.from(mesh.uvs, round),
    triangles: mesh.indices.length / 3,
  };
}

function digest(geometry: RoadGeometry): string {
  const content = JSON.stringify({
    surface: {
      ...meshData(geometry),
      textureIndices: Array.from(geometry.textureIndices),
      faceProfiles: geometry.faceProfiles,
    },
    medianBarrier: meshData(geometry.medianBarrier),
  });
  return createHash("sha256").update(content).digest("hex");
}

const tile = GAME_CONSTANTS.grid.texturePixelsPerTile;
const highways = [0, 1, 2, 3, 4].map((z) =>
  road("core:highway/straight", { z }),
);
const ramps = [0, 1, 2, 3, 4].map((z) =>
  road("core:ramp/straight", { x: 1, z }),
);
const auxiliarySeams: RoadRenderSeam[] = [0, 1, 2, 3, 4].map((z) => ({
  first: highways[z],
  second: ramps[z],
  normal: [1, 0],
  seamType: "aux_lane",
  auxStart: z === 0,
  auxEnd: z === 4,
  gore: z === 4,
}));
const laneDividerRoads = [
  road("core:highway/straight"),
  road("core:highway/straight", { x: 1 }),
];
const laneDivider: RoadRenderSeam = {
  first: laneDividerRoads[0],
  second: laneDividerRoads[1],
  normal: [1, 0],
  seamType: "lane_divider",
  auxStart: false,
  auxEnd: false,
  gore: false,
};

function mergedRampDeadEnd(): RoadGeometry {
  const highways = [0, 1, 2, 3].map((z) =>
    road("core:highway/straight", { z }),
  );
  const ramps = [
    road("core:ramp/dead_end", { x: 1 }),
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
  return buildRoadGeometry([...highways, ...ramps], 0, 0, seams);
}

const cases: Record<string, () => RoadGeometry> = {
  "road-surfaces": () =>
    buildRoadGeometry([road("core:street/straight")], 0, 0),
  "M4-44-highway-surface-and-shoulders": () =>
    buildRoadGeometry([road("core:highway/straight")], 0, 0),
  "bridge-and-supports": () =>
    buildRoadGeometry(
      [
        road("core:highway/straight", {
          flags: GAME_CONSTANTS.roads.bridgeFlag,
          baseHeight: 2,
        }),
      ],
      0,
      0,
      [],
      "bridge",
    ),
  "intersection-crossing": () =>
    buildRoadGeometry([road("core:street/x")], 0, 0),
  "diagonal-intersection": () =>
    buildRoadGeometry([road("core:street/x", { rotMirror: 1 })], 0, 0),
  "highway-lane-divider": () =>
    buildRoadGeometry(laneDividerRoads, 0, 0, [laneDivider]),
  "M4-43-auxiliary-lane-gore-and-taper": () =>
    buildRoadGeometry([...highways, ...ramps], 0, 0, auxiliarySeams),
  "M4-45-ramp-dead-end": () => mergedRampDeadEnd(),
  "ramp-transition": () =>
    buildRoadGeometry(
      [
        road("core:ramp/straight"),
        road("core:highway/straight", {
          x: 1,
          baseHeight: 2,
          flags: GAME_CONSTANTS.roads.bridgeFlag,
        }),
      ],
      0,
      0,
      [],
      "bridge",
    ),
  "elevated-junction": () =>
    buildRoadGeometry(
      [
        road("core:street/x", {
          flags: GAME_CONSTANTS.roads.bridgeFlag,
          baseHeight: 2,
        }),
      ],
      0,
      0,
      [],
      "bridge",
    ),
  "M4-46-junction-chamfer": () =>
    buildRoadGeometry(
      [
        road("core:street/straight", { x: tile - 1 }),
        road("core:street/straight", { x: tile - 1, z: 1 }),
      ],
      0,
      0,
    ),
  "M5-30-two-ramp-highway-fork": () =>
    buildRoadGeometry(
      [
        road("core:highway/t_ramp_main_through_00", { x: 8, z: 7 }),
        road("core:highway/t_ramp_main_through_00", {
          x: 8,
          z: 8,
          rotMirror: 4,
        }),
      ],
      0,
      0,
    ),
  "M5-30-two-ramp-highway-merge": () =>
    buildRoadGeometry(
      [
        road("core:highway/t_ramp_minor_through_00", { x: 8, z: 7 }),
        road("core:highway/t_ramp_minor_through_00", {
          x: 8,
          z: 8,
          rotMirror: 4,
        }),
      ],
      0,
      0,
    ),
};

function readGoldens(): Record<string, string> {
  const parsed: unknown = JSON.parse(readFileSync(goldenPath, "utf8"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Object.values(parsed).some((value) => typeof value !== "string")
  ) {
    throw new Error("Road geometry goldens must be a JSON string map.");
  }
  return parsed as Record<string, string>;
}

describe("road geometry goldens", () => {
  const update = process.env.UPDATE_ROAD_GOLDENS === "1";
  const existing = readGoldens();
  const actual = Object.fromEntries(
    Object.entries(cases).map(([name, build]) => [name, digest(build())]),
  );

  if (update) {
    for (const [name, value] of Object.entries(actual)) {
      if (existing[name] !== value) {
        console.log(`${name}: ${existing[name] ?? "<missing>"} -> ${value}`);
      }
    }
    for (const name of Object.keys(existing)) {
      if (!(name in actual)) console.log(`${name}: removed`);
    }
    writeFileSync(goldenPath, `${JSON.stringify(actual, null, 2)}\n`);
  }

  for (const name of Object.keys(cases)) {
    it(name, () => {
      if (update) {
        expect(actual[name]).toMatch(/^[a-f0-9]{64}$/);
      } else {
        expect(actual[name]).toBe(existing[name]);
      }
    });
  }

  if (!update) {
    it("covers every checked geometry case", () => {
      expect(Object.keys(existing).sort()).toEqual(Object.keys(actual).sort());
    });
  }
});
