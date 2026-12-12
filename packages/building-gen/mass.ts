export type PointXZ = readonly [x: number, z: number];
export type PointXYZ = readonly [x: number, y: number, z: number];
export type Wall = readonly [PointXYZ, PointXYZ, PointXYZ, PointXYZ];

export interface MassDimensions {
  readonly rect_px: readonly [
    x: number,
    z: number,
    width: number,
    depth: number,
  ];
  readonly shape?: "box" | "cyl8" | "cyl12";
  readonly floors: number;
  readonly floor_height_px: number;
  readonly ground_floor_height_px?: number;
  readonly setback_px?: number;
}

const diagonal = Math.SQRT1_2;
const cos30 = Math.sqrt(3) / 2;
const outlines = {
  box: [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ],
  cyl8: [
    [-diagonal, -diagonal],
    [0, -1],
    [diagonal, -diagonal],
    [1, 0],
    [diagonal, diagonal],
    [0, 1],
    [-diagonal, diagonal],
    [-1, 0],
  ],
  cyl12: [
    [-0.5, -cos30],
    [0, -1],
    [0.5, -cos30],
    [cos30, -0.5],
    [1, 0],
    [cos30, 0.5],
    [0.5, cos30],
    [0, 1],
    [-0.5, cos30],
    [-cos30, 0.5],
    [-1, 0],
    [-cos30, -0.5],
  ],
} as const satisfies Record<
  NonNullable<MassDimensions["shape"]>,
  readonly PointXZ[]
>;

/** Builds the footprint and exterior wall quads for an already validated mass. */
export function buildMassShell(mass: MassDimensions): {
  outline: PointXZ[];
  topOutline: PointXZ[];
  eaveHeightPx: number;
  walls: Wall[];
} {
  const [x, z, width, depth] = mass.rect_px;
  const outline = outlines[mass.shape ?? "box"].map(([u, v]): PointXZ => [
    x + Math.round(((1 + u) * width) / 2),
    z + Math.round(((1 + v) * depth) / 2),
  ]);
  const setback = mass.setback_px ?? 0;
  const topOutline = outline.map(([pointX, pointZ]): PointXZ => [
    x + setback + Math.round(((pointX - x) * (width - 2 * setback)) / width),
    z + setback + Math.round(((pointZ - z) * (depth - 2 * setback)) / depth),
  ]);
  const eaveHeightPx =
    (mass.ground_floor_height_px ?? mass.floor_height_px) +
    (mass.floors - 1) * mass.floor_height_px;
  const walls = outline.map(([x0, z0], index): Wall => {
    const [x1, z1] = outline[(index + 1) % outline.length];
    const [topX0, topZ0] = topOutline[index];
    const [topX1, topZ1] = topOutline[(index + 1) % outline.length];
    return [
      [x0, 0, z0],
      [topX0, eaveHeightPx, topZ0],
      [topX1, eaveHeightPx, topZ1],
      [x1, 0, z1],
    ];
  });
  return { outline, topOutline, eaveHeightPx, walls };
}
