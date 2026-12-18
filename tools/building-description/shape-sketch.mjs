import { PNG } from "pngjs";
import { GAME_CONSTANTS } from "../../packages/shared/constants.ts";

const { grid, building } = GAME_CONSTANTS;
const floorPixels = building.defaultFloorHeightPixels;
const minSide = building.minMassSidePixels;
const epsilon = 1e-6;

export const SHAPE_ANCHORS = ["center", "origin"];

export class ShapeSketchError extends Error {}
export class ShapeFootprintError extends ShapeSketchError {}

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
    const plan = [0, 2].map((axis, i) =>
      [min[axis], max[axis]].map((value) =>
        Number(((value + offset[i]) * grid.metersPerPixel).toFixed(6)),
      ),
    );
    throw new ShapeFootprintError(
      `Sketch does not fit the ${footprint.join("×")} tile footprint with anchor "${anchor}": x=${plan[0].join(" to ")} m, z=${plan[1].join(" to ")} m from the southwest corner.`,
    );
  }
  const sketchVertices = points.map(([x, y, z]) => [
    x + offset[0],
    y - min[1],
    z + offset[1],
  ]);
  const heights = new Float32Array(width * depth);
  for (const triangle of triangles) {
    const [a, b, c] = triangle.map((corner) => sketchVertices[corner]);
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
  return {
    footprint_tiles: footprint,
    width,
    depth,
    heights,
    vertices: sketchVertices,
    triangles,
  };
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
    occupied(height) ? Math.max(1, Math.floor(height / floorPixels)) : 0,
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
      floor_height_px: floorPixels,
      ground_floor_height_px: floorPixels,
      shape: "box",
      setback_px: 0,
    });
  }
  const total = levels.filter(Boolean).length;
  const covered = levels.filter(
    (level, pixel) => level && assigned[pixel],
  ).length;
  return { masses, coverage: total ? covered / total : 0 };
}

function triangleGeometry(vertices, triangle) {
  const [a, b, c] = triangle.map((index) => vertices[index]);
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const normal = [
    ab[1] * ac[2] - ab[2] * ac[1],
    ab[2] * ac[0] - ab[0] * ac[2],
    ab[0] * ac[1] - ab[1] * ac[0],
  ];
  const magnitude = Math.hypot(...normal);
  if (magnitude < epsilon) return undefined;
  if (normal[1] < 0) normal.forEach((value, index) => (normal[index] = -value));
  const projectedArea = Math.abs(normal[1]) / 2;
  const area = magnitude / 2;
  const points = [a, b, c];
  return {
    normal: normal.map((value) => value / magnitude),
    projectedArea,
    area,
    maxY: Math.max(a[1], b[1], c[1]),
    centroid: points[0].map(
      (_, axis) => points.reduce((sum, point) => sum + point[axis], 0) / 3,
    ),
    points,
  };
}

function planeKey(facet) {
  const [nx, ny, nz] = facet.normal;
  const distance =
    nx * facet.points[0][0] + ny * facet.points[0][1] + nz * facet.points[0][2];
  return [nx, ny, nz, distance]
    .map((value) => Math.round(value / epsilon))
    .join(":");
}

function pitchFor(slope) {
  const pitches = ["low", "medium", "steep"];
  const ratios = building.shapeRoofPitchRatios;
  const nearest = ratios.reduce(
    (best, ratio, index) =>
      Math.abs(slope - ratio) < Math.abs(slope - ratios[best]) ? index : best,
    0,
  );
  return pitches[nearest];
}

function slopeAxis(facet) {
  const [nx, ny, nz] = facet.normal;
  const dx = -nx / ny;
  const dz = -nz / ny;
  if (Math.abs(dx) > epsilon && Math.abs(dz) <= epsilon) {
    return {
      axis: "x",
      slope: Math.abs(dx),
      downhill: dx > 0 ? "w" : "e",
    };
  }
  if (Math.abs(dz) > epsilon && Math.abs(dx) <= epsilon) {
    return {
      axis: "z",
      slope: Math.abs(dz),
      downhill: dz > 0 ? "s" : "n",
    };
  }
  return undefined;
}

