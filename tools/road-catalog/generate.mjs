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
const smoothTurnSegments = 4;
const smoothTurnRadiusRatio = 0.5;
const smoothTurnHandleRatio = 0.5522847498;
const smoothTurnPrecision = 256;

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

function sideDirection(side, travel, reversed = false) {
  const alongPositiveAxis = travel === "forward";
  const positiveBoundary = side === "north" || side === "east";
  const direction = alongPositiveAxis === positiveBoundary ? "out" : "in";
  return reversed ? (direction === "out" ? "in" : "out") : direction;
}

function makeConnector(profileId, side, reversed = false, offsetPx) {
  const profile = profiles[profileId];
  const widthPx = profile.widthTiles * tilePixels;
  const lanesBySide = laneOffsets(profile);
  return {
    id: side,
    side,
    offsetPx: offsetPx ?? widthPx / 2,
    signature: {
      profile: profileId,
      lanes: lanesBySide
        .map((lane) => ({
          type: lane.type,
          direction: sideDirection(side, lane.travel, reversed),
          lateralOffsetPx: lane.lateralOffsetPx,
        }))
        .sort(compareLaneSignatures),
    },
    heightSteps: 0,
  };
}

function makeLanePaths(connectors, allowedPortPairs, shape, widthPx, heightPx) {
  const lanes = [];
  for (const from of connectors) {
    for (const entry of from.signature.lanes) {
      if (entry.direction !== "in") continue;
      for (const to of connectors) {
        if (!allowedPortPairs.has(`${from.id}:${to.id}`)) continue;
        if (
          from.id === to.id &&
          profiles[from.signature.profile].backwardLanes === 0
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
            speedKmh: profiles[from.signature.profile].speedKmh,
            from: from.id,
            to: to.id,
            segments: segmentsBetween(
              from,
              to,
              start,
              end,
              Math.min(widthPx, heightPx) / 2,
              shape,
              widthPx,
              heightPx,
              entry,
              exit,
            ),
          });
        }
      }
    }
  }
  return lanes;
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

function smoothTurnPath(start, end, corner, sizePx) {
  const incomingLength = Math.hypot(corner.x - start.x, corner.z - start.z);
  const outgoingLength = Math.hypot(end.x - corner.x, end.z - corner.z);
  const radius =
    Math.min(sizePx, incomingLength, outgoingLength) * smoothTurnRadiusRatio;
  if (radius <= Number.EPSILON) return null;

  const incoming = {
    x: (corner.x - start.x) / incomingLength,
    z: (corner.z - start.z) / incomingLength,
  };
  const outgoing = {
    x: (end.x - corner.x) / outgoingLength,
    z: (end.z - corner.z) / outgoingLength,
  };
  const curveStart = {
    x: corner.x - incoming.x * radius,
    z: corner.z - incoming.z * radius,
  };
  const curveEnd = {
    x: corner.x + outgoing.x * radius,
    z: corner.z + outgoing.z * radius,
  };
  const handle = radius * smoothTurnHandleRatio;
  const controlStart = {
    x: curveStart.x + incoming.x * handle,
    z: curveStart.z + incoming.z * handle,
  };
  const controlEnd = {
    x: curveEnd.x - outgoing.x * handle,
    z: curveEnd.z - outgoing.z * handle,
  };
  const pointAt = (t) => {
    const inverse = 1 - t;
    return {
      x:
        Math.round(
          (inverse ** 3 * curveStart.x +
            3 * inverse ** 2 * t * controlStart.x +
            3 * inverse * t ** 2 * controlEnd.x +
            t ** 3 * curveEnd.x) *
            smoothTurnPrecision,
        ) / smoothTurnPrecision,
      z:
        Math.round(
          (inverse ** 3 * curveStart.z +
            3 * inverse ** 2 * t * controlStart.z +
            3 * inverse * t ** 2 * controlEnd.z +
            t ** 3 * curveEnd.z) *
            smoothTurnPrecision,
        ) / smoothTurnPrecision,
    };
  };
  const points = [start, curveStart];
  for (let step = 1; step <= smoothTurnSegments; step++) {
    points.push(pointAt(step / smoothTurnSegments));
  }
  points.push(end);
  const distinct = points.filter(
    (point, index) =>
      index === 0 ||
      Math.hypot(point.x - points[index - 1].x, point.z - points[index - 1].z) >
        Number.EPSILON,
  );
  return distinct.slice(1).map((point, index) => ({
    type: "line",
    start: distinct[index],
    end: point,
  }));
}

