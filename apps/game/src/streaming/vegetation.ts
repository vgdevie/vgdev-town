/** Seeded biome sampling, nature prop placement per chunk and tree template meshes. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { propCatalogEntry } from "../../../../assets/props/catalog.mts";
import {
  createTreeFoliageTexture,
  treeFoliageUvs,
} from "../render/tree-foliage";
import {
  BIOME_LAYER_MAX_PER_TILE,
  BIOME_SPECIES,
  NATURE_LAYER_ORDER,
} from "./nature-biomes";

export interface NaturePlacement {
  /** Catalog prop id (`core:prop/...`). */
  prop: string;
  x: number;
  y: number;
  z: number;
  scale: number;
  rotation: number;
  tint: readonly [number, number, number];
}

export interface NatureBiomeSample {
  biome: number;
  /** 0 outside forests; grows to 1 towards the forest core. */
  forest: number;
}

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
const cornersPerTile = GAME_CONSTANTS.terrain.cornersPerTile;

/** Biome of a global tile from seed-only noise fields and the tile height. */
export function sampleNatureBiome(
  seed: bigint,
  tx: number,
  tz: number,
  heightSteps: number,
): NatureBiomeSample {
  const { vegetation } = GAME_CONSTANTS;
  const [seedLow, seedHigh] = splitSeed(seed);
  const noise = (x: number, z: number, scale: number, salt: number) =>
    valueNoise(seedLow, seedHigh, x, z, scale, salt);
  const cx = tx + 0.5;
  const cz = tz + 0.5;
  const warp = (salt: number) =>
    (noise(cx, cz, vegetation.biomeWarpScaleTiles, salt) * 2 - 1) *
    vegetation.biomeWarpTiles;
  const wx = cx + warp(vegetation.biomeWarpXSalt);
  const wz = cz + warp(vegetation.biomeWarpZSalt);

  const coverage =
    ((noise(
      cx,
      cz,
      vegetation.moistureScaleTiles,
      vegetation.moistureScaleSalt,
    ) +
      noise(
        cx,
        cz,
        vegetation.moistureDetailScaleTiles,
        vegetation.moistureDetailScaleSalt,
      )) /
      2) *
      vegetation.coverageMoistureWeight +
    noise(
      cx,
      cz,
      vegetation.coverageMacroScaleTiles,
      vegetation.coverageMacroSalt,
    ) *
      vegetation.coverageMacroWeight +
    noise(
      cx,
      cz,
      vegetation.coverageDetailScaleTiles,
      vegetation.coverageDetailSalt,
    ) *
      vegetation.coverageDetailWeight;
  const forest = clamp01(
    (coverage - vegetation.biomeForestThreshold) /
      vegetation.biomeForestEdgeRange,
  );
  const rock = noise(
    wx,
    wz,
    vegetation.biomeRockScaleTiles,
    vegetation.biomeRockSalt,
  );
  const moisture = noise(
    wx,
    wz,
    vegetation.biomeMoistureScaleTiles,
    vegetation.biomeMoistureSalt,
  );
  const cold =
    noise(wx, wz, vegetation.biomeColdScaleTiles, vegetation.biomeColdSalt) *
      (1 - vegetation.biomeColdHeightWeight) +
    clamp01(heightSteps / vegetation.biomeColdHeightSteps) *
      vegetation.biomeColdHeightWeight;

  let biome: number = vegetation.biomeMeadow;
  if (rock > vegetation.biomeRockThreshold) biome = vegetation.biomeRocky;
  else if (moisture > vegetation.biomeWetThreshold)
    biome = vegetation.biomeWetland;
  else if (forest > 0)
    biome =
      cold > vegetation.biomeColdThreshold
        ? vegetation.biomeConiferForest
        : vegetation.biomeDeciduousForest;
  return { biome, forest };
}

/**
 * Natural props of a chunk grouped by biome zones. Everything is restored from
 * the seed and global tile coordinates, so neighbouring chunks share fields.
 */
