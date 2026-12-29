/** Built-in low-poly prop recipes, using core palette swatches. Dimensions are in texture pixels; +Z is forward. */
import { BLENDER_DECORATIONS } from "./blender-decorations.mts";

type Point = readonly [number, number, number];
type Box = { shape: "box"; color: string; center: Point; size: Point };
type Facet = {
  shape: "facet";
  color: string;
  center: Point;
  size: Point;
  coarse: boolean;
};
type Prism = {
  shape: "prism";
  color: string;
  base: Point;
  height: number;
  lower: number;
  upper: number;
  sides: number;
};
type Beam = {
  shape: "beam";
  color: string;
  from: Point;
  to: Point;
  width: number;
  depth: number;
};
export interface BlenderMesh {
  readonly shape: "mesh";
  readonly color: string;
  readonly positions: readonly number[];
  readonly indices: readonly number[];
}
export type PropPart = (Box | Facet | Prism | Beam | BlenderMesh) & {
  foliage?: true;
};

export type PropEffect =
  | { readonly kind: "beacon"; readonly height: number }
  | {
      readonly kind: "smoke" | "steam";
      readonly height: number;
      readonly intensity: 1 | 2 | 3 | 4 | 5;
    }
  | {
      readonly kind: "fans";
      readonly height: number;
      /** Rotor hubs as [x, y, z, diameter] in texture pixels. */
      readonly fans: readonly (readonly [number, number, number, number])[];
    };

type Nature = "tree" | "shrub" | "grass" | "flower" | "boulder";
type Yard =
  | "bench"
  | "bin"
  | "utility"
  | "playground"
  | "pool"
  | "fence"
  | "planter"
  | "industrial";
type PropId = `core:prop/${string}`;

export interface PropDefinition {
  readonly id: PropId;
  readonly category: Nature | Yard;
  readonly group: "nature" | "yard";
  readonly roof?: true;
  readonly effect?: PropEffect;
  /** Unrotated width and depth on the 4×4 prop grid. */
  readonly footprint: readonly [width: number, depth: number];
  readonly lods: readonly [
    detailed: readonly PropPart[],
    simplified: readonly PropPart[],
  ];
}

const box = (color: string, center: Point, size: Point): Box => ({
  shape: "box",
  color,
  center,
  size,
});
const facet = (
  color: string,
  center: Point,
  size: Point,
  coarse = false,
): Facet => ({
  shape: "facet",
  color,
  center,
  size,
  coarse,
});
const prism = (
  color: string,
  base: Point,
  height: number,
  lower: number,
  upper: number,
  sides = 6,
): Prism => ({
  shape: "prism",
  color,
  base,
  height,
  lower,
  upper,
  sides,
});
const beam = (
  color: string,
  from: Point,
  to: Point,
  width: number,
  depth = width,
): Beam => ({
  shape: "beam",
  color,
  from,
  to,
  width,
  depth,
});

const bark = "#76513d";
const birchBark = "#d6cfae";
const deepGreen = "#414d2f";
const leaf = "#637b4b";
const lightLeaf = "#78995e";
const olive = "#5d7347";
const stone = "#948d7a";
const slate = "#546676";
const paleStone = "#b0ab9c";
const wood = "#a27454";
const steel = "#3a4751";
const blue = "#466c86";
const red = "#aa614c";
const yellow = "#bcab7a";
const white = "#e0e3ea";
const lavender = "#8ca1b3";
const binGreen = "#586c42";

const trunk = (height: number, width: number, color = bark) =>
  prism(color, [0, 0, 0], height, width, width * 0.65, 5);
const leafCluster = (color: string, center: Point, size: Point): PropPart => ({
  ...facet(color, center, size),
  foliage: true,
});

function treeCrown(
  stem: PropPart,
  color: string,
  center: Point,
  size: Point,
  details: readonly PropPart[],
) {
  return [
    [stem, leafCluster(color, center, size), ...details],
    [stem, facet(color, center, size, true)],
  ] as const;
}

