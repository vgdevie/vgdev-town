import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const profilePath = resolve(root, "assets/roads/profiles.json");
const outputDirectory = resolve(root, "assets/roads/pieces");
const catalogPath = resolve(root, "assets/roads/catalog.json");
const config = JSON.parse(await readFile(profilePath));
const pieces = [];
const { tilePixels, roads, profiles } = config;

async function readFile(path) {
  const { readFile } = await import("node:fs/promises");
  return readFile(path, "utf8");
}

function laneOffsets(profile) {
  const laneWidth = profile.laneWidthPixels;
  const sideClearance =
    profile.sidewalkPixelsPerSide +
    profile.shoulderPixelsTotal / 2 +
    profile.barrierPixelsTotal / 2;
  const drivingLaneCount = profile.forwardLanes + profile.backwardLanes;
  const forward =
    profile.backwardLanes === 0
      ? Array.from(
          { length: profile.forwardLanes },
          (_, index) => (index - (profile.forwardLanes - 1) / 2) * laneWidth,
        )
      : Array.from(
          { length: profile.forwardLanes },
          (_, index) => laneWidth / 2 + index * laneWidth,
        );
  const backward = Array.from(
    { length: profile.backwardLanes },
    (_, index) => -(laneWidth / 2 + index * laneWidth),
  );
  const availableHalfWidth = profile.widthPixels / 2 - sideClearance;
  if (
    [...forward, ...backward].some(
      (offset) => Math.abs(offset) + laneWidth / 2 > availableHalfWidth,
    ) ||
    drivingLaneCount * laneWidth +
      profile.sidewalkPixelsPerSide * 2 +
      profile.shoulderPixelsTotal +
      profile.barrierPixelsTotal !==
      profile.widthPixels
  ) {
    throw new Error("Road profile lane layout does not match its width.");
  }
  const lanes = [
    ...forward.map((lateralOffsetPx, index) => ({
      type: "drive",
      travel: "forward",
      index,
      lateralOffsetPx,
    })),
    ...backward.map((lateralOffsetPx, index) => ({
      type: "drive",
      travel: "backward",
      index,
      lateralOffsetPx,
    })),
  ];
  if (profile.sidewalkPixelsPerSide > 0) {
    const sidewalkOffset =
      profile.widthPixels / 2 - profile.sidewalkPixelsPerSide / 2;
    for (const sign of [-1, 1]) {
      for (const travel of ["forward", "backward"]) {
        lanes.push({
          type: "sidewalk",
          travel,
          index: sign,
          lateralOffsetPx: sign * sidewalkOffset,
        });
      }
    }
  }
  return lanes;
}

function sideDirection(side, travel) {
  const alongPositiveAxis = travel === "forward";
  const positiveBoundary = side === "north" || side === "east";
  return alongPositiveAxis === positiveBoundary ? "out" : "in";
}

function compareLaneSignatures(left, right) {
  const offsetDifference = left.lateralOffsetPx - right.lateralOffsetPx;
  if (offsetDifference !== 0) return offsetDifference;
  if (left.direction !== right.direction) {
    return left.direction < right.direction ? -1 : 1;
  }
  if (left.type !== right.type) return left.type < right.type ? -1 : 1;
  return 0;
}

function boundaryPoint(connector, signature, widthPx, heightPx) {
  const offset = signature.lateralOffsetPx;
  switch (connector.side) {
    case "north":
      return { x: connector.offsetPx + offset, z: 0 };
    case "east":
      return { x: widthPx, z: connector.offsetPx + offset };
    case "south":
      return { x: connector.offsetPx + offset, z: heightPx };
    case "west":
      return { x: 0, z: connector.offsetPx + offset };
  }
}

function inward(side, distance) {
  switch (side) {
    case "north":
      return { x: 0, z: distance };
    case "east":
      return { x: -distance, z: 0 };
    case "south":
      return { x: 0, z: -distance };
    case "west":
      return { x: distance, z: 0 };
  }
}

function segmentsBetween(from, to, start, end, sizePx, shape) {
  if (from.side === to.side) {
    const offset = inward(from.side, sizePx / 2);
    const middle = { x: start.x + offset.x, z: start.z + offset.z };
    return [
      { type: "line", start, end: middle },
      { type: "line", start: middle, end },
    ];
  }
  const fromVertical = from.side === "north" || from.side === "south";
  const toVertical = to.side === "north" || to.side === "south";
  const corner = fromVertical
    ? { x: start.x, z: end.z }
    : { x: end.x, z: start.z };
  if (["turn_90", "t", "x"].includes(shape) && fromVertical !== toVertical) {
    return [
      { type: "line", start, end: corner },
      { type: "line", start: corner, end },
    ];
  }
  return [{ type: "line", start, end }];
}