function segmentsBetween(
  from,
  to,
  start,
  end,
  sizePx,
  shape,
  widthPx,
  heightPx,
  entry,
  exit,
) {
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
  if (
    ["diag_t", "diag_x", "side_join"].includes(shape) &&
    (from.id.startsWith("diagonal_") || to.id.startsWith("diagonal_"))
  ) {
    const diagonalOffset = from.id.startsWith("diagonal_")
      ? entry.lateralOffsetPx
      : exit.lateralOffsetPx;
    const straightOffset = from.id.startsWith("straight_")
      ? entry.lateralOffsetPx
      : exit.lateralOffsetPx;
    const center = {
      x: widthPx / 2 + diagonalOffset / 2,
      z: heightPx / 2 + straightOffset / 2,
    };
    return [
      { type: "line", start, end: center },
      { type: "line", start: center, end },
    ];
  }
  const corner = fromVertical
    ? { x: start.x, z: end.z }
    : { x: end.x, z: start.z };
  if (
    ["turn_90", "t", "x", "diag_t", "diag_x", "side_join"].includes(shape) &&
    fromVertical !== toVertical
  ) {
    const highwayRampBranch =
      shape === "t" &&
      [from.signature.profile, to.signature.profile].includes("highway") &&
      [from.signature.profile, to.signature.profile].includes("ramp");
    if (highwayRampBranch) {
      const smooth = smoothTurnPath(start, end, corner, sizePx);
      if (smooth) return smooth;
    }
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
  meshHints = {},
}) {
  const profile = profiles[profileId];
  const widthTiles = profile.widthTiles;
  const heightTiles = profile.widthTiles;
  const widthPx = widthTiles * tilePixels;
  const heightPx = heightTiles * tilePixels;
  const connectors = sides.map((side) => ({
    ...makeConnector(profileId, side),
    heightSteps: slope && side === "north" ? 1 : 0,
  }));
  const lanes = makeLanePaths(
    connectors,
    allowedPortPairs,
    shape,
    widthPx,
    heightPx,
  );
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
      ...meshHints,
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

function pushPairedPiece({
  mainProfile,
  minorProfile,
  shape,
  mainSides,
  minorSides,
  mainReverse = false,
  minorReverse = false,
  variant = "",
  meshHints,
}) {
  const profile = profiles[mainProfile];
  const widthTiles = profile.widthTiles;
  const heightTiles = profile.widthTiles;
  const widthPx = widthTiles * tilePixels;
  const heightPx = heightTiles * tilePixels;
  const connectors = [
    ...mainSides.map((side) => makeConnector(mainProfile, side, mainReverse)),
    ...minorSides.map((side) =>
      makeConnector(minorProfile, side, minorReverse),
    ),
  ];
  const lanes = makeLanePaths(
    connectors,
    allPairs(connectors.map((connector) => connector.id)),
    shape,
    widthPx,
    heightPx,
  );
  const mask = Array.from({ length: heightTiles }, (_, z) =>
    Array.from({ length: widthTiles }, (_, x) => [x, z]),
  ).flat();
  const directionSuffix = `${Number(mainReverse)}${Number(minorReverse)}`;
  const pieceName = `${shape}_${minorProfile}${variant ? `_${variant}` : ""}_${directionSuffix}`;
  pieces.push({
    schemaVersion: roads.catalogSchemaVersion,
    id: `core:${mainProfile}/${pieceName}`,
    profile: mainProfile,
    shape,
    footprint: {
      widthTiles,
      heightTiles,
      mask,
      triangles: mask.flatMap(([x, z]) =>
        (shape === "diag_in" ? ["n", "w"] : ["n", "e", "s", "w"]).map(
          (side) => [x, z, side],
        ),
      ),
    },
    heights: { baseSteps: 0 },
    connectors,
    lanes,
    mesh_hints: {
      markings: mainProfile === "dirt" ? "none" : "standard",
      sidewalks: profile.sidewalkPixelsPerSide > 0,
      barriers: profile.barrierPixelsTotal > 0,
      ...meshHints,
    },
  });
  return { connectors, lanes };
}

function pushDiagonalJunction({
  mainProfile,
  minorProfile,
  shape,
  straightProfile,
  diagonalProfile,
  mainReverse,
  minorReverse,
  anti = false,
}) {
  const widthTiles = 2;
  const heightTiles = 1;
  const widthPx = widthTiles * tilePixels;
  const heightPx = heightTiles * tilePixels;
  const equalPriority =
    profiles[mainProfile].priorityClass ===
    profiles[minorProfile].priorityClass;
  const reverseFor = (profileId) =>
    profileId === mainProfile ? mainReverse : minorReverse;
  const halfTile = tilePixels / 2;
  const connectorSpecs = [
    {
      id: "straight_west",
      profile: straightProfile,
      side: "west",
      offset: halfTile,
    },
    {
      id: "straight_east",
      profile: straightProfile,
      side: "east",
      offset: halfTile,
    },
    {
      id: "diagonal_south",
      profile: diagonalProfile,
      side: "south",
      offset: anti ? tilePixels + halfTile : halfTile,
    },
    ...(shape === "diag_x"
      ? [
          {
            id: "diagonal_north",
            profile: diagonalProfile,
            side: "north",
            offset: anti ? halfTile : tilePixels + halfTile,
          },
        ]
      : []),
  ];
  const connectors = connectorSpecs.map(({ id, profile, side, offset }) => ({
    ...makeConnector(
      profile,
      side,
      mainProfile === minorProfile
        ? id.startsWith("straight_")
          ? mainReverse
          : minorReverse
        : reverseFor(profile),
      offset,
    ),
    id,
  }));
  const lanes = makeLanePaths(
    connectors,
    allPairs(connectors.map(({ id }) => id)),
    shape,
    widthPx,
    heightPx,
  );
  const mask = [
    [0, 0],
    [1, 0],
  ];
  const diagonalBranch = shape === "diag_t" || shape === "side_join";
  const stopLines = equalPriority
    ? []
    : minorProfile === straightProfile
      ? ["straight_west", "straight_east"]
      : shape === "diag_x"
        ? ["diagonal_south", "diagonal_north"]
        : ["diagonal_south"];
  const variant =
    straightProfile === mainProfile ? "main_straight" : "minor_straight";
  const directionSuffix = `${Number(mainReverse)}${Number(minorReverse)}`;
  const pieceName = `${shape}${anti ? "_anti" : ""}_${minorProfile}_${variant}_${directionSuffix}`;
  pieces.push({
    schemaVersion: roads.catalogSchemaVersion,
    id: `core:${mainProfile}/${pieceName}`,
    profile: mainProfile,
    shape,
    footprint: {
      widthTiles,
      heightTiles,
      mask,
      triangles: mask.flatMap(([x, z]) =>
        ["n", "e", "s", "w"].map((side) => [x, z, side]),
      ),
    },
    heights: { baseSteps: 0 },
    connectors,
    lanes,
    mesh_hints: {
      markings: mainProfile === "dirt" ? "none" : "standard",
      sidewalks: profiles[mainProfile].sidewalkPixelsPerSide > 0,
      barriers: profiles[mainProfile].barrierPixelsTotal > 0,
      diagonalWidthPixels:
        profiles[diagonalProfile].forwardLanes *
          profiles[diagonalProfile].diagonalLaneWidthPixels +
        profiles[diagonalProfile].backwardLanes *
          profiles[diagonalProfile].diagonalLaneWidthPixels +
        2 * profiles[diagonalProfile].diagonalCurbPixels,
      diagonalCurbPixels: profiles[diagonalProfile].diagonalCurbPixels,
      diagonalTurnSpeedPenalty: false,
      junction: {
        mainProfile,
        minorProfile,
        mainPriority: profiles[mainProfile].priorityClass,
        minorPriority: profiles[minorProfile].priorityClass,
        equalPriority,
        straightProfile,
        diagonalProfile,
        stopLines,
      },
      ...(diagonalBranch && diagonalProfile === minorProfile
        ? {
            minorSidewalksTerminate:
              profiles[minorProfile].sidewalkPixelsPerSide > 0,
          }
        : {}),
      ...(diagonalBranch && diagonalProfile === mainProfile
        ? {
            mainSidewalksTerminate:
              profiles[mainProfile].sidewalkPixelsPerSide > 0,
          }
        : {}),
    },
  });
}

function flowVariants(profileId) {
  return profiles[profileId].backwardLanes === 0 ? [false, true] : [false];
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
    // The 45° curb break fits the N/W half, leaving the other half for a parallel diagonal.
    triangleSides: ["n", "w"],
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
  } else {
    for (const shape of ["t", "x"]) {
      makePiece({
        profileId,
        shape,
        sides:
          shape === "t"
            ? ["north", "east", "west"]
            : ["north", "east", "south", "west"],
        allowedPortPairs: allPairs(
          shape === "t"
            ? ["north", "east", "west"]
            : ["north", "east", "south", "west"],
        ),
        meshHints: {
          junction: {
            mainProfile: profileId,
            minorProfile: profileId,
            mainPriority: profiles[profileId].priorityClass,
            minorPriority: profiles[profileId].priorityClass,
            equalPriority: true,
            throughProfile: profileId,
            stopLines: [],
          },
        },
      });
    }
  }
}

