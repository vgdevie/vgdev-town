/** Client-side construction of new buildings: body footprint, slab, scaffold and tower crane. */
// spec: 16#стройка
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { setInfoRole } from "./info-white";
import { createSurfaceGrainTexture } from "./surface-grain";

const CONSTRUCTION = GAME_CONSTANTS.buildingConstruction;

/** Highest up-facing surface of the building body over each pixel cell of the footprint. */
export interface BuildingFootprint {
  columns: number;
  rows: number;
  cell: number;
  tops: Float32Array;
  /** Highest point of the body, metres above the base. */
  height: number;
}

/** Outward side of a footprint boundary, merged along straight runs. */
export interface FootprintEdge {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  nx: number;
  nz: number;
}

export function rasterizeFootprint(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  footprint: BuildingFootprint,
): void {
  const { columns, rows, cell, tops } = footprint;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    const ax = positions[a];
    const ay = positions[a + 1];
    const az = positions[a + 2];
    const ux = positions[b] - ax;
    const uy = positions[b + 1] - ay;
    const uz = positions[b + 2] - az;
    const vx = positions[c] - ax;
    const vy = positions[c + 1] - ay;
    const vz = positions[c + 2] - az;
    const top = Math.max(ay, ay + uy, ay + vy);
    if (top > footprint.height) footprint.height = top;
    const area = ux * vz - uz * vx;
    const normalY = uz * vx - ux * vz;
    const normalLength = Math.hypot(uy * vz - uz * vy, normalY, ux * vy - uy * vx);
    // Walls carry no footprint area; only roofs and ledges are rasterized.
    if (normalLength === 0 || Math.abs(normalY) < normalLength * 0.2) continue;
    const minColumn = Math.max(
      0,
      Math.floor(Math.min(ax, ax + ux, ax + vx) / cell),
    );
    const maxColumn = Math.min(
      columns - 1,
      Math.floor(Math.max(ax, ax + ux, ax + vx) / cell),
    );
    const minRow = Math.max(
      0,
      Math.floor(Math.min(az, az + uz, az + vz) / cell),
    );
    const maxRow = Math.min(
      rows - 1,
      Math.floor(Math.max(az, az + uz, az + vz) / cell),
    );
    for (let row = minRow; row <= maxRow; row++) {
      const pz = (row + 0.5) * cell - az;
      for (let column = minColumn; column <= maxColumn; column++) {
        const px = (column + 0.5) * cell - ax;
        const s = (px * vz - pz * vx) / area;
        const t = (ux * pz - uz * px) / area;
        if (s < -1e-6 || t < -1e-6 || s + t > 1 + 1e-6) continue;
        const y = ay + s * uy + t * vy;
        const index = row * columns + column;
        if (y > tops[index]) tops[index] = y;
      }
    }
  }
}

/** Footprint of the body meshes of a loaded model, in footprint-local metres. */
export function buildingFootprint(
  meshes: readonly Mesh[],
  width: number,
  depth: number,
): BuildingFootprint {
  const cell = GAME_CONSTANTS.grid.metersPerPixel;
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(depth / cell);
  const footprint: BuildingFootprint = {
    columns,
    rows,
    cell,
    tops: new Float32Array(columns * rows),
    height: 0,
  };
  const point = new Vector3();
  for (const mesh of meshes) {
    const local = mesh.getVerticesData(VertexBuffer.PositionKind);
    const indices = mesh.getIndices();
    if (!local || !indices) continue;
    mesh.parent?.computeWorldMatrix(true);
    const world = mesh.computeWorldMatrix(true);
    const positions = new Float32Array(local.length);
    for (let i = 0; i < local.length; i += 3) {
      Vector3.TransformCoordinatesFromFloatsToRef(
        local[i],
        local[i + 1],
        local[i + 2],
        world,
        point,
      );
      point.toArray(positions, i);
    }
    rasterizeFootprint(positions, indices, footprint);
  }
  return footprint;
}

/** Cells whose body still rises above `height`. */
export function footprintMask(
  { tops }: BuildingFootprint,
  height: number,
): Uint8Array {
  const mask = new Uint8Array(tops.length);
  for (let i = 0; i < tops.length; i++) mask[i] = tops[i] > height ? 1 : 0;
  return mask;
}

