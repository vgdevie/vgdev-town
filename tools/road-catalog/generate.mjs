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
  const laneWidth = roads.laneWidthPixels;
  const sideClearance =
    profile.sidewalkPixelsPerSide + profile.shoulderPixelsTotal / 2;
  const innerOffset = profile.medianPixels / 2 + laneWidth / 2;
  const forward =
    profile.backwardLanes === 0 && profile.forwardLanes > 1
      ? Array.from(
          { length: profile.forwardLanes },
          (_, index) => (index - (profile.forwardLanes - 1) / 2) * laneWidth,
        )
      : profile.backwardLanes === 0 && profile.forwardLanes === 1
        ? [0]
        : Array.from(
            { length: profile.forwardLanes },
            (_, index) => innerOffset + index * laneWidth,
          );
  const backward = Array.from(
    { length: profile.backwardLanes },
    (_, index) => -(innerOffset + index * laneWidth),
  );
  const availableHalfWidth = profile.widthPixels / 2 - sideClearance;
  if (
    [...forward, ...backward].some(
      (offset) => Math.abs(offset) + laneWidth / 2 > availableHalfWidth,
    )
  ) {
    throw new Error("Road profile lane layout exceeds its width.");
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
    lanes.push(
      {
        type: "sidewalk",
        travel: "forward",
        index: 0,
        lateralOffsetPx: sidewalkOffset,
      },
      {
        type: "sidewalk",
        travel: "backward",
        index: 0,
        lateralOffsetPx: sidewalkOffset,
      },
      {
        type: "sidewalk",
        travel: "forward",
        index: 1,
        lateralOffsetPx: -sidewalkOffset,
      },
      {
        type: "sidewalk",
        travel: "backward",
        index: 1,
        lateralOffsetPx: -sidewalkOffset,
      },
    );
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

function segmentsBetween(from, to, start, end, widthPx, heightPx, shape) {
  if (from.side === to.side) {
    const offset = inward(from.side, Math.min(widthPx, heightPx) / 2);
    const first = { x: start.x + offset.x, z: start.z + offset.z };
    const second = { x: end.x + offset.x, z: end.z + offset.z };
    return [
      { type: "line", start, end: first },
      ...(first.x === second.x && first.z === second.z
        ? []
        : [{ type: "line", start: first, end: second }]),
      { type: "line", start: second, end },
    ];
  }
  const fromVertical = from.side === "north" || from.side === "south";
  const toVertical = to.side === "north" || to.side === "south";
  if (fromVertical !== toVertical && ["turn", "t", "x"].includes(shape)) {
    const corner = fromVertical
      ? { x: start.x, z: end.z }
      : { x: end.x, z: start.z };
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
  name,
  widthTiles,
  heightTiles,
  ports,
  heightSteps = {},
  mask,
  meshHints = {},
  allowedPortPairs,
}) {
  const widthPx = widthTiles * tilePixels;
  const heightPx = heightTiles * tilePixels;
  const connectorProfiles = new Map(
    ports.map((port) => [port.id, port.profileId ?? profileId]),
  );
  const connectors = ports.map((port) => {
    const profile = profiles[port.profileId ?? profileId];
    const laneList = port.lanes ?? laneOffsets(profile);
    return {
      id: port.id,
      side: port.side,
      offsetPx: port.offsetPx,
      signature: {
        profile: port.profileId ?? profileId,
        lanes: laneList
          .map((lane) => ({
            type: lane.type,
            direction: sideDirection(port.side, lane.travel),
            lateralOffsetPx: lane.lateralOffsetPx,
          }))
          .sort(compareLaneSignatures),
      },
      heightSteps: heightSteps[port.id] ?? 0,
    };
  });
  const lanes = [];
  for (const from of connectors) {
    for (const entry of from.signature.lanes) {
      if (entry.direction !== "in") continue;
      for (const to of connectors) {
        if (
          from.id === to.id &&
          !allowedPortPairs?.has(`${from.id}:${to.id}`)
        ) {
          continue;
        }
        if (
          from.id !== to.id &&
          allowedPortPairs &&
          !allowedPortPairs.has(`${from.id}:${to.id}`)
        ) {
          continue;
        }
        for (const exit of to.signature.lanes) {
          if (exit.direction !== "out") continue;
          const isAuxStart =
            shape === "aux_start" &&
            entry.type === "drive" &&
            exit.type === "aux";
          const isAuxEnd =
            shape === "aux_end" &&
            entry.type === "aux" &&
            exit.type === "drive";
          if (exit.type !== entry.type && !isAuxStart && !isAuxEnd) continue;
          const oppositeSides =
            (from.side === "north" && to.side === "south") ||
            (from.side === "south" && to.side === "north") ||
            (from.side === "east" && to.side === "west") ||
            (from.side === "west" && to.side === "east");
          if (
            entry.type === "sidewalk" &&
            oppositeSides &&
            Math.sign(entry.lateralOffsetPx) !== Math.sign(exit.lateralOffsetPx)
          ) {
            continue;
          }
          const start = boundaryPoint(from, entry, widthPx, heightPx);
          const end = boundaryPoint(to, exit, widthPx, heightPx);
          const laneType =
            entry.type === "aux" || exit.type === "aux" ? "aux" : entry.type;
          lanes.push({
            id: `lane_${lanes.length}`,
            type: laneType,
            direction: "forward",
            speedKmh: profiles[connectorProfiles.get(from.id)].speedKmh,
            ...(entry.type === laneType ? {} : { fromLaneType: entry.type }),
            ...(exit.type === laneType ? {} : { toLaneType: exit.type }),
            from: from.id,
            to: to.id,
            segments: segmentsBetween(
              from,
              to,
              start,
              end,
              widthPx,
              heightPx,
              shape,
            ),
          });
        }
      }
    }
  }
  const fullMask = Array.from({ length: heightTiles }, (_, z) =>
    Array.from({ length: widthTiles }, (_, x) => [x, z]),
  ).flat();
  const piece = {
    schemaVersion: roads.catalogSchemaVersion,
    id: `core:${profileId}/${name}`,
    profile: profileId,
    shape,
    footprint: {
      widthTiles,
      heightTiles,
      mask: mask ?? fullMask,
    },
    heights: { baseSteps: 0 },
    connectors,
    lanes,
    mesh_hints: {
      markings: "standard",
      sidewalks: profiles[profileId].sidewalkPixelsPerSide > 0,
      barriers: profileId.startsWith("highway"),
      ...meshHints,
    },
  };
  pieces.push(piece);
}

function northSouthPorts(
  profileId,
  widthTiles,
  heightTiles,
  portProfiles = {},
) {
  return [
    {
      id: "north",
      side: "north",
      offsetPx: (widthTiles * tilePixels) / 2,
      profileId: portProfiles.north ?? profileId,
    },
    {
      id: "south",
      side: "south",
      offsetPx: (widthTiles * tilePixels) / 2,
      profileId: portProfiles.south ?? profileId,
    },
  ];
}

function makeStraightAndSlope(profileId) {
  const profile = profiles[profileId];
  const widthTiles = profile.widthTiles;
  const ports = northSouthPorts(
    profileId,
    widthTiles,
    roads.straightLengthTiles,
  );
  makePiece({
    profileId,
    shape: "straight",
    name: "straight",
    widthTiles,
    heightTiles: roads.straightLengthTiles,
    ports,
    allowedPortPairs: new Set(["north:south", "south:north"]),
  });
  makePiece({
    profileId,
    shape: "slope",
    name: "slope",
    widthTiles,
    heightTiles: roads.straightLengthTiles,
    ports,
    heightSteps: { north: 1, south: 0 },
    allowedPortPairs: new Set(["north:south", "south:north"]),
  });
}

function makeIntersection(profileId, shape, portSides, name = shape) {
  const profile = profiles[profileId];
  const widthTiles = profile.widthTiles;
  const heightTiles = profile.widthTiles;
  const ports = portSides.map((side) => ({
    id: side,
    side,
    offsetPx:
      side === "north" || side === "south"
        ? (widthTiles * tilePixels) / 2
        : (heightTiles * tilePixels) / 2,
  }));
  makePiece({
    profileId,
    shape,
    name,
    widthTiles,
    heightTiles,
    ports,
    allowedPortPairs: new Set(
      ports.flatMap((from) =>
        ports
          .filter((to) => to.id !== from.id)
          .map((to) => `${from.id}:${to.id}`),
      ),
    ),
  });
}

function makeTransition(fromProfileId, toProfileId, narrowOnRight = false) {
  const fromProfile = profiles[fromProfileId];
  const toProfile = profiles[toProfileId];
  const widthTiles = Math.max(fromProfile.widthTiles, toProfile.widthTiles);
  const heightTiles = roads.transitionLengthTiles;
  const ports = northSouthPorts(fromProfileId, widthTiles, heightTiles, {
    north: toProfileId,
  });
  ports[0].offsetPx = narrowOnRight
    ? widthTiles * tilePixels - toProfile.widthPixels / 2
    : toProfile.widthPixels / 2;
  makePiece({
    profileId: fromProfileId,
    shape: "transition",
    name: `transition_${toProfileId}${narrowOnRight ? "_right" : ""}`,
    widthTiles,
    heightTiles,
    ports,
    allowedPortPairs: new Set(["north:south", "south:north"]),
    meshHints: { transitionTo: toProfileId },
  });
}

function makeAuxPiece(profileId, shape) {
  const profile = profiles[profileId];
  const widthTiles = profile.widthTiles + roads.auxFootprintPaddingTiles;
  const heightTiles = roads.straightLengthTiles;
  const mainLanes = laneOffsets(profile);
  const auxOffset = profile.widthPixels / 2 + roads.laneWidthPixels / 2;
  const auxLane = {
    type: "aux",
    travel: "forward",
    index: 0,
    lateralOffsetPx: auxOffset,
  };
  const port = (id, side) => {
    const hasAux = {
      aux_start: id === "north",
      aux: true,
      aux_end: id === "south",
    }[shape];
    const lanes = hasAux ? [...mainLanes, auxLane] : mainLanes;
    return { id, side, lanes, offsetPx: (widthTiles * tilePixels) / 2 };
  };
  const south = port("south", "south");
  const north = port("north", "north");
  makePiece({
    profileId,
    shape,
    name: shape,
    widthTiles,
    heightTiles,
    ports: [north, south],
    allowedPortPairs: new Set(["north:south", "south:north"]),
    meshHints: {
      auxLane: true,
      auxLaneWarnTiles: roads.auxLaneWarnTiles,
    },
  });
}

for (const profileId of Object.keys(profiles)) makeStraightAndSlope(profileId);

for (const profileId of ["local_2", "local_2_oneway"]) {
  makeIntersection(profileId, "dead_end", ["south"]);
  const deadEnd = pieces.at(-1);
  deadEnd.lanes = [];
  const port = deadEnd.connectors[0];
  if (
    !port.signature.lanes.some(
      (lane) => lane.type === "drive" && lane.direction === "out",
    )
  ) {
    port.signature.lanes.push(
      ...port.signature.lanes
        .filter((lane) => lane.type === "drive" && lane.direction === "in")
        .map((lane) => ({
          ...lane,
          direction: "out",
          lateralOffsetPx: -lane.lateralOffsetPx,
        })),
    );
  }
  port.signature.lanes.sort(compareLaneSignatures);
  for (const entry of port.signature.lanes.filter(
    (lane) => lane.direction === "in",
  )) {
    for (const exit of port.signature.lanes.filter(
      (lane) => lane.direction === "out" && lane.type === entry.type,
    )) {
      const start = boundaryPoint(
        port,
        entry,
        deadEnd.footprint.widthTiles * tilePixels,
        deadEnd.footprint.heightTiles * tilePixels,
      );
      const end = boundaryPoint(
        port,
        exit,
        deadEnd.footprint.widthTiles * tilePixels,
        deadEnd.footprint.heightTiles * tilePixels,
      );
      deadEnd.lanes.push({
        id: `lane_${deadEnd.lanes.length}`,
        type: entry.type,
        direction: "forward",
        speedKmh: profiles[profileId].speedKmh,
        from: port.id,
        to: port.id,
        segments: segmentsBetween(
          port,
          port,
          start,
          end,
          deadEnd.footprint.widthTiles * tilePixels,
          deadEnd.footprint.heightTiles * tilePixels,
          "dead_end",
        ),
      });
    }
  }
  makeIntersection(profileId, "t", ["north", "east", "west"]);
  makeIntersection(profileId, "x", ["north", "east", "south", "west"]);
}

for (const profileId of Object.keys(profiles)) {
  makeIntersection(
    profileId,
    "turn",
    profiles[profileId].backwardLanes === 0
      ? ["south", "east"]
      : ["north", "east"],
    "turn_90",
  );
}

makeTransition("avenue_4", "local_2");
makeTransition("avenue_4", "local_2", true);
makeTransition("highway_6", "highway_4");
makeTransition("highway_6", "highway_4", true);

makeIntersection(
  "avenue_4",
  "x",
  ["north", "east", "south", "west"],
  "x_avenue_4",
);
makePiece({
  profileId: "avenue_4",
  shape: "x",
  name: "x_local_2",
  widthTiles: profiles.avenue_4.widthTiles,
  heightTiles: profiles.local_2.widthTiles,
  ports: [
    { id: "north", side: "north", offsetPx: tilePixels },
    { id: "south", side: "south", offsetPx: tilePixels },
    {
      id: "east",
      side: "east",
      offsetPx: tilePixels / 2,
      profileId: "local_2",
    },
    {
      id: "west",
      side: "west",
      offsetPx: tilePixels / 2,
      profileId: "local_2",
    },
  ],
});

for (const profileId of ["avenue_4", "highway_4", "highway_6"]) {
  for (const shape of ["aux_start", "aux", "aux_end"]) {
    makeAuxPiece(profileId, shape);
  }
}

for (const shape of ["diverge", "merge", "ramp_junction"]) {
  const rampOffset = shape === "ramp_junction" ? tilePixels / 2 : tilePixels;
  const rampPorts = [
    { id: "north", side: "north", offsetPx: rampOffset },
    { id: "south", side: "south", offsetPx: rampOffset },
    {
      id: "east",
      side: "east",
      offsetPx: rampOffset,
      profileId: shape === "ramp_junction" ? "local_2" : "highway_4",
    },
  ];
  if (shape === "ramp_junction") {
    rampPorts.push({
      id: "west",
      side: "west",
      offsetPx: rampOffset,
      profileId: "local_2",
    });
  }
  makePiece({
    profileId: "ramp_1",
    shape,
    name: shape,
    widthTiles: roads.rampJunctionFootprintTiles,
    heightTiles: roads.rampJunctionFootprintTiles,
    ports: rampPorts,
  });
}

mkdirSync(outputDirectory, { recursive: true });
for (const entry of readdirSync(outputDirectory)) {
  if (entry.endsWith(".json")) rmSync(resolve(outputDirectory, entry));
}
pieces.sort((left, right) => left.id.localeCompare(right.id));
for (const piece of pieces) {
  const [profileId, name] = piece.id.slice("core:".length).split("/");
  const path = resolve(outputDirectory, `${profileId}_${name}.json`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(piece, null, 2)}\n`);
}
writeFileSync(
  catalogPath,
  `${JSON.stringify({ schemaVersion: roads.catalogSchemaVersion, pieces }, null, 2)}\n`,
);
console.log(`Generated ${pieces.length} road pieces.`);