const intersectionProfiles = Object.keys(profiles);
for (
  let firstIndex = 0;
  firstIndex < intersectionProfiles.length;
  firstIndex++
) {
  for (
    let secondIndex = firstIndex + 1;
    secondIndex < intersectionProfiles.length;
    secondIndex++
  ) {
    const firstProfile = intersectionProfiles[firstIndex];
    const secondProfile = intersectionProfiles[secondIndex];
    const firstPriority = profiles[firstProfile].priorityClass;
    const secondPriority = profiles[secondProfile].priorityClass;
    const equalPriority = firstPriority === secondPriority;
    const [mainProfile, minorProfile] =
      firstPriority > secondPriority ||
      (equalPriority && firstProfile < secondProfile)
        ? [firstProfile, secondProfile]
        : [secondProfile, firstProfile];
    for (const mainReverse of flowVariants(mainProfile)) {
      for (const minorReverse of flowVariants(minorProfile)) {
        for (const shape of ["t", "x"]) {
          const layouts =
            shape === "t"
              ? [
                  {
                    variant: "main_through",
                    mainSides: ["north", "south"],
                    minorSides: ["east"],
                    throughProfile: mainProfile,
                  },
                  {
                    variant: "minor_through",
                    mainSides: ["east"],
                    minorSides: ["north", "south"],
                    throughProfile: minorProfile,
                  },
                ]
              : [
                  {
                    variant: "",
                    mainSides: ["north", "south"],
                    minorSides: ["east", "west"],
                    throughProfile: mainProfile,
                  },
                ];
          for (const layout of layouts) {
            pushPairedPiece({
              mainProfile,
              minorProfile,
              shape,
              mainSides: layout.mainSides,
              minorSides: layout.minorSides,
              mainReverse,
              minorReverse,
              variant: layout.variant,
              meshHints: {
                junction: {
                  mainProfile,
                  minorProfile,
                  mainPriority: profiles[mainProfile].priorityClass,
                  minorPriority: profiles[minorProfile].priorityClass,
                  equalPriority,
                  throughProfile: layout.throughProfile,
                  stopLines: equalPriority ? [] : layout.minorSides,
                },
                minorSidewalksTerminate:
                  layout.minorSides.length === 1 &&
                  profiles[minorProfile].sidewalkPixelsPerSide > 0,
                mainSidewalksTerminate:
                  layout.mainSides.length === 1 &&
                  profiles[mainProfile].sidewalkPixelsPerSide > 0,
              },
            });
          }
        }
      }
    }
  }
}

