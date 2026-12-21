import { expect, it } from "vitest";
import {
  GAME_CONSTANTS,
  isEdgeOverrideCommand,
  isBuildingCommand,
  isBuildingResultMessage,
  isCommandRejection,
  isDemolishAreaCommand,
  isDemolishResultMessage,
  isDebugMarkerCommand,
  isIntersectionCommand,
  isIntersectionInfoMessage,
  isRoadCommand,
  isRoadCommandType,
  isRoadResponseMessage,
  isSimulationControlCommand,
  ROAD_PREVIEW_REASON_CODES,
  type RoadCommand,
  type WorkerToMainMessage,
} from "@vgdev/shared";

it("validates simulation speed and trip intensity without accepting non-finite values", () => {
  for (const value of [0, 1, 2, 4]) {
    expect(isSimulationControlCommand({ t: "sim.speed", value })).toBe(true);
  }
  for (const value of [0, 0.25, 1, 2.5, 5]) {
    expect(isSimulationControlCommand({ t: "sim.intensity", value })).toBe(
      true,
    );
  }
  for (const value of [-1, 6, NaN, Infinity, "2", undefined]) {
    expect(isSimulationControlCommand({ t: "sim.speed", value })).toBe(false);
    expect(isSimulationControlCommand({ t: "sim.intensity", value })).toBe(
      false,
    );
  }
  expect(isSimulationControlCommand({ t: "sim.speed", value: 0.5 })).toBe(
    false,
  );
});

it("accepts highway carriageway and fog-ring rejections in ruler payloads", () => {
  for (const reason of ["highway_opposite_join", "fog_ring_locked"]) {
    expect(
      isRoadResponseMessage({
        t: "road.rulers.result",
        requestId: 1,
        startOk: true,
        directions: [
          {
            dx: 1,
            dz: 0,
            tiles: [{ tile: [64, 0], class: "blocked", reason }],
          },
        ],
      }),
    ).toBe(true);
    expect(isCommandRejection({ code: reason })).toBe(true);
  }
});
it("validates structured command rejections and their tile coordinates", () => {
  expect(
    isCommandRejection({ code: "unsupported_piece", tiles: [[-1, 2]] }),
  ).toBe(true);
  expect(isCommandRejection({ code: "edge_without_wall" })).toBe(true);
  expect(isCommandRejection({ code: "demolish_regional_gate" })).toBe(true);
  expect(isCommandRejection({ code: "demolish_area_too_large" })).toBe(true);
  expect(isCommandRejection({ code: "demolish_last_connection" })).toBe(true);
  expect(isCommandRejection({ code: "unknown_reason" })).toBe(false);
  expect(isCommandRejection({ code: "outside_world", tiles: [[1.5, 0]] })).toBe(
    false,
  );
});

it("validates bounded area demolition commands and results", () => {
  const command = {
    t: "demolish.area",
    min: [-1, 2],
    max: [3, 5],
  } as const;
  expect(isDemolishAreaCommand(command)).toBe(true);
  expect(structuredClone(command)).toEqual(command);
  expect(
    isDemolishAreaCommand({
      t: "demolish.area",
      min: [3, 2],
      max: [-1, 5],
    }),
  ).toBe(false);
  expect(isDemolishAreaCommand({ ...command, layer: "lower" })).toBe(true);
  expect(isDemolishAreaCommand({ ...command, layer: "middle" })).toBe(false);
  expect(
    isDemolishResultMessage({
      t: "demolish.result",
      worldId: 1,
      removed: {
        roadPieces: 1,
        buildings: 2,
        props: 3,
        markers: 4,
        edgeOverrides: 5,
      },
    }),
  ).toBe(true);
});

it("validates intersection commands and their settings result", () => {
  const request = {
    t: "intersection.get",
    tile: [3, -4],
    requestId: 7,
  } as const;
  const setting = {
    t: "intersection.set",
    tile: [3, -4],
    crosswalks: false,
  } as const;
  expect(isIntersectionCommand(request)).toBe(true);
  expect(isIntersectionCommand(setting)).toBe(true);
  expect(isIntersectionCommand({ ...request, requestId: -1 })).toBe(false);
  expect(isIntersectionCommand({ ...setting, crosswalks: "yes" })).toBe(false);
  expect(
    isIntersectionInfoMessage({
      t: "intersection.info",
      worldId: 2,
      requestId: 7,
      crosswalks: false,
      default: true,
    }),
  ).toBe(true);
});

it("validates manual wall overrides, including the automatic reset type", () => {
  expect(
    isEdgeOverrideCommand({
      t: "edge.override",
      tile: [0, 0],
      edge: "west",
      wallType: "quay",
    }),
  ).toBe(true);
  expect(
    isEdgeOverrideCommand({
      t: "edge.override",
      tile: [0, 0],
      edge: "north",
      wallType: "auto",
    }),
  ).toBe(true);
  expect(
    isEdgeOverrideCommand({
      t: "edge.override",
      tile: [0.5, 0],
      edge: "north",
      wallType: "cliff",
    }),
  ).toBe(false);
  expect(
    isEdgeOverrideCommand({
      t: "edge.override",
      tile: [0, 0],
      edge: "diagonal",
      wallType: "cliff",
    }),
  ).toBe(false);
});

