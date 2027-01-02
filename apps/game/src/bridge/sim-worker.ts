/** Web Worker running the WASM world: handles commands, streams chunks and traffic frames. */
import init, {
  coreVersion,
  FlatWorld,
  GeneratedWorld,
  echoBuffer,
  decodeZones,
} from "../../../../packages/sim-core/pkg/sim_core.js";
import type {
  CommandRejection,
  ErrorMessage,
  HistoryState,
  SimWorkerCommand,
  WorkerReadyMessage,
  WorkerToMainMessage,
  TripMarker,
  WorldBounds,
  WorldInitMessage,
  TrafficDebugData,
  TrafficFrameStats,
  LoadPhaseEvent,
} from "@vgdev/shared/worker-runtime";
import {
  GAME_CONSTANTS,
  isBuildingCommand,
  isPlacementForecastCommand,
  isPlacementForecastMessage,
  isBuildingGetCommand,
  isBuildingInfoMessage,
  isCommandRejection,
  isDemolishAreaCommand,
  isDemolishResultMessage,
  isDebugMarkerCommand,
  isEdgeOverrideCommand,
  isIntersectionCommand,
  isIntersectionInfoMessage,
  isLayerCommand,
  isRoadCommand,
  isRoadCommandType,
  isRoadResponseMessage,
  isSimulationControlCommand,
} from "@vgdev/shared/worker-runtime";
import { GROWTH_CATALOG_JSON } from "./growth-catalog";
import { expandRoadTemplate, getBuiltInRoadTemplate } from "./road-templates";
import { activeTrafficRegions } from "./traffic-view";
import { decodeChunkBuildings } from "../streaming/chunk-buildings";
import type { LayerLaneGraph } from "./info-layer-debug";
import { zoneField, type SegmentSpeed } from "./info-layer-data";
import { LayerStream } from "./layer-stream";

type WorkerScope = typeof globalThis & {
  close(): void;
  postMessage(message: WorkerToMainMessage, transfer?: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
};

const workerScope = globalThis as WorkerScope;

let world: FlatWorld | GeneratedWorld | undefined;
type SimulationWorld = FlatWorld | GeneratedWorld;
let generationBounds: WorldBounds | undefined;
let activeWorldId: number | undefined;
let lastHistory: HistoryState | undefined;
const residentChunks = new Set<string>();
const layerStream = new LayerStream({
  worldId: () => activeWorldId,
  residentChunks: () => residentChunks,
  buildings: (cx, cz) => {
    if (!world) throw new Error("World is not initialized.");
    const bytes = new Uint8Array(getChunk(world, cx, cz));
    return decodeChunkBuildings(bytes.slice().buffer, cx, cz);
  },
  lanes: (cx, cz) => {
    const currentWorld = world;
    if (!currentWorld) throw new Error("World is not initialized.");
    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    return JSON.parse(
      changeWorld(() =>
        currentWorld.laneGraph(
          cx * side,
          cz * side,
          cx * side + side - 1,
          cz * side + side - 1,
        ),
      ),
    ) as LayerLaneGraph;
  },
  zones: (cx, cz) => {
    const currentWorld = world;
    if (!currentWorld) throw new Error("World is not initialized.");
    const bytes = new Uint8Array(getChunk(currentWorld, cx, cz)).slice();
    let codes: Uint8Array;
    let occupancy: Uint8Array | undefined;
    try {
      codes = decodeZones(bytes);
    } catch (error) {
      // An unknown section version is shown as "no data".
      if (error instanceof WebAssembly.RuntimeError) throw error;
      codes = new Uint8Array(0);
    }
    try {
      occupancy = changeWorld(() => currentWorld.buildingOccupancyMask(cx, cz));
    } catch (error) {
      if (rejectionReason(error)?.code !== "unsupported_buildings_version")
        throw error;
    }
    if (!residentChunks.has(`${cx},${cz}`)) currentWorld.releaseChunk(cx, cz);
    return zoneField(codes, occupancy);
  },
  people: (cx, cz, source) =>
    world instanceof GeneratedWorld
      ? JSON.parse(world.layerPeople(cx, cz, Int32Array.from(source ?? [])))
      : [],
  city: () =>
    world instanceof GeneratedWorld ? world.citySummary() : new Float64Array(),
  zonedChunks: () => {
    if (!(world instanceof GeneratedWorld))
      return [...residentChunks].map(
        (key) => key.split(",").map(Number) as [number, number],
      );
    const coordinates = world.modifiedChunks();
    const chunks: [number, number][] = [];
    for (let index = 0; index < coordinates.length; index += 2)
      chunks.push([coordinates[index]!, coordinates[index + 1]!]);
    return chunks;
  },
  congestion: () => {
    if (!(world instanceof GeneratedWorld)) return undefined;
    try {
      return JSON.parse(world.transitCongestionData()) as SegmentSpeed[];
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) throw error;
      // The traffic network is built after the first frames of a world.
      return undefined;
    }
  },
  post: (message, transfer) => workerScope.postMessage(message, transfer),
  onError: (error) => reportCommandFailure(error),
});
let trafficOrigin: [number, number] = [0, 0];
let trafficNetworkDirty = true;
/** Buildings changed: trip sites are refreshed without rebuilding the roads. */
let tripDemandDirty = false;
let tripDemandRefreshedAt = -Infinity;
let lastTrafficFrame: number | undefined;
let trafficRegions: Int32Array | undefined;
let pendingTrafficState: ArrayBuffer | undefined;
let disconnectedHighways = "";
let trafficTimeScale: number = GAME_CONSTANTS.traffic.timeScales[0];
let tripIntensity: number =
  GAME_CONSTANTS.traffic.tripIntensity.defaultMultiplier;
let trafficLostSeconds = 0;
let growthEnabled = false;
let postedCitySummary = "";

type CommandPhase = Extract<LoadPhaseEvent["phase"], `command:${string}`>;
let benchLoad:
  | {
      commands: Map<CommandPhase, number>;
      commandsComplete: boolean;
      chunksMs: number;
      meshApplied: boolean;
      transitScheduled: boolean;
    }
  | undefined;

/** Benchmark roads waiting for one batched build; see `flushBenchRoads`. */
let pendingBenchRoads: {
  path: number[];
  profile: string;
  startLevel: number;
  endLevel: number;
  constantHeight: boolean;
  join: boolean;
}[] = [];
/** Time spent in batched road builds, kept out of the command that triggered the flush. */
let benchRoadFlushMs = 0;

/**
 * Builds queued benchmark roads in one WASM call and sends one chunk delta, so the
 * client and the traffic network see the result once instead of after every road.
 */
function flushBenchRoads(): void {
  if (pendingBenchRoads.length === 0) return;
  const roads = pendingBenchRoads;
  pendingBenchRoads = [];
  const currentWorld = world;
  if (!(currentWorld instanceof GeneratedWorld))
    throw new Error("Benchmark roads need a generated world.");
  const started = performance.now();
  try {
    const changed = changeWorld(() =>
      currentWorld.buildRoadPathsBatch(JSON.stringify(roads)),
    );
    postChangedChunks(changed, ["roads", "terrain"]);
  } catch (error) {
    reportCommandFailure(error);
  } finally {
    const elapsed = performance.now() - started;
    benchRoadFlushMs += elapsed;
    benchLoad?.commands.set(
      "command:road.build",
      (benchLoad.commands.get("command:road.build") ?? 0) + elapsed,
    );
  }
}

function rebuildTransitNetwork(
  currentWorld: GeneratedWorld,
  reportLoadPhases: boolean,
): void {
  const activeBefore = changeWorld(() => currentWorld.transitActiveCount());
  const started = performance.now();
  const disconnected = changeWorld(() => currentWorld.rebuildTransit()).join(
    ", ",
  );
  if (pendingTrafficState !== undefined) {
    const state = pendingTrafficState;
    pendingTrafficState = undefined;
    try {
      const importState = (
        currentWorld as typeof currentWorld & {
          transitImportTrafficState?: (bytes: Uint8Array) => string;
        }
      ).transitImportTrafficState;
      if (typeof importState !== "function") {
        console.warn("Traffic state restore fallback: unsupported");
        return;
      }
      const reason = JSON.parse(
        changeWorld(() =>
          importState.call(currentWorld, new Uint8Array(state)),
        ),
      ) as string;
      if (reason !== "restored") {
        console.warn("Traffic state restore fallback:", reason);
      }
    } catch (error) {
      console.warn("Traffic state restore fallback:", getErrorMessage(error));
    }
  }
  const warmStartStarted = performance.now();
  changeWorld(() =>
    currentWorld.setTransitActiveRegions(JSON.stringify([[0, 0]])),
  );
  if (reportLoadPhases) {
    postLoadPhase("traffic_warm_start", performance.now() - warmStartStarted);
  }
  if (reportLoadPhases) {
    const elapsed = performance.now() - started;
    const [lanes, roads] = currentWorld.transitGraphBuildMs();
    postLoadPhase("lane_graph", lanes);
    postLoadPhase("road_graph", roads);
    postLoadPhase("transit_setup", Math.max(0, elapsed - lanes - roads));
    // Destination trees do not use the test-only A* landmarks.
    postLoadPhase("route_landmarks", 0);
  }
  if (disconnected && disconnected !== disconnectedHighways) {
    console.warn(
      `Regional highway transit has no route in at least one direction: ${disconnected}.`,
    );
  }
  disconnectedHighways = disconnected;
  tripDemandDirty = false;
  const activeAfter = changeWorld(() => currentWorld.transitActiveCount());
  workerScope.postMessage({
    t: "worker.event",
    worker: "world",
    atMs: performance.now(),
    kind: "rebuild_transit",
    reason: disconnected ? "disconnected_highways" : "network_changed",
    simulationRebuilt: true,
    vehiclesLost: Math.max(0, activeBefore - activeAfter),
  });
  trafficNetworkDirty = false;
}

/**
 * Builds the benchmark traffic network once the first chunks are on their way, so the
 * client meshes them while the worker builds lanes instead of waiting for traffic first.
 */
