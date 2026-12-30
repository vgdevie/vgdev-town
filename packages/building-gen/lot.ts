import {
  isEffectOnlyProp,
  propCatalogEntry,
  propFootprint,
} from "../../assets/props/catalog.mts";
import { GAME_CONSTANTS } from "../shared/constants.ts";
import { MeshBuilder } from "./mesh.ts";
import type { MeshData } from "./mesh.ts";
import type {
  BuildingDescription,
  BuildingMass,
  BuildingSocket,
  LotParking,
  ParkingVehicleClass,
} from "./description.ts";
import { buildMassShell, type PointXZ, type PointXYZ } from "./mass.ts";

export type Side = "n" | "e" | "s" | "w";

export interface LotTreeOutput {
  readonly id: string;
  readonly pos_px: PointXYZ;
}

export interface LotCatalogPropOutput {
  readonly id: string;
  readonly asset: string;
  readonly pos_px: PointXYZ;
  readonly heading: Side;
}

export interface ParkingStall {
  readonly pos_px: PointXYZ;
  /** Side the vehicle nose points to; vehicles park nose away from the aisle. */
  readonly heading: Side;
}

export interface LotParkingOutput {
  readonly id: string;
  readonly vehicle_class: ParkingVehicleClass;
  readonly occupancy: number;
  readonly stalls: readonly ParkingStall[];
}

export interface LotProps {
  readonly trees: readonly LotTreeOutput[];
  readonly parking: readonly LotParkingOutput[];
  readonly props?: readonly LotCatalogPropOutput[];
}

export interface ParkedVehicle {
  readonly parking: string;
  readonly stall: number;
  readonly model: string;
  /** Picks the body color; independent of the model choice. */
  readonly paintSeed: number;
  readonly pos_px: PointXYZ;
  readonly heading: Side;
}

export const LOT_MARKING_MATERIAL = "lot_marking";
const MARKING = -1;
const opposite: Record<Side, Side> = { n: "s", s: "n", e: "w", w: "e" };
const vehicleModels = Object.fromEntries(
  Object.entries(GAME_CONSTANTS.traffic.vehicleRender.parkedShapes).map(
    ([vehicleClass, shares]) => [vehicleClass, Object.entries(shares)],
  ),
) as unknown as Record<
  ParkingVehicleClass,
  readonly (readonly [string, number])[]
>;

/** Picks a model by its share; `hash` is uint32. */
function pickModel(
  models: readonly (readonly [string, number])[],
  hash: number,
): string {
  let sample =
    (hash / 0x100000000) *
    models.reduce((total, [, weight]) => total + weight, 0);
  for (const [model, weight] of models) {
    sample -= weight;
    if (sample < 0) return model;
  }
  return models[models.length - 1]![0];
}

export function assetLotProps(description: BuildingDescription) {
  type Far = "silhouette" | "lod1_instances" | null;
  const entries = new Map<string, Far>();
  for (const prop of description.lot?.props ?? []) {
    if (prop.kind === "tree") {
      entries.set("tree", "silhouette");
    } else if (prop.kind === "parking") {
      for (const [model] of vehicleModels[prop.vehicle_class]) {
        entries.set(model, "lod1_instances");
      }
    } else if (prop.kind === "prop") {
      const entry = propCatalogEntry(prop.asset);
      if (entry && isEffectOnlyProp(entry)) continue;
      entries.set(prop.asset, entry?.lods[1].length ? "silhouette" : null);
    }
  }
  for (const { prop } of description.sockets) {
    if (!prop) continue;
    const entry = propCatalogEntry(prop.asset);
    if (entry?.roof && isEffectOnlyProp(entry)) continue;
    entries.set(
      prop.asset,
      entry?.roof && entry.lods[1].length ? "silhouette" : null,
    );
  }
  return Array.from(entries, ([prop, far]) => ({ prop, far }));
}

function cellPixels(): number {
  return (
    GAME_CONSTANTS.grid.texturePixelsPerTile /
    GAME_CONSTANTS.building.lotCellsPerTile
  );
}

/** Area of the intersection of a simple roof polygon and an axis-aligned mount. */
function roofIntersectionArea(
  outline: readonly PointXZ[],
  rect: readonly number[],
): number {
  let polygon: readonly PointXZ[] = outline;
  const [x, z, w, d] = rect;
  for (const [axis, limit, sign] of [
    [0, x, 1],
    [0, x + w, -1],
    [1, z, 1],
    [1, z + d, -1],
  ] as const) {
    const clipped: PointXZ[] = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i],
        b = polygon[(i + 1) % polygon.length];
      const insideA = sign * (a[axis] - limit) >= 0;
      const insideB = sign * (b[axis] - limit) >= 0;
      if (insideA) clipped.push(a);
      if (insideA !== insideB) {
        const t = (limit - a[axis]) / (b[axis] - a[axis]);
        clipped.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      }
    }
    polygon = clipped;
  }
  return (
    Math.abs(
      polygon.reduce((sum, p, i) => {
        const next = polygon[(i + 1) % polygon.length];
        return sum + p[0] * next[1] - next[0] * p[1];
      }, 0),
    ) / 2
  );
}

