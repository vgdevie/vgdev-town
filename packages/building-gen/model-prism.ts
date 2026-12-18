import { BUILDING_LOD_BUDGETS, GAME_CONSTANTS } from "../shared/constants.ts";
import type { PointXZ, PointXYZ } from "./mass.ts";
import { MeshBuilder } from "./mesh.ts";

type Triangle = readonly [PointXZ, PointXZ, PointXZ];

const turn = (a: PointXZ, b: PointXZ, c: PointXZ): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

const twiceArea = (points: readonly PointXZ[]): number =>
  points.reduce(
    (area, point, i) =>
      area + turn(points[0], point, points[(i + 1) % points.length]),
    0,
  );

function intersects(a: PointXZ, b: PointXZ, c: PointXZ, d: PointXZ) {
  return (
    [0, 1].every(
      (i) =>
        Math.max(Math.min(a[i], b[i]), Math.min(c[i], d[i])) <=
        Math.min(Math.max(a[i], b[i]), Math.max(c[i], d[i])),
    ) &&
    turn(a, b, c) * turn(a, b, d) <= 0 &&
    turn(c, d, a) * turn(c, d, b) <= 0
  );
}

function isSimple(points: readonly PointXZ[]) {
  return points.every((a, i) =>
    points.every(
      (c, j) =>
        j <= i + 1 ||
        (i === 0 && j === points.length - 1) ||
        !intersects(a, points[i + 1], c, points[(j + 1) % points.length]),
    ),
  );
}

function triangulate(outline: readonly PointXZ[]): Triangle[] {
  const points = [...outline];
  const triangles: Triangle[] = [];
  while (points.length > 3) {
    const ear = points.findIndex((b, i) => {
      const a = points.at(i - 1)!;
      const c = points[(i + 1) % points.length];
      return (
        turn(a, b, c) > 0 &&
        !points.some(
          (p) =>
            p !== a &&
            p !== b &&
            p !== c &&
            turn(a, b, p) >= 0 &&
            turn(b, c, p) >= 0 &&
            turn(c, a, p) >= 0,
        )
      );
    });
    if (ear < 0) throw new Error("Cannot triangulate LOD2 mass outline.");
    triangles.push([
      points.at(ear - 1)!,
      points[ear],
      points[(ear + 1) % points.length],
    ]);
    points.splice(ear, 1);
  }
  triangles.push([points[0], points[1], points[2]]);
  return triangles;
}

export function modelMassOutline(mass: {
  bbox_m: readonly [number, number, number, number];
  polygon_m?: readonly PointXZ[];
}): PointXZ[] {
  const [x, z, width, depth] = mass.bbox_m;
  return (
    mass.polygon_m ?? [
      [x, z],
      [x + width, z],
      [x + width, z + depth],
      [x, z + depth],
    ]
  ).map(([px, pz]) => [
    Math.round(px / GAME_CONSTANTS.grid.metersPerPixel),
    Math.round(pz / GAME_CONSTANTS.grid.metersPerPixel),
  ]);
}

export function simplifyModelOutline(input: readonly PointXZ[]): PointXZ[] {
  const signedArea = twiceArea(input);
  if (
    !signedArea ||
    new Set(input.map((point) => point.join(","))).size !== input.length ||
    !isSimple(input)
  )
    throw new Error("Grid snapping produced an invalid LOD2 mass outline.");
  const area = Math.abs(signedArea);
  const { lod2MaxPolygonVertices: max, lod2PolygonAreaTolerance: tolerance } =
    BUILDING_LOD_BUDGETS;
  const seen = new Set<string>();
  const search = (points: PointXZ[]): PointXZ[] | undefined => {
    const collinear = points.findIndex(
      (b, i) =>
        turn(points.at(i - 1)!, b, points[(i + 1) % points.length]) === 0,
    );
    if (collinear >= 0) return search(points.filter((_, i) => i !== collinear));
    if (
      points.length <= max &&
      Math.abs(twiceArea(points) - area) <= area * tolerance
    )
      return points;
    if (points.length <= 3) return;
    const key = points.join(";");
    if (seen.has(key)) return;
    seen.add(key);
    const candidates = points
      .map((_, i) => points.filter((_, j) => i !== j))
      .map((outline) => ({
        outline,
        delta: Math.abs(twiceArea(outline) - area),
      }))
      .sort((a, b) => a.delta - b.delta);
    for (const { outline } of candidates) {
      if (twiceArea(outline) <= 0 || !isSimple(outline)) continue;
      const result = search(outline);
      if (result) return result;
    }
  };
  const result = search(signedArea > 0 ? [...input] : [...input].reverse());
  if (!result)
    throw new Error(
      `Cannot simplify LOD2 mass outline to ${max} vertices within ${tolerance * 100}% area.`,
    );
  return result;
}

export interface ModelPrism {
  readonly outline: readonly PointXZ[];
  readonly height: number;
}

export function meanModelRoofHeight(
  outline: readonly PointXZ[],
  faces: readonly (readonly PointXYZ[])[],
) {
  const plan = ([x, , z]: PointXYZ): PointXZ => [x, z];
  let area = 0;
  let height = 0;
  const winding = twiceArea(outline);
  // Clip SHAPE roofs in plan before integrating their heights. A triangle
  // may straddle several masses, even when its centroid belongs to only one.
  for (const massTriangle of triangulate(
    winding > 0 ? outline : [...outline].reverse(),
  )) {
    for (const face of faces) {
      let clipped = face;
      for (const [i, a] of massTriangle.entries()) {
        const b = massTriangle[(i + 1) % massTriangle.length];
        const next: PointXYZ[] = [];
        for (const [j, p] of clipped.entries()) {
          const q = clipped[(j + 1) % clipped.length];
          const dp = turn(a, b, plan(p));
          const dq = turn(a, b, plan(q));
          if (dp >= 0) next.push(p);
          if (dp < 0 !== dq < 0) {
            const t = dp / (dp - dq);
            next.push([
              p[0] + t * (q[0] - p[0]),
              p[1] + t * (q[1] - p[1]),
              p[2] + t * (q[2] - p[2]),
            ]);
          }
        }
        clipped = next;
      }
      for (let i = 1; i + 1 < clipped.length; i++) {
        const [a, b, c] = [clipped[0], clipped[i], clipped[i + 1]];
        const weight = Math.abs(turn(plan(a), plan(b), plan(c)));
        area += weight;
        height += (weight * (a[1] + b[1] + c[1])) / 3;
      }
    }
  }
  if (!area)
    throw new Error("A model mass has no roof surface for its LOD2 prism.");
  return Math.round(height / area);
}

export function addModelPrism(
  mesh: MeshBuilder,
  { outline, height }: ModelPrism,
) {
  const at = ([x, z]: PointXZ, y: number): PointXYZ => [x, y, z];
  for (const [a, b, c] of triangulate(outline)) {
    mesh.addTriangle(at(a, height), at(b, height), at(c, height), [0, 1, 0]);
    mesh.addTriangle(at(a, 0), at(b, 0), at(c, 0), [0, -1, 0]);
  }
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length];
    mesh.addQuad(at(a, 0), at(a, height), at(b, height), at(b, 0), [
      b[1] - a[1],
      0,
      a[0] - b[0],
    ]);
  }
}
