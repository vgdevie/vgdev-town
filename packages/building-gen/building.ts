import { GAME_CONSTANTS } from "../shared/constants.ts";
import { nearestPaletteIndex } from "../shared/color.ts";
import { addBox, MeshBuilder, mergeMeshData, wallFacing } from "./mesh.ts";
import { addModelPrism } from "./model-prism.ts";
import type { ModelPrism } from "./model-prism.ts";
import type { MeshData } from "./mesh.ts";
import type {
  BuildingDescription,
  BuildingMass,
  BuildingSocket,
  Facade,
} from "./description.ts";
import type { FacadeAtlas, FacadeEvidence, FacadeRegion } from "./facades.ts";
import { buildMassShell } from "./mass.ts";
import type { PointXZ, PointXYZ } from "./mass.ts";
import { buildRoofMesh, maximumRoofRise } from "./roof.ts";
import { buildLotMeshes, buildLotProps, roofPropPlacement } from "./lot.ts";
import { lotSurfaceKind } from "./lot-surface.ts";
import { massFacade, resolveMassFacade } from "./pattern.ts";
import type { LotCatalogPropOutput, LotProps } from "./lot.ts";

export interface BuildingLod {
  readonly name: "LOD0" | "LOD1" | "LOD2";
  readonly meshes: readonly MeshData[];
}

export interface BuildingGeometry {
  readonly lods: readonly BuildingLod[];
  readonly sockets: readonly {
    readonly id: string;
    readonly pos_px: PointXYZ;
    readonly tags: readonly string[];
  }[];
  readonly lot: LotProps;
  readonly size_px: readonly [width: number, height: number, depth: number];
}

const facadeSides = ["n", "e", "s", "w"] as const;
type FacadeSide = (typeof facadeSides)[number];
type Vec2 = readonly [number, number];

function lerpOutline(
  bottom: readonly PointXZ[],
  top: readonly PointXZ[],
  amount: number,
): PointXZ[] {
  return bottom.map(([x, z], index) => [
    Math.round(x + (top[index][0] - x) * amount),
    Math.round(z + (top[index][1] - z) * amount),
  ]);
}

function facadeUv(
  point: PointXYZ,
  side: FacadeSide,
  mass: BuildingMass,
  region: FacadeRegion,
  atlas: FacadeAtlas,
): readonly [number, number] {
  const [x, z, width, depth] = mass.rect_px;
  // Image left-to-right as seen by a viewer facing the wall.
  const horizontal =
    side === "s"
      ? point[0] - x
      : side === "n"
        ? x + width - point[0]
        : side === "e"
          ? point[2] - z
          : z + depth - point[2];
  const u =
    (region.x + Math.max(0, Math.min(region.width, horizontal))) / atlas.width;
  const imageY =
    region.y + region.height - Math.max(0, Math.min(region.height, point[1]));
  // glTF texture coordinates start at the top-left corner of the image.
  return [u, imageY / atlas.height];
}

function facadeSideForNormal(facing: readonly number[]): FacadeSide {
  if (Math.abs(facing[0]) > Math.abs(facing[2])) {
    return facing[0] > 0 ? "e" : "w";
  }
  return facing[2] > 0 ? "n" : "s";
}