const diagonalProfiles = Object.keys(profiles);
for (let firstIndex = 0; firstIndex < diagonalProfiles.length; firstIndex++) {
  for (
    let secondIndex = firstIndex;
    secondIndex < diagonalProfiles.length;
    secondIndex++
  ) {
    const firstProfile = diagonalProfiles[firstIndex];
    const secondProfile = diagonalProfiles[secondIndex];
    const firstPriority = profiles[firstProfile].priorityClass;
    const secondPriority = profiles[secondProfile].priorityClass;
    const [mainProfile, minorProfile] =
      firstPriority > secondPriority ||
      (firstPriority === secondPriority && firstProfile < secondProfile)
        ? [firstProfile, secondProfile]
        : [secondProfile, firstProfile];
    for (const mainReverse of flowVariants(mainProfile)) {
      for (const minorReverse of flowVariants(minorProfile)) {
        for (const straightProfile of new Set([mainProfile, minorProfile])) {
          const diagonalProfile =
            straightProfile === mainProfile ? minorProfile : mainProfile;
          const shapes =
            straightProfile === "highway" && diagonalProfile === "highway"
              ? ["side_join", "diag_t", "diag_x"]
              : straightProfile === "highway"
                ? ["side_join", "diag_x"]
                : ["diag_t", "diag_x"];
          for (const shape of shapes) {
            // Mirroring swaps the driving side, so the crossing needs both diagonal handednesses.
            for (const anti of shape === "diag_x" ? [false, true] : [false]) {
              pushDiagonalJunction({
                mainProfile,
                minorProfile,
                shape,
                straightProfile,
                diagonalProfile,
                mainReverse,
                minorReverse,
                anti,
              });
            }
          }
        }
      }
    }
  }
}

