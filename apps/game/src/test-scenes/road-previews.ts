/** Defines the path and junction examples shared by previews and geometry tests. */
import {
  ROAD_PROFILES,
  type RoadPreviewResult,
  type RoadProfileId,
} from "@vgdev/shared";

type Path = ReadonlyArray<readonly [number, number]>;
type PathCommand = (
  path: Path,
  profile: RoadProfileId,
) => Promise<RoadPreviewResult>;
type BuildCommand = (path: Path, profile: RoadProfileId) => Promise<void>;

export interface RoadPathPreviewExample {
  label: string;
  result: RoadPreviewResult;
}

export const diagonalPreviewScenarios = [
  {
    id: "diag-t-regional-street",
    label: "diag_t · regional × street",
    profile: "regional",
    branch: "street",
    z: 0,
    end: [0, 0],
    status: "green",
  },
  {
    id: "diag-x-street-transit",
    label: "diag_x · street × transit",
    profile: "street",
    branch: "transit",
    z: 12,
    end: [3, 15],
    status: "green",
  },
  {
    id: "diag-x-highway-street",
    label: "diag_x · highway × street",
    profile: "highway",
    branch: "street",
    z: 24,
    end: [0, 24],
    status: "yellow",
  },
] as const;

export async function roadPathExamples(
  diagonalOnly: boolean,
  preview: PathCommand,
  build: BuildCommand,
): Promise<{ examples: RoadPathPreviewExample[]; columns: number }> {
  const examples: RoadPathPreviewExample[] = [];
  if (diagonalOnly) {
    for (const {
      label,
      profile,
      branch,
      z,
      end,
      status,
    } of diagonalPreviewScenarios) {
      const path = [
        [-3, z],
        [3, z],
      ] as const;
      const straight = await preview(path, profile);
      if (straight.status !== "green")
        throw new Error(
          `Road preview ${label} straight path failed: ${JSON.stringify(straight)}`,
        );
      await build(path, profile);
      const diagonal = await preview([[-3, z - 3], end], branch);
      if (diagonal.status !== status)
        throw new Error(
          `Road preview ${label} diagonal path failed: ${JSON.stringify(diagonal)}`,
        );
      examples.push({
        label,
        result: {
          ...diagonal,
          pieces: [...straight.pieces, ...diagonal.pieces],
        },
      });
    }
    return { examples, columns: examples.length };
  }

  const arm =
    Math.max(
      ...Object.values(ROAD_PROFILES).map((profile) => profile.widthTiles),
    ) *
      2 +
    2;
  const paths = [
    {
      name: "straight",
      path: [
        [0, -arm],
        [0, arm],
      ],
    },
    {
      name: "L",
      path: [
        [0, -arm],
        [0, 0],
        [arm, 0],
      ],
    },
    {
      name: "S",
      path: [
        [0, -arm],
        [0, 0],
        [arm, 0],
        [arm, arm],
      ],
    },
    {
      name: "diagonal",
      path: [
        [0, 0],
        [arm, arm],
      ],
    },
    {
      name: "diagonal transition",
      path: [
        [0, -arm],
        [0, 0],
        [arm, arm],
        [arm, arm * 2],
      ],
    },
    {
      name: "two 45 turns",
      path: [
        [0, 0],
        [arm, arm],
        [arm * 2, 0],
      ],
    },
  ] as const;
  const profiles = Object.keys(ROAD_PROFILES).filter(
    (id): id is RoadProfileId => Object.hasOwn(ROAD_PROFILES, id),
  );
  for (const { name, path } of paths) {
    for (const profile of profiles) {
      const label = `${profile} / ${name}`;
      const result = await preview(path, profile);
      if (result.status !== "green")
        throw new Error(
          `Road preview ${label} failed: ${JSON.stringify(result)}`,
        );
      examples.push({ label, result });
    }
  }
  examples.push({
    label: "street / parallel diagonals",
    result: {
      status: "green",
      reasons: [],
      pieces: Array.from({ length: arm }, (_, offset) =>
        [0, 2].map((rotMirror) => ({
          id: "core:street/diag",
          x: offset,
          z: offset,
          rotMirror,
          flags: 0,
        })),
      ).flat(),
      terrainChanges: [],
      bridges: [],
    },
  });
  return { examples, columns: profiles.length };
}