function roofForMass(sketch, mass) {
  const [left, bottom, width, depth] = mass.rect_px;
  const inside = (point) =>
    point[0] >= left - epsilon &&
    point[0] <= left + width + epsilon &&
    point[2] >= bottom - epsilon &&
    point[2] <= bottom + depth + epsilon;
  const massTriangles = sketch.triangles
    .map((triangle) => ({
      triangle,
      facet: triangleGeometry(sketch.vertices, triangle),
    }))
    .filter(
      ({ facet }) =>
        facet &&
        facet.centroid[0] > left + epsilon &&
        facet.centroid[0] < left + width - epsilon &&
        facet.centroid[2] > bottom + epsilon &&
        facet.centroid[2] < bottom + depth - epsilon,
    );
  if (massTriangles.length === 0) return undefined;
  const top = Math.max(
    ...massTriangles.flatMap(({ triangle }) =>
      triangle.map((index) => sketch.vertices[index][1]),
    ),
  );
  const planes = new Map();
  for (const { facet } of massTriangles) {
    if (
      !facet ||
      facet.projectedArea <= epsilon ||
      facet.normal[1] <= epsilon ||
      facet.maxY < top - epsilon ||
      !inside(facet.centroid)
    ) {
      continue;
    }
    const key = planeKey(facet);
    const plane = planes.get(key) ?? { ...facet, projectedArea: 0 };
    plane.projectedArea += facet.projectedArea;
    planes.set(key, plane);
  }
  const facets = [...planes.values()];
  const totalArea = facets.reduce((sum, facet) => sum + facet.projectedArea, 0);
  if (totalArea <= epsilon) return undefined;
  const horizontalArea = facets
    .filter((facet) => Math.hypot(facet.normal[0], facet.normal[2]) <= epsilon)
    .reduce((sum, facet) => sum + facet.projectedArea, 0);
  if (
    horizontalArea / totalArea >=
    building.shapeFlatRoofMinHorizontalFraction
  ) {
    return { type: "flat" };
  }

  const sloped = facets.filter(
    (facet) => Math.hypot(facet.normal[0], facet.normal[2]) > epsilon,
  );
  const directions = sloped.map(slopeAxis);
  const pitch = pitchFor(
    sloped.reduce(
      (sum, facet) =>
        sum +
        Math.hypot(
          facet.normal[0] / facet.normal[1],
          facet.normal[2] / facet.normal[1],
        ),
      0,
    ) / Math.max(1, sloped.length),
  );
  if (
    directions.length === 2 &&
    directions.every(Boolean) &&
    directions[0].axis === directions[1].axis &&
    directions[0].downhill !== directions[1].downhill
  ) {
    return {
      type: "gable",
      ridge_axis: directions[0].axis === "x" ? "z" : "x",
      pitch,
    };
  }
  if (directions.length === 1 && directions[0]) {
    return {
      type: "shed",
      slope_dir: directions[0].downhill,
      pitch,
    };
  }
  if (directions.length === 4) {
    const topPoints = sloped
      .flatMap(({ points }) => points)
      .filter((point) => Math.abs(point[1] - top) <= epsilon);
    const peaks = new Set(
      topPoints.map((point) =>
        point.map((value) => Math.round(value / epsilon)).join(":"),
      ),
    );
    return {
      type: peaks.size === 1 ? "pyramid" : "hip",
      pitch,
    };
  }
  return undefined;
}

function gapImpact(fraction) {
  return fraction > building.shapeGapHighImpactFraction ? "high" : "medium";
}