for (const minorProfile of intersectionProfiles.filter(
  (profileId) => profileId !== "highway",
)) {
  for (const mainReverse of flowVariants("highway")) {
    for (const minorReverse of flowVariants(minorProfile)) {
      const { connectors, lanes } = pushPairedPiece({
        mainProfile: "highway",
        minorProfile,
        shape: "side_join",
        mainSides: ["north", "south"],
        minorSides: ["east"],
        mainReverse,
        minorReverse,
        meshHints: {
          junction: {
            mainProfile: "highway",
            minorProfile,
            mainPriority: profiles.highway.priorityClass,
            minorPriority: profiles[minorProfile].priorityClass,
            equalPriority: false,
            stopLines: ["east"],
          },
          minorSidewalksTerminate: true,
        },
      });
      if (
        !lanes.some(
          (lane) =>
            lane.type === "drive" &&
            connectors.find((connector) => connector.id === lane.from)
              ?.signature.profile !==
              connectors.find((connector) => connector.id === lane.to)
                ?.signature.profile,
        )
      ) {
        pieces.pop();
      }
    }
  }
}

const allProfiles = Object.keys(profiles).sort();
for (let firstIndex = 0; firstIndex < allProfiles.length; firstIndex++) {
  for (
    let secondIndex = firstIndex + 1;
    secondIndex < allProfiles.length;
    secondIndex++
  ) {
    const fromProfile = allProfiles[firstIndex];
    const toProfile = allProfiles[secondIndex];
    for (const fromReverse of flowVariants(fromProfile)) {
      for (const toReverse of flowVariants(toProfile)) {
        for (const shape of ["end_join", "diag_in"]) {
          for (const swapped of shape === "diag_in" ? [false, true] : [false])
            pushPairedPiece({
              mainProfile: fromProfile,
              minorProfile: toProfile,
              shape,
              mainSides: [swapped ? "west" : "north"],
              minorSides: [
                shape === "end_join" ? "south" : swapped ? "north" : "west",
              ],
              variant: swapped ? "swapped" : "",
              mainReverse: fromReverse,
              minorReverse: toReverse,
              meshHints: {
                transition: {
                  fromProfile,
                  toProfile,
                  incompatibleLanesTerminate: true,
                },
                incompatibleLanesTerminate: true,
              },
            });
        }
      }
    }
  }
}

{
  const center = tilePixels / 2;
  const width = roads.rampJunctionFootprintTiles;
  const length = roads.rampJunctionLengthTiles;
  const widthPx = width * tilePixels;
  const lengthPx = length * tilePixels;
  const inlet = makeConnector("highway", "south", false, center);
  const exits = ["left", "right"].map((id, index) => ({
    ...makeConnector("ramp", "north", false, center + index * tilePixels),
    id,
  }));
  // Both lanes drift sideways along a smoothstep S-curve over the whole length, so the
  // carriageway widens gradually and the gore between the ramps opens from a point.
  const sCurve = (start, end) => {
    const count = length * smoothTurnSegments;
    const quantize = (value) =>
      Math.round(value * smoothTurnPrecision) / smoothTurnPrecision;
    const point = (step) => {
      const t = step / count;
      const eased = t * t * (3 - 2 * t);
      return {
        x: quantize(start.x + (end.x - start.x) * eased),
        z: quantize(start.z + (end.z - start.z) * t),
      };
    };
    return Array.from({ length: count }, (_, step) => ({
      type: "line",
      start: point(step),
      end: point(step + 1),
    }));
  };
  const mask = [];
  const triangles = [];
  for (let z = 0; z < length; z++) {
    for (let x = 0; x < width; x++) {
      // Next to the highway end only the half towards the gore is paved, so the outer
      // shoulder widens diagonally instead of stepping out by a whole tile.
      const sides =
        x > 0 && z === length - 1 ? ["n", "w"] : ["n", "e", "s", "w"];
      mask.push([x, z]);
      for (const side of sides) triangles.push([x, z, side]);
    }
  }
  pieces.push({
    schemaVersion: roads.catalogSchemaVersion,
    id: "core:highway/ramp_junction",
    profile: "highway",
    shape: "ramp_junction",
    heights: { baseSteps: 0 },
    footprint: {
      widthTiles: width,
      heightTiles: length,
      mask,
      triangles,
    },
    connectors: [inlet, ...exits],
    lanes: exits.map((outlet, index) => ({
      id: `lane_${index}`,
      type: "drive",
      direction: "forward",
      speedKmh: profiles.ramp.speedKmh,
      from: inlet.id,
      to: outlet.id,
      segments: sCurve(
        boundaryPoint(inlet, inlet.signature.lanes[index], widthPx, lengthPx),
        boundaryPoint(outlet, outlet.signature.lanes[0], widthPx, lengthPx),
      ),
    })),
    mesh_hints: {},
  });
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