function makePiece({
  profileId,
  shape,
  sides,
  allowedPortPairs,
  slope = false,
  triangleSides,
  diagonal = false,
}) {
  const profile = profiles[profileId];
  const widthTiles = profile.widthTiles;
  const heightTiles = profile.widthTiles;
  const widthPx = widthTiles * tilePixels;
  const heightPx = heightTiles * tilePixels;
  const lanesBySide = laneOffsets(profile);
  const connectors = sides.map((side) => ({
    id: side,
    side,
    offsetPx: side === "north" || side === "south" ? widthPx / 2 : heightPx / 2,
    signature: {
      profile: profileId,
      lanes: lanesBySide
        .map((lane) => ({
          type: lane.type,
          direction: sideDirection(side, lane.travel),
          lateralOffsetPx: lane.lateralOffsetPx,
        }))
        .sort(compareLaneSignatures),
    },
    heightSteps: slope && side === "north" ? 1 : 0,
  }));
  const lanes = [];
  for (const from of connectors) {
    for (const entry of from.signature.lanes) {
      if (entry.direction !== "in") continue;
      for (const to of connectors) {
        if (
          !allowedPortPairs.has(`${from.id}:${to.id}`) ||
          (from.id === to.id && profile.backwardLanes === 0)
        ) {
          continue;
        }
        for (const exit of to.signature.lanes) {
          if (exit.direction !== "out" || exit.type !== entry.type) continue;
          if (
            entry.type === "sidewalk" &&
            ((from.side === "north" && to.side === "south") ||
              (from.side === "south" && to.side === "north") ||
              (from.side === "east" && to.side === "west") ||
              (from.side === "west" && to.side === "east")) &&
            Math.sign(entry.lateralOffsetPx) !== Math.sign(exit.lateralOffsetPx)
          ) {
            continue;
          }
          const start = boundaryPoint(from, entry, widthPx, heightPx);
          const end = boundaryPoint(to, exit, widthPx, heightPx);
          lanes.push({
            id: `lane_${lanes.length}`,
            type: entry.type,
            direction: "forward",
            speedKmh: profile.speedKmh,
            from: from.id,
            to: to.id,
            segments: segmentsBetween(
              from,
              to,
              start,
              end,
              Math.min(widthPx, heightPx) / 2,
              shape,
            ),
          });
        }
      }
    }
  }
  const mask = Array.from({ length: heightTiles }, (_, z) =>
    Array.from({ length: widthTiles }, (_, x) => [x, z]),
  ).flat();
  const triangles = triangleSides
    ? mask.flatMap(([x, z]) => triangleSides.map((side) => [x, z, side]))
    : mask.flatMap(([x, z]) =>
        ["n", "e", "s", "w"].map((side) => [x, z, side]),
      );
  pieces.push({
    schemaVersion: roads.catalogSchemaVersion,
    id: `core:${profileId}/${shape}`,
    profile: profileId,
    shape,
    footprint: {
      widthTiles,
      heightTiles,
      mask,
      triangles,
    },
    heights: { baseSteps: 0 },
    connectors,
    lanes,
    mesh_hints: {
      markings: profileId === "dirt" ? "none" : "standard",
      sidewalks: profile.sidewalkPixelsPerSide > 0,
      barriers: profile.barrierPixelsTotal > 0,
      ...(diagonal
        ? {
            diagonalWidthPixels:
              profile.forwardLanes * profile.diagonalLaneWidthPixels +
              profile.backwardLanes * profile.diagonalLaneWidthPixels +
              2 * profile.diagonalCurbPixels,
            diagonalCurbPixels: profile.diagonalCurbPixels,
            diagonalTurnSpeedPenalty: false,
          }
        : {}),
    },
  });
}

function allPairs(sides, allowSame = false) {
  return new Set(
    sides.flatMap((from) =>
      sides
        .filter((to) => allowSame || to !== from)
        .map((to) => `${from}:${to}`),
    ),
  );
}

for (const profileId of Object.keys(profiles)) {
  makePiece({
    profileId,
    shape: "straight",
    sides: ["north", "south"],
    allowedPortPairs: new Set(["north:south", "south:north"]),
  });
  makePiece({
    profileId,
    shape: "slope",
    sides: ["north", "south"],
    allowedPortPairs: new Set(["north:south", "south:north"]),
    slope: true,
  });
  makePiece({
    profileId,
    shape: "turn_90",
    sides: ["south", "east"],
    allowedPortPairs: new Set(["south:east", "east:south"]),
  });
  makePiece({
    profileId,
    shape: "diag",
    sides: ["north", "west"],
    allowedPortPairs: new Set(["north:west", "west:north"]),
    triangleSides: ["n", "w"],
    diagonal: true,
  });
  makePiece({
    profileId,
    shape: "diag_in",
    sides: ["north", "west"],
    allowedPortPairs: new Set(["north:west", "west:north"]),
    diagonal: true,
  });

  if (profileId !== "highway") {
    makePiece({
      profileId,
      shape: "dead_end",
      sides: ["south"],
      allowedPortPairs: allPairs(["south"], true),
    });
    makePiece({
      profileId,
      shape: "t",
      sides: ["north", "east", "west"],
      allowedPortPairs: allPairs(["north", "east", "west"]),
    });
    makePiece({
      profileId,
      shape: "x",
      sides: ["north", "east", "south", "west"],
      allowedPortPairs: allPairs(["north", "east", "south", "west"]),
    });
  }
}

mkdirSync(outputDirectory, { recursive: true });
for (const entry of readdirSync(outputDirectory)) {
  if (entry.endsWith(".json")) rmSync(resolve(outputDirectory, entry));
}
pieces.sort((left, right) => left.id.localeCompare(right.id));
for (const piece of pieces) {
  const [profileId, shape] = piece.id.slice("core:".length).split("/");
  const path = resolve(outputDirectory, `${profileId}_${shape}.json`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(piece, null, 2)}\n`);
}
writeFileSync(
  catalogPath,
  `${JSON.stringify({ schemaVersion: roads.catalogSchemaVersion, pieces }, null, 2)}\n`,
);
console.log(`Generated ${pieces.length} road pieces.`);