function buildMassMeshes(
  description: BuildingDescription,
  mass: BuildingMass,
  includeRoof: boolean,
  facadeAtlas?: FacadeAtlas,
): MeshData[] {
  const shell = buildMassShell(mass);
  const plinth = new MeshBuilder(`mass_${mass.id}_plinth`);
  const walls = new MeshBuilder(`mass_${mass.id}_walls`);
  const regions = new Map(
    facadeAtlas?.regions
      .filter((region) => region.mass === mass.id)
      .map((region) => [region.facade, region]),
  );
  const plinthHeight = Math.min(10, shell.eaveHeightPx);
  const plinthTop = lerpOutline(
    shell.outline,
    shell.topOutline,
    shell.eaveHeightPx === 0 ? 1 : plinthHeight / shell.eaveHeightPx,
  );
  for (let index = 0; index < shell.outline.length; index += 1) {
    const next = (index + 1) % shell.outline.length;
    const [x0, z0] = shell.outline[index];
    const [x1, z1] = shell.outline[next];
    const [mx0, mz0] = plinthTop[index];
    const [mx1, mz1] = plinthTop[next];
    const [tx0, tz0] = shell.topOutline[index];
    const [tx1, tz1] = shell.topOutline[next];
    const facing = wallFacing([x0, z0], [x1, z1]);
    const side = facadeSideForNormal(facing);
    const facade = resolveMassFacade(description, mass, side).facade;
    const region = regions.get(side);
    const groundFloor = facade.ground_floor;
    const recess = groundFloor?.recess_px ?? 0;
    if (recess > 0) {
      const normal = normalize([facing[0], facing[2]]);
      const groundHeight = mass.ground_floor_height_px ?? mass.floor_height_px;
      const splitHeight = groundHeight - (groundFloor?.belt_height_px ?? 0);
      const split = lerpOutline(
        shell.outline,
        shell.topOutline,
        splitHeight / shell.eaveHeightPx,
      );
      const inset = (point: PointXZ): PointXZ => [
        point[0] - normal[0] * recess,
        point[1] - normal[1] * recess,
      ];
      const insetBase0 = inset(shell.outline[index]);
      const insetBase1 = inset(shell.outline[next]);
      const insetSplit0 = inset(split[index]);
      const insetSplit1 = inset(split[next]);
      const outerSplit0 = split[index];
      const outerSplit1 = split[next];
      const lowerPlinthHeight = Math.min(plinthHeight, splitHeight);
      const insetPlinth = lerpOutline(
        shell.outline,
        shell.topOutline,
        lowerPlinthHeight / shell.eaveHeightPx,
      );
      const insetPlinth0 = inset(insetPlinth[index]);
      const insetPlinth1 = inset(insetPlinth[next]);
      const uv = (point: PointXYZ) =>
        region && facadeAtlas
          ? facadeUv(point, side, mass, region, facadeAtlas)
          : undefined;
      const quadUv = (
        points: readonly [PointXYZ, PointXYZ, PointXYZ, PointXYZ],
      ):
        | readonly [
            readonly [number, number],
            readonly [number, number],
            readonly [number, number],
            readonly [number, number],
          ]
        | undefined =>
        region && facadeAtlas
          ? [uv(points[0])!, uv(points[1])!, uv(points[2])!, uv(points[3])!]
          : undefined;
      plinth.addQuad(
        [insetBase0[0], 0, insetBase0[1]],
        [insetBase1[0], 0, insetBase1[1]],
        [insetPlinth1[0], lowerPlinthHeight, insetPlinth1[1]],
        [insetPlinth0[0], lowerPlinthHeight, insetPlinth0[1]],
        facing,
        quadUv([
          [insetBase0[0], 0, insetBase0[1]],
          [insetBase1[0], 0, insetBase1[1]],
          [insetPlinth1[0], lowerPlinthHeight, insetPlinth1[1]],
          [insetPlinth0[0], lowerPlinthHeight, insetPlinth0[1]],
        ]),
      );
      if (splitHeight > lowerPlinthHeight) {
        walls.addQuad(
          [insetPlinth0[0], lowerPlinthHeight, insetPlinth0[1]],
          [insetPlinth1[0], lowerPlinthHeight, insetPlinth1[1]],
          [insetSplit1[0], splitHeight, insetSplit1[1]],
          [insetSplit0[0], splitHeight, insetSplit0[1]],
          facing,
          quadUv([
            [insetPlinth0[0], lowerPlinthHeight, insetPlinth0[1]],
            [insetPlinth1[0], lowerPlinthHeight, insetPlinth1[1]],
            [insetSplit1[0], splitHeight, insetSplit1[1]],
            [insetSplit0[0], splitHeight, insetSplit0[1]],
          ]),
        );
      }
      walls.addQuad(
        [outerSplit0[0], splitHeight, outerSplit0[1]],
        [outerSplit1[0], splitHeight, outerSplit1[1]],
        [tx1, shell.eaveHeightPx, tz1],
        [tx0, shell.eaveHeightPx, tz0],
        facing,
        quadUv([
          [outerSplit0[0], splitHeight, outerSplit0[1]],
          [outerSplit1[0], splitHeight, outerSplit1[1]],
          [tx1, shell.eaveHeightPx, tz1],
          [tx0, shell.eaveHeightPx, tz0],
        ]),
      );
      walls.addQuad(
        [insetSplit0[0], splitHeight, insetSplit0[1]],
        [insetSplit1[0], splitHeight, insetSplit1[1]],
        [outerSplit1[0], splitHeight, outerSplit1[1]],
        [outerSplit0[0], splitHeight, outerSplit0[1]],
        [0, 1, 0],
        quadUv([
          [insetSplit0[0], splitHeight, insetSplit0[1]],
          [insetSplit1[0], splitHeight, insetSplit1[1]],
          [outerSplit1[0], splitHeight, outerSplit1[1]],
          [outerSplit0[0], splitHeight, outerSplit0[1]],
        ]),
      );
      const tangent = normalize([x1 - x0, z1 - z0]);
      walls.addQuad(
        [x0, 0, z0],
        [insetBase0[0], 0, insetBase0[1]],
        [insetSplit0[0], splitHeight, insetSplit0[1]],
        [outerSplit0[0], splitHeight, outerSplit0[1]],
        [-tangent[0], 0, -tangent[1]],
        quadUv([
          [x0, 0, z0],
          [insetBase0[0], 0, insetBase0[1]],
          [insetSplit0[0], splitHeight, insetSplit0[1]],
          [outerSplit0[0], splitHeight, outerSplit0[1]],
        ]),
      );
      walls.addQuad(
        [x1, 0, z1],
        [outerSplit1[0], splitHeight, outerSplit1[1]],
        [insetSplit1[0], splitHeight, insetSplit1[1]],
        [insetBase1[0], 0, insetBase1[1]],
        [tangent[0], 0, tangent[1]],
        quadUv([
          [x1, 0, z1],
          [outerSplit1[0], splitHeight, outerSplit1[1]],
          [insetSplit1[0], splitHeight, insetSplit1[1]],
          [insetBase1[0], 0, insetBase1[1]],
        ]),
      );
      continue;
    }
    plinth.addQuad(
      [x0, 0, z0],
      [x1, 0, z1],
      [mx1, plinthHeight, mz1],
      [mx0, plinthHeight, mz0],
      facing,
      region && facadeAtlas
        ? [
            facadeUv([x0, 0, z0], side, mass, region, facadeAtlas),
            facadeUv([x1, 0, z1], side, mass, region, facadeAtlas),
            facadeUv([mx1, plinthHeight, mz1], side, mass, region, facadeAtlas),
            facadeUv([mx0, plinthHeight, mz0], side, mass, region, facadeAtlas),
          ]
        : undefined,
    );
    if (shell.eaveHeightPx > plinthHeight) {
      walls.addQuad(
        [mx0, plinthHeight, mz0],
        [mx1, plinthHeight, mz1],
        [tx1, shell.eaveHeightPx, tz1],
        [tx0, shell.eaveHeightPx, tz0],
        facing,
        region && facadeAtlas
          ? [
              facadeUv(
                [mx0, plinthHeight, mz0],
                side,
                mass,
                region,
                facadeAtlas,
              ),
              facadeUv(
                [mx1, plinthHeight, mz1],
                side,
                mass,
                region,
                facadeAtlas,
              ),
              facadeUv(
                [tx1, shell.eaveHeightPx, tz1],
                side,
                mass,
                region,
                facadeAtlas,
              ),
              facadeUv(
                [tx0, shell.eaveHeightPx, tz0],
                side,
                mass,
                region,
                facadeAtlas,
              ),
            ]
          : undefined,
      );
    }
  }
  plinth.addConvexPolygon(
    shell.outline.map(([x, z]) => [x, 0, z]),
    [0, -1, 0],
  );
  const result = [plinth.finish(), walls.finish()];
  if (includeRoof) {
    result.push(
      buildRoofMesh(
        `mass_${mass.id}_roof`,
        shell.topOutline,
        shell.eaveHeightPx,
        mass.roof,
      ),
    );
  }
  return result.filter((mesh) => mesh.indices.length > 0);
}

