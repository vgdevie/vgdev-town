import { PNG } from "pngjs";
import { maximumRoofRise } from "../../packages/building-gen/roof.ts";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";

const { grid, building } = GAME_CONSTANTS;
const floorPixels = building.defaultFloorHeightPixels;
const minSide = building.minMassSidePixels;
const epsilon = 1e-6;

export const SHAPE_ANCHORS = ["center", "origin"];

export class ShapeSketchError extends Error {}

/** Vertices and fan-triangulated faces of a Wavefront OBJ; other records are ignored. */
export function parseObj(text) {
  const vertices = [];
  const triangles = [];
  for (const [index, raw] of text.split(/\r?\n/u).entries()) {
    const line = raw.replace(/#.*/u, "").trim();
    if (!line) continue;
    const [keyword, ...fields] = line.split(/\s+/u);
    if (keyword === "v") {
      const point = fields.slice(0, 3).map(Number);
      if (point.length < 3 || !point.every(Number.isFinite)) {
        throw new ShapeSketchError(
          `OBJ line ${index + 1}: a vertex needs three numbers.`,
        );
      }
      vertices.push(point);
    } else if (keyword === "f") {
      const corners = fields.map((field) => {
        const number = Number(field.split("/")[0]);
        const corner = number < 0 ? vertices.length + number : number - 1;
        if (
          !Number.isInteger(corner) ||
          corner < 0 ||
          corner >= vertices.length
        ) {
          throw new ShapeSketchError(
            `OBJ line ${index + 1}: face refers to a missing vertex "${field}".`,
          );
        }
        return corner;
      });
      if (corners.length < 3) {
        throw new ShapeSketchError(
          `OBJ line ${index + 1}: a face needs at least three vertices.`,
        );
      }
      for (let corner = 1; corner + 1 < corners.length; corner++) {
        triangles.push([corners[0], corners[corner], corners[corner + 1]]);
      }
    }
  }
  if (triangles.length === 0) throw new ShapeSketchError("OBJ has no faces.");
  return { vertices, triangles };
}

/**
 * Top-view heightfield of an OBJ sketch on the description pixel grid.
 * OBJ axes: right-handed, Y up, +X east, -Z north; units are metres × scale.
 */
export function rasterizeShape(text, options = {}) {
  const { scale = 1, anchor = "center", footprintTiles } = options;
  if (!(Number.isFinite(scale) && scale > 0)) {
    throw new ShapeSketchError("Shape scale must be a positive number.");
  }
  if (!SHAPE_ANCHORS.includes(anchor)) {
    throw new ShapeSketchError(
      `Shape anchor must be one of: ${SHAPE_ANCHORS.join(", ")}.`,
    );
  }
  const { vertices, triangles } = parseObj(text);
  const pixelsPerUnit = scale / grid.metersPerPixel;
  const points = vertices.map(([x, y, z]) => [
    x * pixelsPerUnit,
    y * pixelsPerUnit,
    -z * pixelsPerUnit,
  ]);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
  }
  const tilePixels = grid.texturePixelsPerTile;
  const size = [max[0] - min[0], max[2] - min[2]];
  const footprint =
    footprintTiles ??
    size.map((extent) => Math.max(1, Math.ceil(extent / tilePixels - epsilon)));
  if (footprint.some((tiles) => tiles > building.maxFootprintTiles)) {
    throw new ShapeSketchError(
      `Sketch needs a ${footprint.join("×")} tile footprint; the maximum is ${building.maxFootprintTiles} tiles per side.`,
    );
  }
  const width = footprint[0] * tilePixels;
  const depth = footprint[1] * tilePixels;
  const offset =
    anchor === "origin"
      ? [0, 0]
      : [(width - size[0]) / 2 - min[0], (depth - size[1]) / 2 - min[2]];
  if (
    min[0] + offset[0] < -epsilon ||
    min[2] + offset[1] < -epsilon ||
    max[0] + offset[0] > width + epsilon ||
    max[2] + offset[1] > depth + epsilon
  ) {
    throw new ShapeSketchError(
      `Sketch does not fit the ${footprint.join("×")} tile footprint with anchor "${anchor}"; check --shape-scale and the footprint hint.`,
    );
  }
  const heights = new Float32Array(width * depth);
  for (const triangle of triangles) {
    const [a, b, c] = triangle.map((corner) => {
      const [x, y, z] = points[corner];
      return [x + offset[0], y - min[1], z + offset[1]];
    });
    const area = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]);
    if (Math.abs(area) < epsilon) continue;
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]) - 0.5));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0], c[0]) - 0.5));
    const z0 = Math.max(0, Math.floor(Math.min(a[2], b[2], c[2]) - 0.5));
    const z1 = Math.min(depth - 1, Math.ceil(Math.max(a[2], b[2], c[2]) - 0.5));
    for (let z = z0; z <= z1; z++) {
      const pz = z + 0.5;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const wa =
          ((b[0] - px) * (c[2] - pz) - (c[0] - px) * (b[2] - pz)) / area;
        const wb =
          ((c[0] - px) * (a[2] - pz) - (a[0] - px) * (c[2] - pz)) / area;
        const wc = 1 - wa - wb;
        if (wa < -epsilon || wb < -epsilon || wc < -epsilon) continue;
        const height = wa * a[1] + wb * b[1] + wc * c[1];
        const pixel = z * width + x;
        if (height > heights[pixel]) heights[pixel] = height;
      }
    }
  }
  return { footprint_tiles: footprint, width, depth, heights };
}

