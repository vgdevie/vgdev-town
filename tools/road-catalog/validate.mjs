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
  "t",
  "x",
  "curve",
  "slope",
  "transition",
  "aux_start",
  "aux",
  "aux_end",
  "diverge",
  "merge",
  "ramp_junction",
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
  if (segment.type === "line") return distance(segment.start, segment.end);
  if (segment.type === "arc") {
    return segment.radius * Math.abs(segment.sweepRadians);
  }
  const pointAt = (t) => {
    const inverse = 1 - t;
    return {
      x:
        inverse ** 3 * segment.start.x +
        3 * inverse ** 2 * t * segment.control1.x +
        3 * inverse * t ** 2 * segment.control2.x +
        t ** 3 * segment.end.x,
      z:
        inverse ** 3 * segment.start.z +
        3 * inverse ** 2 * t * segment.control1.z +
        3 * inverse * t ** 2 * segment.control2.z +
        t ** 3 * segment.end.z,
    };
  };
  let length = 0;
  let previous = segment.start;
  for (let step = 1; step <= config.curveValidationSubdivisions; step += 1) {
    const point = pointAt(step / config.curveValidationSubdivisions);
    length += distance(previous, point);
    previous = point;
  }
  return length;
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
      ["widthTiles", "heightTiles", "mask"],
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
        error(
          `${path}.signature.profile`,
          "must be a known road profile",
        );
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
      if (!["line", "cubic", "arc"].includes(segment.type)) {
        error(`${segmentPath}.type`, "unsupported curve segment");
        continue;
      }
      const segmentKeys =
        segment.type === "line"
          ? ["type", "start", "end"]
          : segment.type === "cubic"
            ? ["type", "start", "control1", "control2", "end"]
            : [
                "type",
                "start",
                "end",
                "center",
                "radius",
                "startAngleRadians",
                "sweepRadians",
              ];
      validateObjectKeys(
        segment,
        segmentPath,
        segmentKeys,
        segmentKeys,
        error,
      );
      const requiredPoints =
        segment.type === "line"
          ? ["start", "end"]
          : segment.type === "cubic"
            ? ["start", "control1", "control2", "end"]
            : ["start", "end", "center"];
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
      if (segment.type === "arc") {
        const values = [
          segment.radius,
          segment.startAngleRadians,
          segment.sweepRadians,
        ];
        if (values.some((value) => !isFiniteNumber(value))) {
          error(segmentPath, "arc radius and angles must be finite");
          hasValidPoints = false;
        } else if (segment.radius <= 0 || segment.sweepRadians === 0) {
          error(segmentPath, "arc radius and sweep must be non-zero");
          hasValidPoints = false;
        } else {
          const startRadius = distance(segment.start, segment.center);
          const endRadius = distance(segment.end, segment.center);
          const expectedStart = {
            x:
              segment.center.x +
              segment.radius * Math.cos(segment.startAngleRadians),
            z:
              segment.center.z +
              segment.radius * Math.sin(segment.startAngleRadians),
          };
          const endAngle = segment.startAngleRadians + segment.sweepRadians;
          const expectedEnd = {
            x: segment.center.x + segment.radius * Math.cos(endAngle),
            z: segment.center.z + segment.radius * Math.sin(endAngle),
          };
          if (
            Math.abs(startRadius - segment.radius) > pixelTolerance ||
            Math.abs(endRadius - segment.radius) > pixelTolerance ||
            distance(expectedStart, segment.start) > pixelTolerance ||
            distance(expectedEnd, segment.end) > pixelTolerance
          ) {
            error(segmentPath, "arc points do not match its radius and angles");
          }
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
      if (hasValidPoints) lengthPx += segmentLength(segment);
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
      if (!usedSignatures.has(key)) {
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
    return ["catalog: requires the configured schema version and a pieces array"];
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