function normalize([x, z]: Vec2): Vec2 {
  const length = Math.hypot(x, z);
  return length === 0 ? [0, 0] : [x / length, z / length];
}

function desiredFacing(side: FacadeSide): Vec2 {
  switch (side) {
    case "n":
      return [0, 1];
    case "e":
      return [1, 0];
    case "s":
      return [0, -1];
    case "w":
      return [-1, 0];
  }
}

function facingEdge(outline: readonly PointXZ[], side: FacadeSide) {
  const target = desiredFacing(side);
  let best:
    | { a: PointXZ; b: PointXZ; normal: Vec2; length: number; score: number }
    | undefined;
  for (let index = 0; index < outline.length; index += 1) {
    const a = outline[index];
    const b = outline[(index + 1) % outline.length];
    const normal = normalize([b[1] - a[1], a[0] - b[0]]);
    const score = normal[0] * target[0] + normal[1] * target[1];
    if (!best || score > best.score) {
      best = {
        a,
        b,
        normal,
        length: Math.hypot(b[0] - a[0], b[1] - a[1]),
        score,
      };
    }
  }
  if (!best) throw new Error("Building mass has no outline edges");
  return best;
}

function addOrientedBox(
  mesh: MeshBuilder,
  start: PointXZ,
  tangent: Vec2,
  normal: Vec2,
  width: number,
  depth: number,
  minY: number,
  maxY: number,
): void {
  const p = (u: number, v: number, y: number): PointXYZ => [
    start[0] + tangent[0] * u + normal[0] * v,
    y,
    start[1] + tangent[1] * u + normal[1] * v,
  ];
  const outward: readonly [number, number, number] = [normal[0], 0, normal[1]];
  mesh.addQuad(
    p(0, 0, minY),
    p(width, 0, minY),
    p(width, depth, minY),
    p(0, depth, minY),
    [0, -1, 0],
  );
  mesh.addQuad(
    p(0, 0, maxY),
    p(0, depth, maxY),
    p(width, depth, maxY),
    p(width, 0, maxY),
    [0, 1, 0],
  );
  mesh.addQuad(
    p(0, 0, minY),
    p(0, 0, maxY),
    p(width, 0, maxY),
    p(width, 0, minY),
    [-normal[0], 0, -normal[1]],
  );
  mesh.addQuad(
    p(0, depth, minY),
    p(width, depth, minY),
    p(width, depth, maxY),
    p(0, depth, maxY),
    outward,
  );
  mesh.addQuad(
    p(0, 0, minY),
    p(0, depth, minY),
    p(0, depth, maxY),
    p(0, 0, maxY),
    [-tangent[0], 0, -tangent[1]],
  );
  mesh.addQuad(
    p(width, 0, minY),
    p(width, 0, maxY),
    p(width, depth, maxY),
    p(width, depth, minY),
    [tangent[0], 0, tangent[1]],
  );
}