const occupied = (height) => height >= floorPixels / 2;

/** Largest rectangle of `mask` with both sides ≥ the minimum mass side. */
function largestRectangle(mask, width, depth) {
  const columns = new Int32Array(width);
  let best;
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      columns[x] = mask[z * width + x] ? columns[x] + 1 : 0;
    }
    const stack = [];
    for (let x = 0; x <= width; x++) {
      const height = x < width ? columns[x] : 0;
      let start = x;
      while (stack.length && stack.at(-1)[1] >= height) {
        const [left, barHeight] = stack.pop();
        const span = x - left;
        if (
          barHeight >= minSide &&
          span >= minSide &&
          (!best || span * barHeight > best[2] * best[3])
        ) {
          best = [left, z - barHeight + 1, span, barHeight];
        }
        start = left;
      }
      stack.push([start, height]);
    }
  }
  return best;
}

/** Suggested box masses: greedy largest rectangles of equal floor count. */
export function suggestMasses({ width, depth, heights }) {
  const levels = Array.from(heights, (height) =>
    occupied(height) ? Math.max(1, Math.round(height / floorPixels)) : 0,
  );
  const assigned = new Uint8Array(levels.length);
  const distinct = [...new Set(levels.filter(Boolean))];
  const masses = [];
  while (masses.length < building.shapeSketchMaxMasses) {
    let best;
    for (const level of distinct) {
      const mask = levels.map(
        (value, pixel) => value === level && !assigned[pixel],
      );
      const rect = largestRectangle(mask, width, depth);
      const area = rect && rect[2] * rect[3];
      const bestArea = best && best.rect[2] * best.rect[3];
      if (
        rect &&
        (!best || area > bestArea || (area === bestArea && level > best.level))
      ) {
        best = { rect, level };
      }
    }
    if (!best) break;
    const [x, z, rectWidth, rectDepth] = best.rect;
    for (let row = z; row < z + rectDepth; row++) {
      assigned.fill(1, row * width + x, row * width + x + rectWidth);
    }
    masses.push({
      id: `sketch_${masses.length + 1}`,
      rect_px: best.rect,
      floors: best.level,
      height_px: best.level * floorPixels,
    });
  }
  const total = levels.filter(Boolean).length;
  const covered = levels.filter(
    (level, pixel) => level && assigned[pixel],
  ).length;
  return { masses, coverage: total ? covered / total : 0 };
}

/** Summary written to `shape.json` for the builder. */
export function summarizeShape(sketch) {
  const { width, depth, heights } = sketch;
  let bounds;
  let maxHeight = 0;
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const height = heights[z * width + x];
      if (!occupied(height)) continue;
      maxHeight = Math.max(maxHeight, height);
      bounds = bounds
        ? [
            Math.min(bounds[0], x),
            Math.min(bounds[1], z),
            Math.max(bounds[2], x + 1),
            Math.max(bounds[3], z + 1),
          ]
        : [x, z, x + 1, z + 1];
    }
  }
  if (!bounds)
    throw new ShapeSketchError("Sketch has no surface above ground.");
  const { masses, coverage } = suggestMasses(sketch);
  return {
    footprint_tiles: sketch.footprint_tiles,
    bounds_px: [
      bounds[0],
      bounds[1],
      bounds[2] - bounds[0],
      bounds[3] - bounds[1],
    ],
    max_height_px: Math.round(maxHeight),
    max_floors: Math.round(maxHeight / floorPixels),
    masses,
    coverage: Math.round(coverage * 1000) / 1000,
  };
}