function analyzeShapeGaps(sketch, masses, coverage) {
  const gaps = [];
  if (coverage < building.shapeMinCoverage) {
    gaps.push({
      kind: "coverage",
      observed: `${Math.round((1 - coverage) * 1000) / 10}% of occupied plan pixels are not represented by box masses`,
      impact: gapImpact(1 - coverage),
    });
  }

  const wallDirections = new Set();
  let wallArea = 0;
  let nonOrthogonalArea = 0;
  for (const triangle of sketch.triangles) {
    const facet = triangleGeometry(sketch.vertices, triangle);
    if (!facet || Math.abs(facet.normal[1]) > epsilon) continue;
    const [nx, , nz] = facet.normal;
    wallArea += facet.area;
    if (Math.abs(nx) > epsilon && Math.abs(nz) > epsilon) {
      nonOrthogonalArea += facet.area;
    }
    wallDirections.add(
      [nx, nz].map((value) => Math.round(value * 1000)).join(":"),
    );
  }
  const nonOrthogonalFraction = wallArea ? nonOrthogonalArea / wallArea : 0;
  if (nonOrthogonalFraction > building.shapeNonOrthogonalWallMaxFraction) {
    gaps.push({
      kind: "non_orthogonal_walls",
      observed: `${Math.round(nonOrthogonalFraction * 1000) / 10}% of wall area is not aligned to the footprint axes`,
      impact: gapImpact(nonOrthogonalFraction),
    });
  }
  if (wallDirections.size >= building.shapeCurvedWallMinDirections) {
    gaps.push({
      kind: "curved_volume",
      observed: `OBJ has ${wallDirections.size} distinct vertical wall directions`,
      impact: gapImpact(nonOrthogonalFraction || 1),
    });
  }

  const totalMassArea = masses.reduce(
    (sum, mass) => sum + mass.rect_px[2] * mass.rect_px[3],
    0,
  );
  for (const mass of masses) {
    const roof = roofForMass(sketch, mass);
    mass.roof = roof ?? { type: "flat" };
    if (!roof) {
      gaps.push({
        kind: "roof",
        mass: mass.id,
        observed: "Top OBJ facets do not match a supported roof form",
        impact: gapImpact(
          totalMassArea
            ? (mass.rect_px[2] * mass.rect_px[3]) / totalMassArea
            : 1,
        ),
      });
    }
  }
  return gaps;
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
  const shapeGaps = analyzeShapeGaps(sketch, masses, coverage);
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
    shape_gaps: shapeGaps,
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

/** Exact shape fields generated from OBJ are immutable in shape mode. */
export const shapeLockedMassFields = [
  "id",
  "rect_px",
  "polygon_px",
  "floors",
  "floor_height_px",
  "ground_floor_height_px",
  "shape",
  "setback_px",
];

function lockedMassFields(shape) {
  return shape.floor_heights_editable
    ? shapeLockedMassFields.filter((field) => !field.endsWith("_height_px"))
    : shapeLockedMassFields;
}

export function shapeLockedPaths(shape) {
  return [
    "/footprint_tiles",
    "/masses",
    ...shape.masses.flatMap((mass, index) => [
      ...lockedMassFields(shape).map((field) => `/masses/${index}/${field}`),
      ...Object.keys(mass.roof ?? {}).map(
        (field) => `/masses/${index}/roof/${field}`,
      ),
    ]),
  ];
}

export function shapeLockIssues(description, shape) {
  const issues = [];
  const locked = (path, expected, actual) => {
    if (JSON.stringify(expected) === JSON.stringify(actual)) return;
    issues.push({
      code: "SHAPE_LOCKED",
      path,
      message: `OBJ-locked field differs from shape.json (expected ${JSON.stringify(expected)})`,
    });
  };
  locked(
    "/footprint_tiles",
    shape.footprint_tiles,
    description.footprint_tiles,
  );
  if (description.masses.length !== shape.masses.length) {
    issues.push({
      code: "SHAPE_LOCKED",
      path: "/masses",
      message: `OBJ defines ${shape.masses.length} masses; description has ${description.masses.length}`,
    });
  }
  for (const [index, expected] of shape.masses.entries()) {
    const actual = description.masses[index];
    if (!actual) continue;
    for (const field of lockedMassFields(shape)) {
      locked(`/masses/${index}/${field}`, expected[field], actual[field]);
    }
    for (const [field, value] of Object.entries(expected.roof ?? {})) {
      locked(`/masses/${index}/roof/${field}`, value, actual.roof?.[field]);
    }
  }
  return issues;
}