function floorHeight(mass: BuildingMass, floor: number): number {
  return (
    (mass.ground_floor_height_px ?? mass.floor_height_px) +
    Math.max(0, floor - 1) * mass.floor_height_px
  );
}

function addFacadeDetails(
  description: BuildingDescription,
  mass: BuildingMass,
  palette: Uint8Array,
  evidence?: FacadeEvidence,
): MeshData[] {
  const mesh = new MeshBuilder(`mass_${mass.id}_details`);
  const pilasterMeshes: MeshData[] = [];
  const shell = buildMassShell(mass);
  for (const side of facadeSides) {
    const facade: Facade = massFacade(description, mass, side);
    const groundFloor = resolveMassFacade(description, mass, side).facade
      .ground_floor;
    const { a, b, normal, length } = facingEdge(shell.topOutline, side);
    const tangent = normalize([b[0] - a[0], b[1] - a[1]]);
    const bayWidth = facade.bay_width_px ?? 10;
    const pilasters = groundFloor?.pilasters;
    if (pilasters) {
      const shellGround = facingEdge(shell.outline, side);
      const groundTangent = normalize([
        shellGround.b[0] - shellGround.a[0],
        shellGround.b[1] - shellGround.a[1],
      ]);
      const groundNormal = shellGround.normal;
      const recess = groundFloor.recess_px ?? 0;
      const beltHeight = groundFloor.belt_height_px ?? 0;
      const groundHeight = mass.ground_floor_height_px ?? mass.floor_height_px;
      const topHeight = groundHeight - beltHeight;
      const columns = new MeshBuilder(
        `mass_${mass.id}_${side}_pilasters_details`,
      );
      for (
        let distance = 0;
        distance + pilasters.width_px <= shellGround.length;
        distance += pilasters.spacing_px
      ) {
        const start: PointXZ = [
          shellGround.a[0] +
            groundTangent[0] * distance -
            groundNormal[0] * recess,
          shellGround.a[1] +
            groundTangent[1] * distance -
            groundNormal[1] * recess,
        ];
        addOrientedBox(
          columns,
          start,
          groundTangent,
          groundNormal,
          pilasters.width_px,
          recess + pilasters.projection_px,
          0,
          topHeight,
        );
      }
      const columnMesh = columns.finish();
      if (columnMesh.indices.length > 0) {
        pilasterMeshes.push(
          colorMesh(columnMesh, () =>
            materialColor(description, pilasters.material, palette, evidence),
          ),
        );
      }
    }
    if (facade.cornice) {
      addOrientedBox(
        mesh,
        [a[0] - tangent[0], a[1] - tangent[1]],
        tangent,
        normal,
        length + 2,
        1,
        shell.eaveHeightPx - 1,
        shell.eaveHeightPx + 1,
      );
    }

    if (facade.balconies) {
      for (const floor of facade.balconies.floors) {
        const y = floorHeight(mass, floor);
        for (const bay of facade.balconies.bays) {
          const center = (bay - 0.5) * bayWidth;
          if (center > length) continue;
          const width = Math.min(bayWidth - 2, length - center + bayWidth / 2);
          const start: PointXZ = [
            a[0] + tangent[0] * (center - width / 2),
            a[1] + tangent[1] * (center - width / 2),
          ];
          addOrientedBox(mesh, start, tangent, normal, width, 3, y, y + 1);
          const railStart: PointXZ = [
            start[0] + tangent[0] * 0.5 + normal[0] * 2,
            start[1] + tangent[1] * 0.5 + normal[1] * 2,
          ];
          addOrientedBox(
            mesh,
            railStart,
            tangent,
            normal,
            width - 1,
            1,
            y + 1,
            y + 2,
          );
        }
      }
    }

    for (const awning of description.details) {
      if (awning.kind !== "awning" || awning.facade !== side) continue;
      if (awning.mass !== undefined && awning.mass !== mass.id) continue;
      // Adjacent bays share one continuous canopy.
      const bays = [...awning.bays].sort((left, right) => left - right);
      for (let index = 0; index < bays.length;) {
        let last = index;
        while (last + 1 < bays.length && bays[last + 1] === bays[last] + 1) {
          last += 1;
        }
        const first = bays[index];
        index = last + 1;
        const center = (first - 0.5) * bayWidth;
        if (center > length) continue;
        const width =
          first === bays[last]
            ? Math.min(bayWidth - 2, length - center + bayWidth / 2)
            : Math.min(
                (bays[last] - first + 1) * bayWidth - 2,
                length - center + bayWidth / 2,
              );
        const from =
          first === bays[last]
            ? center - width / 2
            : center - (bayWidth - 2) / 2;
        const start: PointXZ = [
          a[0] + tangent[0] * from,
          a[1] + tangent[1] * from,
        ];
        const y = floorHeight(mass, awning.floor);
        addOrientedBox(mesh, start, tangent, normal, width, 2, y + 2, y + 3);
      }
    }
  }
  for (const unit of description.details) {
    if (unit.kind !== "roof_unit" || unit.mass !== mass.id) continue;
    if (mass.roof.type !== "flat") {
      throw new Error(`Roof unit on mass ${mass.id} needs a flat roof`);
    }
    const [x, z, width, depth] = unit.rect_px;
    const roofTop = shell.eaveHeightPx;
    addBox(mesh, [
      x,
      roofTop,
      z,
      x + width,
      roofTop + unit.height_px,
      z + depth,
    ]);
  }
  const details = mesh.finish();
  return [...(details.indices.length ? [details] : []), ...pilasterMeshes];
}