/** Greedy cover of the mask by cell rectangles `[x0, z0, x1, z1]`. */
export function maskRects(
  mask: Uint8Array,
  columns: number,
  rows: number,
): [number, number, number, number][] {
  const rects: [number, number, number, number][] = [];
  const used = new Uint8Array(mask.length);
  const free = (column: number, row: number) =>
    mask[row * columns + column] === 1 && used[row * columns + column] === 0;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      if (!free(column, row)) continue;
      let right = column + 1;
      while (right < columns && free(right, row)) right++;
      let bottom = row + 1;
      grow: while (bottom < rows) {
        for (let x = column; x < right; x++) if (!free(x, bottom)) break grow;
        bottom++;
      }
      for (let z = row; z < bottom; z++)
        used.fill(1, z * columns + column, z * columns + right);
      rects.push([column, row, right, bottom]);
    }
  }
  return rects;
}

export function maskEdges(
  mask: Uint8Array,
  columns: number,
  rows: number,
): FootprintEdge[] {
  const at = (x: number, z: number) =>
    x >= 0 && z >= 0 && x < columns && z < rows && mask[z * columns + x] === 1;
  const edges: FootprintEdge[] = [];
  for (const side of [-1, 1]) {
    // Horizontal sides (normal along z), then vertical ones (normal along x).
    for (const alongX of [true, false]) {
      const lines = alongX ? rows : columns;
      const length = alongX ? columns : rows;
      for (let line = 0; line < lines; line++) {
        let start = -1;
        for (let i = 0; i <= length; i++) {
          const x = alongX ? i : line;
          const z = alongX ? line : i;
          const boundary =
            i < length &&
            at(x, z) &&
            !at(alongX ? x : x + side, alongX ? z + side : z);
          if (boundary && start < 0) start = i;
          if (!boundary && start >= 0) {
            const offset = line + (side > 0 ? 1 : 0);
            edges.push(
              alongX
                ? { x0: start, z0: offset, x1: i, z1: offset, nx: 0, nz: side }
                : { x0: offset, z0: start, x1: offset, z1: i, nx: side, nz: 0 },
            );
            start = -1;
          }
        }
      }
    }
  }
  return edges;
}

/** Vertex arrays of the construction meshes; faces are drawn from both sides. */
class Builder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly indices: number[] = [];

  constructor(private readonly uvMeters: number) {}

  /** Quad `a b c d` going around; UVs follow `u = a→b`, `v = a→d` in metres. */
  quad(
    a: Vector3,
    b: Vector3,
    c: Vector3,
    d: Vector3,
    normal: Vector3,
  ): void {
    const base = this.positions.length / 3;
    const u = Vector3.Distance(a, b) / this.uvMeters;
    const v = Vector3.Distance(a, d) / this.uvMeters;
    for (const point of [a, b, c, d]) {
      this.positions.push(point.x, point.y, point.z);
      this.normals.push(normal.x, normal.y, normal.z);
    }
    this.uvs.push(0, 0, u, 0, u, v, 0, v);
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  box(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    bottom = false,
  ): void {
    const p = (x: number, y: number, z: number) => new Vector3(x, y, z);
    this.quad(
      p(x0, y1, z0),
      p(x1, y1, z0),
      p(x1, y1, z1),
      p(x0, y1, z1),
      Vector3.Up(),
    );
    if (bottom)
      this.quad(
        p(x0, y0, z0),
        p(x1, y0, z0),
        p(x1, y0, z1),
        p(x0, y0, z1),
        Vector3.Down(),
      );
    for (const [ax, az, bx, bz, nx, nz] of [
      [x0, z0, x1, z0, 0, -1],
      [x1, z0, x1, z1, 1, 0],
      [x1, z1, x0, z1, 0, 1],
      [x0, z1, x0, z0, -1, 0],
    ]) {
      this.quad(
        p(ax, y0, az),
        p(bx, y0, bz),
        p(bx, y1, bz),
        p(ax, y1, az),
        p(nx, 0, nz),
      );
    }
  }

  /** Thin flat brace from `a` to `b` on a vertical face with the given normal. */
  brace(a: Vector3, b: Vector3, width: number, normal: Vector3): void {
    const side = Vector3.Cross(b.subtract(a), normal)
      .normalize()
      .scaleInPlace(width / 2);
    this.quad(
      a.subtract(side),
      a.add(side),
      b.add(side),
      b.subtract(side),
      normal,
    );
  }

  get empty(): boolean {
    return this.indices.length === 0;
  }

  data(): VertexData {
    const data = new VertexData();
    data.positions = this.positions;
    data.normals = this.normals;
    data.uvs = this.uvs;
    data.indices = this.indices;
    return data;
  }
}

