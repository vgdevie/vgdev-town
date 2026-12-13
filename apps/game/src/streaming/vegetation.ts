import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import type { Scene } from "@babylonjs/core/scene.js";
import {
  createTreeFoliageTexture,
  treeFoliageUvs,
} from "../render/tree-foliage";

export interface TreePlacement {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotation: number;
  tint: readonly [number, number, number];
}

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const cornersPerTile = GAME_CONSTANTS.terrain.cornersPerTile;

export function generateTreePlacements(
  seed: bigint,
  cx: number,
  cz: number,
  terrainPositions: Float32Array,
  waterMask: Uint8Array,
  surfaceHalo: Uint8Array,
  densityPercent: number,
): TreePlacement[] {
  const { vegetation, grid, terrain } = GAME_CONSTANTS;
  const haloWidth = side + terrain.surfaceHaloTiles * 2;
  if (
    terrainPositions.length !== side * side * cornersPerTile * 3 ||
    waterMask.length !== Math.ceil((side * side) / 8) ||
    surfaceHalo.length !== haloWidth * haloWidth ||
    !Number.isSafeInteger(cx) ||
    !Number.isSafeInteger(cz) ||
    !Number.isInteger(densityPercent) ||
    densityPercent < vegetation.densityMinPercent ||
    densityPercent > vegetation.densityMaxPercent
  ) {
    throw new RangeError("Invalid tree placement input.");
  }
  if (densityPercent === vegetation.densityMinPercent) return [];

  const seedLow = Number(seed & 0xffff_ffffn);
  const seedHigh = Number((seed >> 32n) & 0xffff_ffffn);
  const density = densityPercent / vegetation.densityMaxPercent;
  const cellsPerTile = grid.propCellsPerTileEdge;
  const cellCount = cellsPerTile * cellsPerTile;
  const metersPerCell = grid.metersPerPropCell;
  const result: TreePlacement[] = [];

  for (let tileZ = 0; tileZ < side; tileZ++) {
    for (let tileX = 0; tileX < side; tileX++) {
      const tileIndex = tileZ * side + tileX;
      if (isWater(waterMask, tileIndex)) continue;
      const surfaceIndex =
        (tileZ + terrain.surfaceHaloTiles) * haloWidth +
        tileX +
        terrain.surfaceHaloTiles;
      const surface = surfaceHalo[surfaceIndex];
      if (
        surface !== GAME_CONSTANTS.terrain.surfaceGrass &&
        surface !== GAME_CONSTANTS.terrain.surfaceDirt
      ) {
        continue;
      }

      const cornerStart = tileIndex * cornersPerTile * 3;
      const cornerHeights = Array.from(
        { length: cornersPerTile },
        (_, corner) =>
          terrainPositions[cornerStart + corner * 3 + 1] /
          terrain.heightStepMeters,
      );
      const minimumHeight = Math.min(...cornerHeights);
      const maximumHeight = Math.max(...cornerHeights);
      if (maximumHeight - minimumHeight > vegetation.maxSlopeSteps) continue;

      const tx = cx * side + tileX;
      const tz = cz * side + tileZ;
      const moisture =
        (valueNoise(
          seedLow,
          seedHigh,
          tx + 0.5,
          tz + 0.5,
          vegetation.moistureScaleTiles,
          vegetation.moistureScaleSalt,
        ) +
          valueNoise(
            seedLow,
            seedHigh,
            tx + 0.5,
            tz + 0.5,
            vegetation.moistureDetailScaleTiles,
            vegetation.moistureDetailScaleSalt,
          )) /
        2;
      const macroCoverage = valueNoise(
        seedLow,
        seedHigh,
        tx + 0.5,
        tz + 0.5,
        vegetation.coverageMacroScaleTiles,
        vegetation.coverageMacroSalt,
      );
      const detailCoverage = valueNoise(
        seedLow,
        seedHigh,
        tx + 0.5,
        tz + 0.5,
        vegetation.coverageDetailScaleTiles,
        vegetation.coverageDetailSalt,
      );
      const coverageNoise =
        moisture * vegetation.coverageMoistureWeight +
        macroCoverage * vegetation.coverageMacroWeight +
        detailCoverage * vegetation.coverageDetailWeight;
      const cluster =
        Math.max(
          0,
          Math.min(
            1,
            (coverageNoise - vegetation.coverageThreshold) /
              vegetation.coverageRange,
          ),
        ) * density;
      const expectedCount = cluster * vegetation.maxTreesPerTile;
      const wholeCount = Math.floor(expectedCount);
      const count =
        wholeCount +
        (random(seedLow, seedHigh, tx, tz, 0) < expectedCount - wholeCount
          ? 1
          : 0);
      if (count === 0) continue;

      const cells = Array.from({ length: cellCount }, (_, index) => index).sort(
        (left, right) =>
          random(seedLow, seedHigh, tx, tz, left + 1) -
            random(seedLow, seedHigh, tx, tz, right + 1) || left - right,
      );
      for (let index = 0; index < count; index++) {
        const cell = cells[index];
        const cellX = cell % cellsPerTile;
        const cellZ = Math.floor(cell / cellsPerTile);
        const x = cellX * metersPerCell + metersPerCell / 2;
        const z = cellZ * metersPerCell + metersPerCell / 2;
        const fx = x / grid.metersPerTile;
        const fz = z / grid.metersPerTile;
        const [northWest, northEast, southEast, southWest] = cornerHeights;
        const interpolatedHeight =
          northWest * (1 - fx) * fz +
          northEast * fx * fz +
          southEast * fx * (1 - fz) +
          southWest * (1 - fx) * (1 - fz);
        const salt = cell + 1;
        const scale =
          vegetation.minScale +
          random(seedLow, seedHigh, tx, tz, salt) *
            (vegetation.maxScale - vegetation.minScale);
        const tintRange = vegetation.maxTint - vegetation.minTint;
        const tint: [number, number, number] = [
          vegetation.minTint +
            random(seedLow, seedHigh, tx, tz, salt + cellCount) * tintRange,
          vegetation.minTint +
            random(seedLow, seedHigh, tx, tz, salt + cellCount * 2) * tintRange,
          vegetation.minTint +
            random(seedLow, seedHigh, tx, tz, salt + cellCount * 3) * tintRange,
        ];
        result.push({
          x: tileX * grid.metersPerTile + x,
          y: interpolatedHeight * terrain.heightStepMeters,
          z: tileZ * grid.metersPerTile + z,
          scale,
          rotation:
            random(seedLow, seedHigh, tx, tz, salt + cellCount * 4) *
            vegetation.fullRotationRadians,
          tint,
        });
      }
    }
  }
  return result;
}