function spruce(): PropDefinition["lods"] {
  const tier = (
    y: number,
    height: number,
    width: number,
    sides: number,
  ): PropPart => ({
    ...prism(deepGreen, [0, y, 0], height, width, width * 0.12, sides),
    foliage: true,
  });
  const stem = trunk(10, 2.4);
  return [
    [
      stem,
      tier(4, 11, 12, 8),
      tier(10, 11, 10, 7),
      tier(16, 11, 7, 7),
      tier(22, 10, 5, 6),
    ],
    [stem, tier(4, 17, 12, 5), tier(14, 18, 8, 5)],
  ];
}

function grasses(
  color: string,
  tall: number,
  spread: number,
): PropDefinition["lods"] {
  const blade = (x: number, z: number, h: number, w: number, tint = color) =>
    beam(tint, [x * 0.24, 0.1, z * 0.24], [x, h, z], w, w * 0.43);
  const silhouette = [
    blade(-spread, spread / 3, tall * 0.65, 0.58),
    blade(0.2, 0, tall, 0.62, olive),
    blade(spread, -spread * 0.35, tall * 0.78, 0.58),
  ];
  return [
    [
      ...silhouette,
      blade(-0.2, -spread, tall * 0.8, 0.45),
      blade(0.5, spread, tall * 0.6, 0.55),
      blade(-spread * 0.6, 0, tall * 0.87, 0.47, lightLeaf),
    ],
    silhouette,
  ];
}

function flowers(
  petal: string,
  eye: string,
  height: number,
  narrow = false,
): PropDefinition["lods"] {
  const bloom = (
    x: number,
    z: number,
    h: number,
    size: number,
    coarse: boolean,
  ) => [
    beam(leaf, [x * 0.6, 0.1, z * 0.6], [x, h, z], coarse ? 0.28 : 0.19),
    facet(
      petal,
      [x, h, z],
      narrow ? [size, size * 1.65, size] : [size, size * 0.62, size],
      coarse,
    ),
  ];
  const large = 1.24;
  return [
    [
      ...bloom(-1.3, 0, height, large, false),
      ...bloom(0.9, 0.65, height * 0.77, 1.05, false),
      ...bloom(0, -0.85, height * 0.86, 0.95, false),
      facet(
        eye,
        [-1.3, height + (narrow ? 0.75 : 0.32), 0],
        narrow ? [0.55, 0.65, 0.55] : [0.66, 0.26, 0.66],
      ),
      beam(lightLeaf, [-0.7, 0.35, 0], [-1.7, height * 0.48, 0.2], 0.45, 0.28),
    ],
    [
      ...bloom(-1.3, 0, height, large, true),
      ...bloom(0.9, 0.5, height * 0.77, 1.1, true),
    ],
  ];
}

function bench(stoneBase: boolean): PropDefinition["lods"] {
  const support = stoneBase ? paleStone : steel;
  const feet = [-2.4, 2.4].map((x) =>
    box(support, [x, 0.73, 0], [stoneBase ? 0.85 : 0.37, 1.46, 1.35]),
  );
  const seat = box(wood, [0, 1.5, 0], [6.8, 0.28, 1.85]);
  if (stoneBase) {
    return [
      [
        ...feet,
        ...[-0.6, 0, 0.6].map((z) => box(wood, [0, 1.5, z], [6.8, 0.28, 0.54])),
        box(paleStone, [0, 1.27, 0], [5.4, 0.18, 1.2]),
      ],
      [...feet, seat],
    ];
  }
  const frame = [
    ...feet,
    ...[-2.4, 2.4].map((x) =>
      beam(steel, [x, 0.2, -0.54], [x, 3.06, -0.95], 0.29),
    ),
  ];
  return [
    [
      ...frame,
      seat,
      ...[2.15, 2.58, 3.01].map((y) =>
        box(wood, [0, y, -0.86], [6.8, 0.33, 0.28]),
      ),
      ...[-2.4, 2.4].map((x) =>
        box(steel, [x, 2.02, -0.18], [0.3, 0.21, 1.45]),
      ),
    ],
    [...frame, seat, box(wood, [0, 2.58, -0.86], [6.8, 1.2, 0.28])],
  ];
}