function roofContainsPoint(
  outline: readonly PointXZ[],
  point: PointXZ,
): boolean {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[j],
      b = outline[i];
    const cross =
      (point[0] - a[0]) * (b[1] - a[1]) - (point[1] - a[1]) * (b[0] - a[0]);
    if (
      Math.abs(cross) < 1e-9 &&
      point[0] >= Math.min(a[0], b[0]) &&
      point[0] <= Math.max(a[0], b[0]) &&
      point[1] >= Math.min(a[1], b[1]) &&
      point[1] <= Math.max(a[1], b[1])
    )
      return true;
    if (
      a[1] > point[1] !== b[1] > point[1] &&
      point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]
    )
      inside = !inside;
  }
  return inside;
}

export function roofPropPlacement(
  socket: BuildingSocket,
  mass: BuildingMass,
  modelHeight?: number,
  modelOutline?: readonly PointXZ[],
) {
  const mount = socket.prop;
  if (!mount) throw new Error(`Socket ${socket.id} has no prop`);
  const asset = propCatalogEntry(mount.asset);
  if (
    !asset?.roof ||
    socket.on !== "roof" ||
    mass.roof.type !== "flat" ||
    (mass.shape && mass.shape !== "box")
  ) {
    throw new RangeError(
      `Socket ${socket.id} requires a roof prop and a flat rectangular roof`,
    );
  }
  const [x, z, width, depth] = mass.rect_px;
  const inset = mass.setback_px ?? 0;
  const [px, pz] = mount.at_px ?? [x + width / 2, z + depth / 2];
  const heading = mount.heading ?? "n";
  const effectOnly = isEffectOnlyProp(asset);
  if (mount.height_px !== undefined && !effectOnly) {
    throw new RangeError(
      `Socket ${socket.id}: height_px is only allowed on geometry-free effects`,
    );
  }
  const [w, d] = (effectOnly ? [0, 0] : propFootprint(asset, heading)).map(
    (cells) => cells * cellPixels(),
  );
  const rect = [px - w / 2, pz - d / 2, w, d] as const;
  if (
    rect[0] < x + inset ||
    rect[1] < z + inset ||
    px + w / 2 > x + width - inset ||
    pz + d / 2 > z + depth - inset ||
    (modelOutline &&
      (effectOnly
        ? !roofContainsPoint(modelOutline, [px, pz])
        : roofIntersectionArea(modelOutline, rect) < w * d - 1e-7))
  ) {
    throw new RangeError(
      `Prop "${mount.asset}" must fit entirely inside the roof of "${mass.id}"`,
    );
  }
  const prop: LotCatalogPropOutput = {
    id: `roof-${socket.id}`,
    asset: mount.asset,
    pos_px: [
      px,
      (modelHeight ??
        buildMassShell(mass).eaveHeightPx + (mass.roof.parapet_px ?? 0)) +
        (mount.height_px ?? 0),
      pz,
    ],
    heading,
  };
  return { prop, rect };
}

export function parkingStallCells(
  vehicleClass: ParkingVehicleClass,
): readonly [width: number, length: number] {
  const building = GAME_CONSTANTS.building;
  const cells =
    vehicleClass === "car"
      ? building.parkingCarStallCells
      : vehicleClass === "truck"
        ? building.parkingTruckStallCells
        : building.parkingBusStallCells;
  return [cells[0], cells[1]];
}

function parkingLayout(parking: LotParking) {
  const cell = cellPixels();
  const [x, z, width, depth] = parking.cells.map((value) => value * cell);
  const alongZ = parking.aisle === "n" || parking.aisle === "s";
  const [stallWidthCells] = parkingStallCells(parking.vehicle_class);
  const stallWidth = stallWidthCells * cell;
  const count = (alongZ ? width : depth) / stallWidth;
  return { x, z, width, depth, alongZ, stallWidth, count };
}