function netTexture(scene: Scene): RawTexture {
  const size = CONSTRUCTION.netTexturePixels;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const knot = (x + y) % 4 === 0 || (x - y + size) % 4 === 0;
      const value = (x * 5 + y * 3) % 7 === 0 ? 210 : 255;
      pixels.set([value, value, value, knot ? 255 : 0], (y * size + x) * 4);
    }
  }
  const texture = RawTexture.CreateRGBATexture(
    pixels,
    size,
    size,
    scene,
    false,
    false,
    Texture.NEAREST_SAMPLINGMODE,
  );
  texture.name = "construction-net";
  texture.hasAlpha = true;
  texture.wrapU = Texture.WRAP_ADDRESSMODE;
  texture.wrapV = Texture.WRAP_ADDRESSMODE;
  return texture;
}

const grainMeters =
  GAME_CONSTANTS.grid.texturePixelsPerTile * GAME_CONSTANTS.grid.metersPerPixel;

/** Materials and crane templates shared by all construction sites of a layer. */
export class ConstructionKit {
  readonly concrete: StandardMaterial;
  readonly wood: StandardMaterial;
  readonly net: StandardMaterial;
  readonly steel: StandardMaterial;
  private readonly textures: Texture[] = [];
  private mast?: Mesh;
  private jib?: Mesh;

  constructor(
    readonly scene: Scene,
    private readonly layerMask: number,
    attachFog?: (material: StandardMaterial) => void,
  ) {
    const grain = createSurfaceGrainTexture(scene, "gravel");
    const net = netTexture(scene);
    this.textures.push(grain, net);
    const material = (name: string, color: string, texture: Texture) => {
      const result = new StandardMaterial(`construction-${name}`, scene);
      result.diffuseTexture = texture;
      result.diffuseColor = Color3.FromHexString(color);
      result.specularColor.setAll(0);
      result.backFaceCulling = false;
      setInfoRole(result, "building");
      attachFog?.(result);
      return result;
    };
    this.concrete = material("concrete", "#b9b6ad", grain);
    this.wood = material("scaffold", "#a9793f", grain);
    this.steel = material("crane", "#e8b52a", grain);
    this.net = material("net", "#6fa35a", net);
    this.net.transparencyMode = Material.MATERIAL_ALPHATEST;
    this.net.useAlphaFromDiffuseTexture = true;
  }

  mesh(
    name: string,
    material: StandardMaterial,
    parent: TransformNode | null,
  ): Mesh {
    const mesh = new Mesh(name, this.scene);
    mesh.material = material;
    mesh.parent = parent;
    mesh.isPickable = false;
    mesh.receiveShadows = true;
    mesh.layerMask |= this.layerMask;
    return mesh;
  }

  /** One lattice section of the crane mast; sites stack instances of it. */
  mastSection(name: string): InstancedMesh {
    if (!this.mast) {
      const w = CONSTRUCTION.craneMastWidthMeters / 2;
      const h = CONSTRUCTION.craneMastSegmentMeters;
      const beam = CONSTRUCTION.beamMeters;
      const builder = new Builder(grainMeters);
      for (const x of [-w, w]) {
        for (const z of [-w, w]) {
          builder.box(x - beam, 0, z - beam, x + beam, h, z + beam);
        }
      }
      for (const [ax, az, bx, bz] of [
        [-w, -w, w, -w],
        [w, -w, w, w],
        [w, w, -w, w],
        [-w, w, -w, -w],
      ]) {
        const normal = new Vector3(bz - az, 0, ax - bx).normalize();
        builder.brace(
          new Vector3(ax, 0, az),
          new Vector3(bx, h, bz),
          beam,
          normal,
        );
        builder.brace(
          new Vector3(ax, h, az),
          new Vector3(bx, h, bz),
          beam * 2,
          normal,
        );
      }
      this.mast = this.template("construction-mast", builder);
    }
    const section = this.mast.createInstance(name);
    section.isPickable = false;
    section.layerMask |= this.layerMask;
    return section;
  }