const wheelie = [
  prism(blue, [0, 0.32, 0], 2.6, 1.68, 2.06, 4),
  box(steel, [0, 3.01, 0], [1.71, 0.22, 1.7]),
  box(steel, [0, 0.18, -0.55], [1.53, 0.36, 0.39]),
];
const dumpster = [
  box(binGreen, [0, 1.55, 0], [6.1, 2.5, 2.9]),
  beam(steel, [0, 3.38, -1.55], [0, 2.85, 1.48], 6.35, 0.3),
  box(steel, [0, 0.18, 0], [5.15, 0.36, 2.5]),
];
const substation = [
  box(slate, [0, 0.22, 0], [12.4, 0.44, 8.8]),
  box(paleStone, [0, 3.68, 0], [11.8, 6.5, 8.15]),
  box(blue, [0, 7.15, 0], [12.55, 0.48, 8.85]),
];

function slide(): PropDefinition["lods"] {
  const posts = [-2, 2].flatMap((x) =>
    [-2.9, 0.45].map((z) => box(blue, [x, 3.89, z], [0.43, 7.78, 0.43])),
  );
  const base = [
    ...posts,
    box(red, [0, 4.65, -1.3], [4.25, 0.45, 3.8]),
    beam(yellow, [0, 8.5, -1.29], [-2.5, 7.45, -1.29], 0.32, 4.4),
    beam(yellow, [0, 8.5, -1.29], [2.5, 7.45, -1.29], 0.32, 4.4),
    beam(white, [0, 4.56, 0.61], [0, 0.35, 5.85], 1.95, 0.28),
    box(red, [0, 0.27, 6.42], [2.0, 0.26, 1.3]),
  ];
  const ladder = [-1, 1].map((x) =>
    beam(steel, [x, 0.16, -6.12], [x, 4.85, -3.2], 0.28),
  );
  return [
    [
      ...base,
      ...ladder,
      ...[-1.02, 1.02].map((x) =>
        beam(red, [x, 4.87, 0.61], [x, 0.65, 5.85], 0.28),
      ),
      ...[1, 2, 3, 4].map((rung) =>
        box(yellow, [0, rung, -6.12 + rung * 0.61], [2.2, 0.21, 0.34]),
      ),
    ],
    [...base, beam(steel, [0, 0.15, -6.12], [0, 4.65, -3.2], 1.7, 0.28)],
  ];
}

function swings(): PropDefinition["lods"] {
  const frame = [
    ...[-5.7, 5.7].flatMap((x) =>
      [-2.8, 2.8].map((z) => beam(blue, [x, 0.075, z], [x, 6.75, 0], 0.42)),
    ),
    box(blue, [0, 6.73, 0], [12, 0.44, 0.42]),
  ];
  const seats = [-2.55, 2.55].map((x) =>
    box(red, [x, 1.48, 0], [2.05, 0.24, 1.07]),
  );
  const hanger = (x: number, width: number) =>
    beam(steel, [x, 1.56, 0], [x, 6.62, 0], width);
  return [
    [
      ...frame,
      ...seats,
      ...[-3.4, -1.7, 1.7, 3.4].map((x) => hanger(x, 0.15)),
      ...[-5.7, 5.7].map((x) => box(yellow, [x, 4.22, 0], [0.44, 0.26, 2.43])),
    ],
    [...frame, ...seats, ...[-2.55, 2.55].map((x) => hanger(x, 0.23))],
  ];
}

const sandbox = [
  box("#c0a385", [0, 0.23, 0], [10, 0.46, 8.3]),
  ...[-4.3, 4.3].map((z) => box(red, [0, 0.54, z], [10.6, 1.08, 0.6])),
  ...[-5, 5].map((x) => box(blue, [x, 0.54, 0], [0.6, 1.08, 8.02])),
];

function entry(
  name: string,
  category: Nature | Yard,
  group: PropDefinition["group"],
  footprint: PropDefinition["footprint"],
  lods: PropDefinition["lods"],
): PropDefinition {
  return { id: `core:prop/${name}`, category, group, footprint, lods };
}