export function parkingStalls(parking: LotParking): ParkingStall[] {
  const { x, z, width, depth, alongZ, stallWidth, count } =
    parkingLayout(parking);
  const padHeight = GAME_CONSTANTS.building.lotPadHeightPixels;
  const heading = opposite[parking.aisle];
  return Array.from({ length: count }, (_, index) => ({
    pos_px: alongZ
      ? [x + (index + 0.5) * stallWidth, padHeight, z + depth / 2]
      : [x + width / 2, padHeight, z + (index + 0.5) * stallWidth],
    heading,
  }));
}

function paintParkingMarkings(
  grid: Int32Array,
  lotWidth: number,
  parking: LotParking,
): void {
  const { x, z, width, depth, alongZ, stallWidth, count } =
    parkingLayout(parking);
  const line = GAME_CONSTANTS.building.parkingMarkingWidthPixels;
  const paint = (px: number, pz: number, w: number, d: number) => {
    for (let row = pz; row < pz + d; row += 1) {
      grid.fill(MARKING, row * lotWidth + px, row * lotWidth + px + w);
    }
  };
  for (let index = 0; index <= count; index += 1) {
    const offset = Math.min(
      index * stallWidth,
      (alongZ ? width : depth) - line,
    );
    if (alongZ) paint(x + offset, z, line, depth);
    else paint(x, z + offset, width, line);
  }
  switch (parking.aisle) {
    case "s":
      paint(x, z + depth - line, width, line);
      break;
    case "n":
      paint(x, z, width, line);
      break;
    case "w":
      paint(x + width - line, z, line, depth);
      break;
    case "e":
      paint(x, z, line, depth);
      break;
  }
}

/** Builds the 1 px lot pad: one mesh per surface material plus parking markings. */
export function buildLotMeshes(
  description: BuildingDescription,
  outlines?: readonly (readonly PointXZ[])[],
): MeshData[] {
  const lot = description.lot;
  if (!lot) return [];
  const tilePixels = GAME_CONSTANTS.grid.texturePixelsPerTile;
  const width = description.footprint_tiles[0] * tilePixels;
  const depth = description.footprint_tiles[1] * tilePixels;
  const height = GAME_CONSTANTS.building.lotPadHeightPixels;
  const materials = [lot.ground];
  const materialIndex = (material: string) => {
    const existing = materials.indexOf(material);
    if (existing >= 0) return existing;
    materials.push(material);
    return materials.length - 1;
  };
  const grid = new Int32Array(width * depth);
  for (const surface of lot.surfaces) {
    const index = materialIndex(surface.material);
    const [sx, sz, sw, sd] = surface.rect_px;
    for (let row = sz; row < sz + sd; row += 1) {
      grid.fill(index, row * width + sx, row * width + sx + sw);
    }
  }
  const paving = materialIndex("paving");
  const margin = GAME_CONSTANTS.building.lotApronPixels;
  // Expand each inside span in both axes, including concave footprints.
  for (const points of outlines ??
    description.masses.map((mass) => buildMassShell(mass).outline)) {
    for (let row = 0; row < depth; row++) {
      const z = row + 0.5;
      const crossings: number[] = [];
      points.forEach(([ax, az], i) => {
        const [bx, bz] = points[(i + 1) % points.length];
        if (az > z !== bz > z)
          crossings.push(ax + ((z - az) * (bx - ax)) / (bz - az));
      });
      crossings.sort((a, b) => a - b);
      for (let i = 0; i < crossings.length; i += 2) {
        const left = Math.max(0, Math.floor(crossings[i]) - margin);
        const right = Math.min(width, Math.ceil(crossings[i + 1]) + margin);
        for (
          let r = Math.max(0, row - margin);
          r <= Math.min(depth - 1, row + margin);
          r++
        ) {
          grid.fill(paving, r * width + left, r * width + right);
        }
      }
    }
  }
  for (const prop of lot.props) {
    if (prop.kind === "parking") paintParkingMarkings(grid, width, prop);
  }

  const builders = new Map<number, MeshBuilder>();
  const builder = (value: number) => {
    let mesh = builders.get(value);
    if (!mesh) {
      mesh = new MeshBuilder(
        value === MARKING ? LOT_MARKING_MATERIAL : `lot_${materials[value]}`,
      );
      builders.set(value, mesh);
    }
    return mesh;
  };
  const consumed = new Uint8Array(width * depth);
  for (let row = 0; row < depth; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const start = row * width + column;
      const value = grid[start];
      if (consumed[start]) continue;
      let runWidth = 1;
      while (
        column + runWidth < width &&
        grid[start + runWidth] === value &&
        !consumed[start + runWidth]
      ) {
        runWidth += 1;
      }
      let runDepth = 1;
      extend: while (row + runDepth < depth) {
        const next = (row + runDepth) * width + column;
        for (let offset = 0; offset < runWidth; offset += 1) {
          if (grid[next + offset] !== value || consumed[next + offset]) {
            break extend;
          }
        }
        runDepth += 1;
      }
      for (let dz = 0; dz < runDepth; dz += 1) {
        consumed.fill(
          1,
          (row + dz) * width + column,
          (row + dz) * width + column + runWidth,
        );
      }
      const x0 = column;
      const x1 = column + runWidth;
      const z0 = row;
      const z1 = row + runDepth;
      builder(value).addQuad(
        [x0, height, z0],
        [x1, height, z0],
        [x1, height, z1],
        [x0, height, z1],
        [0, 1, 0],
      );
    }
  }
  const edges = builder(0);
  edges.addQuad(
    [0, 0, 0],
    [width, 0, 0],
    [width, height, 0],
    [0, height, 0],
    [0, 0, -1],
  );
  edges.addQuad(
    [0, 0, depth],
    [width, 0, depth],
    [width, height, depth],
    [0, height, depth],
    [0, 0, 1],
  );
  edges.addQuad(
    [0, 0, 0],
    [0, 0, depth],
    [0, height, depth],
    [0, height, 0],
    [-1, 0, 0],
  );
  edges.addQuad(
    [width, 0, 0],
    [width, 0, depth],
    [width, height, depth],
    [width, height, 0],
    [1, 0, 0],
  );
  return [...builders.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, mesh]) => mesh.finish());
}

