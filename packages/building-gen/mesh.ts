import { GAME_CONSTANTS } from "../shared/constants.ts";

import type { PointXYZ } from "./mass.ts";

export interface MeshData {
  readonly name: string;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly uvs?: Float32Array;
  readonly colors?: Float32Array;
}

type Vector = readonly [number, number, number];

const subtract = (a: PointXYZ, b: PointXYZ): Vector => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];

const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export class MeshBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly indices: number[] = [];
  private readonly uvs: number[] = [];
  private hasUvs = false;
  private readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  addTriangle(
    a: PointXYZ,
    b: PointXYZ,
    c: PointXYZ,
    facing: Vector,
    uvs?: readonly [
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
    ],
  ): void {
    const winding = cross(subtract(b, a), subtract(c, a));
    if (winding.every((component) => Math.abs(component) < 1e-8)) return;
    if (
      winding.reduce(
        (sum, component, axis) => sum + component * facing[axis],
        0,
      ) < 0
    ) {
      [b, c] = [c, b];
      if (uvs) uvs = [uvs[0], uvs[2], uvs[1]];
    }

    const scale = GAME_CONSTANTS.grid.metersPerPixel;
    // Description X east / Z north becomes glTF (-X, Z): Babylon's glTF
    // handedness conversion then puts east on +X and north on +Z.
    const converted: PointXYZ[] = [a, b, c].map(([x, y, z]): PointXYZ => [
      -Math.round(x) * scale,
      Math.round(y) * scale,
      Math.round(z) * scale,
    ]);
    const normal = cross(
      subtract(converted[2], converted[0]),
      subtract(converted[1], converted[0]),
    );
    const magnitude = Math.hypot(...normal);
    if (magnitude < 1e-8) return;
    const unitNormal = normal.map((component) => component / magnitude);
    const vertexOrder = [0, 2, 1] as const;
    for (const vertexIndex of vertexOrder) {
      const point = converted[vertexIndex];
      this.positions.push(...point);
      this.normals.push(...unitNormal);
      this.indices.push(this.indices.length);
      this.uvs.push(...(uvs?.[vertexIndex] ?? [0, 0]));
    }
    this.hasUvs ||= uvs !== undefined;
  }

  addQuad(
    a: PointXYZ,
    b: PointXYZ,
    c: PointXYZ,
    d: PointXYZ,
    facing: Vector,
    uvs?: readonly [
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
    ],
  ): void {
    this.addTriangle(
      a,
      b,
      c,
      facing,
      uvs ? [uvs[0], uvs[1], uvs[2]] : undefined,
    );
    this.addTriangle(
      a,
      c,
      d,
      facing,
      uvs ? [uvs[0], uvs[2], uvs[3]] : undefined,
    );
  }

  addConvexPolygon(points: readonly PointXYZ[], facing: Vector): void {
    if (points.length < 3) return;
    for (let index = 1; index < points.length - 1; index += 1) {
      this.addTriangle(points[0], points[index], points[index + 1], facing);
    }
  }

  finish(): MeshData {
    return {
      name: this.name,
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      indices: new Uint32Array(this.indices),
      ...(this.hasUvs ? { uvs: new Float32Array(this.uvs) } : {}),
    };
  }
}

export function mergeMeshData(
  name: string,
  meshes: readonly MeshData[],
): MeshData {
  const hasUvs = meshes.some((mesh) => mesh.uvs !== undefined);
  const hasColors = meshes.some((mesh) => mesh.colors !== undefined);
  if (
    meshes.some((mesh) => (mesh.uvs !== undefined) !== hasUvs) ||
    meshes.some((mesh) => (mesh.colors !== undefined) !== hasColors)
  ) {
    throw new Error("Cannot merge meshes with inconsistent vertex attributes");
  }
  const vertexCount = meshes.reduce(
    (sum, mesh) => sum + mesh.positions.length / 3,
    0,
  );
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(
    meshes.reduce((sum, mesh) => sum + mesh.indices.length, 0),
  );
  const uvs = hasUvs ? new Float32Array(vertexCount * 2) : undefined;
  const colors = hasColors ? new Float32Array(vertexCount * 4) : undefined;
  let vertexOffset = 0;
  let indexOffset = 0;
  for (const mesh of meshes) {
    positions.set(mesh.positions, vertexOffset * 3);
    normals.set(mesh.normals, vertexOffset * 3);
    if (uvs && mesh.uvs) uvs.set(mesh.uvs, vertexOffset * 2);
    if (colors && mesh.colors) colors.set(mesh.colors, vertexOffset * 4);
    for (let index = 0; index < mesh.indices.length; index += 1) {
      indices[indexOffset + index] = mesh.indices[index] + vertexOffset;
    }
    vertexOffset += mesh.positions.length / 3;
    indexOffset += mesh.indices.length;
  }
  return {
    name,
    positions,
    normals,
    indices,
    ...(uvs ? { uvs } : {}),
    ...(colors ? { colors } : {}),
  };
}

export function wallFacing(
  a: readonly [number, number],
  b: readonly [number, number],
): Vector {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  return [dz, 0, -dx];
}

export function addBox(
  mesh: MeshBuilder,
  bounds: readonly [number, number, number, number, number, number],
): void {
  const [minX, minY, minZ, maxX, maxY, maxZ] = bounds;
  const p = (x: number, y: number, z: number): PointXYZ => [x, y, z];
  mesh.addQuad(
    p(minX, minY, minZ),
    p(minX, minY, maxZ),
    p(maxX, minY, maxZ),
    p(maxX, minY, minZ),
    [0, -1, 0],
  );
  mesh.addQuad(
    p(minX, maxY, minZ),
    p(maxX, maxY, minZ),
    p(maxX, maxY, maxZ),
    p(minX, maxY, maxZ),
    [0, 1, 0],
  );
  mesh.addQuad(
    p(minX, minY, minZ),
    p(maxX, minY, minZ),
    p(maxX, maxY, minZ),
    p(minX, maxY, minZ),
    [0, 0, -1],
  );
  mesh.addQuad(
    p(minX, minY, maxZ),
    p(minX, maxY, maxZ),
    p(maxX, maxY, maxZ),
    p(maxX, minY, maxZ),
    [0, 0, 1],
  );
  mesh.addQuad(
    p(minX, minY, minZ),
    p(minX, maxY, minZ),
    p(minX, maxY, maxZ),
    p(minX, minY, maxZ),
    [-1, 0, 0],
  );
  mesh.addQuad(
    p(maxX, minY, minZ),
    p(maxX, minY, maxZ),
    p(maxX, maxY, maxZ),
    p(maxX, maxY, minZ),
    [1, 0, 0],
  );
}
