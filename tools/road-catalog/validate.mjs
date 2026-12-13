import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const config = JSON.parse(
  await readFile(resolve(root, "assets/roads/profiles.json"), "utf8"),
);
const allowedShapes = new Set([
  "straight",
  "dead_end",
  "turn_90",
  "slope",
  "t",
  "x",
  "side_join",
  "end_join",
  "ramp_junction",
  "diag",
  "diag_in",
  "diag_t",
  "diag_x",
]);
const allowedLaneTypes = new Set(["drive", "aux", "sidewalk", "stop"]);
const pixelTolerance =
  config.roadCurveContinuityToleranceMeters / config.metersPerPixel;

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function validateObjectKeys(value, path, required, allowed, error) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    error(path, "must be an object");
    return false;
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) error(`${path}.${key}`, "is required");
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) error(`${path}.${key}`, "is not allowed");
  }
  return true;
}

function distance(left, right) {
  return Math.hypot(left.x - right.x, left.z - right.z);
}

function pointOnBoundary(connector, lateralOffsetPx, widthPx, heightPx) {
  switch (connector.side) {
    case "north":
      return { x: connector.offsetPx + lateralOffsetPx, z: 0 };
    case "east":
      return { x: widthPx, z: connector.offsetPx + lateralOffsetPx };
    case "south":
      return { x: connector.offsetPx + lateralOffsetPx, z: heightPx };
    case "west":
      return { x: 0, z: connector.offsetPx + lateralOffsetPx };
  }
}

function segmentLength(segment) {
  return distance(segment.start, segment.end);
}

function triangleVertices(x, z, side) {
  const size = config.tilePixels;
  const left = x * size;
  const top = z * size;
  const nw = { x: left, z: top };
  const ne = { x: left + size, z: top };
  const se = { x: left + size, z: top + size };
  const sw = { x: left, z: top + size };
  const center = { x: left + size / 2, z: top + size / 2 };
  return {
    n: [nw, ne, center],
    e: [ne, se, center],
    s: [se, sw, center],
    w: [sw, nw, center],
  }[side];
}