export function buildLotProps(description: BuildingDescription): LotProps {
  const lot = description.lot;
  if (!lot) return { trees: [], parking: [] };
  const cell = cellPixels();
  const padHeight = GAME_CONSTANTS.building.lotPadHeightPixels;
  const trees: LotTreeOutput[] = [];
  const parking: LotParkingOutput[] = [];
  const props: LotCatalogPropOutput[] = [];
  for (const prop of lot.props) {
    if (prop.kind === "tree") {
      trees.push({
        id: prop.id,
        pos_px: [
          (prop.cell[0] + 0.5) * cell,
          padHeight,
          (prop.cell[1] + 0.5) * cell,
        ],
      });
    } else if (prop.kind === "prop") {
      const entry = propCatalogEntry(prop.asset);
      if (!entry) throw new Error(`Unknown lot prop asset: ${prop.asset}`);
      const heading = prop.heading ?? "n";
      const [width, depth] = propFootprint(entry, heading);
      props.push({
        id: prop.id,
        asset: prop.asset,
        heading,
        pos_px: [
          (prop.cell[0] + width / 2) * cell,
          padHeight,
          (prop.cell[1] + depth / 2) * cell,
        ],
      });
    } else {
      parking.push({
        id: prop.id,
        vehicle_class: prop.vehicle_class,
        occupancy:
          prop.occupancy ?? GAME_CONSTANTS.building.defaultParkingOccupancy,
        stalls: parkingStalls(prop),
      });
    }
  }
  return props.length ? { trees, parking, props } : { trees, parking };
}

function mix(value: number): number {
  let hash = value >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** Seed of a placed building's lot fill, derived from the world seed and placement origin. */
export function parkingSeed(
  worldSeed: number,
  originX: number,
  originZ: number,
): number {
  const [multiplierX, multiplierZ] =
    GAME_CONSTANTS.building.parkingHashMultipliers;
  return mix(
    (worldSeed ^
      Math.imul(originX, multiplierX) ^
      Math.imul(originZ, multiplierZ) ^
      GAME_CONSTANTS.building.parkingSeedSalt) >>>
      0,
  );
}

/** Deterministically fills parking stalls; the result depends only on the lot and seed. */
export function fillParking(
  parkings: readonly LotParkingOutput[],
  seed: number,
): ParkedVehicle[] {
  const parked: ParkedVehicle[] = [];
  const [multiplierX, multiplierZ] =
    GAME_CONSTANTS.building.parkingHashMultipliers;
  for (const [parkingIndex, parking] of parkings.entries()) {
    const models = vehicleModels[parking.vehicle_class];
    for (const [stall, place] of parking.stalls.entries()) {
      const hash = mix(
        seed ^
          Math.imul(parkingIndex + 1, multiplierX) ^
          Math.imul(stall + 1, multiplierZ),
      );
      if ((hash & 0xffff) / 0x10000 >= parking.occupancy) continue;
      parked.push({
        parking: parking.id,
        stall,
        model: pickModel(models, mix(hash)),
        paintSeed: mix(~hash),
        pos_px: place.pos_px,
        heading: place.heading,
      });
    }
  }
  return parked;
}