export const PROP_CATALOG: readonly PropDefinition[] = [
  entry(
    "tree_oak",
    "tree",
    "nature",
    [2, 2],
    treeCrown(
      trunk(15, 3),
      leaf,
      [0, 18, 0],
      [14, 16, 13],
      [
        beam(bark, [0, 6, 0], [4, 15, 1], 1.25),
        leafCluster(lightLeaf, [3.8, 20.5, 1], [6.8, 9.5, 7]),
        leafCluster(olive, [-4.25, 14.5, -1], [5.7, 8.5, 6.6]),
      ],
    ),
  ),
  entry(
    "tree_birch",
    "tree",
    "nature",
    [2, 2],
    treeCrown(
      trunk(23, 1.8, birchBark),
      lightLeaf,
      [0.55, 23.5, 0],
      [7, 15, 6.4],
      [
        beam(birchBark, [0, 7, 0], [-2.9, 18, -0.8], 0.63),
        leafCluster(olive, [-2.9, 20, -0.8], [5.5, 10.5, 5.6]),
        box(slate, [0, 4.8, 0.56], [0.65, 0.25, 0.5]),
        box(slate, [0.5, 9.8, 0.16], [0.4, 0.3, 0.5]),
      ],
    ),
  ),
  entry(
    "tree_poplar",
    "tree",
    "nature",
    [1, 1],
    treeCrown(
      trunk(16, 1.8),
      leaf,
      [0, 19.5, 0],
      [5.7, 24, 5.2],
      [
        leafCluster(lightLeaf, [0.9, 18.5, 0.5], [4.5, 14.8, 4.5]),
        leafCluster(olive, [-1.65, 12.5, -0.75], [3.7, 9, 3.6]),
      ],
    ),
  ),
  entry("tree_spruce", "tree", "nature", [2, 2], spruce()),
  entry(
    "tree_pine",
    "tree",
    "nature",
    [2, 2],
    treeCrown(
      trunk(22, 2.3),
      deepGreen,
      [0, 23, 0],
      [13.5, 7, 12],
      [
        beam(bark, [0, 10, 0], [-4.6, 19.2, 0.6], 1.1),
        leafCluster(leaf, [-4.6, 19.8, 1.05], [5.8, 5.2, 6]),
        leafCluster(olive, [2.0, 25.8, -1.15], [6.1, 3.7, 5.6]),
      ],
    ),
  ),
  entry(
    "shrub_round",
    "shrub",
    "nature",
    [1, 1],
    [
      [
        facet(leaf, [0, 2.05, 0], [4.9, 4.1, 4.3]),
        facet(lightLeaf, [-1.65, 1.38, 0.1], [2.9, 2.76, 2.8]),
      ],
      [facet(leaf, [-0.25, 2.05, 0], [5.6, 4.1, 4.3], true)],
    ],
  ),
  entry(
    "shrub_hedge",
    "shrub",
    "nature",
    [2, 1],
    [
      [-4, 0, 4].map((x) => facet(deepGreen, [x, 2.15, 0], [5.6, 4.3, 4.8])),
      [facet(deepGreen, [0, 2.15, 0], [13.6, 4.3, 4.8], true)],
    ],
  ),
  entry(
    "shrub_blossom",
    "shrub",
    "nature",
    [1, 1],
    [
      [
        facet(olive, [0, 2.15, 0], [6.2, 4.3, 5.1]),
        facet(lavender, [1.3, 3.16, 1.35], [2.5, 1.8, 2.3]),
        facet(white, [-1.3, 3.37, 0.15], [1.42, 0.9, 1.45]),
        facet(lavender, [0.75, 3.8, -0.85], [1.35, 1.0, 1.4]),
      ],
      [
        facet(olive, [0, 2.15, 0], [6.2, 4.3, 5.1], true),
        facet(lavender, [0.15, 3.3, 0.7], [3.3, 2.0, 2.9], true),
      ],
    ],
  ),
  entry(
    "grass_tuft",
    "grass",
    "nature",
    [1, 1],
    grasses(lightLeaf, 1.45, 1.38),
  ),
  entry("grass_reeds", "grass", "nature", [1, 1], grasses(leaf, 3.25, 1.05)),
  entry(
    "grass_fern",
    "grass",
    "nature",
    [1, 1],
    [
      [
        ...grasses(deepGreen, 2.25, 2.55)[0],
        facet(lightLeaf, [1.1, 1.25, 0.1], [2.55, 0.54, 0.75]),
        facet(leaf, [-1.2, 1.17, 0.5], [2.7, 0.62, 0.86]),
      ],
      [
        facet(leaf, [0, 1, 0], [5.2, 2, 1.2], true),
        facet(deepGreen, [0, 0.88, 0], [1.2, 1.76, 4.1], true),
      ],
    ],
  ),
  entry(
    "flower_daisy",
    "flower",
    "nature",
    [1, 1],
    flowers(white, yellow, 1.75),
  ),
  entry("flower_poppy", "flower", "nature", [1, 1], flowers(red, steel, 2.2)),
  entry(
    "flower_lavender",
    "flower",
    "nature",
    [1, 1],
    flowers(lavender, white, 2.45, true),
  ),
  entry(
    "boulder_glacial",
    "boulder",
    "nature",
    [1, 1],
    [
      [
        facet(stone, [0, 2.15, 0], [6.2, 4.3, 5.4]),
        facet(olive, [-0.8, 2.9, 1.07], [3.75, 1.38, 2.9]),
      ],
      [facet(stone, [0, 2.15, 0], [6.2, 4.3, 5.4], true)],
    ],
  ),
  entry(
    "boulder_slab",
    "boulder",
    "nature",
    [2, 1],
    [
      [
        facet(slate, [0, 1.25, 0], [12.6, 2.5, 6.7]),
        facet(paleStone, [0.5, 1.69, -0.1], [11.1, 1.7, 5.8]),
      ],
      [facet(slate, [0, 1.65, 0], [12.6, 3.3, 6.7], true)],
    ],
  ),
  entry(
    "boulder_cluster",
    "boulder",
    "nature",
    [1, 1],
    [
      [
        facet(slate, [-1.2, 1.56, 0], [4.1, 3.12, 5]),
        facet(stone, [1.42, 0.91, 1], [3.55, 1.82, 3.4]),
        facet(paleStone, [1.45, 0.62, -1.45], [2.6, 1.24, 2.45]),
      ],
      [
        facet(slate, [-1.2, 1.56, 0], [4.1, 3.12, 5], true),
        facet(stone, [1.29, 0.94, 0.6], [3.7, 1.88, 4.2], true),
      ],
    ],
  ),
  entry("bench_wood", "bench", "yard", [1, 1], bench(false)),
  entry("bench_stone", "bench", "yard", [1, 1], bench(true)),
  entry(
    "bin_street",
    "bin",
    "yard",
    [1, 1],
    [
      [
        prism(steel, [0, 0, 0], 0.4, 0.85, 0.72),
        prism(slate, [0, 0.35, 0], 2.35, 1.13, 1.65, 8),
        prism(steel, [0, 2.56, 0], 0.27, 1.76, 1.76, 8),
        box(steel, [0, 2.12, 0.68], [0.86, 0.33, 0.18]),
      ],
      [
        prism(slate, [0, 0, 0], 2.7, 1.05, 1.65, 5),
        box(steel, [0, 2.46, 0.55], [0.95, 0.39, 0.26]),
      ],
    ],
  ),
  entry(
    "bin_wheelie",
    "bin",
    "yard",
    [1, 1],
    [
      [
        ...wheelie,
        box(steel, [0, 2.84, -0.96], [1.42, 0.2, 0.27]),
        ...[-0.72, 0.72].map((x) =>
          box(slate, [x, 0.26, -0.55], [0.24, 0.52, 0.49]),
        ),
      ],
      wheelie,
    ],
  ),
  entry(
    "bin_dumpster",
    "bin",
    "yard",
    [1, 1],
    [
      [
        ...dumpster,
        ...[-2.24, -1.13, 0, 1.13, 2.24].map((x) =>
          beam(slate, [x, 3.52, -1.35], [x, 3.02, 1.29], 0.27, 0.16),
        ),
        box(binGreen, [0, 2.18, 1.62], [6.65, 0.26, 0.3]),
        ...[-2.5, 2.5].map((x) =>
          box(steel, [x, 0.26, 1.1], [0.52, 0.52, 0.5]),
        ),
      ],
      dumpster,
    ],
  ),
  entry(
    "utility_substation",
    "utility",
    "yard",
    [2, 2],
    [
      [
        ...substation,
        ...[-2.73, 2.73].map((x) =>
          box(blue, [x, 3.36, 4.11], [5.17, 5.62, 0.28]),
        ),
        box(blue, [5.92, 3.37, 0.2], [0.24, 4.82, 4.75]),
        ...[0, 1, 2, 3].map((row) =>
          box(steel, [6.06, 2.66 + row * 0.48, 0], [0.17, 0.14, 3.6]),
        ),
        ...[-2.73, 2.73].map((x) =>
          box(yellow, [x, 3.9, 4.29], [1.1, 1.1, 0.15]),
        ),
        box(steel, [0, 3.02, 4.29], [0.64, 0.31, 0.28]),
      ],
      [
        ...substation,
        box(blue, [0, 3.36, 4.11], [10.65, 5.62, 0.28]),
        box(yellow, [0, 3.8, 4.29], [1.7, 1.1, 0.16]),
      ],
    ],
  ),
  entry("playground_slide", "playground", "yard", [1, 2], slide()),
  entry("playground_swings", "playground", "yard", [2, 1], swings()),
  entry(
    "playground_sandbox",
    "playground",
    "yard",
    [2, 2],
    [
      [
        ...sandbox,
        ...[-4.5, 4.5].flatMap((x) =>
          [-3.84, 3.84].map((z) =>
            box(yellow, [x, 1.09, z], [1.75, 0.22, 1.45]),
          ),
        ),
        facet("#c9b297", [1.07, 0.55, 0.65], [2.1, 0.8, 1.8]),
      ],
      sandbox,
    ],
  ),
  entry(
    "industrial_pipes",
    "industrial",
    "yard",
    [2, 1],
    [
      [
        ...[-4.6, 4.6].map((x) => box(wood, [x, 0.3, 0], [0.8, 0.6, 6.2])),
        ...[-2.05, 0, 2.05].map((z) =>
          beam(slate, [-7, 1.55, z], [7, 1.55, z], 1.9),
        ),
        ...[-1.02, 1.02].map((z) =>
          beam(slate, [-7, 3.35, z], [7, 3.35, z], 1.9),
        ),
      ],
      [
        box(slate, [0, 1.25, 0], [14, 2.5, 6]),
        box(slate, [0, 3.35, 0], [14, 1.7, 4]),
      ],
    ],
  ),
  ...BLENDER_DECORATIONS,
];

export function isBlenderProp(prop: PropDefinition): boolean {
  return prop.lods[0][0]?.shape === "mesh" || isEffectOnlyProp(prop);
}

export function isEffectOnlyProp(prop: PropDefinition): boolean {
  return (
    prop.effect !== undefined &&
    prop.lods[0].length === 0 &&
    prop.lods[1].length === 0
  );
}

export type PropHeading = "n" | "e" | "s" | "w";

const propsById = new Map<string, PropDefinition>();
for (const prop of PROP_CATALOG) {
  if (propsById.has(prop.id))
    throw new Error(`Duplicate prop asset: ${prop.id}`);
  propsById.set(prop.id, prop);
}

export function propCatalogEntry(id: string): PropDefinition | undefined {
  return propsById.get(id);
}

/** `cell` is the minimum corner of the footprint after the heading is applied. */
export function propFootprint(
  prop: PropDefinition,
  heading: PropHeading,
): PropDefinition["footprint"] {
  const [width, depth] = prop.footprint;
  return heading === "e" || heading === "w" ? [depth, width] : prop.footprint;
}