function socketPosition(socket: BuildingSocket, mass: BuildingMass): PointXYZ {
  const shell = buildMassShell(mass);
  const xs = shell.topOutline.map(([x]) => x);
  const zs = shell.topOutline.map(([, z]) => z);
  const centerX = (Math.min(...xs) + Math.max(...xs)) / 2;
  const centerZ = (Math.min(...zs) + Math.max(...zs)) / 2;
  const height =
    mass.roof.type === "flat"
      ? shell.eaveHeightPx + (mass.roof.parapet_px ?? 0)
      : shell.eaveHeightPx +
        maximumRoofRise(
          mass.roof,
          Math.max(...xs) - Math.min(...xs),
          Math.max(...zs) - Math.min(...zs),
        );
  switch (socket.on) {
    case "ground":
      return [centerX, 0, centerZ];
    case "roof":
      return [centerX, height, centerZ];
    case "facade_n":
      return [centerX, shell.eaveHeightPx / 2, Math.max(...zs)];
    case "facade_e":
      return [Math.max(...xs), shell.eaveHeightPx / 2, centerZ];
    case "facade_s":
      return [centerX, shell.eaveHeightPx / 2, Math.min(...zs)];
    case "facade_w":
      return [Math.min(...xs), shell.eaveHeightPx / 2, centerZ];
  }
}