function triangleInterval(segment, vertices) {
  let first = 0;
  let last = 1;
  for (let index = 0; index < vertices.length; index += 1) {
    const a = vertices[index];
    const b = vertices[(index + 1) % vertices.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length = Math.hypot(dx, dz);
    const signedDistance = (point) =>
      (dx * (point.z - a.z) - dz * (point.x - a.x)) / length + pixelTolerance;
    const start = signedDistance(segment.start);
    const end = signedDistance(segment.end);
    if (start < 0 && end < 0) return undefined;
    if (start < 0) first = Math.max(first, start / (start - end));
    if (end < 0) last = Math.min(last, start / (start - end));
    if (first > last) return undefined;
  }
  return [first, last];
}

function segmentWithinTriangles(segment, triangles) {
  const intervals = triangles
    .map(([x, z, side]) =>
      triangleInterval(segment, triangleVertices(x, z, side)),
    )
    .filter((interval) => interval !== undefined)
    .sort((left, right) => left[0] - right[0]);
  let covered = 0;
  for (const [first, last] of intervals) {
    if (first > covered) return false;
    covered = Math.max(covered, last);
    if (covered >= 1) return true;
  }
  return false;
}

function connectorLane(connector, direction, type, point, widthPx, heightPx) {
  if (!Array.isArray(connector?.signature?.lanes)) return undefined;
  return connector.signature.lanes
    .filter((lane) => lane.direction === direction && lane.type === type)
    .map((lane) => ({
      lane,
      distance: distance(
        pointOnBoundary(connector, lane.lateralOffsetPx, widthPx, heightPx),
        point,
      ),
    }))
    .sort((left, right) => left.distance - right.distance)[0];
}

export function validateRoadPiece(piece) {
  const errors = [];
  const error = (path, message) =>
    errors.push(`${piece?.id ?? "piece"} ${path}: ${message}`);
  if (!piece || typeof piece !== "object" || Array.isArray(piece)) {
    return ["piece: expected object"];
  }
  validateObjectKeys(
    piece,
    "piece",
    [
      "schemaVersion",
      "id",
      "profile",
      "shape",
      "footprint",
      "heights",
      "connectors",
      "lanes",
      "mesh_hints",
    ],
    [
      "schemaVersion",
      "id",
      "profile",
      "shape",
      "footprint",
      "heights",
      "connectors",
      "lanes",
      "mesh_hints",
    ],
    error,
  );
  if (piece.schemaVersion !== config.roads.catalogSchemaVersion) {
    error("schemaVersion", "must match the road catalog schema version");
  }
  if (!/^core:[a-z0-9_]+\/[a-z0-9_]+$/.test(piece.id ?? "")) {
    error("id", "must use core:<profile>/<piece>");
  }
  if (!config.profiles[piece.profile]) error("profile", "unknown profile");
  if (!allowedShapes.has(piece.shape)) error("shape", "unknown shape");
  const footprint = piece.footprint;
  if (footprint) {
    validateObjectKeys(
      footprint,
      "footprint",
      ["widthTiles", "heightTiles", "mask"],
      ["widthTiles", "heightTiles", "mask", "triangles"],
      error,
    );
  }
  if (
    !footprint ||
    !Number.isInteger(footprint.widthTiles) ||
    !Number.isInteger(footprint.heightTiles) ||
    footprint.widthTiles <= 0 ||
    footprint.heightTiles <= 0 ||
    !Array.isArray(footprint.mask) ||
    footprint.mask.length === 0
  ) {
    error(
      "footprint",
      "requires positive dimensions and a non-empty tile mask",
    );
    return errors;
  }

  const occupiedTiles = new Set();
  for (const [index, cell] of footprint.mask.entries()) {
    if (
      !Array.isArray(cell) ||
      cell.length !== 2 ||
      !Number.isInteger(cell[0]) ||
      !Number.isInteger(cell[1]) ||
      cell[0] < 0 ||
      cell[1] < 0 ||
      cell[0] >= footprint.widthTiles ||
      cell[1] >= footprint.heightTiles
    ) {
      error(`footprint.mask[${index}]`, "tile is outside the footprint");
      continue;
    }
    const key = `${cell[0]},${cell[1]}`;
    if (occupiedTiles.has(key))
      error(`footprint.mask[${index}]`, "duplicate tile");
    occupiedTiles.add(key);
  }
  let triangles;
  if (footprint.triangles === undefined) {
    error("footprint.triangles", "is required");
  } else {
    if (
      !Array.isArray(footprint.triangles) ||
      footprint.triangles.length === 0
    ) {
      error("footprint.triangles", "requires a non-empty triangle mask");
    } else {
      triangles = [];
      const occupiedTriangles = new Set();
      const triangleTiles = new Set();
      for (const [index, triangle] of footprint.triangles.entries()) {
        if (
          !Array.isArray(triangle) ||
          triangle.length !== 3 ||
          !Number.isInteger(triangle[0]) ||
          !Number.isInteger(triangle[1]) ||
          !["n", "e", "s", "w"].includes(triangle[2]) ||
          !occupiedTiles.has(`${triangle[0]},${triangle[1]}`)
        ) {
          error(
            `footprint.triangles[${index}]`,
            "triangle must belong to a masked tile",
          );
          continue;
        }
        const key = triangle.join(",");
        if (occupiedTriangles.has(key)) {
          error(`footprint.triangles[${index}]`, "duplicate triangle");
          continue;
        }
        occupiedTriangles.add(key);
        triangleTiles.add(`${triangle[0]},${triangle[1]}`);
        triangles.push(triangle);
      }
      if (triangleTiles.size !== occupiedTiles.size) {
        error(
          "footprint.triangles",
          "each masked tile requires an occupied triangle",
        );
      }
      for (const tile of occupiedTiles) {
        const sides = triangles
          .filter(([x, z]) => `${x},${z}` === tile)
          .map(([, , side]) => side);
        const validHalf =
          sides.length === 2 &&
          !(
            (sides.includes("n") && sides.includes("s")) ||
            (sides.includes("e") && sides.includes("w"))
          );
        // The ramp junction paves only the gore half of the tile beside the highway end.
        const halfTile =
          ["diag", "diag_in"].includes(piece.shape) ||
          (piece.shape === "ramp_junction" && sides.length === 2);
        if (halfTile ? !validHalf : sides.length !== 4) {
          error(
            "footprint.triangles",
            halfTile
              ? "each diagonal tile must occupy two adjacent triangles"
              : "each road tile must occupy all four triangles",
          );
        }
      }
      if (
        ["diag", "diag_in"].includes(piece.shape) &&
        (footprint.widthTiles !== 1 ||
          footprint.heightTiles !== 1 ||
          occupiedTiles.size !== 1)
      ) {
        error("footprint", "diagonal piece must occupy one tile");
      }
      if (
        ["diag_t", "diag_x"].includes(piece.shape) &&
        (footprint.widthTiles !== 2 ||
          footprint.heightTiles !== 1 ||
          occupiedTiles.size !== 2 ||
          !occupiedTiles.has("0,0") ||
          !occupiedTiles.has("1,0"))
      ) {
        error("footprint", "diagonal junction must occupy two adjacent tiles");
      }
    }
  }
  if (piece.shape === "turn_90" && config.profiles[piece.profile]) {
    const width = config.profiles[piece.profile].widthTiles;
    if (
      footprint.widthTiles !== width ||
      footprint.heightTiles !== width ||
      occupiedTiles.size !== width * width
    ) {
      error("footprint", "turn_90 must occupy the full W×W profile footprint");
    }
  }

  const widthPx = footprint.widthTiles * config.tilePixels;
  const heightPx = footprint.heightTiles * config.tilePixels;
  validateObjectKeys(
    piece.heights,
    "heights",
    ["baseSteps"],
    ["baseSteps"],
    error,
  );
  if (!Number.isInteger(piece.heights?.baseSteps)) {
    error("heights.baseSteps", "must be an integer");
  }
  if (
    !piece.mesh_hints ||
    typeof piece.mesh_hints !== "object" ||
    Array.isArray(piece.mesh_hints)
  ) {
    error("mesh_hints", "must be an object");
  }
  const connectors = new Map();
  if (!Array.isArray(piece.connectors)) {
    error("connectors", "must be an array");
  } else {
    for (const [index, connector] of piece.connectors.entries()) {
      const path = `connectors[${index}]`;
      if (!connector || typeof connector.id !== "string" || !connector.id) {
        error(path, "requires a non-empty id");
        continue;
      }
      if (connectors.has(connector.id)) error(path, "duplicate connector id");
      connectors.set(connector.id, connector);
      validateObjectKeys(
        connector,
        path,
        ["id", "side", "offsetPx", "signature", "heightSteps"],
        ["id", "side", "offsetPx", "signature", "heightSteps"],
        error,
      );
      if (!["north", "east", "south", "west"].includes(connector.side)) {
        error(`${path}.side`, "unknown side");
        continue;
      }
      const edgeLength =
        connector.side === "north" || connector.side === "south"
          ? widthPx
          : heightPx;
      if (
        !isFiniteNumber(connector.offsetPx) ||
        connector.offsetPx < 0 ||
        connector.offsetPx > edgeLength
      ) {
        error(`${path}.offsetPx`, "must lie on the footprint boundary");
      }
      if (!Number.isInteger(connector.heightSteps)) {
        error(`${path}.heightSteps`, "must be an integer");
      }
      if (
        !connector.signature ||
        !config.profiles[connector.signature.profile] ||
        !Array.isArray(connector.signature.lanes) ||
        connector.signature.lanes.length === 0
      ) {
        error(
          `${path}.signature`,
          "requires a known profile and lane signatures",
        );
        continue;
      }
      validateObjectKeys(
        connector.signature,
        `${path}.signature`,
        ["profile", "lanes"],
        ["profile", "lanes"],
        error,
      );
      if (!config.profiles[connector.signature.profile]) {
        error(`${path}.signature.profile`, "must be a known road profile");
      }
      const uniqueSignatures = new Set();
      for (const [laneIndex, lane] of connector.signature.lanes.entries()) {
        if (!lane || typeof lane !== "object" || Array.isArray(lane)) {
          error(`${path}.signature.lanes[${laneIndex}]`, "must be an object");
          continue;
        }
        validateObjectKeys(
          lane,
          `${path}.signature.lanes[${laneIndex}]`,
          ["type", "direction", "lateralOffsetPx"],
          ["type", "direction", "lateralOffsetPx"],
          error,
        );
        if (!allowedLaneTypes.has(lane.type)) {
          error(`${path}.signature[${laneIndex}].type`, "unknown lane type");
        }
        if (!["in", "out"].includes(lane.direction)) {
          error(
            `${path}.signature[${laneIndex}].direction`,
            "must be in or out",
          );
        }
        if (!isFiniteNumber(lane.lateralOffsetPx)) {
          error(
            `${path}.signature[${laneIndex}].lateralOffsetPx`,
            "must be finite",
          );
        }
        const key = `${lane.type}/${lane.direction}/${lane.lateralOffsetPx}`;
        if (uniqueSignatures.has(key)) {
          error(`${path}.signature[${laneIndex}]`, "duplicate lane signature");
        }
        uniqueSignatures.add(key);
        const position = pointOnBoundary(
          connector,
          lane.lateralOffsetPx,
          widthPx,
          heightPx,
        );
        if (
          position.x < -pixelTolerance ||
          position.x > widthPx + pixelTolerance ||
          position.z < -pixelTolerance ||
          position.z > heightPx + pixelTolerance
        ) {
          error(
            `${path}.signature[${laneIndex}]`,
            "lane lies outside footprint",
          );
        }
      }
    }
  }

  if (!Array.isArray(piece.lanes)) {
    error("lanes", "must be an array");
    return errors;
  }
  const oneWayDeadEnd =
    piece.shape === "dead_end" &&
    config.profiles[piece.profile]?.backwardLanes === 0;
  if (oneWayDeadEnd && piece.lanes.some((lane) => lane?.type === "drive")) {
    error("lanes", "one-way dead_end cannot contain a drive curve");
  }
  const laneIds = new Set();
  const usedSignatures = new Set();
  for (const [index, lane] of piece.lanes.entries()) {
    const path = `lanes[${index}]`;
    if (!lane || typeof lane.id !== "string" || !lane.id) {
      error(path, "requires a non-empty id");
      continue;
    }
    if (laneIds.has(lane.id)) error(path, "duplicate lane id");
    laneIds.add(lane.id);
    validateObjectKeys(
      lane,
      path,
      ["id", "type", "direction", "speedKmh", "from", "to", "segments"],
      [
        "id",
        "type",
        "direction",
        "speedKmh",
        "fromLaneType",
        "toLaneType",
        "from",
        "to",
        "segments",
      ],
      error,
    );
    if (!allowedLaneTypes.has(lane.type))
      error(`${path}.type`, "unknown lane type");
    for (const typeName of ["fromLaneType", "toLaneType"]) {
      if (
        lane[typeName] !== undefined &&
        !allowedLaneTypes.has(lane[typeName])
      ) {
        error(`${path}.${typeName}`, "unknown lane type");
      }
    }
    if (lane.direction !== "forward" && lane.direction !== "reverse") {
      error(`${path}.direction`, "must be forward or reverse");
    }
    if (!isFiniteNumber(lane.speedKmh) || lane.speedKmh <= 0) {
      error(`${path}.speedKmh`, "must be positive");
    }
    const from = connectors.get(lane.from);
    const to = connectors.get(lane.to);
    if (!from) error(`${path}.from`, "references a missing connector");
    if (!to) error(`${path}.to`, "references a missing connector");
    if (!Array.isArray(lane.segments) || lane.segments.length === 0) {
      error(`${path}.segments`, "must contain curve segments");
      continue;
    }
    const first = lane.segments[0];
    const last = lane.segments.at(-1);
    if (from && first?.start) {
      const match = connectorLane(
        from,
        "in",
        lane.fromLaneType ?? lane.type,
        first.start,
        widthPx,
        heightPx,
      );
      if (!match || match.distance > pixelTolerance) {
        error(
          `${path}.segments[0].start`,
          "does not meet its connector signature",
        );
      } else {
        usedSignatures.add(
          `${from.id}|in|${match.lane.type}|${match.lane.lateralOffsetPx}`,
        );
      }
    }
    if (to && last?.end) {
      const match = connectorLane(
        to,
        "out",
        lane.toLaneType ?? lane.type,
        last.end,
        widthPx,
        heightPx,
      );
      if (!match || match.distance > pixelTolerance) {
        error(
          `${path}.segments[-1].end`,
          "does not meet its connector signature",
        );
      } else {
        usedSignatures.add(
          `${to.id}|out|${match.lane.type}|${match.lane.lateralOffsetPx}`,
        );
      }
    }
    let lengthPx = 0;
    for (const [segmentIndex, segment] of lane.segments.entries()) {
      const segmentPath = `${path}.segments[${segmentIndex}]`;
      if (!segment || typeof segment !== "object" || Array.isArray(segment)) {
        error(segmentPath, "must be a curve segment object");
        continue;
      }
      if (segment.type !== "line") {
        error(`${segmentPath}.type`, "unsupported curve segment");
        continue;
      }
      const segmentKeys = ["type", "start", "end"];
      validateObjectKeys(segment, segmentPath, segmentKeys, segmentKeys, error);
      const requiredPoints = ["start", "end"];
      let hasValidPoints = true;
      for (const pointName of requiredPoints) {
        const point = segment[pointName];
        if (!point || !isFiniteNumber(point.x) || !isFiniteNumber(point.z)) {
          error(`${segmentPath}.${pointName}`, "must be a finite point");
          hasValidPoints = false;
          continue;
        }
        validateObjectKeys(
          point,
          `${segmentPath}.${pointName}`,
          ["x", "z"],
          ["x", "z"],
          error,
        );
        if (
          point.x < -pixelTolerance ||
          point.x > widthPx + pixelTolerance ||
          point.z < -pixelTolerance ||
          point.z > heightPx + pixelTolerance
        ) {
          error(`${segmentPath}.${pointName}`, "lies outside the footprint");
          hasValidPoints = false;
        }
      }
      if (segmentIndex > 0) {
        const previous = lane.segments[segmentIndex - 1];
        if (
          previous.end &&
          segment.start &&
          distance(previous.end, segment.start) > pixelTolerance
        ) {
          error(`${segmentPath}.start`, "curve gap exceeds 1 mm");
        }
      }
      if (hasValidPoints) {
        lengthPx += segmentLength(segment);
        if (triangles && !segmentWithinTriangles(segment, triangles)) {
          error(segmentPath, "lies outside the occupied triangles");
        }
      }
    }
    if (
      from &&
      to &&
      Number.isInteger(from.heightSteps) &&
      Number.isInteger(to.heightSteps)
    ) {
      const distanceTiles = lengthPx / config.tilePixels;
      if (
        distanceTiles <= 0 ||
        Math.abs(to.heightSteps - from.heightSteps) >
          distanceTiles * config.maxRoadRiseStepsPerTile + pixelTolerance
      ) {
        error(path, "grade exceeds the configured rise per tile");
      }
    }
  }

  for (const connector of connectors.values()) {
    for (const signature of connector.signature.lanes) {
      const key = `${connector.id}|${signature.direction}|${signature.type}|${signature.lateralOffsetPx}`;
      const terminalTransition =
        ["end_join", "diag_in"].includes(piece.shape) &&
        piece.mesh_hints?.incompatibleLanesTerminate === true;
      const terminalSidewalk =
        signature.type === "sidewalk" &&
        ((piece.mesh_hints?.minorSidewalksTerminate === true &&
          connector.signature.profile ===
            piece.mesh_hints?.junction?.minorProfile) ||
          (piece.mesh_hints?.mainSidewalksTerminate === true &&
            connector.signature.profile ===
              piece.mesh_hints?.junction?.mainProfile));
      if (
        !usedSignatures.has(key) &&
        !oneWayDeadEnd &&
        !terminalTransition &&
        !terminalSidewalk
      ) {
        error(
          `connectors.${connector.id}.signature`,
          "lane has no connecting curve",
        );
      }
    }
  }

  return errors;
}

export function validateRoadCatalog(catalog) {
  const errors = [];
  if (
    !catalog ||
    catalog.schemaVersion !== config.roads.catalogSchemaVersion ||
    !Array.isArray(catalog.pieces)
  ) {
    return [
      "catalog: requires the configured schema version and a pieces array",
    ];
  }
  const ids = new Set();
  for (const piece of catalog.pieces) {
    const pieceId = piece && typeof piece.id === "string" ? piece.id : "piece";
    if (ids.has(pieceId)) errors.push(`${pieceId}: duplicate piece id`);
    ids.add(pieceId);
    errors.push(...validateRoadPiece(piece));
  }
  return errors;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const catalog = JSON.parse(
    await readFile(resolve(root, "assets/roads/catalog.json"), "utf8"),
  );
  const errors = validateRoadCatalog(catalog);
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(`Validated ${catalog.pieces.length} road pieces.`);
  }
}