export function generateNaturePlacements(
  seed: bigint,
  cx: number,
  cz: number,
  terrainPositions: Float32Array,
  waterMask: Uint8Array,
  surfaceHalo: Uint8Array,
  densityPercent: number,
): NaturePlacement[] {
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
    throw new RangeError("Invalid nature placement input.");
  }
  if (densityPercent === vegetation.densityMinPercent) return [];

  const [seedLow, seedHigh] = splitSeed(seed);
  const density = densityPercent / vegetation.densityMaxPercent;
  const cellsPerTile = grid.propCellsPerTileEdge;
  const cellCount = cellsPerTile * cellsPerTile;
  const metersPerCell = grid.metersPerPropCell;
  const result: NaturePlacement[] = [];

  for (let tileZ = 0; tileZ < side; tileZ++) {
    for (let tileX = 0; tileX < side; tileX++) {
      const tileIndex = tileZ * side + tileX;
      if (isWater(waterMask, tileIndex)) continue;
      const surface =
        surfaceHalo[
          (tileZ + terrain.surfaceHaloTiles) * haloWidth +
            tileX +
            terrain.surfaceHaloTiles
        ];
      const soil =
        surface === terrain.surfaceGrass || surface === terrain.surfaceDirt;
      if (!soil && surface !== terrain.surfaceRock) continue;

      const cornerStart = tileIndex * cornersPerTile * 3;
      const cornerHeights = Array.from(
        { length: cornersPerTile },
        (_, corner) =>
          terrainPositions[cornerStart + corner * 3 + 1] /
          terrain.heightStepMeters,
      );
      const minimumHeight = Math.min(...cornerHeights);
      const slope = Math.max(...cornerHeights) - minimumHeight;
      if (slope > vegetation.boulderMaxSlopeSteps) continue;

      const tx = cx * side + tileX;
      const tz = cz * side + tileZ;
      const { biome, forest } = sampleNatureBiome(seed, tx, tz, minimumHeight);
      const forested =
        biome === vegetation.biomeDeciduousForest ||
        biome === vegetation.biomeConiferForest;
      const cells = Array.from({ length: cellCount }, (_, index) => index).sort(
        (left, right) =>
          random(seedLow, seedHigh, tx, tz, left + 1) -
            random(seedLow, seedHigh, tx, tz, right + 1) || left - right,
      );
      let occupied = 0;
      let salt = cellCount + 1;
      const next = () => random(seedLow, seedHigh, tx, tz, salt++);

      for (const layer of NATURE_LAYER_ORDER) {
        const boulders = layer === vegetation.natureLayerBoulders;
        if (!boulders && (!soil || slope > vegetation.maxSlopeSteps)) continue;
        const species = BIOME_SPECIES[biome][layer];
        if (species.length === 0) continue;
        const clump =
          layer === vegetation.natureLayerTrees && forested
            ? forest
            : clamp01(
                (valueNoise(
                  seedLow,
                  seedHigh,
                  tx + 0.5,
                  tz + 0.5,
                  vegetation.layerClumpScaleTiles[layer],
                  vegetation.layerClumpSaltBase + layer,
                ) -
                  vegetation.layerClumpThresholds[layer]) /
                  vegetation.layerClumpRanges[layer],
              );
        const expected =
          BIOME_LAYER_MAX_PER_TILE[biome][layer] * clump * density;
        const whole = Math.floor(expected);
        const count = whole + (next() < expected - whole ? 1 : 0);
        if (count === 0) continue;

        const patch = clamp01(
          (valueNoise(
            seedLow,
            seedHigh,
            tx + 0.5,
            tz + 0.5,
            vegetation.speciesPatchScaleTiles,
            vegetation.speciesPatchSaltBase + layer,
          ) -
            vegetation.speciesPatchLow) /
            vegetation.speciesPatchRange,
        );
        const patchSpecies =
          species[
            Math.min(species.length - 1, Math.floor(patch * species.length))
          ];

        for (let index = 0; index < count; index++) {
          const prop =
            next() < vegetation.speciesMixChance
              ? species[Math.floor(next() * species.length)]
              : patchSpecies;
          const definition = propCatalogEntry(prop);
          if (!definition) throw new Error(`Unknown nature prop: ${prop}`);
          let [width, depth] = definition.footprint;
          let rotation: number;
          if (width === depth) {
            rotation = next() * vegetation.fullRotationRadians;
          } else {
            const quarter = Math.floor(next() * 4);
            rotation = quarter * vegetation.quarterTurnRadians;
            if (quarter % 2 === 1) [width, depth] = [depth, width];
          }
          let anchor = -1;
          for (const cell of cells) {
            const cellX = cell % cellsPerTile;
            const cellZ = Math.floor(cell / cellsPerTile);
            if (cellX + width > cellsPerTile || cellZ + depth > cellsPerTile)
              continue;
            const mask = footprintMask(
              cellX,
              cellZ,
              width,
              depth,
              cellsPerTile,
            );
            if ((occupied & mask) !== 0) continue;
            occupied |= mask;
            anchor = cell;
            break;
          }
          if (anchor < 0) break;

          const x = ((anchor % cellsPerTile) + width / 2) * metersPerCell;
          const z =
            (Math.floor(anchor / cellsPerTile) + depth / 2) * metersPerCell;
          const fx = x / grid.metersPerTile;
          const fz = z / grid.metersPerTile;
          const [northWest, northEast, southEast, southWest] = cornerHeights;
          const height =
            northWest * (1 - fx) * fz +
            northEast * fx * fz +
            southEast * fx * (1 - fz) +
            southWest * (1 - fx) * (1 - fz);
          const minScale = vegetation.layerMinScales[layer];
          const tintRange = vegetation.maxTint - vegetation.minTint;
          result.push({
            prop,
            x: tileX * grid.metersPerTile + x,
            y: height * terrain.heightStepMeters,
            z: tileZ * grid.metersPerTile + z,
            scale:
              minScale + next() * (vegetation.layerMaxScales[layer] - minScale),
            rotation,
            tint: tint(
              vegetation.minTint + next() * tintRange,
              boulders ? 0 : (next() * 2 - 1) * vegetation.plantHueJitter,
            ),
          });
        }
      }
    }
  }
  return result;
}

function footprintMask(
  cellX: number,
  cellZ: number,
  width: number,
  depth: number,
  cellsPerTile: number,
): number {
  let mask = 0;
  for (let z = cellZ; z < cellZ + depth; z++)
    for (let x = cellX; x < cellX + width; x++)
      mask |= 1 << (z * cellsPerTile + x);
  return mask;
}

/** Brightness with an optional green shift; stones stay neutral grey. */
function tint(
  brightness: number,
  greenShift: number,
): [number, number, number] {
  return [
    brightness - greenShift,
    brightness + greenShift,
    brightness - greenShift,
  ];
}

function splitSeed(seed: bigint): [number, number] {
  return [Number(seed & 0xffff_ffffn), Number((seed >> 32n) & 0xffff_ffffn)];
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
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