type Rgb = readonly [number, number, number];

function paletteColor(palette: Uint8Array, index: number): Rgb {
  const offset = index * 4;
  if (!Number.isInteger(index) || offset + 2 >= palette.length) {
    throw new RangeError(`Palette index is out of range: ${index}`);
  }
  return [palette[offset], palette[offset + 1], palette[offset + 2]];
}

function materialColor(
  description: BuildingDescription,
  material: string,
  palette: Uint8Array,
  evidence?: FacadeEvidence,
): Rgb {
  const color = description.colors[material];
  if (!color) throw new Error(`Unknown building color: ${material}`);
  if (color.palette !== undefined) return paletteColor(palette, color.palette);
  if (color.sample !== undefined) {
    const sample = evidence?.samples?.[color.sample];
    if (!sample) {
      throw new Error(`Building color sample "${color.sample}" is unavailable`);
    }
    return paletteColor(
      palette,
      nearestPaletteIndex(palette, sample.rgb).index,
    );
  }
  throw new Error(`Building color "${material}" has no palette value`);
}

function quantizedAverage(colors: readonly Rgb[], palette: Uint8Array): Rgb {
  if (colors.length === 0) throw new Error("Cannot average an empty color set");
  const average = [0, 0, 0] as [number, number, number];
  for (const color of colors) {
    average[0] += color[0];
    average[1] += color[1];
    average[2] += color[2];
  }
  average[0] = Math.round(average[0] / colors.length);
  average[1] = Math.round(average[1] / colors.length);
  average[2] = Math.round(average[2] / colors.length);
  return paletteColor(palette, nearestPaletteIndex(palette, average).index);
}

function averageMassFacadeColor(
  description: BuildingDescription,
  mass: BuildingMass,
  facadeAtlas: FacadeAtlas | undefined,
  palette: Uint8Array,
  evidence?: FacadeEvidence,
): Rgb {
  if (facadeAtlas) {
    const regions = facadeAtlas.regions.filter(
      (region) => region.mass === mass.id,
    );
    if (regions.length === 0) {
      throw new Error(`Facade atlas has no regions for mass "${mass.id}"`);
    }
    const colors: Rgb[] = [];
    for (const region of regions) {
      for (let y = region.y; y < region.y + region.height; y += 1) {
        for (let x = region.x; x < region.x + region.width; x += 1) {
          const index = facadeAtlas.pixels[y * facadeAtlas.width + x];
          if (index !== 255) colors.push(paletteColor(palette, index));
        }
      }
    }
    return quantizedAverage(colors, palette);
  }

  const [, , width, depth] = mass.rect_px;
  const height = floorHeight(mass, mass.floors);
  const weighted = [0, 0, 0];
  let totalWeight = 0;
  for (const side of facadeSides) {
    const facade = massFacade(description, mass, side);
    if (!facade.material) continue;
    const sideWidth = side === "n" || side === "s" ? width : depth;
    const weight = Math.max(1, sideWidth * height);
    const color = materialColor(
      description,
      facade.material,
      palette,
      evidence,
    );
    totalWeight += weight;
    weighted[0] += color[0] * weight;
    weighted[1] += color[1] * weight;
    weighted[2] += color[2] * weight;
  }
  if (totalWeight === 0) {
    throw new Error(`Mass "${mass.id}" has no colored facade`);
  }
  const average: [number, number, number] = [
    Math.round(weighted[0] / totalWeight),
    Math.round(weighted[1] / totalWeight),
    Math.round(weighted[2] / totalWeight),
  ];
  return paletteColor(palette, nearestPaletteIndex(palette, average).index);
}

function colorMesh(
  mesh: MeshData,
  colorAt: (normal: readonly [number, number, number]) => Rgb,
): MeshData {
  const colors = new Float32Array((mesh.positions.length / 3) * 4);
  for (let index = 0; index < mesh.positions.length; index += 3) {
    const color = colorAt([
      mesh.normals[index],
      mesh.normals[index + 1],
      mesh.normals[index + 2],
    ]);
    const colorIndex = (index / 3) * 4;
    colors[colorIndex] = color[0] / 255;
    colors[colorIndex + 1] = color[1] / 255;
    colors[colorIndex + 2] = color[2] / 255;
    colors[colorIndex + 3] = 1;
  }
  return { ...mesh, colors };
}