  /** Jib with counter-jib, counterweight, cab and hook; origin at the mast top. */
  jibInstance(name: string): InstancedMesh {
    if (!this.jib) {
      const length = CONSTRUCTION.craneJibMeters;
      const back = length / 3;
      const beam = CONSTRUCTION.beamMeters;
      const w = CONSTRUCTION.craneMastWidthMeters / 2;
      const builder = new Builder(grainMeters);
      for (const [y, z] of [
        [0, -w / 2],
        [0, w / 2],
        [1.25, 0],
      ]) {
        builder.box(-back, y, z - beam, length, y + 2 * beam, z + beam, true);
      }
      for (let x = -back; x < length - 1; x += 1.25) {
        for (const z of [-w / 2, w / 2]) {
          builder.brace(
            new Vector3(x, 0, z),
            new Vector3(x + 0.625, 1.25, 0),
            beam,
            new Vector3(0, 0, Math.sign(z)),
          );
          builder.brace(
            new Vector3(x + 0.625, 1.25, 0),
            new Vector3(x + 1.25, 0, z),
            beam,
            new Vector3(0, 0, Math.sign(z)),
          );
        }
      }
      builder.box(-back, -1.25, -w, -back + 2.5, 0, w, true); // counterweight
      builder.box(0.3, -1.6, -w, 0.3 + 1.6, 0, w / 4, true); // cab
      const hook = length * 0.7;
      builder.box(
        hook - beam / 2,
        -CONSTRUCTION.craneClearanceMeters + 1,
        -beam / 2,
        hook + beam / 2,
        0,
        beam / 2,
      );
      builder.box(
        hook - 0.3,
        -CONSTRUCTION.craneClearanceMeters + 0.5,
        -0.3,
        hook + 0.3,
        -CONSTRUCTION.craneClearanceMeters + 1,
        0.3,
        true,
      );
      this.jib = this.template("construction-jib", builder);
    }
    const jib = this.jib.createInstance(name);
    jib.isPickable = false;
    jib.layerMask |= this.layerMask;
    return jib;
  }

  private template(name: string, builder: Builder): Mesh {
    const mesh = this.mesh(name, this.steel, null);
    builder.data().applyToMesh(mesh);
    // Only instances are drawn.
    mesh.isVisible = false;
    return mesh;
  }

  dispose(): void {
    this.mast?.dispose(false, false);
    this.jib?.dispose(false, false);
    for (const material of [this.concrete, this.wood, this.net, this.steel])
      material.dispose();
    for (const texture of this.textures) texture.dispose();
  }
}

interface LevelData {
  slab?: VertexData;
  wood?: VertexData;
  net?: VertexData;
}

function levelData(footprint: BuildingFootprint, level: number): LevelData {
  const { columns, rows, cell } = footprint;
  const mask = footprintMask(footprint, level * CONSTRUCTION.bandMeters);
  const slab = new Builder(grainMeters);
  const wood = new Builder(grainMeters);
  const net = new Builder(CONSTRUCTION.netCellMeters);
  const thickness = CONSTRUCTION.slabThicknessMeters;
  const overhang = CONSTRUCTION.slabOverhangMeters;
  // Slightly above the cut, so the wall tops never z-fight with the slab.
  const top = 0.02;
  for (const [x0, z0, x1, z1] of maskRects(mask, columns, rows)) {
    const p = (x: number, z: number) => new Vector3(x * cell, top, z * cell);
    slab.quad(p(x0, z0), p(x1, z0), p(x1, z1), p(x0, z1), Vector3.Up());
  }
  const offset = CONSTRUCTION.scaffoldOffsetMeters;
  const beam = CONSTRUCTION.beamMeters;
  const bottom = -CONSTRUCTION.scaffoldBeltMeters;
  const rise = CONSTRUCTION.scaffoldRiseMeters;
  for (const edge of maskEdges(mask, columns, rows)) {
    const normal = new Vector3(edge.nx, 0, edge.nz);
    const along = new Vector3(Math.abs(edge.nz), 0, Math.abs(edge.nx));
    const start = new Vector3(edge.x0 * cell, 0, edge.z0 * cell);
    const length = (edge.x1 - edge.x0 + (edge.z1 - edge.z0)) * cell;
    const point = (distance: number, out: number, y: number) =>
      start
        .add(along.scale(distance))
        .addInPlace(normal.scale(out))
        .addInPlaceFromFloats(0, y, 0);
    slab.quad(
      point(0, overhang, -thickness),
      point(length, overhang, -thickness),
      point(length, overhang, top),
      point(0, overhang, top),
      normal,
    );
    slab.quad(
      point(0, 0, top),
      point(length, 0, top),
      point(length, overhang, top),
      point(0, overhang, top),
      Vector3.Up(),
    );
    const count = Math.max(
      1,
      Math.round(length / CONSTRUCTION.scaffoldPostSpacingMeters),
    );
    for (let i = 0; i <= count; i++) {
      const center = point((length * i) / count, offset, 0);
      wood.box(
        center.x - beam / 2,
        bottom,
        center.z - beam / 2,
        center.x + beam / 2,
        rise,
        center.z + beam / 2,
      );
    }
    for (const y of [-thickness, bottom / 2, bottom]) {
      const a = point(-offset, overhang, y);
      const b = point(length + offset, offset + beam, y + beam);
      wood.box(
        Math.min(a.x, b.x),
        y,
        Math.min(a.z, b.z),
        Math.max(a.x, b.x),
        y + beam,
        Math.max(a.z, b.z),
        true,
      );
    }
    const outer = offset + beam;
    net.quad(
      point(-offset, outer, bottom),
      point(length + offset, outer, bottom),
      point(length + offset, outer, rise),
      point(-offset, outer, rise),
      normal,
    );
  }
  return {
    slab: slab.empty ? undefined : slab.data(),
    wood: wood.empty ? undefined : wood.data(),
    net: net.empty ? undefined : net.data(),
  };
}