function scheduleBenchTransitPrebuild(): void {
  const load = benchLoad;
  if (!load?.commandsComplete || load.transitScheduled) return;
  load.transitScheduled = true;
  setTimeout(() => {
    if (benchLoad !== load || !(world instanceof GeneratedWorld)) return;
    try {
      if (trafficNetworkDirty) rebuildTransitNetwork(world, true);
    } catch (error) {
      reportCommandFailure(error);
    }
  }, 0);
}

function postLoadPhase(phase: LoadPhaseEvent["phase"], durationMs: number) {
  workerScope.postMessage({
    t: "worker.event",
    worker: "world",
    kind: "load_phase",
    atMs: performance.now(),
    phase,
    durationMs,
  });
}

function commandPhase(input: unknown): CommandPhase | undefined {
  if (
    !isRecord(input) ||
    input.t !== "world.command" ||
    !isRecord(input.command)
  )
    return undefined;
  switch (input.command.t) {
    case "road.build":
    case "template.place":
    case "debug.marker.place":
    case "surface.paint":
    case "terrain.edit":
    case "sim.speed":
    case "sim.intensity":
      return `command:${input.command.t}`;
  }
}

function emptyTrafficFrameStats(): TrafficFrameStats {
  return {
    elapsedSeconds: 0,
    ticks: 0,
    lostSeconds: trafficLostSeconds,
    requestQueueWaitMs: 0,
    tickMs: { average: 0, max: 0 },
    phases: {
      tripGenerationMs: 0,
      routeQueueMs: 0,
      orderingMs: 0,
      laneChangesMs: 0,
      movementMs: 0,
      intersectionsMs: 0,
      frameBuildMs: 0,
    },
    phaseMaxMs: {
      tripGenerationMs: 0,
      routeQueueMs: 0,
      orderingMs: 0,
      laneChangesMs: 0,
      movementMs: 0,
      intersectionsMs: 0,
      frameBuildMs: 0,
    },
    routing: {
      searches: 0,
      searchMs: 0,
      searchMsMax: 0,
      cacheHits: 0,
      cacheMisses: 0,
      trees: 0,
      treeBytes: 0,
      treeBuilds: 0,
      treeMs: 0,
      queueLen: 0,
      queueWaitSMax: 0,
      tripsWaitingRoute: 0,
      nodesExpanded: 0,
      routeLocalMs: 0,
      routePartial: 0,
    },
    stopReasons: {
      intersectionWait: 0,
      conflictZone: 0,
      mergeWait: 0,
      noRoute: 0,
      zoneEdge: 0,
      closedLane: 0,
      queue: 0,
    },
    microAgents: 0,
    mesoAgents: 0,
    aggregateAgents: 0,
  };
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class ChunkSourceError extends Error {}

function getChunk(world: SimulationWorld, cx: number, cz: number): Uint8Array {
  return changeWorld(() => world.getChunk(cx, cz));
}

function changeWorld<T>(change: () => T): T {
  try {
    return change();
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) throw error;
    if (isRecord(error) && error.worldSourceFailure === true)
      throw new ChunkSourceError(getErrorMessage(error));
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTileCoordinate(value: unknown): value is [number, number] {
  const limit = 2 ** (GAME_CONSTANTS.coordinates.tileCoordinateBits - 1);
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every(
      (coordinate: unknown) =>
        typeof coordinate === "number" &&
        Number.isInteger(coordinate) &&
        coordinate >= -limit &&
        coordinate < limit,
    )
  );
}

function isChunkCoordinateList(value: unknown): value is [number, number][] {
  return Array.isArray(value) && value.every(isTileCoordinate);
}

function roadLevelOptions(
  input: Extract<SimWorkerCommand, { t: "road.build" | "road.preview" }>,
): {
  startLevel: number;
  endLevel: number;
  constantHeight: boolean;
  join: boolean;
} {
  if (typeof input.startLevel === "number") {
    if (
      typeof input.endLevel !== "number" ||
      typeof input.constantHeight !== "boolean" ||
      typeof input.join !== "boolean"
    )
      throw new Error("Invalid road height options.");
    return {
      startLevel: input.startLevel,
      endLevel: input.endLevel,
      constantHeight: input.constantHeight,
      join: input.join,
    };
  }
  switch (input.heightMode) {
    case "follow":
      return { startLevel: 0, endLevel: 0, constantHeight: false, join: true };
    case "hold":
      return { startLevel: 0, endLevel: 0, constantHeight: true, join: true };
    case "fixed":
      return {
        startLevel: input.level,
        endLevel: input.level,
        constantHeight: false,
        join: true,
      };
  }
}

function postError(message: ErrorMessage): void {
  const reason =
    message.reason ??
    (message.code === "CHUNK_OUTSIDE_WORLD"
      ? { code: "outside_world" as const }
      : message.code === "unsupported_terrace"
        ? { code: "unsupported_terrace" as const }
        : message.code === "not_implemented"
          ? { code: "not_implemented" as const }
          : undefined);
  workerScope.postMessage(reason ? { ...message, reason } : message);
}

function rejectionReason(error: unknown): CommandRejection | undefined {
  return isRecord(error) && isCommandRejection(error.reason)
    ? error.reason
    : undefined;
}

function postChunkData(
  currentWorld: SimulationWorld,
  cx: number,
  cz: number,
  kinds: ("terrain" | "roads" | "buildings" | "props" | "zones")[],
): void {
  if (activeWorldId === undefined) throw new Error("World is not initialized.");
  const buffer = new Uint8Array(getChunk(currentWorld, cx, cz));
  let mask: Uint8Array<ArrayBuffer>;
  try {
    mask = new Uint8Array(
      changeWorld(() => currentWorld.buildingOccupancyMask(cx, cz)),
    );
  } catch (error) {
    const reason =
      error instanceof WebAssembly.RuntimeError
        ? undefined
        : rejectionReason(error);
    if (reason?.code !== "unsupported_buildings_version") throw error;
    workerScope.postMessage(
      {
        t: "chunk.data",
        worldId: activeWorldId,
        cx,
        cz,
        kinds,
        buffers: [buffer.buffer],
        buildingMaskError: "unsupported_buildings_version",
      },
      [buffer.buffer],
    );
    postError({
      t: "error",
      code: "unsupported_buildings_version",
      reason,
      message: `Building occupancy is unavailable for chunk (${cx}, ${cz}).`,
      worldId: activeWorldId,
    });
    return;
  }
  workerScope.postMessage(
    {
      t: "chunk.data",
      worldId: activeWorldId,
      cx,
      cz,
      kinds,
      buffers: [buffer.buffer, mask.buffer],
    },
    [buffer.buffer, mask.buffer],
  );
}

function historyState(currentWorld: SimulationWorld): HistoryState {
  return { canUndo: currentWorld.canUndo(), canRedo: currentWorld.canRedo() };
}

function postHistoryIfChanged(
  currentWorld: SimulationWorld,
  worldId: number,
): void {
  const history = historyState(currentWorld);
  if (
    lastHistory &&
    history.canUndo === lastHistory.canUndo &&
    history.canRedo === lastHistory.canRedo
  ) {
    return;
  }
  workerScope.postMessage({ t: "world.history", worldId, history });
  lastHistory = history;
}

/** Sends data for changed chunks the client holds and a delta for all of them. */
function postChunkDeltas(
  chunks: [
    number,
    number,
    ("terrain" | "roads" | "buildings" | "props" | "zones")[],
  ][],
): void {
  if (!world || activeWorldId === undefined)
    throw new Error("World is not initialized.");
  // Roads and water erase zones as a side effect, so the core reports them.
  const zoned = world.takeZoneChanges();
  const zonedKeys = new Set<string>();
  for (let index = 0; index < zoned.length; index += 2) {
    zonedKeys.add(`${zoned[index]},${zoned[index + 1]}`);
  }
  chunks = chunks.map(([cx, cz, kinds]) => [
    cx,
    cz,
    zonedKeys.has(`${cx},${cz}`) && !kinds.includes("zones")
      ? [...kinds, "zones"]
      : kinds,
  ]);
  // Growth places and removes buildings and fillers as a side effect of edits.
  if (growthEnabled && world instanceof GeneratedWorld) {
    const built = world.takeBuildingChanges();
    for (let index = 0; index < built.length; index += 2) {
      const [cx, cz] = [built[index], built[index + 1]];
      const at = chunks.findIndex(([x, z]) => x === cx && z === cz);
      if (at < 0) chunks.push([cx, cz, ["buildings"]]);
      else if (!chunks[at][2].includes("buildings"))
        chunks[at] = [cx, cz, [...chunks[at][2], "buildings"]];
    }
  }
  trafficNetworkDirty ||= chunks.some(([, , kinds]) => kinds.includes("roads"));
  tripDemandDirty ||= chunks.some(([, , kinds]) => kinds.includes("buildings"));
  postHistoryIfChanged(world, activeWorldId);
  for (const [cx, cz, kinds] of chunks) {
    if (kinds.length === 0) continue;
    // City totals of a layer also count chunks the client does not hold.
    layerStream.invalidate(cx, cz);
    if (!residentChunks.has(`${cx},${cz}`)) continue;
    postChunkData(world, cx, cz, kinds);
  }
  if (chunks.length > 0) layerStream.poke();
  if (chunks.length > 0) {
    workerScope.postMessage({
      t: "worker.event",
      worker: "world",
      atMs: performance.now(),
      kind: "chunk_batch",
      chunks,
    });
    workerScope.postMessage({
      t: "world.delta",
      worldId: activeWorldId,
      chunks,
    });
  }
}

/** Runs zone growth for the elapsed game time within its per-frame budget. */
function runGrowth(currentWorld: GeneratedWorld, gameSeconds: number): void {
  currentWorld.advanceGrowth(gameSeconds);
  const deadline = performance.now() + GAME_CONSTANTS.zoneGrowth.budgetMs;
  while (
    changeWorld(() => currentWorld.growthWork()) &&
    performance.now() < deadline
  );
  postChunkDeltas([]);
}

/** Moves residents in and out for the elapsed game time within its per-frame budget. */
function runPopulation(
  currentWorld: GeneratedWorld,
  gameSeconds: number,
): void {
  currentWorld.advancePopulation(gameSeconds);
  const deadline = performance.now() + GAME_CONSTANTS.population.budgetMs;
  while (currentWorld.populationWork() && performance.now() < deadline);
  const city = currentWorld.citySummary();
  const [population, low, medium, high, rating, unemployed] = city;
  const summary = city.join();
  if (population === undefined || summary === postedCitySummary) return;
  postedCitySummary = summary;
  workerScope.postMessage({
    t: "city.summary",
    worldId: activeWorldId,
    population,
    freeHousing: [low, medium, high],
    ...(rating !== undefined && {
      demand: {
        rating,
        unemployed,
        freeJobs: Array.from(city.slice(6, 9)),
        eligible: Array.from(city.slice(9, 12)),
        values: Array.from(city.slice(12, 17)),
        needed: Array.from(city.slice(17, 22)),
        supplied: Array.from(city.slice(22, 27)),
        ...(city.length >= 35 && {
          education: Array.from(city.slice(27, 31)),
          shortage: Array.from(city.slice(31, 35)),
        }),
      },
    }),
  });
}

function postChangedChunks(
  changed: Int32Array,
  kinds: ("terrain" | "roads" | "buildings" | "props" | "zones")[] = [
    "terrain",
  ],
): void {
  if (changed.length % 2 !== 0) throw new Error("Invalid chunk change list.");
  const chunks: [
    number,
    number,
    ("terrain" | "roads" | "buildings" | "props" | "zones")[],
  ][] = [];
  for (let index = 0; index < changed.length; index += 2) {
    chunks.push([changed[index], changed[index + 1], kinds]);
  }
  postChunkDeltas(chunks);
}

function postHistoryChanges(changed: Int32Array): void {
  if (changed.length % 3 !== 0) throw new Error("Invalid history change list.");
  const chunks: [
    number,
    number,
    ("terrain" | "roads" | "buildings" | "props" | "zones")[],
  ][] = [];
  let markersChanged = false;
  for (let index = 0; index < changed.length; index += 3) {
    const mask = changed[index + 2];
    if (mask < 1 || mask > 31) throw new Error("Invalid history change kind.");
    const kinds: ("terrain" | "roads" | "buildings" | "props" | "zones")[] = [];
    if ((mask & 1) !== 0) kinds.push("terrain");
    if ((mask & 2) !== 0) kinds.push("roads");
    if ((mask & 4) !== 0) kinds.push("buildings");
    if ((mask & 8) !== 0) kinds.push("props");
    markersChanged ||= (mask & 16) !== 0;
    if ((mask & 32) !== 0) kinds.push("zones");
    chunks.push([changed[index], changed[index + 1], kinds]);
  }
  if (markersChanged) postDebugMarkers();
  postChunkDeltas(chunks);
}

function postDebugMarkers(): void {
  if (!world || activeWorldId === undefined)
    throw new Error("World is not initialized.");
  trafficNetworkDirty = true;
  const tripMarkers = JSON.parse(world.tripMarkers()) as TripMarker[];
  workerScope.postMessage({
    t: "debug.markers.data",
    worldId: activeWorldId,
    tripMarkers,
  });
}

function getWasmErrorCode(error: unknown): "WASM_PANIC" | "WASM_INIT_FAILED" {
  return error instanceof WebAssembly.RuntimeError
    ? "WASM_PANIC"
    : "WASM_INIT_FAILED";
}

let wasmFailureReported = false;
function reportWasmFailure(error: unknown): void {
  if (wasmFailureReported) {
    return;
  }

  wasmFailureReported = true;
  const code = getWasmErrorCode(error);
  postError({
    t: "error",
    code,
    message: getErrorMessage(error),
  });
  workerScope.close();
}

const wasmReady = init().then(() => ({ coreVersion: coreVersion() }));

void wasmReady.then(({ coreVersion: version }) => {
  console.info(
    `Simulation Worker build: ${__BUILD_ID__}; WASM core: ${version}`,
  );
  const ready: WorkerReadyMessage = {
    t: "system.ready",
    coreVersion: version,
  };
  workerScope.postMessage(ready);
}, reportWasmFailure);

workerScope.addEventListener("message", (event) => {
  const load = benchLoad;
  const phase =
    load && !load.commandsComplete ? commandPhase(event.data) : undefined;
  const started = phase ? performance.now() : 0;
  const flushedBefore = benchRoadFlushMs;
  const handled = handleMessage(event.data);
  const timed =
    phase && load
      ? handled.finally(() => {
          const flushed = benchRoadFlushMs - flushedBefore;
          load.commands.set(
            phase,
            (load.commands.get(phase) ?? 0) +
              performance.now() -
              started -
              flushed,
          );
        })
      : handled;
  void timed.catch(reportCommandFailure);
});

function reportCommandFailure(error: unknown): void {
  const reason =
    error instanceof WebAssembly.RuntimeError
      ? undefined
      : rejectionReason(error);
  if (reason) {
    postError({
      t: "error",
      code: "COMMAND_REJECTED",
      reason,
      message: getErrorMessage(error),
      worldId: activeWorldId,
    });
    return;
  }
  const code =
    error instanceof WebAssembly.RuntimeError
      ? "WASM_PANIC"
      : error instanceof ChunkSourceError
        ? "CHUNK_SOURCE_FAILED"
        : "WORKER_COMMAND_FAILED";
  postError({
    t: "error",
    code,
    message: getErrorMessage(error),
    worldId: activeWorldId,
  });
  if (code === "WASM_PANIC") workerScope.close();
}

async function handleMessage(input: unknown): Promise<void> {
  if (!isRecord(input) || typeof input.t !== "string") {
    postError({
      t: "error",
      code: "UNSUPPORTED_MESSAGE",
      message: "Worker received an invalid message.",
    });
    return;
  }

  let version: string;
  try {
    ({ coreVersion: version } = await wasmReady);
  } catch (error) {
    reportWasmFailure(error);
    return;
  }
  if (
    pendingBenchRoads.length > 0 &&
    !(
      input.t === "world.command" &&
      isRecord(input.command) &&
      input.command.t === "road.build"
    )
  ) {
    flushBenchRoads();
  }

  if (input.t === "system.ping") {
    if (
      typeof input.requestId !== "number" ||
      !Number.isSafeInteger(input.requestId)
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Ping requestId must be a safe integer.",
      });
      return;
    }

    workerScope.postMessage({
      t: "system.pong",
      requestId: input.requestId,
      coreVersion: version,
      timestampMs: Date.now(),
    });
    return;
  }

  if (input.t === "system.transfer-test") {
    if (
      typeof input.requestId !== "number" ||
      !Number.isSafeInteger(input.requestId) ||
      !(input.buffer instanceof ArrayBuffer)
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Transfer test requires a safe requestId and ArrayBuffer.",
      });
      return;
    }

    try {
      const echoed = echoBuffer(new Uint8Array(input.buffer));
      const buffer = echoed.slice().buffer;
      workerScope.postMessage(
        {
          t: "system.transfer-result",
          requestId: input.requestId,
          buffer,
        },
        [buffer],
      );
    } catch (error) {
      const code = getWasmErrorCode(error);
      postError({
        t: "error",
        code,
        message: getErrorMessage(error),
      });
      if (code === "WASM_PANIC") {
        workerScope.close();
      }
    }
    return;
  }

  if (input.t === "world.init") {
    const started = performance.now();
    const bounds = input.bounds;
    const limit = 2 ** (GAME_CONSTANTS.coordinates.tileCoordinateBits - 1);
    const source = input.source as WorldInitMessage["source"] | undefined;
    const seaLevelLimit = 2 ** (GAME_CONSTANTS.terrain.storedHeightBits - 1);
    const validGeneratedSource =
      isRecord(source) &&
      source.kind === "generated" &&
      typeof source.seed === "string" &&
      /^(0|[1-9][0-9]*)$/.test(source.seed) &&
      source.seed.length <= 20 &&
      (() => {
        try {
          return BigInt(source.seed) <= BigInt("18446744073709551615");
        } catch {
          return false;
        }
      })() &&
      typeof source.preset === "string" &&
      [
        "plain",
        "coast",
        "islands",
        "river-valley",
        "mountains",
        "bench_plateau",
      ].includes(source.preset) &&
      typeof source.seaLevelSteps === "number" &&
      Number.isInteger(source.seaLevelSteps) &&
      source.seaLevelSteps >= -seaLevelLimit &&
      source.seaLevelSteps < seaLevelLimit &&
      (source.savedChunks === undefined || Array.isArray(source.savedChunks)) &&
      (source.trafficState === undefined ||
        (source.trafficState instanceof ArrayBuffer &&
          source.trafficState.byteLength <=
            GAME_CONSTANTS.autosave.trafficSaveMaxBytes)) &&
      (source.regionalLocked === undefined ||
        typeof source.regionalLocked === "boolean") &&
      (source.growth === undefined ||
        (isRecord(source.growth) &&
          (source.growth.savedCatalogHash === undefined ||
            typeof source.growth.savedCatalogHash === "string") &&
          (source.growth.cityState === undefined ||
            (source.growth.cityState instanceof ArrayBuffer &&
              source.growth.cityState.byteLength <=
                GAME_CONSTANTS.population.saveMaxBytes))));
    const validFlatSource = isRecord(source) && source.kind === "flat";
    if (
      typeof input.worldId !== "number" ||
      !Number.isSafeInteger(input.worldId) ||
      input.worldId < 0 ||
      (activeWorldId !== undefined && input.worldId <= activeWorldId) ||
      (input.profileTrafficLoad !== undefined &&
        (typeof input.profileTrafficLoad !== "boolean" ||
          (input.profileTrafficLoad && !validGeneratedSource))) ||
      (!validFlatSource && !validGeneratedSource) ||
      !isRecord(bounds) ||
      ![bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ].every(
        (value) =>
          typeof value === "number" &&
          Number.isInteger(value) &&
          value >= -limit &&
          value < limit,
      ) ||
      typeof bounds.minX !== "number" ||
      typeof bounds.minZ !== "number" ||
      typeof bounds.maxX !== "number" ||
      typeof bounds.maxZ !== "number" ||
      bounds.minX > bounds.maxX ||
      bounds.minZ > bounds.maxZ
    ) {
      postError({
        t: "error",
        code: "WORLD_INIT_FAILED",
        message: "Invalid world ID, bounds or unsupported source.",
        worldId: typeof input.worldId === "number" ? input.worldId : undefined,
      });
      return;
    }
    let nextWorld: FlatWorld | GeneratedWorld;
    let cityFileRejected = false;
    const creationPhases: [LoadPhaseEvent["phase"], number][] | undefined =
      input.profileTrafficLoad ? undefined : [];
    try {
      nextWorld =
        source?.kind === "generated"
          ? Array.isArray(source.savedChunks)
            ? GeneratedWorld.fromSave(
                source.seed,
                source.preset,
                bounds.minX,
                bounds.minZ,
                bounds.maxX,
                bounds.maxZ,
                source.seaLevelSteps,
              )
            : new GeneratedWorld(
                source.seed,
                source.preset,
                bounds.minX,
                bounds.minZ,
                bounds.maxX,
                bounds.maxZ,
                source.seaLevelSteps,
              )
          : new FlatWorld(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ);
      if (source?.kind === "generated") {
        if (creationPhases && nextWorld instanceof GeneratedWorld) {
          const [sourceMs, highwaysMs] = nextWorld.worldCreatePhaseMs();
          creationPhases.push(["world_source", sourceMs]);
          if (source.preset !== "islands") {
            creationPhases.push(["world_regional_highways", highwaysMs]);
          }
        }
        nextWorld.setRegionalLocked(source.regionalLocked ?? false);
      }
      if (source?.kind === "generated" && Array.isArray(source.savedChunks)) {
        const importStarted = creationPhases ? performance.now() : 0;
        for (const saved of source.savedChunks) {
          if (
            !isRecord(saved) ||
            typeof saved.cx !== "number" ||
            !Number.isInteger(saved.cx) ||
            typeof saved.cz !== "number" ||
            !Number.isInteger(saved.cz) ||
            !(saved.buffer instanceof ArrayBuffer)
          ) {
            throw new Error("Invalid saved chunk.");
          }
          nextWorld.putChunk(saved.cx, saved.cz, new Uint8Array(saved.buffer));
        }
        creationPhases?.push([
          "world_saved_chunks",
          performance.now() - importStarted,
        ]);
      }
      if (source?.kind === "generated" && source.tripMarkers !== undefined) {
        const markersStarted = creationPhases ? performance.now() : 0;
        nextWorld.restoreTripMarkers(JSON.stringify(source.tripMarkers));
        creationPhases?.push([
          "world_trip_markers",
          performance.now() - markersStarted,
        ]);
      }
      // Set after the saved chunks and markers: growth compares them to the catalog.
      if (source?.kind === "generated" && source.growth) {
        const catalogStarted = creationPhases ? performance.now() : 0;
        (nextWorld as GeneratedWorld).setGrowthCatalog(
          GROWTH_CATALOG_JSON,
          source.growth.savedCatalogHash,
        );
        creationPhases?.push([
          "world_growth_catalog",
          performance.now() - catalogStarted,
        ]);
        const { cityState } = source.growth;
        const populationStarted = creationPhases ? performance.now() : 0;
        cityFileRejected = !(nextWorld as GeneratedWorld).enablePopulation(
          cityState && new Uint8Array(cityState),
        );
        creationPhases?.push([
          "world_population",
          performance.now() - populationStarted,
        ]);
      }
      pendingTrafficState =
        source?.kind === "generated" ? source.trafficState : undefined;
    } catch (error) {
      const code =
        error instanceof WebAssembly.RuntimeError
          ? "WASM_PANIC"
          : "WORLD_INIT_FAILED";
      postError({
        t: "error",
        code,
        message: getErrorMessage(error),
        worldId: input.worldId,
      });
      if (code === "WASM_PANIC") workerScope.close();
      return;
    }
    world?.free();
    world = nextWorld;
    growthEnabled = source?.kind === "generated" && Boolean(source.growth);
    const ring =
      source?.kind === "generated"
        ? GAME_CONSTANTS.mapGenerator.fogRingChunks *
          GAME_CONSTANTS.grid.tilesPerChunkEdge
        : 0;
    generationBounds = {
      minX: bounds.minX - ring,
      minZ: bounds.minZ - ring,
      maxX: bounds.maxX + ring,
      maxZ: bounds.maxZ + ring,
    };
    activeWorldId = input.worldId;
    benchLoad =
      input.profileTrafficLoad === true
        ? {
            commands: new Map(),
            commandsComplete: false,
            chunksMs: 0,
            meshApplied: false,
            transitScheduled: false,
          }
        : undefined;
    trafficOrigin = [0, 0];
    trafficNetworkDirty = true;
    tripDemandDirty = false;
    tripDemandRefreshedAt = -Infinity;
    lastTrafficFrame = undefined;
    trafficLostSeconds = 0;
    trafficRegions = undefined;
    disconnectedHighways = "";
    trafficTimeScale = GAME_CONSTANTS.traffic.timeScales[0];
    tripIntensity = GAME_CONSTANTS.traffic.tripIntensity.defaultMultiplier;
    residentChunks.clear();
    layerStream.reset();
    lastHistory = historyState(world);
    postedCitySummary = "";
    workerScope.postMessage({
      t: "world.ready",
      worldId: activeWorldId,
      history: lastHistory,
      ...(cityFileRejected ? { cityFileRejected } : {}),
    });
    postLoadPhase("world_create", performance.now() - started);
    for (const [phase, durationMs] of creationPhases ?? []) {
      postLoadPhase(phase, durationMs);
    }
    postDebugMarkers();
    return;
  }

  if (
    isRecord(input) &&
    input.t === "world.command" &&
    typeof input.worldId === "number" &&
    isRecord(input.command) &&
    input.command.t === "world.export" &&
    typeof input.command.requestId === "number"
  ) {
    if (
      !world ||
      activeWorldId === undefined ||
      input.worldId !== activeWorldId
    ) {
      postError({
        t: "error",
        code: "WORLD_NOT_READY",
        message: "World is not ready for export.",
        worldId: input.worldId,
      });
      return;
    }
    if (!(world instanceof GeneratedWorld)) {
      workerScope.postMessage({
        t: "world.export-result",
        worldId: activeWorldId,
        requestId: input.command.requestId,
        chunks: [],
        tripMarkers: JSON.parse(world.tripMarkers()),
      });
      return;
    }
    const coordinates = world.modifiedChunks();
    const chunks = [];
    for (let index = 0; index < coordinates.length; index += 2) {
      const cx = coordinates[index];
      const cz = coordinates[index + 1];
      const buffer = getChunk(world, cx, cz).slice().buffer;
      chunks.push({ cx, cz, buffer });
    }
    let trafficState: ArrayBuffer | undefined;
    const transitExportState =
      typeof (
        world as typeof world & {
          transitExportTrafficState?: () => Uint8Array;
        }
      ).transitExportTrafficState === "function"
        ? (
            world as typeof world & {
              transitExportTrafficState: () => Uint8Array;
            }
          ).transitExportTrafficState
        : undefined;
    if (transitExportState) {
      try {
        trafficState = transitExportState.call(world).slice().buffer;
      } catch {
        trafficState = undefined;
      }
    }
    const city = growthEnabled
      ? world.exportPopulation()?.slice().buffer
      : undefined;
    workerScope.postMessage(
      {
        t: "world.export-result",
        worldId: activeWorldId,
        requestId: input.command.requestId,
        chunks,
        tripMarkers: JSON.parse(world.tripMarkers()),
        trafficState,
        ...(growthEnabled
          ? { growthCatalogHash: world.growthCatalogHash() }
          : {}),
        ...(city ? { city } : {}),
      },
      [
        ...chunks.map((chunk) => chunk.buffer),
        ...(trafficState ? [trafficState] : []),
        ...(city ? [city] : []),
      ],
    );
    return;
  }

  if (
    input.t !== "world.command" ||
    !isRecord(input.command) ||
    typeof input.command.t !== "string"
  ) {
    postError({
      t: "error",
      code: "UNSUPPORTED_MESSAGE",
      message: "Expected a world command.",
      worldId: typeof input.worldId === "number" ? input.worldId : undefined,
    });
    return;
  }
  if (
    activeWorldId === undefined ||
    input.worldId !== activeWorldId ||
    !world ||
    !generationBounds
  ) {
    postError({
      t: "error",
      code: "WORLD_NOT_READY",
      message: "World is not ready or command belongs to an old world.",
      worldId: typeof input.worldId === "number" ? input.worldId : undefined,
    });
    return;
  }
  input = input.command;
  if (!isRecord(input) || typeof input.t !== "string") {
    throw new Error("Invalid world command.");
  }

  if (input.t === "placement.forecast") {
    if (!isPlacementForecastCommand(input)) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid placement forecast.",
        worldId: activeWorldId,
      });
      return;
    }
    const {
      assetId,
      origin: [x, z],
      rotation,
      requestId,
    } = input;
    const currentWorld = world;
    const response = {
      t: "placement.forecast.result",
      worldId: activeWorldId,
      requestId,
      forecast: JSON.parse(
        changeWorld(() =>
          currentWorld.placementForecast(assetId, x, z, rotation),
        ),
      ) as unknown,
    };
    if (!isPlacementForecastMessage(response))
      throw new Error("Invalid WASM placement forecast.");
    workerScope.postMessage(response);
    return;
  }

  if (input.t === "building.get") {
    if (!isBuildingGetCommand(input)) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: `Invalid "${input.t}" command.`,
        worldId: activeWorldId,
      });
      return;
    }
    const [x, z] = input.tile;
    const inside =
      x >= generationBounds.minX &&
      x <= generationBounds.maxX &&
      z >= generationBounds.minZ &&
      z <= generationBounds.maxZ;
    const currentWorld = world;
    const response = {
      t: "building.info",
      worldId: activeWorldId,
      requestId: input.requestId,
      building: inside
        ? (JSON.parse(
            changeWorld(() => currentWorld.buildingInfo(x, z)),
          ) as unknown)
        : null,
    };
    if (!isBuildingInfoMessage(response)) {
      throw new Error("WASM returned invalid building information.");
    }
    workerScope.postMessage(response);
    return;
  }

  if (input.t === "intersection.get" || input.t === "intersection.set") {
    if (!isIntersectionCommand(input)) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: `Invalid "${input.t}" command.`,
        worldId: activeWorldId,
      });
      return;
    }
    const tile = input.tile;
    if (
      tile[0] < generationBounds.minX ||
      tile[0] > generationBounds.maxX ||
      tile[1] < generationBounds.minZ ||
      tile[1] > generationBounds.maxZ
    ) {
      postError({
        t: "error",
        code: "CHUNK_OUTSIDE_WORLD",
        reason: { code: "outside_world", tiles: [tile] },
        message: "Intersection tile is outside the world.",
        worldId: activeWorldId,
        ...(input.t === "intersection.get"
          ? { requestId: input.requestId }
          : {}),
      });
      return;
    }
    const currentWorld = world;
    if (input.t === "intersection.get") {
      try {
        const info: unknown = JSON.parse(
          changeWorld(() => currentWorld.getIntersection(tile[0], tile[1])),
        );
        const response = {
          t: "intersection.info",
          worldId: activeWorldId,
          requestId: input.requestId,
          ...(isRecord(info) ? info : {}),
        };
        if (!isIntersectionInfoMessage(response)) {
          throw new Error("WASM returned invalid intersection information.");
        }
        workerScope.postMessage(response);
      } catch (error) {
        const reason =
          error instanceof WebAssembly.RuntimeError
            ? undefined
            : rejectionReason(error);
        if (!reason) throw error;
        postError({
          t: "error",
          code: "COMMAND_REJECTED",
          reason,
          requestId: input.requestId,
          message: getErrorMessage(error),
          worldId: activeWorldId,
        });
      }
      return;
    }
    const changed = changeWorld(() =>
      currentWorld.setIntersectionCrosswalks(
        tile[0],
        tile[1],
        input.crosswalks,
      ),
    );
    postChangedChunks(changed, ["roads"]);
    return;
  }

  if (input.t === "chunks.want" || input.t === "chunks.release") {
    const width = input.t === "chunks.want" ? 3 : 2;
    if (
      !Array.isArray(input.list) ||
      !input.list.every(
        (item: unknown) =>
          Array.isArray(item) &&
          item.length === width &&
          item.every(
            (value: unknown) =>
              typeof value === "number" &&
              Number.isSafeInteger(value) &&
              value >=
                -(2 ** (GAME_CONSTANTS.coordinates.tileCoordinateBits - 1)) &&
              value < 2 ** (GAME_CONSTANTS.coordinates.tileCoordinateBits - 1),
          ),
      )
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid chunk coordinate list.",
        worldId: activeWorldId,
      });
      return;
    }
    if (input.t === "chunks.want") {
      const initial =
        benchLoad && !benchLoad.meshApplied ? benchLoad : undefined;
      const started = initial ? performance.now() : 0;
      for (const [cx, cz] of input.list) {
        const key = `${cx},${cz}`;
        const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
        if (
          cx * side > generationBounds.maxX ||
          (cx + 1) * side - 1 < generationBounds.minX ||
          cz * side > generationBounds.maxZ ||
          (cz + 1) * side - 1 < generationBounds.minZ
        ) {
          postError({
            t: "error",
            code: "CHUNK_OUTSIDE_WORLD",
            message: `Chunk (${cx}, ${cz}) is outside the world.`,
            worldId: activeWorldId,
          });
          continue;
        }
        postChunkData(world, cx, cz, ["terrain"]);
        residentChunks.add(key);
      }
      layerStream.poke();
      if (initial) {
        initial.chunksMs += performance.now() - started;
        scheduleBenchTransitPrebuild();
      }
    } else {
      for (const [cx, cz] of input.list) {
        const key = `${cx},${cz}`;
        residentChunks.delete(key);
        layerStream.invalidate(cx, cz);
        world.releaseChunk(cx, cz);
      }
    }
    return;
  }
  if (input.t === "layer.subscribe" || input.t === "layer.unsubscribe") {
    if (isLayerCommand(input)) {
      if (input.t === "layer.unsubscribe") {
        layerStream.unsubscribe();
        return;
      }
      if (layerStream.subscribe(input.layerId, input.requestId, input.source))
        return;
    }
    postError({
      t: "error",
      code: "UNSUPPORTED_MESSAGE",
      message: "Invalid layer command.",
      worldId: activeWorldId,
    });
    return;
  }

  if (input.t === "origin.set") {
    if (!isTileCoordinate(input.chunk)) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid origin chunk.",
        worldId: activeWorldId,
      });
      return;
    }
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    trafficOrigin = [input.chunk[0] * size, input.chunk[1] * size];
    return;
  }

  if (input.t === "view.update") {
    const { frustum, cameraChunk, cameraLocal } = input;
    if (
      !(frustum instanceof Float32Array) ||
      frustum.length !== 24 ||
      !frustum.every(Number.isFinite) ||
      !isTileCoordinate(cameraChunk) ||
      !Array.isArray(cameraLocal) ||
      cameraLocal.length !== 3 ||
      !cameraLocal.every(
        (value: unknown) => typeof value === "number" && Number.isFinite(value),
      )
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid traffic view.",
        worldId: activeWorldId,
      });
      return;
    }
    if (!(world instanceof GeneratedWorld)) return;
    trafficRegions = activeTrafficRegions(
      frustum,
      cameraLocal[1],
      trafficOrigin,
      generationBounds,
    );
    return;
  }

  if (input.t === "sim.speed" || input.t === "sim.intensity") {
    if (!isSimulationControlCommand(input)) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: `Invalid "${input.t}" command.`,
        worldId: activeWorldId,
      });
      return;
    }
    if (input.t === "sim.speed") trafficTimeScale = input.value;
    else tripIntensity = input.value;
    if (world instanceof GeneratedWorld) {
      world.setTransitControls(trafficTimeScale, tripIntensity);
    }
    lastTrafficFrame = undefined;
    return;
  }

  if (input.t === "load.commands-complete" || input.t === "load.mesh-applied") {
    if (
      input.t === "load.commands-complete" &&
      benchLoad &&
      !benchLoad.commandsComplete
    ) {
      for (const [phase, ms] of benchLoad.commands) postLoadPhase(phase, ms);
      postDebugMarkers();
      benchLoad.commandsComplete = true;
      return;
    }
    if (
      input.t === "load.mesh-applied" &&
      benchLoad?.commandsComplete &&
      !benchLoad.meshApplied &&
      typeof input.durationMs === "number" &&
      Number.isFinite(input.durationMs) &&
      input.durationMs >= 0
    ) {
      postLoadPhase("initial_chunk_generation", benchLoad.chunksMs);
      postLoadPhase("initial_chunk_mesh_apply", input.durationMs);
      benchLoad.meshApplied = true;
      return;
    }
    postError({
      t: "error",
      code: "UNSUPPORTED_MESSAGE",
      message: `Invalid or out-of-order "${input.t}" command.`,
      worldId: activeWorldId,
    });
    return;
  }

  if (input.t === "vehicles.request") {
    if (benchLoad && !benchLoad.meshApplied) {
      throw new Error(
        "Traffic requested before benchmark setup has completed.",
      );
    }
    if (!(world instanceof GeneratedWorld)) {
      workerScope.postMessage({
        t: "vehicles.frame",
        tick: 0,
        count: 0,
        gameTimeSeconds: 0,
        buffer: new ArrayBuffer(0),
        vehicleIds: new BigUint64Array(0),
        stats: emptyTrafficFrameStats(),
      });
      return;
    }
    if (!trafficRegions) throw new Error("Traffic view is not initialized.");
    const currentWorld = world;
    const firstBenchFrame = benchLoad?.meshApplied === true;
    const now = performance.now();
    if (trafficNetworkDirty)
      rebuildTransitNetwork(currentWorld, benchLoad !== undefined);
    else if (
      tripDemandDirty &&
      now - tripDemandRefreshedAt >=
        GAME_CONSTANTS.traffic.cityTrips.demandRefreshIntervalMs
    ) {
      tripDemandDirty = false;
      tripDemandRefreshedAt = now;
      if (!changeWorld(() => currentWorld.refreshTripDemand()))
        rebuildTransitNetwork(currentWorld, false);
    }
    const frameStarted = performance.now();
    const elapsedRaw =
      firstBenchFrame || lastTrafficFrame === undefined
        ? 0
        : (now - lastTrafficFrame) / 1000;
    const elapsed = Math.min(
      elapsedRaw,
      GAME_CONSTANTS.traffic.maxCatchUpSeconds,
    );
    trafficLostSeconds += Math.max(0, elapsedRaw - elapsed);
    lastTrafficFrame = now;
    const frame = currentWorld.transitFrame(
      elapsed,
      ...trafficOrigin,
      trafficRegions,
    );
    const [tick, count] = frame;
    const gameTimeSeconds = currentWorld.transitGameTimeSeconds();
    if (
      !Number.isSafeInteger(tick) ||
      !Number.isSafeInteger(count) ||
      tick < 0 ||
      count < 0 ||
      !Number.isFinite(gameTimeSeconds) ||
      gameTimeSeconds < 0 ||
      gameTimeSeconds >= GAME_CONSTANTS.traffic.gameDaySeconds ||
      frame.length !== 2 + GAME_CONSTANTS.traffic.vehicleFrameComponents * count
    ) {
      throw new Error("WASM returned an invalid transit frame.");
    }
    const { buffer } = frame.slice(2);
    const vehicleIds = new BigUint64Array(currentWorld.transitVehicleIds());
    if (vehicleIds.length !== count) {
      throw new Error("WASM returned mismatched vehicle IDs.");
    }
    const tickStats = JSON.parse(
      changeWorld(() => currentWorld.transitTickStats()),
    ) as {
      trip_generation_ms: number;
      route_queue_ms: number;
      ordering_ms: number;
      lane_changes_ms: number;
      movement_ms: number;
      intersections_ms: number;
      frame_build_ms: number;
      tick_ms_avg: number;
      tick_ms_max: number;
      ticks: number;
      trip_generation_ms_max: number;
      route_queue_ms_max: number;
      ordering_ms_max: number;
      lane_changes_ms_max: number;
      movement_ms_max: number;
      intersections_ms_max: number;
      frame_build_ms_max: number;
      route_searches: number;
      route_search_ms: number;
      route_search_ms_max: number;
      route_cache_hits: number;
      route_cache_misses: number;
      route_trees: number;
      route_tree_bytes: number;
      route_tree_builds: number;
      route_tree_ms: number;
      route_queue_len: number;
      route_queue_wait_s_max: number;
      trips_waiting_route: number;
      route_nodes_expanded: number;
      route_local_ms: number;
      route_partial: number;
    };
    const counters = JSON.parse(
      changeWorld(() => currentWorld.transitDebugCounters()),
    ) as {
      stop_reasons?: {
        intersection_wait: number;
        conflict_zone: number;
        merge_wait: number;
        no_route: number;
        zone_edge: number;
        closed_lane: number;
        queue: number;
      };
    };
    const requestQueueWaitMs =
      typeof input.requestedAtMs === "number"
        ? Math.max(0, performance.timeOrigin + now - input.requestedAtMs)
        : 0;
    const stats: TrafficFrameStats = {
      elapsedSeconds: elapsed,
      ticks: tickStats.ticks,
      lostSeconds: trafficLostSeconds,
      requestQueueWaitMs,
      tickMs: {
        average: tickStats.tick_ms_avg,
        max: tickStats.tick_ms_max,
      },
      phases: {
        tripGenerationMs: tickStats.trip_generation_ms,
        routeQueueMs: tickStats.route_queue_ms,
        orderingMs: tickStats.ordering_ms,
        laneChangesMs: tickStats.lane_changes_ms,
        movementMs: tickStats.movement_ms,
        intersectionsMs: tickStats.intersections_ms,
        frameBuildMs: tickStats.frame_build_ms,
      },
      phaseMaxMs: {
        tripGenerationMs: tickStats.trip_generation_ms_max,
        routeQueueMs: tickStats.route_queue_ms_max,
        orderingMs: tickStats.ordering_ms_max,
        laneChangesMs: tickStats.lane_changes_ms_max,
        movementMs: tickStats.movement_ms_max,
        intersectionsMs: tickStats.intersections_ms_max,
        frameBuildMs: tickStats.frame_build_ms_max,
      },
      routing: {
        searches: tickStats.route_searches,
        searchMs: tickStats.route_search_ms,
        searchMsMax: tickStats.route_search_ms_max,
        cacheHits: tickStats.route_cache_hits,
        cacheMisses: tickStats.route_cache_misses,
        trees: tickStats.route_trees,
        treeBytes: tickStats.route_tree_bytes,
        treeBuilds: tickStats.route_tree_builds,
        treeMs: tickStats.route_tree_ms,
        queueLen: tickStats.route_queue_len,
        queueWaitSMax: tickStats.route_queue_wait_s_max,
        tripsWaitingRoute: tickStats.trips_waiting_route,
        nodesExpanded: tickStats.route_nodes_expanded,
        routeLocalMs: tickStats.route_local_ms,
        routePartial: tickStats.route_partial,
      },
      stopReasons: {
        intersectionWait: counters.stop_reasons?.intersection_wait ?? 0,
        conflictZone: counters.stop_reasons?.conflict_zone ?? 0,
        mergeWait: counters.stop_reasons?.merge_wait ?? 0,
        noRoute: counters.stop_reasons?.no_route ?? 0,
        zoneEdge: counters.stop_reasons?.zone_edge ?? 0,
        closedLane: counters.stop_reasons?.closed_lane ?? 0,
        queue: counters.stop_reasons?.queue ?? 0,
      },
      microAgents: Number(
        (counters as unknown as Record<string, unknown>).micro_agents ?? count,
      ),
      mesoAgents: Number(
        (counters as unknown as Record<string, unknown>).meso_agents ?? 0,
      ),
      aggregateAgents: Number(
        (counters as unknown as Record<string, unknown>).aggregate_agents ?? 0,
      ),
    };
    if (firstBenchFrame) {
      postLoadPhase("first_vehicle_frame", performance.now() - frameStarted);
      benchLoad = undefined;
    }
    workerScope.postMessage(
      {
        t: "vehicles.frame",
        tick,
        count,
        gameTimeSeconds,
        buffer,
        vehicleIds,
        stats,
      },
      [buffer, vehicleIds.buffer],
    );
    if (firstBenchFrame) lastTrafficFrame = performance.now();
    if (growthEnabled) {
      runGrowth(currentWorld, elapsed * trafficTimeScale);
      runPopulation(currentWorld, elapsed * trafficTimeScale);
    }
    return;
  }

  if (input.t === "demolish.area") {
    if (!isDemolishAreaCommand(input)) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid area demolition command.",
        worldId: activeWorldId,
      });
      return;
    }
    const bounds = generationBounds;
    if (
      input.min[0] < bounds.minX ||
      input.min[1] < bounds.minZ ||
      input.max[0] > bounds.maxX ||
      input.max[1] > bounds.maxZ
    ) {
      postError({
        t: "error",
        code: "CHUNK_OUTSIDE_WORLD",
        message: "Demolition area is outside the world.",
        worldId: activeWorldId,
      });
      return;
    }
    const currentWorld = world;
    const result = JSON.parse(
      changeWorld(() =>
        currentWorld.demolishArea(
          input.min[0],
          input.min[1],
          input.max[0],
          input.max[1],
          input.layer ?? "upper",
        ),
      ),
    ) as unknown;
    if (!isRecord(result) || !isChunkCoordinateList(result.changedChunks)) {
      throw new Error("WASM returned invalid demolition results.");
    }
    const response = {
      t: "demolish.result" as const,
      worldId: activeWorldId,
      removed: result.removed,
    };
    if (!isDemolishResultMessage(response)) {
      throw new Error("WASM returned invalid demolition results.");
    }
    postChangedChunks(Int32Array.from(result.changedChunks.flat()), [
      "terrain",
      "roads",
      "buildings",
      "props",
    ]);
    if (response.removed.markers > 0) postDebugMarkers();
    workerScope.postMessage(response);
    return;
  }

  if (input.t === "terrain.edit") {
    const heightLimit = 2 ** (GAME_CONSTANTS.terrain.storedHeightBits - 1);
    if (
      !["raise", "lower", "flatten", "smooth"].includes(String(input.op)) ||
      !isRecord(input.area) ||
      typeof input.amount !== "number" ||
      !Number.isInteger(input.amount) ||
      input.amount < -heightLimit ||
      input.amount >= heightLimit ||
      typeof input.sharp !== "boolean"
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid terrain edit command.",
        worldId: activeWorldId,
      });
      return;
    }
    const operations: Record<string, number> = {
      raise: 0,
      lower: 1,
      flatten: 2,
      smooth: 3,
    };
    const area = input.area;
    let minX: number;
    let minZ: number;
    let maxX: number;
    let maxZ: number;
    if (area.kind === "tile" && isTileCoordinate(area.tile)) {
      [minX, maxX] = [area.tile[0], area.tile[0]];
      [minZ, maxZ] = [area.tile[1], area.tile[1]];
    } else if (
      area.kind === "area" &&
      isTileCoordinate(area.min) &&
      isTileCoordinate(area.max) &&
      area.min[0] <= area.max[0] &&
      area.min[1] <= area.max[1]
    ) {
      minX = area.min[0];
      minZ = area.min[1];
      maxX = area.max[0];
      maxZ = area.max[1];
    } else {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid terrain edit area.",
        worldId: activeWorldId,
      });
      return;
    }
    if (
      minX < generationBounds.minX ||
      maxX > generationBounds.maxX ||
      minZ < generationBounds.minZ ||
      maxZ > generationBounds.maxZ
    ) {
      postError({
        t: "error",
        code: "CHUNK_OUTSIDE_WORLD",
        message: "Terrain edit area is outside the world.",
        worldId: activeWorldId,
      });
      return;
    }
    const currentWorld = world;
    const operation = operations[String(input.op)];
    const { amount, sharp } = input;
    const changed = changeWorld(() =>
      currentWorld.editTerrain(
        operation,
        minX,
        minZ,
        maxX,
        maxZ,
        amount,
        sharp,
      ),
    );
    postChangedChunks(changed);
    return;
  }

  if (input.t === "water.paint") {
    if (
      !Array.isArray(input.tiles) ||
      !input.tiles.every(isTileCoordinate) ||
      typeof input.add !== "boolean"
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid water paint command.",
        worldId: activeWorldId,
      });
      return;
    }
    const bounds = generationBounds;
    if (
      input.tiles.some(
        ([x, z]: [number, number]) =>
          x < bounds.minX ||
          x > bounds.maxX ||
          z < bounds.minZ ||
          z > bounds.maxZ,
      )
    ) {
      postError({
        t: "error",
        code: "CHUNK_OUTSIDE_WORLD",
        message: "Water paint tile is outside the world.",
        worldId: activeWorldId,
      });
      return;
    }
    const currentWorld = world;
    const { add } = input;
    const tiles = Int32Array.from(input.tiles.flat());
    postChangedChunks(changeWorld(() => currentWorld.paintWater(tiles, add)));
    return;
  }

  if (
    input.t === "zone.set" ||
    input.t === "zone.clear" ||
    input.t === "surface.paint"
  ) {
    if (
      !isRecord(input.rect) ||
      !isTileCoordinate(input.rect.min) ||
      !isTileCoordinate(input.rect.max) ||
      (input.t === "surface.paint" &&
        (typeof input.surface !== "number" ||
          !Number.isInteger(input.surface) ||
          input.surface < GAME_CONSTANTS.terrain.surfaceGrass ||
          input.surface > GAME_CONSTANTS.terrain.surfaceTile)) ||
      (input.t === "zone.set" &&
        (typeof input.zone !== "string" || typeof input.density !== "string"))
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: `Invalid "${input.t}" command.`,
        worldId: activeWorldId,
      });
      return;
    }
    const rect = input.rect as {
      min: readonly [number, number];
      max: readonly [number, number];
    };
    const currentWorld = world;
    if (input.t === "surface.paint") {
      const surface = input.surface as number;
      postChangedChunks(
        changeWorld(() =>
          currentWorld.paintSurface(...rect.min, ...rect.max, surface),
        ),
      );
      return;
    }
    const changed = changeWorld(() =>
      input.t === "zone.set"
        ? currentWorld.setZone(
            rect.min[0],
            rect.min[1],
            rect.max[0],
            rect.max[1],
            input.zone as string,
            input.density as string,
          )
        : currentWorld.clearZone(
            rect.min[0],
            rect.min[1],
            rect.max[0],
            rect.max[1],
          ),
    );
    postChangedChunks(
      changed,
      input.t === "zone.clear" ? ["zones", "buildings"] : ["zones"],
    );
    return;
  }

  if (input.t === "edge.override") {
    if (!isEdgeOverrideCommand(input)) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid edge override command.",
        worldId: activeWorldId,
      });
      return;
    }
    const [x, z] = input.tile;
    const bounds = generationBounds;
    if (
      x < bounds.minX ||
      x > bounds.maxX ||
      z < bounds.minZ ||
      z > bounds.maxZ
    ) {
      postError({
        t: "error",
        code: "CHUNK_OUTSIDE_WORLD",
        message: "Edge override tile is outside the world.",
        worldId: activeWorldId,
      });
      return;
    }
    const edgeIndices = GAME_CONSTANTS.edge;
    const wallTypes = {
      auto: 0,
      retaining_wall: edgeIndices.overrideRetainingWall,
      cliff: edgeIndices.overrideCliff,
      quay: edgeIndices.overrideQuay,
    } as const;
    const currentWorld = world;
    const changed = changeWorld(() =>
      currentWorld.setEdgeOverride(
        x,
        z,
        edgeIndices[input.edge],
        wallTypes[input.wallType],
      ),
    );
    postChangedChunks(changed);
    return;
  }

  if (input.t === "debug.marker.place" || input.t === "debug.marker.remove") {
    if (!isDebugMarkerCommand(input)) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid trip marker command.",
        worldId: activeWorldId,
      });
      return;
    }
    const currentWorld = world;
    const changed =
      input.t === "debug.marker.place"
        ? changeWorld(() =>
            currentWorld.placeTripMarker(
              input.tile[0],
              input.tile[1],
              input.kind,
              input.size,
            ),
          )
        : changeWorld(() =>
            currentWorld.removeTripMarker(input.tile[0], input.tile[1]),
          );
    if (changed.length > 0) {
      if (!benchLoad || benchLoad.commandsComplete) postDebugMarkers();
      postChangedChunks(changed, []);
    }
    return;
  }

  if (input.t === "undo" || input.t === "redo") {
    const currentWorld = world;
    const changed = changeWorld(() =>
      input.t === "undo"
        ? currentWorld.undoWithKinds()
        : currentWorld.redoWithKinds(),
    );
    postHistoryChanges(changed);
    return;
  }

  if (input.t === "building.preview" || input.t === "building.commit") {
    if (
      !isBuildingCommand(input) ||
      (input.t !== "building.preview" && input.t !== "building.commit")
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid building request.",
        worldId: activeWorldId,
      });
      return;
    }
    const action = input.t === "building.preview" ? "preview" : "commit";
    const currentWorld = world;
    try {
      const baseHeight = changeWorld(() =>
        currentWorld.previewBuilding(
          input.assetId,
          input.size[0],
          input.size[1],
          input.origin[0],
          input.origin[1],
          input.rotation,
        ),
      );
      if (action === "commit") {
        const changed = changeWorld(() =>
          currentWorld.placeBuilding(
            input.assetId,
            input.size[0],
            input.size[1],
            input.origin[0],
            input.origin[1],
            input.rotation,
          ),
        );
        postChangedChunks(changed, ["terrain", "buildings"]);
      }
      workerScope.postMessage({
        t: "building.result",
        worldId: activeWorldId,
        requestId: input.requestId,
        action,
        result: { valid: true, baseHeight },
      });
    } catch (error) {
      const reason = rejectionReason(error);
      if (!reason) {
        const code =
          error instanceof WebAssembly.RuntimeError
            ? "WASM_PANIC"
            : error instanceof ChunkSourceError
              ? "CHUNK_SOURCE_FAILED"
              : "WORKER_COMMAND_FAILED";
        postError({
          t: "error",
          code,
          message: getErrorMessage(error),
          worldId: activeWorldId,
          requestId: input.requestId,
        });
        if (code === "WASM_PANIC") workerScope.close();
        return;
      }
      workerScope.postMessage({
        t: "building.result",
        worldId: activeWorldId,
        requestId: input.requestId,
        action,
        result: { valid: false, reason },
      });
    }
    return;
  }

  if (input.t === "building.place" || input.t === "building.remove") {
    if (input.t === "building.place" && input.terrace !== "none") {
      postError({
        t: "error",
        code: "unsupported_terrace",
        message: "Only terrace 'none' is supported.",
        worldId: activeWorldId,
      });
      return;
    }
    if (
      !isBuildingCommand(input) ||
      (input.t !== "building.place" && input.t !== "building.remove")
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: `Invalid "${input.t}" command.`,
        worldId: activeWorldId,
      });
      return;
    }
    const currentWorld = world;
    const changed = changeWorld(() =>
      input.t === "building.place"
        ? currentWorld.placeBuilding(
            input.assetId,
            input.size[0],
            input.size[1],
            input.origin[0],
            input.origin[1],
            input.rotation,
          )
        : currentWorld.removeBuilding(input.tile[0], input.tile[1]),
    );
    // Placement also suppresses nature on the footprint, a terrain-mesh change.
    postChangedChunks(
      changed,
      input.t === "building.place" ? ["terrain", "buildings"] : ["buildings"],
    );
    return;
  }

  if (isRoadCommandType(input.t)) {
    if (!isRoadCommand(input)) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: `Invalid "${input.t}" command.`,
        worldId: activeWorldId,
      });
      return;
    }
    if (input.t === "road.build" || input.t === "road.preview") {
      const bounds = generationBounds;
      const outside = input.path.find(
        ([x, z]: readonly [number, number]) =>
          x < bounds.minX ||
          x > bounds.maxX ||
          z < bounds.minZ ||
          z > bounds.maxZ,
      );
      if (input.t === "road.build" && outside) {
        postError({
          t: "error",
          code: "CHUNK_OUTSIDE_WORLD",
          reason: { code: "outside_world", tiles: [outside] },
          message: "Road build tile is outside the world.",
          worldId: activeWorldId,
        });
        return;
      }
      const currentWorld = world;
      const tiles = Int32Array.from(input.path.flat());
      const { profile } = input;
      const options = roadLevelOptions(input);
      if (input.t === "road.preview") {
        const result: unknown = JSON.parse(
          changeWorld(() =>
            currentWorld.previewRoadLevels(
              tiles,
              profile,
              options.startLevel,
              options.endLevel,
              options.constantHeight,
              options.join,
            ),
          ),
        );
        const response = { t: "preview", result };
        if (!isRoadResponseMessage(response) || response.t !== "preview") {
          throw new Error("WASM returned an invalid road preview.");
        }
        workerScope.postMessage(response);
        return;
      }
      if (
        benchLoad &&
        !benchLoad.commandsComplete &&
        currentWorld instanceof GeneratedWorld
      ) {
        pendingBenchRoads.push({
          path: Array.from(tiles),
          profile,
          ...options,
        });
        return;
      }
      const changed = changeWorld(() =>
        currentWorld.buildRoadPathLevels(
          tiles,
          profile,
          options.startLevel,
          options.endLevel,
          options.constantHeight,
          options.join,
        ),
      );
      postChangedChunks(changed, ["roads", "terrain"]);
      return;
    }
    if (input.t === "road.rulers") {
      const currentWorld = world;
      const result = JSON.parse(
        changeWorld(() =>
          currentWorld.roadRulers(
            input.start[0],
            input.start[1],
            input.profile,
            input.startLevel,
            input.endLevel,
            input.constantHeight,
            input.join,
          ),
        ),
      );
      const response = {
        t: "road.rulers.result",
        requestId: input.requestId,
        ...result,
      };
      if (
        !isRoadResponseMessage(response) ||
        response.t !== "road.rulers.result"
      ) {
        throw new Error("WASM returned invalid road rulers.");
      }
      workerScope.postMessage(response);
      return;
    }
    if (input.t === "road.remove") {
      const bounds = generationBounds;
      if (
        input.tiles.some(
          ([x, z]: readonly [number, number]) =>
            x < bounds.minX ||
            x > bounds.maxX ||
            z < bounds.minZ ||
            z > bounds.maxZ,
        )
      ) {
        postError({
          t: "error",
          code: "CHUNK_OUTSIDE_WORLD",
          message: "Road remove tile is outside the world.",
          worldId: activeWorldId,
        });
        return;
      }
      const currentWorld = world;
      const tiles = Int32Array.from(input.tiles.flat());
      const changed = changeWorld(() =>
        currentWorld.removeRoads(
          tiles,
          input.underBridge ?? false,
          input.triangle ?? "",
        ),
      );
      postChangedChunks(changed, ["roads"]);
      return;
    }
    if (input.t === "road.setOneway") {
      const bounds = generationBounds;
      if (
        input.tiles.some(
          ([x, z]: readonly [number, number]) =>
            x < bounds.minX ||
            x > bounds.maxX ||
            z < bounds.minZ ||
            z > bounds.maxZ,
        )
      ) {
        postError({
          t: "error",
          code: "CHUNK_OUTSIDE_WORLD",
          message: "Road one-way tile is outside the world.",
          worldId: activeWorldId,
        });
        return;
      }
      const currentWorld = world;
      const tiles = Int32Array.from(input.tiles.flat());
      const changed = changeWorld(() =>
        currentWorld.setRoadOnewayAtTiles(
          tiles,
          input.reversed,
          input.underBridge ?? false,
          input.triangle ?? "",
        ),
      );
      postChangedChunks(changed, ["roads"]);
      return;
    }
    if (input.t === "template.place") {
      const template = getBuiltInRoadTemplate(input.id);
      if (!template) {
        postError({
          t: "error",
          code: "UNSUPPORTED_MESSAGE",
          message: `Unknown built-in road template "${input.id}".`,
          worldId: activeWorldId,
        });
        return;
      }
      const placements = expandRoadTemplate(
        template,
        input.origin,
        input.rotation,
      );
      const bounds = generationBounds;
      if (!bounds) {
        postError({
          t: "error",
          code: "WORLD_NOT_READY",
          message: "World bounds are unavailable.",
          worldId: activeWorldId,
        });
        return;
      }
      if (
        placements.some(
          ({ x, z }) =>
            x < bounds.minX ||
            x > bounds.maxX ||
            z < bounds.minZ ||
            z > bounds.maxZ,
        )
      ) {
        postError({
          t: "error",
          code: "CHUNK_OUTSIDE_WORLD",
          message: "Road template footprint is outside the world.",
          worldId: activeWorldId,
        });
        return;
      }
      const currentWorld = world;
      const changed = changeWorld(() =>
        currentWorld.placeRoadTemplate(
          JSON.stringify(placements),
          input.origin[0],
          input.origin[1],
        ),
      );
      postChangedChunks(changed, ["roads"]);
      return;
    }
    if (input.t === "debug.lanes") {
      if (!input.enabled) {
        workerScope.postMessage({ t: "debug.lanes.data", buffers: [] });
        return;
      }
      const [min, max] =
        input.area.kind === "tile"
          ? [input.area.tile, input.area.tile]
          : [input.area.min, input.area.max];
      const currentWorld = world;
      const serialized = changeWorld(() =>
        currentWorld.laneGraph(min[0], min[1], max[0], max[1]),
      );
      const buffer = new TextEncoder().encode(serialized);
      workerScope.postMessage(
        { t: "debug.lanes.data", buffers: [buffer.buffer] },
        [buffer.buffer],
      );
      return;
    }
    if (input.t === "debug.traffic") {
      if (
        !Array.isArray(input.layers) ||
        input.layers.some(
          (layer) =>
            layer !== "load" &&
            layer !== "selected_vehicle_route" &&
            layer !== "counters",
        ) ||
        (input.vehicleId !== undefined &&
          (typeof input.vehicleId !== "string" ||
            !/^[0-9]{1,20}$/.test(input.vehicleId)))
      ) {
        postError({
          t: "error",
          code: "UNSUPPORTED_MESSAGE",
          message: "Invalid traffic debug request.",
          worldId: activeWorldId,
        });
        return;
      }
      const currentWorld = world;
      if (!(currentWorld instanceof GeneratedWorld)) {
        workerScope.postMessage({
          t: "debug.traffic.data",
          data: {
            laneLoads: [],
            counters: {
              stuckVehicles: 0,
              activeVehicles: 0,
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
              microAgents: 0,
              mesoAgents: 0,
              aggregateAgents: 0,
              transitionsMicroToMeso: 0,
              transitionsMesoToMicro: 0,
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
          } satisfies TrafficDebugData,
        });
        return;
      }
      const laneLoads = JSON.parse(
        currentWorld.transitCongestionData(),
      ) as TrafficDebugData["laneLoads"];
      const countersJson = JSON.parse(
        currentWorld.transitDebugCounters(),
      ) as Record<string, unknown>;
      const routeMetrics = JSON.parse(
        currentWorld.transitRouteMetrics(),
      ) as Record<string, number>;
      const mergeMetrics = JSON.parse(
        currentWorld.transitMergeMetrics(),
      ) as Record<string, number>;
      const flowBalance = JSON.parse(
        currentWorld.transitFlowBalance(),
      ) as number[];
      const markers = JSON.parse(
        currentWorld.transitTripMarkers(),
      ) as TrafficDebugData["sources"];
      const sources = markers.filter(
        (marker) => marker.kind === "home" || marker.kind === "depot",
      );
      const targets = markers.filter(
        (marker) => marker.kind === "work" || marker.kind === "shop",
      );
      const gates = JSON.parse(
        currentWorld.transitGates(),
      ) as TrafficDebugData["gates"];
      const unlinked = currentWorld.unlinkedBuildings();
      const unlinkedBuildings: [number, number][] = [];
      for (let index = 0; index < unlinked.length; index += 2) {
        unlinkedBuildings.push([unlinked[index], unlinked[index + 1]]);
      }
      let selectedVehicle: TrafficDebugData["selectedVehicle"] = null;
      if (
        input.layers.includes("selected_vehicle_route") &&
        input.vehicleId !== undefined
      ) {
        const vehicle = JSON.parse(
          currentWorld.transitDebugVehicle(input.vehicleId),
        ) as {
          vehicleType: string;
          stuckTimeSeconds: number;
          currentLaneId: string;
          currentGoal: string | null;
          route: string[];
        } | null;
        selectedVehicle = vehicle
          ? { id: input.vehicleId, ...vehicle }
          : {
              id: input.vehicleId,
              vehicleType: null,
              stuckTimeSeconds: null,
              currentLaneId: null,
              currentGoal: null,
              route: null,
            };
      }
      const data: TrafficDebugData = {
        laneLoads: input.layers.includes("load") ? laneLoads : [],
        counters: input.layers.includes("counters")
          ? {
              activeVehicles: Number(countersJson.active_vehicles ?? 0),
              stuckVehicles: Number(countersJson.stuck_vehicles ?? 0),
              stuckReroutes: Number(countersJson.stuck_reroutes ?? 0),
              stuckRemovals: Number(countersJson.stuck_removals ?? 0),
              removedLaneAgents: Number(countersJson.removed_lane_agents ?? 0),
              searches: Number(routeMetrics.searches ?? 0),
              cacheHits: Number(routeMetrics.cache_hits ?? 0),
              cacheMisses: Number(routeMetrics.cache_misses ?? 0),
              invalidations: Number(routeMetrics.invalidations ?? 0),
              routeTrees: Number(routeMetrics.route_trees ?? 0),
              routeTreeBuilds: Number(routeMetrics.route_tree_builds ?? 0),
              routeTreeMs: Number(routeMetrics.route_tree_ms ?? 0),
              completedMerge: Number(mergeMetrics.completed ?? 0),
              mergeElapsedTicks: Number(mergeMetrics.elapsed_ticks ?? 0),
              mergeStops: Number(mergeMetrics.stops ?? 0),
              flowBalance: [
                Number(flowBalance[0] ?? 0),
                Number(flowBalance[1] ?? 0),
                Number(flowBalance[2] ?? 0),
                Number(flowBalance[3] ?? 0),
              ],
              tripsPerMinute: Number(countersJson.trips_per_minute ?? 0),
              simulationTick: Number(countersJson.simulation_tick ?? 0),
              trafficRestoreReason: String(
                countersJson.traffic_restore_reason ?? "missing",
              ),
              microAgents: Number(countersJson.micro_agents ?? 0),
              mesoAgents: Number(countersJson.meso_agents ?? 0),
              aggregateAgents: Number(countersJson.aggregate_agents ?? 0),
              transitionsMicroToMeso: Number(
                countersJson.transitions_micro_to_meso ?? 0,
              ),
              transitionsMesoToMicro: Number(
                countersJson.transitions_meso_to_micro ?? 0,
              ),
              stopReasons: {
                intersectionWait: Number(
                  (
                    countersJson.stop_reasons as
                      Record<string, unknown> | undefined
                  )?.intersection_wait ?? 0,
                ),
                conflictZone: Number(
                  (
                    countersJson.stop_reasons as
                      Record<string, unknown> | undefined
                  )?.conflict_zone ?? 0,
                ),
                mergeWait: Number(
                  (
                    countersJson.stop_reasons as
                      Record<string, unknown> | undefined
                  )?.merge_wait ?? 0,
                ),
                noRoute: Number(
                  (
                    countersJson.stop_reasons as
                      Record<string, unknown> | undefined
                  )?.no_route ?? 0,
                ),
                zoneEdge: Number(
                  (
                    countersJson.stop_reasons as
                      Record<string, unknown> | undefined
                  )?.zone_edge ?? 0,
                ),
                closedLane: Number(
                  (
                    countersJson.stop_reasons as
                      Record<string, unknown> | undefined
                  )?.closed_lane ?? 0,
                ),
                queue: Number(
                  (
                    countersJson.stop_reasons as
                      Record<string, unknown> | undefined
                  )?.queue ?? 0,
                ),
              },
            }
          : {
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
              microAgents: 0,
              mesoAgents: 0,
              aggregateAgents: 0,
              transitionsMicroToMeso: 0,
              transitionsMesoToMicro: 0,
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
        sources,
        targets,
        gates,
        unlinkedBuildings,
        selectedVehicle,
      };
      workerScope.postMessage({ t: "debug.traffic.data", data });
      return;
    }
    postError({
      t: "error",
      code: "not_implemented",
      message: `Command "${input.t}" is not implemented yet.`,
      worldId: activeWorldId,
    });
    return;
  }

  postError({
    t: "error",
    code: "UNSUPPORTED_MESSAGE",
    message: `Worker command "${input.t}" is not implemented yet.`,
    worldId: activeWorldId,
  });
}