it("validates debug marker operations against the world contract", () => {
  expect(
    isDebugMarkerCommand({
      t: "debug.marker.place",
      tile: [-1, 2],
      kind: "depot",
      size: GAME_CONSTANTS.worldFormat.maxTripMarkerSize,
    }),
  ).toBe(true);
  expect(
    isDebugMarkerCommand({
      t: "debug.marker.remove",
      tile: [0, 0],
    }),
  ).toBe(true);
  expect(
    isDebugMarkerCommand({
      t: "debug.marker.place",
      tile: [0, 0],
      kind: "warehouse",
      size: 2,
    }),
  ).toBe(false);
  expect(
    isDebugMarkerCommand({
      t: "debug.marker.place",
      tile: [0, 0],
      kind: "home",
      size: GAME_CONSTANTS.worldFormat.maxTripMarkerSize + 1,
    }),
  ).toBe(false);
});

const roadCommands: RoadCommand[] = [
  {
    t: "road.preview",
    path: [
      [0, 0],
      [1, 0],
    ],
    profile: "street",
    heightMode: "follow",
    level: 0,
  },
  {
    t: "road.build",
    path: [[0, 0]],
    profile: "highway",
    heightMode: "fixed",
    level: 1,
  },
  {
    t: "road.preview",
    path: [
      [0, 0],
      [4, 0],
    ],
    profile: "street",
    startLevel: 0,
    endLevel: 2,
    constantHeight: false,
    join: true,
  },
  {
    t: "road.rulers",
    requestId: 7,
    start: [0, 0],
    profile: "street",
    startLevel: 0,
    endLevel: 0,
    constantHeight: false,
    join: true,
  },
  { t: "road.remove", tiles: [[0, 0]] },
  { t: "road.remove", tiles: [[0, 0]], underBridge: true },
  { t: "road.remove", tiles: [[0, 0]], triangle: "w" },
  { t: "road.setOneway", tiles: [[0, 0]], reversed: true },
  {
    t: "road.setOneway",
    tiles: [[0, 0]],
    reversed: false,
    underBridge: false,
    triangle: "n",
  },
  { t: "template.place", id: "diamond", origin: [0, 0], rotation: 90 },
  {
    t: "blueprint.save",
    area: { kind: "area", min: [0, 0], max: [1, 1] },
    name: "test",
  },
  {
    t: "debug.lanes",
    enabled: true,
    area: { kind: "tile", tile: [0, 0] },
  },
  { t: "debug.traffic", layers: ["load", "counters"] },
];

const workerResponses: WorkerToMainMessage[] = [
  {
    t: "preview",
    result: {
      status: "yellow",
      reasons: [{ code: "terrain_not_supported_yet", tiles: [[0, 0]] }],
      pieces: [],
      terrainChanges: [],
      bridges: [],
    },
  },
  { t: "blueprint.saved", id: "blueprint-1" },
  { t: "debug.lanes.data", buffers: [new ArrayBuffer(4)] },
  {
    t: "debug.traffic.data",
    data: {
      laneLoads: [],
      counters: {
        activeVehicles: 0,
        stuckVehicles: 0,
        stuckReroutes: 0,
        stuckRemovals: 0,
        removedLaneAgents: 0,
        searches: 0,
        cacheHits: 0,
        cacheMisses: 0,
        invalidations: 0,
        routeTrees: 0,
        routeTreeBuilds: 0,
        routeTreeMs: 0,
        completedMerge: 0,
        mergeElapsedTicks: 0,
        mergeStops: 0,
        flowBalance: [0, 0, 0, 0],
        tripsPerMinute: 0,
        simulationTick: 0,
        stopReasons: {
          intersectionWait: 0,
          conflictZone: 0,
          mergeWait: 0,
          noRoute: 0,
          zoneEdge: 0,
          closedLane: 0,
          queue: 0,
        },
      },
      sources: [],
      targets: [],
      gates: [],
      selectedVehicle: null,
    },
  },
  {
    t: "road.rulers.result",
    requestId: 7,
    startOk: true,
    directions: [
      {
        dx: 1,
        dz: 0,
        tiles: [{ tile: [1, 0], class: "flat" }],
      },
    ],
  },
];

it("validates and structured-clones every road command", () => {
  for (const command of roadCommands) {
    expect(isRoadCommand(command)).toBe(true);
    expect(structuredClone(command)).toEqual(command);
    expect(JSON.parse(JSON.stringify(command))).toEqual(command);
  }
  for (const command of roadCommands.slice(0, 2)) {
    expect(isRoadCommand({ ...command, radius: "ignored" })).toBe(true);
  }
});