function lotColorFor(
  description: BuildingDescription,
  key: string,
  palette: Uint8Array,
  evidence?: FacadeEvidence,
): Rgb {
  return lotSurfaceKind(key) === "paving"
    ? paletteColor(palette, GAME_CONSTANTS.roads.meshSidewalkPaletteIndex)
    : materialColor(description, key, palette, evidence);
}

function averageLotColor(
  description: BuildingDescription,
  meshes: readonly MeshData[],
  palette: Uint8Array,
  evidence?: FacadeEvidence,
): Rgb {
  let totalArea = 0;
  const weighted = [0, 0, 0];
  for (const mesh of meshes) {
    if (mesh.name === "lot_marking") continue;
    const match = /^lot_(.+)$/.exec(mesh.name);
    if (!match) continue;
    const color = lotColorFor(description, match[1], palette, evidence);
    for (let index = 0; index < mesh.indices.length; index += 3) {
      const a = mesh.indices[index] * 3;
      const b = mesh.indices[index + 1] * 3;
      const c = mesh.indices[index + 2] * 3;
      if (mesh.normals[a + 1] < 0.5) continue;
      const area =
        Math.abs(
          (mesh.positions[b] - mesh.positions[a]) *
            (mesh.positions[c + 2] - mesh.positions[a + 2]) -
            (mesh.positions[c] - mesh.positions[a]) *
              (mesh.positions[b + 2] - mesh.positions[a + 2]),
        ) / 2;
      totalArea += area;
      weighted[0] += color[0] * area;
      weighted[1] += color[1] * area;
      weighted[2] += color[2] * area;
    }
  }
  if (totalArea === 0) throw new Error("Lot has no colored surface area");
  return paletteColor(
    palette,
    nearestPaletteIndex(
      palette,
      weighted.map((channel) => Math.round(channel / totalArea)) as [
        number,
        number,
        number,
      ],
    ).index,
  );
}

