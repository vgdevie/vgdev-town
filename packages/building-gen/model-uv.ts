import type { PointXYZ } from "./mass.ts";

export const modelDot = (a: PointXYZ, b: PointXYZ) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const modelMinus = (a: PointXYZ, b: PointXYZ): PointXYZ => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];

export const modelCross = (a: PointXYZ, b: PointXYZ): PointXYZ => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export function modelUvFrame(normal: PointXYZ): readonly [PointXYZ, PointXYZ] {
  const [x, y, z] = normal;
  const horizontal = Math.hypot(x, z);
  if (!horizontal)
    return [
      [1, 0, 0],
      [0, 0, 1],
    ];
  const direction = Math.sign(Math.abs(z) >= Math.abs(x) ? z : -x);
  const u: PointXYZ = [
    (direction * z) / horizontal,
    0,
    (-direction * x) / horizontal,
  ];
  const length = Math.hypot(...normal);
  const v: PointXYZ = [
    (-x * y) / (horizontal * length),
    horizontal / length,
    (-z * y) / (horizontal * length),
  ];
  return [u, v];
}

/** Compares the full UV Jacobian, including shear and off-axis rotation. */
export function matchesModelUv(
  local: readonly (readonly number[])[],
  texels: readonly (readonly number[])[],
  tolerance: number,
  allowFlips = false,
): boolean {
  const [a, b, c] = local;
  const du = b[0] - a[0],
    dv = b[1] - a[1];
  const eu = c[0] - a[0],
    ev = c[1] - a[1];
  const area = du * ev - dv * eu;
  return (
    area !== 0 &&
    [0, 1].every((axis) => {
      const db = texels[1][axis] - texels[0][axis];
      const dc = texels[2][axis] - texels[0][axis];
      const alongU = (db * ev - dc * dv) / area;
      const alongV = (dc * du - db * eu) / area;
      const aligned = axis === 0 ? alongU : alongV;
      const sideways = axis === 0 ? alongV : alongU;
      return (
        Math.hypot((allowFlips ? Math.abs(aligned) : aligned) - 1, sideways) <=
        tolerance
      );
    })
  );
}