it("rejects malformed road commands and exposes preview reason codes", () => {
  expect(
    isRoadCommand({
      t: "road.preview",
      path: [[0.5, 0]],
      profile: "street",
      heightMode: "follow",
      level: 0,
    }),
  ).toBe(false);
  expect(isRoadCommand({ t: "debug.traffic", layers: ["unknown"] })).toBe(
    false,
  );
  expect(
    isRoadCommand({ t: "road.remove", tiles: [[0, 0]], underBridge: 1 }),
  ).toBe(false);
  expect(
    isRoadCommand({ t: "road.remove", tiles: [[0, 0]], triangle: "north" }),
  ).toBe(false);
  expect(
    isRoadCommand({
      t: "road.setOneway",
      tiles: [[0, 0]],
      reversed: true,
      underBridge: "true",
    }),
  ).toBe(false);
  expect(
    isRoadCommand({
      t: "template.place",
      id: "diamond",
      origin: [0, 0],
      rotation: 1,
    }),
  ).toBe(false);
  expect(
    isRoadCommand({
      t: "template.place",
      id: "",
      origin: [0, 0],
      rotation: 0,
    }),
  ).toBe(false);
  expect(ROAD_PREVIEW_REASON_CODES).toContain("terrain_not_supported_yet");
  expect(ROAD_PREVIEW_REASON_CODES).toContain("highway_at_grade");
  expect(ROAD_PREVIEW_REASON_CODES.map(String)).not.toContain(
    "invalid_profile_transition",
  );
  expect(isRoadCommandType("road.aux")).toBe(false);
  expect(isRoadCommandType("road.upgrade")).toBe(false);
  expect(isRoadCommand({ t: "road.aux", path: [[0, 0]], side: "left" })).toBe(
    false,
  );
});

it("validates the deferred building command shapes", () => {
  const place = {
    t: "building.place",
    assetId: "core:building/test",
    size: [2, 1],
    origin: [0, 0],
    terrace: "none",
  };
  for (const rotation of [0, 1, 2, 3]) {
    expect(isBuildingCommand({ ...place, rotation })).toBe(true);
  }
  for (const rotation of [-1, 4, 90, 180, 270, 0.5]) {
    expect(isBuildingCommand({ ...place, rotation })).toBe(false);
  }
  expect(isBuildingCommand({ ...place, size: [20, 20], rotation: 0 })).toBe(
    true,
  );
  expect(isBuildingCommand({ ...place, size: [20, 21], rotation: 0 })).toBe(
    false,
  );
  expect(isBuildingCommand({ t: "building.remove", tile: [0, 0] })).toBe(true);
  expect(
    isBuildingCommand({
      t: "building.place",
      assetId: "core:building/test",
      size: [0, 1],
      origin: [0, 0],
      rotation: 45,
      terrace: "none",
    }),
  ).toBe(false);
  expect(isBuildingCommand({ t: "building.remove", tile: [0.5, 0] })).toBe(
    false,
  );
});

it("validates building request correlation and result shapes", () => {
  const command = {
    t: "building.preview",
    requestId: 2,
    assetId: "core:building/test",
    size: [2, 1],
    origin: [0, 0],
    rotation: 0,
    terrace: "none",
  };
  expect(isBuildingCommand(command)).toBe(true);
  expect(isBuildingCommand({ ...command, requestId: -1 })).toBe(false);
  const result = {
    t: "building.result",
    worldId: 0,
    requestId: 2,
    action: "preview",
    result: { valid: true, baseHeight: 3 },
  };
  expect(isBuildingResultMessage(result)).toBe(true);
  expect(isBuildingResultMessage({ ...result, worldId: -1 })).toBe(false);
  expect(isBuildingResultMessage({ ...result, requestId: -1 })).toBe(false);
  expect(
    isBuildingResultMessage({
      ...result,
      result: { valid: false, reason: { code: "footprint_occupied" } },
    }),
  ).toBe(true);
  expect(
    isBuildingResultMessage({
      ...result,
      result: { valid: false, reason: { code: "unknown" } },
    }),
  ).toBe(false);
});

it("structured-clones every new worker response", () => {
  for (const response of workerResponses) {
    expect(isRoadResponseMessage(response)).toBe(true);
    expect(structuredClone(response)).toEqual(response);
  }
  expect(
    isRoadResponseMessage({
      t: "preview",
      result: {
        status: "yellow",
        reasons: [{ code: "unknown", tiles: [[0, 0]] }],
        pieces: [],
        terrainChanges: [],
        bridges: [],
      },
    }),
  ).toBe(false);
  const demolitionResult: WorkerToMainMessage = {
    t: "demolish.result",
    worldId: 0,
    removed: {
      roadPieces: 1,
      buildings: 0,
      props: 2,
      markers: 0,
      edgeOverrides: 1,
    },
  };
  expect(isDemolishResultMessage(demolitionResult)).toBe(true);
  expect(structuredClone(demolitionResult)).toEqual(demolitionResult);
});