export function buildBuildingGeometry(
  description: BuildingDescription,
  facadeAtlas: FacadeAtlas | undefined,
  palette: Uint8Array,
  evidence?: FacadeEvidence,
  model?: {
    close: MeshData;
    walls: MeshData;
    roof: MeshData;
    prisms: readonly ModelPrism[];
    outlines?: Parameters<typeof buildLotMeshes>[1];
  },
): BuildingGeometry {
  if (palette.length === 0 || palette.length % 4 !== 0) {
    throw new RangeError("Building geometry requires an RGBA palette");
  }
  const lod0: MeshData[] = model ? [model.close] : [];
  const lod1FacadeParts: MeshData[] = model?.walls.indices.length
    ? [model.walls]
    : [];
  const lod1SurfaceParts: MeshData[] = model?.roof.indices.length
    ? [model.roof]
    : [];
  const lod2Parts: MeshData[] = [];
  let highestPoint = 0;
  for (const [index, mass] of description.masses.entries()) {
    const shell = buildMassShell(mass);
    const xs = shell.topOutline.map(([x]) => x);
    const zs = shell.topOutline.map(([, z]) => z);
    const top =
      shell.eaveHeightPx +
      maximumRoofRise(
        mass.roof,
        Math.max(...xs) - Math.min(...xs),
        Math.max(...zs) - Math.min(...zs),
      );
    if (!model) highestPoint = Math.max(highestPoint, top);
    if (!model) {
      lod0.push(...buildMassMeshes(description, mass, true, facadeAtlas));
      lod0.push(...addFacadeDetails(description, mass, palette, evidence));
      lod1FacadeParts.push(
        ...buildMassMeshes(description, mass, false, facadeAtlas),
      );
      const roof = buildRoofMesh(
        `mass_${mass.id}_roof`,
        shell.topOutline,
        shell.eaveHeightPx,
        mass.roof,
      );
      lod1SurfaceParts.push(
        colorMesh(roof, () =>
          materialColor(description, mass.roof.material, palette, evidence),
        ),
      );
    }

    const [minX, minZ, width, depth] = mass.rect_px;
    const box = new MeshBuilder(`lod2_mass_${mass.id}`);
    if (model) {
      const prism = model.prisms[index];
      if (!prism)
        throw new Error(`Missing LOD2 prism for model mass ${mass.id}`);
      addModelPrism(box, prism);
    } else {
      addBox(box, [minX, 0, minZ, minX + width, top, minZ + depth]);
    }
    const roofColor = materialColor(
      description,
      mass.roof.material,
      palette,
      evidence,
    );
    const facadeColor = averageMassFacadeColor(
      description,
      mass,
      facadeAtlas,
      palette,
      evidence,
    );
    lod2Parts.push(
      colorMesh(box.finish(), (normal) =>
        normal[1] > 0.5 ? roofColor : facadeColor,
      ),
    );
  }

  const [tileWidth, tileDepth] = description.footprint_tiles;
  const widthPx = tileWidth * GAME_CONSTANTS.grid.texturePixelsPerTile;
  const depthPx = tileDepth * GAME_CONSTANTS.grid.texturePixelsPerTile;
  const metersPerPixel = GAME_CONSTANTS.grid.metersPerPixel;
  const hasLot = description.lot !== undefined;
  let minX = hasLot ? Infinity : 0;
  let maxX = hasLot ? -Infinity : widthPx;
  let minZ = hasLot ? Infinity : 0;
  let maxZ = hasLot ? -Infinity : depthPx;
  let maxY = highestPoint;
  for (const mesh of lod0) {
    for (let index = 0; index < mesh.positions.length; index += 3) {
      const x = Math.round(-mesh.positions[index] / metersPerPixel);
      const y = Math.round(mesh.positions[index + 1] / metersPerPixel);
      const z = Math.round(mesh.positions[index + 2] / metersPerPixel);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
      maxY = Math.max(maxY, y);
    }
  }
  const lotMeshes = buildLotMeshes(description, model?.outlines);
  if (description.lot) {
    lod0.push(...lotMeshes);
    lod1SurfaceParts.push(
      ...lotMeshes
        .filter((mesh) => mesh.name !== "lot_marking")
        .map((mesh) => {
          const material = /^lot_(.+)$/.exec(mesh.name)?.[1];
          if (!material) {
            throw new Error(`Unknown LOD1 lot surface mesh: ${mesh.name}`);
          }
          const color = lotColorFor(description, material, palette, evidence);
          return colorMesh(mesh, () => color);
        }),
    );
    const lotColor = averageLotColor(description, lotMeshes, palette, evidence);
    const pad = new MeshBuilder("lod2_lot");
    const height = GAME_CONSTANTS.building.lotPadHeightPixels;
    pad.addQuad(
      [0, height, 0],
      [widthPx, height, 0],
      [widthPx, height, depthPx],
      [0, height, depthPx],
      [0, 1, 0],
    );
    lod2Parts.push(colorMesh(pad.finish(), () => lotColor));
    minX = Math.min(minX, 0);
    maxX = Math.max(maxX, widthPx);
    minZ = Math.min(minZ, 0);
    maxZ = Math.max(maxZ, depthPx);
  }
  const massById = new Map(
    description.masses.map((mass, index) => [mass.id, { mass, index }]),
  );
  const lot = buildLotProps(description);
  const roofProps: LotCatalogPropOutput[] = [];
  const sockets = description.sockets.map((socket) => {
    const target = massById.get(socket.mass);
    if (!target)
      throw new Error(
        `Socket ${socket.id} references missing mass ${socket.mass}`,
      );
    const mount =
      socket.prop &&
      roofPropPlacement(
        socket,
        target.mass,
        model?.prisms[target.index].height,
        model?.outlines?.[target.index],
      );
    if (mount) roofProps.push(mount.prop);
    return {
      id: socket.id,
      pos_px: mount ? mount.prop.pos_px : socketPosition(socket, target.mass),
      tags: socket.tags,
    };
  });
  const lod1 = [
    ...(lod1FacadeParts.length
      ? [mergeMeshData("LOD1-facade", lod1FacadeParts)]
      : []),
    ...(lod1SurfaceParts.length
      ? [mergeMeshData("LOD1-surfaces", lod1SurfaceParts)]
      : []),
  ];
  return {
    lods: [
      { name: "LOD0", meshes: lod0 },
      { name: "LOD1", meshes: lod1 },
      { name: "LOD2", meshes: [mergeMeshData("LOD2-box", lod2Parts)] },
    ],
    sockets,
    lot: roofProps.length
      ? { ...lot, props: [...(lot.props ?? []), ...roofProps] }
      : lot,
    size_px: [maxX - minX, maxY, maxZ - minZ],
  };
}