export function createTreeTemplate(scene: Scene, simplified = false): Mesh {
  const { vegetation } = GAME_CONSTANTS;
  const positions: number[] = [];
  const indices: number[] = [];
  const colors: number[] = [];
  addCylinder(
    positions,
    indices,
    colors,
    vegetation.trunkRadiusMeters,
    vegetation.trunkRadiusMeters * 0.8,
    0,
    vegetation.trunkHeightMeters,
    simplified ? vegetation.lodTrunkSides : vegetation.trunkSides,
    [...vegetation.trunkColor, 1],
  );
  const trunkVertices = positions.length / 3;
  addCone(
    positions,
    indices,
    colors,
    vegetation.lowerCanopyRadiusMeters,
    vegetation.treeHeightMeters * vegetation.lowerCanopyBaseHeightFraction,
    vegetation.treeHeightMeters *
      (simplified ? 1 : vegetation.lowerCanopyTipHeightFraction),
    simplified ? vegetation.lodTreeSides : vegetation.treeSides,
    [...vegetation.lowerLeafColor, 1],
  );
  if (!simplified) {
    addCone(
      positions,
      indices,
      colors,
      vegetation.lowerCanopyRadiusMeters * vegetation.upperCanopyRadiusFraction,
      vegetation.treeHeightMeters * vegetation.upperCanopyBaseHeightFraction,
      vegetation.treeHeightMeters,
      vegetation.treeSides,
      [...vegetation.upperLeafColor, 1],
    );
  }

  const mesh = new Mesh(
    simplified ? "tree-lod-template" : "tree-template",
    scene,
  );
  const vertexData = new VertexData();
  vertexData.positions = positions;
  vertexData.indices = indices;
  vertexData.colors = colors;
  vertexData.normals = new Float32Array(positions.length);
  VertexData.ComputeNormals(positions, indices, vertexData.normals);
  if (!simplified) {
    vertexData.uvs = treeFoliageUvs(
      positions,
      vertexData.normals,
      trunkVertices,
    );
  }
  vertexData.applyToMesh(mesh);
  const material = new StandardMaterial(
    simplified ? "trees-lod-material" : "trees-material",
    scene,
  );
  material.diffuseColor = Color3.White();
  material.specularColor = new Color3(...vegetation.trunkColor);
  material.backFaceCulling = false;
  if (!simplified) material.diffuseTexture = createTreeFoliageTexture(scene);
  mesh.useVertexColors = true;
  mesh.material = material;
  mesh.isVisible = false;
  mesh.isPickable = false;
  mesh.setEnabled(false);
  return mesh;
}