/** Top view, north up, brighter = taller; 4 image pixels per sketch pixel. */
export function shapeTopPng({ width, depth, heights }) {
  const zoom = 4;
  const image = new PNG({ width: width * zoom, height: depth * zoom });
  const top = heights.reduce(
    (value, height) => Math.max(value, height),
    floorPixels,
  );
  for (let row = 0; row < depth * zoom; row++) {
    const z = depth - 1 - Math.floor(row / zoom);
    for (let column = 0; column < width * zoom; column++) {
      const height = heights[z * width + Math.floor(column / zoom)];
      const value = occupied(height)
        ? 64 + Math.round((191 * height) / top)
        : 0;
      const offset = (row * width * zoom + column) * 4;
      image.data.set([value, value, value, 255], offset);
    }
  }
  return PNG.sync.write(image);
}

function inMass(mass, x, z) {
  const [left, bottom, width, depth] = mass.rect_px;
  if (x < left || z < bottom || x >= left + width || z >= bottom + depth) {
    return false;
  }
  if ((mass.shape ?? "box") === "box") return true;
  const u = (x + 0.5 - left - width / 2) / (width / 2);
  const v = (z + 0.5 - bottom - depth / 2) / (depth / 2);
  return u * u + v * v <= 1;
}

/** `SHAPE_MISMATCH` issues of a description against the sketch heightfield. */
export function shapeIssues(description, sketch) {
  const { width, depth, heights } = sketch;
  const [sketchWidth, sketchDepth] = sketch.footprint_tiles;
  if (
    description.footprint_tiles[0] !== sketchWidth ||
    description.footprint_tiles[1] !== sketchDepth
  ) {
    return [
      {
        code: "SHAPE_MISMATCH",
        path: "/footprint_tiles",
        message: `shape sketch uses a ${sketchWidth}×${sketchDepth} tile footprint`,
      },
    ];
  }
  const issues = [];
  let intersection = 0;
  let union = 0;
  const samples = description.masses.map(() => []);
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const height = heights[z * width + x];
      const inSketch = occupied(height);
      let inDescription = false;
      for (const [index, mass] of description.masses.entries()) {
        if (!inMass(mass, x, z)) continue;
        inDescription = true;
        if (inSketch) samples[index].push(height);
      }
      if (inSketch && inDescription) intersection += 1;
      if (inSketch || inDescription) union += 1;
    }
  }
  const iou = union ? intersection / union : 1;
  if (iou < building.shapeSketchMinIou) {
    issues.push({
      code: "SHAPE_MISMATCH",
      path: "/masses",
      message: `masses cover the shape sketch with IoU ${iou.toFixed(2)} (need ≥ ${building.shapeSketchMinIou}); follow the plan in shape.json`,
    });
  }
  for (const [index, mass] of description.masses.entries()) {
    const values = samples[index].sort((a, b) => a - b);
    if (values.length === 0) {
      issues.push({
        code: "SHAPE_MISMATCH",
        path: `/masses/${index}/rect_px`,
        message: `mass "${mass.id}" lies outside the shape sketch`,
      });
      continue;
    }
    const median = values[Math.floor(values.length / 2)];
    const eave =
      (mass.ground_floor_height_px ?? mass.floor_height_px) +
      (mass.floors - 1) * mass.floor_height_px;
    const rise = maximumRoofRise(mass.roof, mass.rect_px[2], mass.rect_px[3]);
    if (
      median < eave - mass.floor_height_px ||
      median > eave + rise + mass.floor_height_px
    ) {
      issues.push({
        code: "SHAPE_MISMATCH",
        path: `/masses/${index}/floors`,
        message: `mass "${mass.id}" is ${eave} px to the eave, but the shape sketch is ${Math.round(median)} px (≈ ${Math.round(median / floorPixels)} floors) there`,
      });
    }
  }
  return issues;
}