const levels = new WeakMap<BuildingFootprint, Map<number, LevelData>>();

/** Construction pieces of one building, in footprint-local coordinates. */
export class ConstructionSite {
  /** Positioned like the building anchor; the caller owns its transform. */
  readonly root: TransformNode;
  /** The slab; it casts the shadow of the unfinished body. */
  readonly slab: Mesh;
  private readonly scaffold: Mesh;
  private readonly net: Mesh;
  private readonly lift: TransformNode;
  private readonly crane?: {
    root: TransformNode;
    sections: InstancedMesh[];
    jib: InstancedMesh;
  };
  private level = -1;
  private detailed = true;

  constructor(
    private readonly kit: ConstructionKit,
    private readonly name: string,
    private readonly footprint: BuildingFootprint,
    width: number,
    depth: number,
    private readonly phase: number,
  ) {
    this.root = new TransformNode(`${name}-construction`, kit.scene);
    const local = new TransformNode(`${name}-construction-local`, kit.scene);
    local.parent = this.root;
    local.position.set(-width / 2, 0, -depth / 2);
    this.lift = new TransformNode(`${name}-construction-lift`, kit.scene);
    this.lift.parent = local;
    this.slab = kit.mesh(`${name}-slab`, kit.concrete, this.lift);
    this.scaffold = kit.mesh(`${name}-scaffold`, kit.wood, this.lift);
    this.net = kit.mesh(`${name}-net`, kit.net, this.lift);
    if (footprint.height >= CONSTRUCTION.craneMinHeightMeters) {
      const root = new TransformNode(`${name}-crane`, kit.scene);
      root.parent = local;
      const inset = CONSTRUCTION.craneMastWidthMeters;
      root.position.set(width - inset, 0, depth - inset);
      const jib = kit.jibInstance(`${name}-jib`);
      jib.parent = root;
      this.crane = { root, sections: [], jib };
    }
  }

  get hasCrane(): boolean {
    return this.crane !== undefined;
  }

  /** Moves the slab, scaffold and crane to the cut at `height` above the base. */
  update(height: number, timeMs: number): void {
    const level = Math.floor(height / CONSTRUCTION.bandMeters);
    if (level !== this.level) {
      this.level = level;
      this.rebuild(level);
    }
    this.lift.position.y = height;
    const crane = this.crane;
    if (!crane) return;
    const segment = CONSTRUCTION.craneMastSegmentMeters;
    const count = Math.ceil(
      (height + CONSTRUCTION.craneClearanceMeters) / segment,
    );
    while (crane.sections.length < count) {
      const section = this.kit.mastSection(
        `${this.name}-mast-${crane.sections.length}`,
      );
      section.parent = crane.root;
      section.position.y = crane.sections.length * segment;
      section.setEnabled(this.detailed);
      crane.sections.push(section);
    }
    crane.jib.position.y = crane.sections.length * segment;
    crane.jib.rotation.y =
      this.phase +
      (timeMs / CONSTRUCTION.craneRotationPeriodMs) * Math.PI * 2;
  }

  /** Far views keep only the slab. */
  setDetailed(detailed: boolean): void {
    this.detailed = detailed;
    this.scaffold.setEnabled(detailed);
    this.net.setEnabled(detailed);
    this.crane?.root.setEnabled(detailed);
  }

  private rebuild(level: number): void {
    let cache = levels.get(this.footprint);
    if (!cache) levels.set(this.footprint, (cache = new Map()));
    let data = cache.get(level);
    if (!data) cache.set(level, (data = levelData(this.footprint, level)));
    for (const [mesh, vertices] of [
      [this.slab, data.slab],
      [this.scaffold, data.wood],
      [this.net, data.net],
    ] as const) {
      vertices?.applyToMesh(mesh);
      mesh.isVisible = vertices !== undefined;
    }
  }

  dispose(): void {
    this.root.dispose(false, false);
  }
}