function addCylinder(
  positions: number[],
  indices: number[],
  colors: number[],
  bottomRadius: number,
  topRadius: number,
  bottomY: number,
  topY: number,
  sides: number,
  color: readonly [number, number, number, number],
): void {
  for (let sideIndex = 0; sideIndex < sides; sideIndex++) {
    const firstAngle =
      (sideIndex / sides) * GAME_CONSTANTS.vegetation.fullRotationRadians;
    const secondAngle =
      ((sideIndex + 1) / sides) * GAME_CONSTANTS.vegetation.fullRotationRadians;
    const a = [
      Math.cos(firstAngle) * bottomRadius,
      bottomY,
      Math.sin(firstAngle) * bottomRadius,
    ];
    const b = [
      Math.cos(secondAngle) * bottomRadius,
      bottomY,
      Math.sin(secondAngle) * bottomRadius,
    ];
    const c = [
      Math.cos(secondAngle) * topRadius,
      topY,
      Math.sin(secondAngle) * topRadius,
    ];
    const d = [
      Math.cos(firstAngle) * topRadius,
      topY,
      Math.sin(firstAngle) * topRadius,
    ];
    addTriangle(positions, indices, colors, a, b, c, color);
    addTriangle(positions, indices, colors, a, c, d, color);
  }
}

function addCone(
  positions: number[],
  indices: number[],
  colors: number[],
  radius: number,
  baseY: number,
  tipY: number,
  sides: number,
  color: readonly [number, number, number, number],
): void {
  for (let sideIndex = 0; sideIndex < sides; sideIndex++) {
    const firstAngle =
      (sideIndex / sides) * GAME_CONSTANTS.vegetation.fullRotationRadians;
    const secondAngle =
      ((sideIndex + 1) / sides) * GAME_CONSTANTS.vegetation.fullRotationRadians;
    addTriangle(
      positions,
      indices,
      colors,
      [Math.cos(firstAngle) * radius, baseY, Math.sin(firstAngle) * radius],
      [Math.cos(secondAngle) * radius, baseY, Math.sin(secondAngle) * radius],
      [0, tipY, 0],
      color,
    );
  }
}

function addTriangle(
  positions: number[],
  indices: number[],
  colors: number[],
  a: readonly number[],
  b: readonly number[],
  c: readonly number[],
  color: readonly [number, number, number, number],
): void {
  const base = positions.length / 3;
  positions.push(...a, ...b, ...c);
  indices.push(base, base + 1, base + 2);
  colors.push(...color, ...color, ...color);
}

function isWater(mask: Uint8Array, tileIndex: number): boolean {
  return (mask[Math.floor(tileIndex / 8)] & (1 << (tileIndex % 8))) !== 0;
}

function valueNoise(
  seedLow: number,
  seedHigh: number,
  x: number,
  z: number,
  scale: number,
  salt: number,
): number {
  const gridX = x / scale;
  const gridZ = z / scale;
  const x0 = Math.floor(gridX);
  const z0 = Math.floor(gridZ);
  const fx = smooth(gridX - x0);
  const fz = smooth(gridZ - z0);
  const north = lerp(
    random(seedLow, seedHigh, x0, z0, salt),
    random(seedLow, seedHigh, x0 + 1, z0, salt),
    fx,
  );
  const south = lerp(
    random(seedLow, seedHigh, x0, z0 + 1, salt),
    random(seedLow, seedHigh, x0 + 1, z0 + 1, salt),
    fx,
  );
  return lerp(north, south, fz);
}

function random(
  seedLow: number,
  seedHigh: number,
  x: number,
  z: number,
  salt: number,
): number {
  const { vegetation } = GAME_CONSTANTS;
  let value =
    seedLow ^
    seedHigh ^
    Math.imul(x, vegetation.hashXMultiplier) ^
    Math.imul(z, vegetation.hashZMultiplier) ^
    Math.imul(salt, vegetation.hashSaltMultiplier);
  value = Math.imul(value ^ (value >>> 16), vegetation.hashMixMultiplier);
  value = Math.imul(value ^ (value >>> 13), vegetation.hashMixMultiplier);
  return ((value ^ (value >>> 16)) >>> 0) / 0x1_0000_0000;
}

function smooth(value: number): number {
  return value * value * (3 - 2 * value);
}

function lerp(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}
