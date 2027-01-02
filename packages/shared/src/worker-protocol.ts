/** Simulation Worker protocol: command, event and frame types, codes and validation. */
import { GAME_CONSTANTS } from "../constants.js";
import { ROAD_PROFILES, type RoadProfileId } from "./road-profiles.js";
import type { RoadTriangle } from "./road-catalog.js";

export type ChunkCoordinate = readonly [cx: number, cz: number];
export interface SavedChunk {
  cx: number;
  cz: number;
  buffer: ArrayBuffer;
}
export type TileCoordinate = readonly [tx: number, tz: number];
export type QuarterTurn = 0 | 90 | 180 | 270;
export type BuildingRotation = 0 | 1 | 2 | 3;
export type RoadHeightMode = "follow" | "hold" | "fixed";
type RoadHeightOptions =
  | {
      startLevel: number;
      endLevel: number;
      constantHeight: boolean;
      join: boolean;
      heightMode?: never;
      level?: never;
    }
  | {
      heightMode: RoadHeightMode;
      level: number;
      startLevel?: never;
      endLevel?: never;
      constantHeight?: never;
      join?: never;
    };
export type EdgeSide = "north" | "east" | "south" | "west";
export type EdgeOverrideWallType = "auto" | "retaining_wall" | "cliff" | "quay";
export type EdgeOverrideCommand = Extract<
  SimWorkerCommand,
  { t: "edge.override" }
>;
export type RoadPreviewStatus = "green" | "yellow" | "red";
export const ROAD_PREVIEW_REASON_CODES = [
  "outside_world",
  "footprint_occupied",
  "connector_mismatch",
  "height_mismatch",
  "grade_too_steep",
  "intersection_not_allowed",
  "terrain_not_supported_yet",
  "terrain_above_road",
  "insufficient_bridge_clearance",
  "bridge_span_too_long",
  "terrain_will_change",
  "parallel_height_mismatch",
  "highway_at_grade",
  "highway_opposite_join",
  "fog_ring_locked",
  "diagonal_requires_flat",
  "diagonal_intersection_not_allowed",
  "merge_left_not_allowed",
  "short_merge_lane",
  "unsupported_piece",
  "start_level_mismatch",
  "ramp_too_short",
  "ramp_not_straight",
  "level_out_of_range",
] as const;
export type RoadPreviewReasonCode = (typeof ROAD_PREVIEW_REASON_CODES)[number];
export const COMMAND_REJECTION_CODES = [
  ...ROAD_PREVIEW_REASON_CODES,
  "road_on_footprint",
  "water_on_footprint",
  "terrace_not_supported",
  "unsupported_terrace",
  "chunk_not_loaded",
  "unsupported_buildings_version",
  "unsupported_props_version",
  "unsupported_zones_version",
  "zone_nothing_to_paint",
  "zone_rect_too_large",
  "invalid_building",
  "too_many_buildings",
  "too_many_building_types",
  "too_many_road_types",
  "terrain_height_out_of_range",
  "road_height_out_of_range",
  "edge_without_wall",
  "template_requires_flat",
  "template_on_water",
  "intersection_requires_flat",
  "debug_area_too_large",
  "invalid_marker",
  "too_many_markers",
  "regional_locked",
  "demolish_regional_gate",
  "not_an_intersection",
  "demolish_area_too_large",
  "demolish_last_connection",
  "start_level_mismatch",
  "ramp_too_short",
  "ramp_not_straight",
  "level_out_of_range",
  "not_implemented",
] as const;
export type CommandRejectionCode = (typeof COMMAND_REJECTION_CODES)[number];
export interface CommandRejection {
  code: CommandRejectionCode;
  tiles?: readonly TileCoordinate[];
}
export type DebugTrafficLayer = "load" | "selected_vehicle_route" | "counters";
export interface TrafficLaneLoad {
  id: string;
  speedRatio: number;
  densityVehiclesPerLaneKm: number;
  vehicleCount: number;
}
export interface TrafficDebugCounters {
  activeVehicles: number;
  stuckVehicles: number;
  stuckReroutes: number;
  stuckRemovals: number;
  removedLaneAgents: number;
  searches: number;
  cacheHits: number;
  cacheMisses: number;
  invalidations: number;
  routeTrees: number;
  routeTreeBuilds: number;
  routeTreeMs: number;
  completedMerge: number;
  mergeElapsedTicks: number;
  mergeStops: number;
  flowBalance: readonly [number, number, number, number];
  tripsPerMinute: number;
  simulationTick: number;
  trafficRestoreReason?: string;
  microAgents?: number;
  mesoAgents?: number;
  aggregateAgents?: number;
  transitionsMicroToMeso?: number;
  transitionsMesoToMicro?: number;
  stopReasons: {
    intersectionWait: number;
    conflictZone: number;
    mergeWait: number;
    noRoute: number;
    zoneEdge: number;
    closedLane: number;
    queue: number;
  };
}
export interface TrafficDebugGate {
  id: string;
  x: number;
  z: number;
  baseHeight: number;
}
export interface TrafficDebugSelectedVehicle {
  id: string;
  vehicleType: string | null;
  stuckTimeSeconds: number | null;
  currentLaneId: string | null;
  currentGoal: string | null;
  route: readonly string[] | null;
}
export interface TrafficDebugData {
  laneLoads: readonly TrafficLaneLoad[];
  counters: TrafficDebugCounters;
  sources: readonly TripMarker[];
  targets: readonly TripMarker[];
  gates: readonly TrafficDebugGate[];
  /** Tile centres of buildings without a road into the main road component. */
  unlinkedBuildings?: readonly (readonly [number, number])[];
  selectedVehicle: TrafficDebugSelectedVehicle | null;
}
export type TripMarkerKind = "home" | "work" | "shop" | "depot";
export interface TripMarker {
  x: number;
  z: number;
  kind: TripMarkerKind;
  size: number;
}
export type TerrainEditOperation = "raise" | "lower" | "flatten" | "smooth";
export type TerrainEditArea =
  | { kind: "tile"; tile: TileCoordinate }
  | {
      kind: "area";
      min: TileCoordinate;
      max: TileCoordinate;
    };

export type DemolishLayer = "upper" | "lower";

export type SimWorkerCommand =
  | { t: "load.commands-complete" }
  | { t: "load.mesh-applied"; durationMs: number }
  | {
      t: "demolish.area";
      min: TileCoordinate;
      max: TileCoordinate;
      /** Ярус на двухъярусных тайлах; по умолчанию `upper`. */
      layer?: DemolishLayer;
    }
  | {
      t: "terrain.edit";
      op: TerrainEditOperation;
      area: TerrainEditArea;
      amount: number;
      sharp: boolean;
    }
  | {
      t: "water.paint";
      tiles: readonly TileCoordinate[];
      add: boolean;
    }
  | {
      t: "surface.paint";
      rect: { min: TileCoordinate; max: TileCoordinate };
      surface: number;
    }
  | {
      t: "zone.set";
      rect: { min: TileCoordinate; max: TileCoordinate };
      zone:
        | "residential"
        | "commercial"
        | "office"
        | "industrial"
        | "logistics"
        | "mixed";
      density: "low" | "medium" | "high" | "one";
    }
  | {
      t: "zone.clear";
      rect: { min: TileCoordinate; max: TileCoordinate };
    }
  | {
      t: "edge.override";
      tile: TileCoordinate;
      edge: EdgeSide;
      wallType: EdgeOverrideWallType;
    }
  | ({
      t: "road.build";
      path: readonly TileCoordinate[];
      profile: RoadProfileId;
    } & RoadHeightOptions)
  | ({
      t: "road.preview";
      path: readonly TileCoordinate[];
      profile: RoadProfileId;
    } & RoadHeightOptions)
  | {
      t: "road.rulers";
      requestId: number;
      start: TileCoordinate;
      profile: RoadProfileId;
      startLevel: number;
      endLevel: number;
      constantHeight: boolean;
      join: boolean;
    }
  | {
      t: "road.remove";
      tiles: readonly TileCoordinate[];
      underBridge?: boolean;
      triangle?: RoadTriangle;
    }
  | {
      t: "road.setOneway";
      tiles: readonly TileCoordinate[];
      reversed: boolean;
      underBridge?: boolean;
      triangle?: RoadTriangle;
    }
  | {
      t: "intersection.get";
      tile: TileCoordinate;
      requestId: number;
    }
  | {
      t: "intersection.set";
      tile: TileCoordinate;
      crosswalks: boolean;
    }
  | { t: "blueprint.save"; area: TerrainEditArea; name: string }
  | { t: "debug.lanes"; enabled: boolean; area: TerrainEditArea }
  | {
      t: "debug.marker.place";
      tile: TileCoordinate;
      kind: TripMarkerKind;
      size: number;
    }
  | { t: "debug.marker.remove"; tile: TileCoordinate }
  | {
      t: "debug.traffic";
      layers: readonly DebugTrafficLayer[];
      vehicleId?: string;
    }
  | {
      t: "template.place";
      id: string;
      origin: TileCoordinate;
      rotation: QuarterTurn;
    }
  | {
      t: "building.place";
      assetId: string;
      size: readonly [widthTiles: number, depthTiles: number];
      origin: TileCoordinate;
      rotation: BuildingRotation;
      terrace: "none";
    }
  | {
      t: "building.preview" | "building.commit";
      requestId: number;
      assetId: string;
      size: readonly [widthTiles: number, depthTiles: number];
      origin: TileCoordinate;
      rotation: BuildingRotation;
      terrace: "none";
    }
  | PlacementForecastCommand
  | { t: "building.remove"; tile: TileCoordinate }
  | {
      /** The building over a tile, for the building card. */
      t: "building.get";
      tile: TileCoordinate;
      requestId: number;
    }
  | { t: "sim.speed"; value: number }
  | { t: "sim.intensity"; value: number }
  | { t: "vehicles.request"; requestedAtMs?: number }
  | {
      t: "view.update";
      frustum: Float32Array;
      cameraChunk: ChunkCoordinate;
      cameraLocal: readonly [x: number, y: number, z: number];
    }
  | { t: "origin.set"; chunk: ChunkCoordinate }
  | {
      t: "chunks.want";
      list: readonly [cx: number, cz: number, priority: number][];
    }
  | { t: "chunks.release"; list: readonly ChunkCoordinate[] }
  /** Subscribes to one information layer; replaces the previous subscription. */
  | {
      t: "layer.subscribe";
      layerId: string;
      requestId: number;
      /** Origin tile of the selected source building. */
      source?: TileCoordinate;
    }
  | { t: "layer.unsubscribe" }
  | { t: "undo" }
  | { t: "redo" }
  | { t: "world.export"; requestId: number };

export type LayerCommand = Extract<
  SimWorkerCommand,
  { t: "layer.subscribe" | "layer.unsubscribe" }
>;

export interface LayerChunkData {
  cx: number;
  cz: number;
  /** `u8` per tile, row by row along Z; 0 is "no data". */
  field?: ArrayBuffer;
  /** `Int32` triples `originX, originZ, value` of the buildings of the chunk. */
  buildings?: ArrayBuffer;
  /**
   * `Float32` sets of `x0, y0, z0, x1, y1, z1, value`; X and Z in metres from
   * the minimal corner of the chunk.
   */
  lines?: ArrayBuffer;
}

export interface LayerDataMessage {
  t: "layer.data";
  worldId: number;
  /** `requestId` of the subscription this data answers. */
  requestId: number;
  layerId: string;
  /** Grows with every message of one subscription. */
  version: number;
  /** Changed chunks only; the first message holds all loaded ones. */
  chunks: LayerChunkData[];
  /** Chunks sent earlier that are no longer loaded. */
  removed: [cx: number, cz: number][];
  /** City totals for the legend; their meaning is defined by the layer. */
  summary: number[];
}

export type DebugMarkerCommand = Extract<
  SimWorkerCommand,
  { t: "debug.marker.place" | "debug.marker.remove" }
>;

export interface PingMessage {
  t: "system.ping";
  requestId: number;
}

export interface BufferTransferTestMessage {
  t: "system.transfer-test";
  requestId: number;
  buffer: ArrayBuffer;
}

export interface WorldBounds {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export interface WorldInitMessage {
  t: "world.init";
  worldId: number;
  bounds: WorldBounds;
  profileTrafficLoad?: boolean;
  source:
    | { kind: "flat" }
    | {
        kind: "generated";
        seed: string;
        preset: string;
        seaLevelSteps: number;
        regionalLocked?: boolean;
        savedChunks?: readonly SavedChunk[];
        tripMarkers?: readonly TripMarker[];
        trafficState?: ArrayBuffer;
        /**
         * Enables zone growth and population; the hash and `city.bin` are the
         * ones stored in the save.
         */
        growth?: { savedCatalogHash?: string; cityState?: ArrayBuffer };
      };
}

export interface WorldCommandMessage {
  t: "world.command";
  worldId: number;
  command: SimWorkerCommand;
}

export type MainToSimWorkerMessage =
  | WorldInitMessage
  | WorldCommandMessage
  | PingMessage
  | BufferTransferTestMessage;

export interface HistoryState {
  canUndo: boolean;
  canRedo: boolean;
}

export interface WorldReadyMessage {
  t: "world.ready";
  worldId: number;
  history: HistoryState;
  /** `city.bin` of the save was unknown or damaged and was not applied. */
  cityFileRejected?: boolean;
}

/** Totals of the city, sent when they change. */
export interface CitySummaryMessage {
  t: "city.summary";
  worldId: number;
  population: number;
  /** Optional for earlier workers. Zone order: housing, retail, office, industry, logistics. */
  demand?: {
    rating: number;
    unemployed: number;
    freeJobs: readonly number[];
    eligible: readonly number[];
    values: readonly number[];
    needed: readonly number[];
    supplied: readonly number[];
    /** Resident units by education; persistent vacancies by minimum qualification. */
    education?: readonly number[];
    shortage?: readonly number[];
  };
  /** Free resident places by income: low, medium, high. */
  freeHousing: readonly [low: number, medium: number, high: number];
}

export interface WorldHistoryMessage {
  t: "world.history";
  worldId: number;
  history: HistoryState;
}

export interface WorldExportMessage {
  t: "world.export-result";
  worldId: number;
  requestId: number;
  chunks: readonly SavedChunk[];
  tripMarkers: readonly TripMarker[];
  trafficState?: ArrayBuffer;
  growthCatalogHash?: string;
  /** `city.bin`; absent when population is not simulated. */
  city?: ArrayBuffer;
}

export interface DebugMarkersDataMessage {
  t: "debug.markers.data";
  worldId: number;
  tripMarkers: readonly TripMarker[];
}

export interface DemolishResultMessage {
  t: "demolish.result";
  worldId: number;
  removed: {
    roadPieces: number;
    buildings: number;
    props: number;
    markers: number;
    edgeOverrides: number;
  };
}

export interface WorkerReadyMessage {
  t: "system.ready";
  coreVersion: string;
}

export interface PongMessage {
  t: "system.pong";
  requestId: number;
  coreVersion: string;
  timestampMs: number;
}

export interface BufferTransferResultMessage {
  t: "system.transfer-result";
  requestId: number;
  buffer: ArrayBuffer;
}

export interface ChunkDataMessage {
  t: "chunk.data";
  worldId: number;
  cx: number;
  cz: number;
  kinds: unknown;
  buffers: ArrayBuffer[];
  buildingMaskError?: "unsupported_buildings_version";
}

export interface WorldDeltaMessage {
  t: "world.delta";
  worldId: number;
  chunks: readonly [cx: number, cz: number, kinds: unknown][];
}

export interface BuildingResultMessage {
  t: "building.result";
  worldId: number;
  requestId: number;
  action: "preview" | "commit";
  result:
    | { valid: true; baseHeight: number }
    | { valid: false; reason: CommandRejection };
}

export function isBuildingResultMessage(
  value: unknown,
): value is BuildingResultMessage {
  if (
    !isRecord(value) ||
    value.t !== "building.result" ||
    typeof value.worldId !== "number" ||
    !Number.isSafeInteger(value.worldId) ||
    value.worldId < 0 ||
    typeof value.requestId !== "number" ||
    !Number.isSafeInteger(value.requestId) ||
    value.requestId < 0 ||
    (value.action !== "preview" && value.action !== "commit") ||
    !isRecord(value.result)
  )
    return false;
  return value.result.valid === true
    ? Number.isSafeInteger(value.result.baseHeight)
    : value.result.valid === false && isCommandRejection(value.result.reason);
}

export interface PreviewMessage {
  t: "preview";
  result: RoadPreviewResult;
}

export interface RoadRulersResultMessage {
  t: "road.rulers.result";
  requestId: number;
  startOk: boolean;
  reason?: RoadPreviewReasonCode;
  directions: readonly {
    dx: number;
    dz: number;
    tiles: readonly {
      tile: TileCoordinate;
      class: "flat" | "changed" | "blocked";
      reason?: RoadPreviewReasonCode;
    }[];
  }[];
}

export interface RoadPreviewResult {
  status: RoadPreviewStatus;
  reasons: readonly {
    code: RoadPreviewReasonCode;
    tiles: readonly TileCoordinate[];
  }[];
  pieces: readonly unknown[];
  terrainChanges: readonly unknown[];
  bridges: readonly unknown[];
}

export interface BlueprintSavedMessage {
  t: "blueprint.saved";
  id: string;
}

export interface DebugLanesDataMessage {
  t: "debug.lanes.data";
  buffers: readonly ArrayBuffer[];
}

export interface DebugTrafficDataMessage {
  t: "debug.traffic.data";
  data: TrafficDebugData;
}

export interface TrafficFrameStats {
  elapsedSeconds: number;
  ticks: number;
  lostSeconds: number;
  requestQueueWaitMs: number;
  tickMs: {
    average: number;
    max: number;
  };
  phases: {
    tripGenerationMs: number;
    routeQueueMs: number;
    orderingMs: number;
    laneChangesMs: number;
    movementMs: number;
    intersectionsMs: number;
    frameBuildMs: number;
  };
  phaseMaxMs: {
    tripGenerationMs: number;
    routeQueueMs: number;
    orderingMs: number;
    laneChangesMs: number;
    movementMs: number;
    intersectionsMs: number;
    frameBuildMs: number;
  };
  routing: {
    searches: number;
    searchMs: number;
    searchMsMax: number;
    cacheHits: number;
    cacheMisses: number;
    trees: number;
    treeBytes: number;
    treeBuilds: number;
    treeMs: number;
    queueLen: number;
    queueWaitSMax: number;
    tripsWaitingRoute: number;
    nodesExpanded: number;
    routeLocalMs?: number;
    routePartial?: number;
  };
  stopReasons: TrafficDebugCounters["stopReasons"];
  microAgents: number;
  mesoAgents: number;
  aggregateAgents: number;
}

interface WorkerEventBase {
  t: "worker.event";
  worker: "world" | "traffic";
  atMs: number;
}

export interface LoadPhaseEvent extends WorkerEventBase {
  kind: "load_phase";
  phase:
    | "world_create"
    | "world_source"
    | "world_regional_highways"
    | "world_saved_chunks"
    | "world_trip_markers"
    | "world_growth_catalog"
    | "world_population"
    | `command:${"road.build" | "template.place" | "debug.marker.place" | "terrain.edit" | "surface.paint" | "sim.speed" | "sim.intensity"}`
    | "lane_graph"
    | "road_graph"
    | "transit_setup"
    | "initial_chunk_generation"
    | "initial_chunk_mesh_apply"
    | "first_vehicle_frame"
    | "traffic_warm_start"
    | "route_landmarks";
  durationMs: number;
}

export type WorkerEventMessage =
  | LoadPhaseEvent
  | (WorkerEventBase & {
      kind: "chunk_batch" | "rebuild_transit";
      chunks?: readonly [cx: number, cz: number, kinds: unknown][];
      reason?: string;
      simulationRebuilt?: boolean;
      vehiclesLost?: number;
    });

export interface VehicleFrameMessage {
  t: "vehicles.frame";
  tick: number;
  count: number;
  gameTimeSeconds: number;
  buffer: ArrayBuffer;
  vehicleIds: BigUint64Array;
  stats?: TrafficFrameStats;
}

interface ErrorMessageBase {
  t: "error";
  message: string;
  worldId?: number;
  requestId?: number;
}

export type ErrorMessage =
  | (ErrorMessageBase & {
      code: "COMMAND_REJECTED";
      reason: CommandRejection;
    })
  | (ErrorMessageBase & {
      code:
        | "WASM_INIT_FAILED"
        | "WASM_PANIC"
        | "UNSUPPORTED_MESSAGE"
        | "WORLD_INIT_FAILED"
        | "WORLD_NOT_READY"
        | "CHUNK_OUTSIDE_WORLD"
        | "CHUNK_SOURCE_FAILED"
        | "WORKER_COMMAND_FAILED"
        | "outside_world"
        | "footprint_occupied"
        | "road_on_footprint"
        | "water_on_footprint"
        | "terrace_not_supported"
        | "unsupported_terrace"
        | "chunk_not_loaded"
        | "unsupported_buildings_version"
        | "not_implemented";
      reason?: CommandRejection;
    });

export interface IntersectionInfoMessage {
  t: "intersection.info";
  worldId: number;
  requestId: number;
  crosswalks: boolean;
  default: boolean;
}

/** A placed building as the core reports it. */
export interface BuildingPopulation {
  /** Fixed-point units by income, then education. */
  residents: readonly (readonly number[])[];
  ratings: readonly {
    shown: number;
    reasons: readonly {
      factor:
        | "commute"
        | "employment"
        | "shopping"
        | "education"
        | "street"
        | "decor";
      loss: number;
      value: number;
      coverage: number;
      estimated: boolean;
    }[];
  }[];
  jobs: readonly number[];
  required: readonly number[];
  school: number | null;
  work: {
    occupied: readonly number[];
    short: readonly boolean[];
    enrolled: number;
    waiting: number;
    minutes: number;
    estimated: boolean;
  } | null;
}

export interface BuildingInfo {
  population?: BuildingPopulation;
  /** Minimum world tile of the footprint; identifies the building. */
  origin: TileCoordinate;
  assetId: string;
  /** Footprint at rotation 0. */
  size: readonly [widthTiles: number, depthTiles: number];
  rotation: BuildingRotation;
  baseHeight: number;
  /** Grown by the zone; a building placed by hand is never replaced. */
  auto: boolean;
}

export interface PlacementForecastCommand {
  t: "placement.forecast";
  assetId: string;
  origin: TileCoordinate;
  rotation: BuildingRotation;
  requestId: number;
}
export type PlacementForecast =
  | { kind: "noRoad" }
  | {
      kind: "study";
      students: number;
      homes: readonly TileCoordinate[];
      estimated: boolean;
    }
  | { kind: "workers"; workers: number; estimated: boolean }
  | { kind: "job"; minutes: number; estimated: boolean };
export interface PlacementForecastMessage {
  t: "placement.forecast.result";
  worldId: number;
  requestId: number;
  forecast: PlacementForecast | null;
}
function nonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}
export function isPlacementForecastCommand(
  value: unknown,
): value is PlacementForecastCommand {
  return (
    isRecord(value) &&
    value.t === "placement.forecast" &&
    nonNegativeInteger(value.requestId) &&
    typeof value.assetId === "string" &&
    value.assetId.length > 0 &&
    isTileCoordinate(value.origin) &&
    nonNegativeInteger(value.rotation) &&
    value.rotation <= 3
  );
}
export function isPlacementForecastMessage(
  value: unknown,
): value is PlacementForecastMessage {
  if (
    !isRecord(value) ||
    value.t !== "placement.forecast.result" ||
    !nonNegativeInteger(value.worldId) ||
    !nonNegativeInteger(value.requestId)
  )
    return false;
  const f = value.forecast;
  if (f === null) return true;
  if (!isRecord(f)) return false;
  if (f.kind === "noRoad") return true;
  if (typeof f.estimated !== "boolean") return false;
  return (
    (f.kind === "study" &&
      nonNegativeInteger(f.students) &&
      isTileCoordinateList(f.homes)) ||
    (f.kind === "workers" && nonNegativeInteger(f.workers)) ||
    (f.kind === "job" && nonNegativeInteger(f.minutes))
  );
}

export interface BuildingInfoMessage {
  t: "building.info";
  worldId: number;
  requestId: number;
  /** `null` for a tile without a building, also outside the world. */
  building: BuildingInfo | null;
}

export type BuildingGetCommand = Extract<
  SimWorkerCommand,
  { t: "building.get" }
>;

export type IntersectionCommand = Extract<
  SimWorkerCommand,
  { t: "intersection.get" | "intersection.set" }
>;

export type WorkerToMainMessage =
  | WorkerReadyMessage
  | WorldReadyMessage
  | WorldHistoryMessage
  | PongMessage
  | BufferTransferResultMessage
  | ChunkDataMessage
  | WorldDeltaMessage
  | BuildingResultMessage
  | PreviewMessage
  | RoadRulersResultMessage
  | BlueprintSavedMessage
  | DebugLanesDataMessage
  | DebugMarkersDataMessage
  | DemolishResultMessage
  | CitySummaryMessage
  | DebugTrafficDataMessage
  | VehicleFrameMessage
  | WorkerEventMessage
  | WorldExportMessage
  | IntersectionInfoMessage
  | PlacementForecastMessage
  | BuildingInfoMessage
  | LayerDataMessage
  | ErrorMessage;

export type SimWorkerMessage = MainToSimWorkerMessage | WorkerToMainMessage;

export type RoadCommand = Extract<
  SimWorkerCommand,
  {
    t:
      | "road.preview"
      | "road.build"
      | "road.rulers"
      | "road.remove"
      | "road.setOneway"
      | "template.place"
      | "blueprint.save"
      | "debug.lanes"
      | "debug.traffic";
  }
>;

export type RoadResponseMessage =
  | PreviewMessage
  | RoadRulersResultMessage
  | BlueprintSavedMessage
  | DebugLanesDataMessage
  | DebugTrafficDataMessage;

const roadProfileIds = new Set<string>(Object.keys(ROAD_PROFILES));
const roadPreviewReasonCodes = new Set<string>(ROAD_PREVIEW_REASON_CODES);
const commandRejectionCodes = new Set<string>(COMMAND_REJECTION_CODES);
const debugTrafficLayers = new Set<string>([
  "load",
  "selected_vehicle_route",
  "counters",
]);
const roadCommandTypes = new Set([
  "road.preview",
  "road.build",
  "road.rulers",
  "road.remove",
  "road.setOneway",
  "template.place",
  "blueprint.save",
  "debug.lanes",
  "debug.traffic",
]);

export function isSimulationControlCommand(
  value: unknown,
): value is Extract<SimWorkerCommand, { t: "sim.speed" | "sim.intensity" }> {
  if (!isRecord(value) || typeof value.value !== "number") return false;
  if (value.t === "sim.speed") {
    return (
      value.value === 0 ||
      (GAME_CONSTANTS.traffic.timeScales as readonly number[]).includes(
        value.value,
      )
    );
  }
  const { minMultiplier, maxMultiplier } = GAME_CONSTANTS.traffic.tripIntensity;
  return (
    value.t === "sim.intensity" &&
    Number.isFinite(value.value) &&
    value.value >= minMultiplier &&
    value.value <= maxMultiplier
  );
}

export function isLayerCommand(value: unknown): value is LayerCommand {
  if (!isRecord(value)) return false;
  if (value.t === "layer.unsubscribe") return true;
  return (
    value.t === "layer.subscribe" &&
    typeof value.layerId === "string" &&
    value.layerId.length > 0 &&
    Number.isSafeInteger(value.requestId) &&
    (value.source === undefined || isTileCoordinate(value.source))
  );
}

export function isLayerDataMessage(value: unknown): value is LayerDataMessage {
  const optionalBuffer = (buffer: unknown, stride: number) =>
    buffer === undefined ||
    (buffer instanceof ArrayBuffer && buffer.byteLength % stride === 0);
  const coordinate = (value: unknown) => Number.isSafeInteger(value);
  const tiles = GAME_CONSTANTS.grid.tilesPerChunkEdge ** 2;
  return (
    isRecord(value) &&
    value.t === "layer.data" &&
    Number.isSafeInteger(value.requestId) &&
    Number.isSafeInteger(value.version) &&
    typeof value.layerId === "string" &&
    Array.isArray(value.chunks) &&
    value.chunks.every(
      (chunk: unknown) =>
        isRecord(chunk) &&
        coordinate(chunk.cx) &&
        coordinate(chunk.cz) &&
        (chunk.field === undefined ||
          (chunk.field instanceof ArrayBuffer &&
            chunk.field.byteLength === tiles)) &&
        optionalBuffer(chunk.buildings, Int32Array.BYTES_PER_ELEMENT * 3) &&
        optionalBuffer(chunk.lines, Float32Array.BYTES_PER_ELEMENT * 7),
    ) &&
    Array.isArray(value.removed) &&
    value.removed.every(
      (pair: unknown) =>
        Array.isArray(pair) && coordinate(pair[0]) && coordinate(pair[1]),
    ) &&
    Array.isArray(value.summary) &&
    value.summary.every((item: unknown) => Number.isFinite(item))
  );
}

export function isEdgeOverrideCommand(
  value: unknown,
): value is EdgeOverrideCommand {
  return (
    isRecord(value) &&
    value.t === "edge.override" &&
    isTileCoordinate(value.tile) &&
    (value.edge === "north" ||
      value.edge === "east" ||
      value.edge === "south" ||
      value.edge === "west") &&
    (value.wallType === "auto" ||
      value.wallType === "retaining_wall" ||
      value.wallType === "cliff" ||
      value.wallType === "quay")
  );
}

export function isDebugMarkerCommand(
  value: unknown,
): value is DebugMarkerCommand {
  if (!isRecord(value) || typeof value.t !== "string") return false;
  if (value.t === "debug.marker.remove") return isTileCoordinate(value.tile);
  return (
    value.t === "debug.marker.place" &&
    isTileCoordinate(value.tile) &&
    (value.kind === "home" ||
      value.kind === "work" ||
      value.kind === "shop" ||
      value.kind === "depot") &&
    typeof value.size === "number" &&
    Number.isSafeInteger(value.size) &&
    value.size >= GAME_CONSTANTS.worldFormat.minTripMarkerSize &&
    value.size <= GAME_CONSTANTS.worldFormat.maxTripMarkerSize
  );
}

export function isDemolishAreaCommand(
  value: unknown,
): value is Extract<SimWorkerCommand, { t: "demolish.area" }> {
  return (
    isRecord(value) &&
    value.t === "demolish.area" &&
    isTileCoordinate(value.min) &&
    isTileCoordinate(value.max) &&
    value.min[0] <= value.max[0] &&
    value.min[1] <= value.max[1] &&
    (value.layer === undefined ||
      value.layer === "upper" ||
      value.layer === "lower")
  );
}

export function isIntersectionCommand(
  value: unknown,
): value is IntersectionCommand {
  if (
    !isRecord(value) ||
    !isTileCoordinate(value.tile) ||
    (value.t !== "intersection.get" && value.t !== "intersection.set")
  ) {
    return false;
  }
  return value.t === "intersection.get"
    ? typeof value.requestId === "number" &&
        Number.isSafeInteger(value.requestId) &&
        value.requestId >= 0
    : typeof value.crosswalks === "boolean";
}

export function isIntersectionInfoMessage(
  value: unknown,
): value is IntersectionInfoMessage {
  return (
    isRecord(value) &&
    value.t === "intersection.info" &&
    typeof value.worldId === "number" &&
    Number.isSafeInteger(value.worldId) &&
    value.worldId >= 0 &&
    typeof value.requestId === "number" &&
    Number.isSafeInteger(value.requestId) &&
    value.requestId >= 0 &&
    typeof value.crosswalks === "boolean" &&
    typeof value.default === "boolean"
  );
}

export function isDemolishResultMessage(
  value: unknown,
): value is DemolishResultMessage {
  const removed = isRecord(value) ? value.removed : undefined;
  if (
    !isRecord(value) ||
    value.t !== "demolish.result" ||
    typeof value.worldId !== "number" ||
    !Number.isSafeInteger(value.worldId) ||
    value.worldId < 0 ||
    !isRecord(removed)
  ) {
    return false;
  }
  return ["roadPieces", "buildings", "props", "markers", "edgeOverrides"].every(
    (key) => {
      const count = removed[key];
      return (
        typeof count === "number" && Number.isSafeInteger(count) && count >= 0
      );
    },
  );
}

export function isRoadCommandType(value: string): boolean {
  return roadCommandTypes.has(value);
}

export function isRoadCommand(value: unknown): value is RoadCommand {
  if (!isRecord(value) || typeof value.t !== "string") return false;
  switch (value.t) {
    case "road.preview":
    case "road.build":
      return (
        isTileCoordinateList(value.path) &&
        isRoadProfileId(value.profile) &&
        isRoadHeightOptions(value)
      );
    case "road.rulers":
      return (
        typeof value.requestId === "number" &&
        Number.isSafeInteger(value.requestId) &&
        value.requestId >= 0 &&
        isTileCoordinate(value.start) &&
        isRoadProfileId(value.profile) &&
        isRoadLevel(value.startLevel) &&
        isRoadLevel(value.endLevel) &&
        typeof value.constantHeight === "boolean" &&
        typeof value.join === "boolean" &&
        (!value.constantHeight || value.startLevel === value.endLevel)
      );
    case "road.remove":
      return (
        isTileCoordinateList(value.tiles) &&
        (value.underBridge === undefined ||
          typeof value.underBridge === "boolean") &&
        (value.triangle === undefined || isRoadTriangle(value.triangle))
      );
    case "road.setOneway":
      return (
        isTileCoordinateList(value.tiles) &&
        typeof value.reversed === "boolean" &&
        (value.underBridge === undefined ||
          typeof value.underBridge === "boolean") &&
        (value.triangle === undefined || isRoadTriangle(value.triangle))
      );
    case "template.place":
      return (
        isNonEmptyString(value.id) &&
        isTileCoordinate(value.origin) &&
        isQuarterTurn(value.rotation)
      );
    case "blueprint.save":
      return isTerrainEditArea(value.area) && isNonEmptyString(value.name);
    case "debug.lanes":
      return (
        typeof value.enabled === "boolean" && isTerrainEditArea(value.area)
      );
    case "debug.marker.place":
      return (
        isTileCoordinate(value.tile) &&
        (value.kind === "home" ||
          value.kind === "work" ||
          value.kind === "shop" ||
          value.kind === "depot") &&
        typeof value.size === "number" &&
        Number.isSafeInteger(value.size) &&
        value.size >= GAME_CONSTANTS.worldFormat.minTripMarkerSize &&
        value.size <= GAME_CONSTANTS.worldFormat.maxTripMarkerSize
      );
    case "debug.marker.remove":
      return isTileCoordinate(value.tile);
    case "debug.traffic":
      return (
        Array.isArray(value.layers) &&
        value.layers.every(
          (layer: unknown) =>
            typeof layer === "string" && debugTrafficLayers.has(layer),
        ) &&
        (value.vehicleId === undefined ||
          (typeof value.vehicleId === "string" &&
            /^[0-9]{1,20}$/.test(value.vehicleId)))
      );
    default:
      return false;
  }
}

export type BuildingCommand = Extract<
  SimWorkerCommand,
  {
    t:
      | "building.place"
      | "building.remove"
      | "building.preview"
      | "building.commit";
  }
>;

export function isBuildingGetCommand(
  value: unknown,
): value is BuildingGetCommand {
  return (
    isRecord(value) &&
    value.t === "building.get" &&
    isTileCoordinate(value.tile) &&
    Number.isSafeInteger(value.requestId) &&
    Number(value.requestId) >= 0
  );
}

function isBuildingPopulation(data: unknown): data is BuildingPopulation {
  const vector = (
    v: unknown,
    n: number,
    test: (item: unknown) => boolean = Number.isFinite,
  ) => Array.isArray(v) && v.length === n && v.every(test);
  if (!isRecord(data)) return false;
  const w = data.work;
  return (
    vector(data.residents, 3, (row) => vector(row, 4)) &&
    vector(data.jobs, 3) &&
    vector(
      data.required,
      3,
      (v) => Number.isInteger(v) && Number(v) >= 0 && Number(v) < 4,
    ) &&
    (data.school === null ||
      ([0, 1, 2].includes(Number(data.school)) &&
        typeof data.school === "number")) &&
    vector(
      data.ratings,
      3,
      (r) =>
        isRecord(r) &&
        Number.isFinite(r.shown) &&
        Array.isArray(r.reasons) &&
        r.reasons.every(
          (reason: unknown) =>
            isRecord(reason) &&
            typeof reason.factor === "string" &&
            [
              "commute",
              "employment",
              "shopping",
              "education",
              "street",
              "decor",
            ].includes(reason.factor) &&
            Number.isFinite(reason.loss) &&
            Number.isFinite(reason.value) &&
            Number.isFinite(reason.coverage) &&
            typeof reason.estimated === "boolean",
        ),
    ) &&
    (w === null ||
      (isRecord(w) &&
        vector(w.occupied, 3) &&
        vector(w.short, 3, (flag) => typeof flag === "boolean") &&
        Number.isFinite(w.enrolled) &&
        Number.isFinite(w.waiting) &&
        Number.isFinite(w.minutes) &&
        typeof w.estimated === "boolean"))
  );
}

function isBuildingInfo(value: unknown): value is BuildingInfo {
  return (
    isRecord(value) &&
    isTileCoordinate(value.origin) &&
    isNonEmptyString(value.assetId) &&
    Array.isArray(value.size) &&
    value.size.length === 2 &&
    value.size.every(
      (size: unknown) => Number.isSafeInteger(size) && Number(size) > 0,
    ) &&
    isBuildingRotation(value.rotation) &&
    Number.isSafeInteger(value.baseHeight) &&
    (value.population === undefined ||
      isBuildingPopulation(value.population)) &&
    typeof value.auto === "boolean"
  );
}

export function isBuildingInfoMessage(
  value: unknown,
): value is BuildingInfoMessage {
  return (
    isRecord(value) &&
    value.t === "building.info" &&
    Number.isSafeInteger(value.worldId) &&
    Number(value.worldId) >= 0 &&
    Number.isSafeInteger(value.requestId) &&
    Number(value.requestId) >= 0 &&
    (value.building === null || isBuildingInfo(value.building))
  );
}

export function isBuildingCommand(value: unknown): value is BuildingCommand {
  if (!isRecord(value) || typeof value.t !== "string") return false;
  if (value.t === "building.remove") return isTileCoordinate(value.tile);
  return (
    (value.t === "building.place" ||
      ((value.t === "building.preview" || value.t === "building.commit") &&
        Number.isSafeInteger(value.requestId) &&
        Number(value.requestId) >= 0)) &&
    isNonEmptyString(value.assetId) &&
    Array.isArray(value.size) &&
    value.size.length === 2 &&
    value.size.every(
      (size: unknown) =>
        typeof size === "number" &&
        Number.isSafeInteger(size) &&
        size > 0 &&
        size <= GAME_CONSTANTS.building.maxFootprintTiles,
    ) &&
    isTileCoordinate(value.origin) &&
    isBuildingRotation(value.rotation) &&
    value.terrace === "none"
  );
}

function isTrafficDebugData(value: unknown): value is TrafficDebugData {
  if (!isRecord(value)) return false;
  if (!Array.isArray(value.laneLoads) || !isRecord(value.counters))
    return false;
  if (
    !Array.isArray(value.sources) ||
    !Array.isArray(value.targets) ||
    !Array.isArray(value.gates)
  ) {
    return false;
  }
  if (
    value.unlinkedBuildings !== undefined &&
    (!Array.isArray(value.unlinkedBuildings) ||
      !value.unlinkedBuildings.every(
        (point: unknown) =>
          Array.isArray(point) &&
          point.length === 2 &&
          point.every((part) => Number.isFinite(part)),
      ))
  ) {
    return false;
  }
  if (
    value.selectedVehicle !== null &&
    (!isRecord(value.selectedVehicle) ||
      typeof value.selectedVehicle.id !== "string" ||
      !/^[0-9]{1,20}$/.test(value.selectedVehicle.id) ||
      !(
        value.selectedVehicle.vehicleType === null ||
        typeof value.selectedVehicle.vehicleType === "string"
      ) ||
      !(
        value.selectedVehicle.stuckTimeSeconds === null ||
        (typeof value.selectedVehicle.stuckTimeSeconds === "number" &&
          Number.isFinite(value.selectedVehicle.stuckTimeSeconds) &&
          value.selectedVehicle.stuckTimeSeconds >= 0)
      ) ||
      !(
        value.selectedVehicle.currentLaneId === null ||
        typeof value.selectedVehicle.currentLaneId === "string"
      ) ||
      !(
        value.selectedVehicle.currentGoal === null ||
        typeof value.selectedVehicle.currentGoal === "string"
      ) ||
      (value.selectedVehicle.route !== null &&
        (!Array.isArray(value.selectedVehicle.route) ||
          !value.selectedVehicle.route.every(
            (lane: unknown) => typeof lane === "string",
          ))))
  ) {
    return false;
  }
  const counters = value.counters;
  const counterKeys = [
    "activeVehicles",
    "stuckVehicles",
    "stuckReroutes",
    "stuckRemovals",
    "removedLaneAgents",
    "searches",
    "cacheHits",
    "cacheMisses",
    "invalidations",
    "completedMerge",
    "mergeElapsedTicks",
    "mergeStops",
    "tripsPerMinute",
    "simulationTick",
  ] as const;
  if (
    !counterKeys.every(
      (key) =>
        typeof counters[key] === "number" && Number.isFinite(counters[key]),
    ) ||
    !Array.isArray(counters.flowBalance) ||
    counters.flowBalance.length !== 4 ||
    !counters.flowBalance.every(
      (value: unknown) =>
        typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
    )
  ) {
    return false;
  }
  const isMarker = (marker: unknown) =>
    isRecord(marker) &&
    isTileCoordinate([marker.x, marker.z]) &&
    (marker.kind === "home" ||
      marker.kind === "work" ||
      marker.kind === "shop" ||
      marker.kind === "depot") &&
    typeof marker.size === "number" &&
    Number.isSafeInteger(marker.size) &&
    marker.size >= GAME_CONSTANTS.worldFormat.minTripMarkerSize &&
    marker.size <= GAME_CONSTANTS.worldFormat.maxTripMarkerSize;
  return (
    value.sources.every(isMarker) &&
    value.targets.every(isMarker) &&
    value.gates.every(
      (gate: unknown) =>
        isRecord(gate) &&
        typeof gate.id === "string" &&
        typeof gate.x === "number" &&
        Number.isFinite(gate.x) &&
        typeof gate.z === "number" &&
        Number.isFinite(gate.z) &&
        typeof gate.baseHeight === "number" &&
        Number.isSafeInteger(gate.baseHeight),
    ) &&
    value.laneLoads.every(
      (lane: unknown) =>
        isRecord(lane) &&
        typeof lane.id === "string" &&
        typeof lane.speedRatio === "number" &&
        Number.isFinite(lane.speedRatio) &&
        typeof lane.densityVehiclesPerLaneKm === "number" &&
        Number.isFinite(lane.densityVehiclesPerLaneKm) &&
        typeof lane.vehicleCount === "number" &&
        Number.isSafeInteger(lane.vehicleCount) &&
        lane.vehicleCount >= 0,
    )
  );
}

export function isRoadResponseMessage(
  value: unknown,
): value is RoadResponseMessage {
  if (!isRecord(value) || typeof value.t !== "string") return false;
  switch (value.t) {
    case "preview": {
      const result = value.result;
      return (
        isRecord(result) &&
        (result.status === "green" ||
          result.status === "yellow" ||
          result.status === "red") &&
        Array.isArray(result.reasons) &&
        result.reasons.every(
          (reason: unknown) =>
            isRecord(reason) &&
            typeof reason.code === "string" &&
            roadPreviewReasonCodes.has(reason.code) &&
            isTileCoordinateList(reason.tiles),
        ) &&
        Array.isArray(result.pieces) &&
        Array.isArray(result.terrainChanges) &&
        Array.isArray(result.bridges)
      );
    }
    case "road.rulers.result":
      return (
        typeof value.requestId === "number" &&
        Number.isSafeInteger(value.requestId) &&
        value.requestId >= 0 &&
        typeof value.startOk === "boolean" &&
        (value.reason === undefined ||
          roadPreviewReasonCodes.has(String(value.reason))) &&
        Array.isArray(value.directions) &&
        value.directions.every(
          (direction: unknown) =>
            isRecord(direction) &&
            Number.isInteger(direction.dx) &&
            Number.isInteger(direction.dz) &&
            Math.abs(direction.dx as number) <= 1 &&
            Math.abs(direction.dz as number) <= 1 &&
            (direction.dx !== 0 || direction.dz !== 0) &&
            Array.isArray(direction.tiles) &&
            direction.tiles.every(
              (tile: unknown) =>
                isRecord(tile) &&
                isTileCoordinate(tile.tile) &&
                (tile.class === "flat" ||
                  tile.class === "changed" ||
                  tile.class === "blocked") &&
                (tile.reason === undefined ||
                  roadPreviewReasonCodes.has(String(tile.reason))),
            ),
        )
      );
    case "blueprint.saved":
      return isNonEmptyString(value.id);
    case "debug.lanes.data":
      return (
        Array.isArray(value.buffers) &&
        value.buffers.every((buffer: unknown) => buffer instanceof ArrayBuffer)
      );
    case "debug.traffic.data":
      return isTrafficDebugData(value.data);
    default:
      return false;
  }
}

export function isCommandRejection(value: unknown): value is CommandRejection {
  return (
    isRecord(value) &&
    typeof value.code === "string" &&
    commandRejectionCodes.has(value.code) &&
    (value.tiles === undefined || isTileCoordinateList(value.tiles))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTileCoordinateList(
  value: unknown,
): value is readonly TileCoordinate[] {
  return Array.isArray(value) && value.every(isTileCoordinate);
}

function isTileCoordinate(value: unknown): value is TileCoordinate {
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

function isQuarterTurn(value: unknown): value is QuarterTurn {
  return value === 0 || value === 90 || value === 180 || value === 270;
}

function isTerrainEditArea(value: unknown): value is TerrainEditArea {
  if (!isRecord(value)) return false;
  if (value.kind === "tile") return isTileCoordinate(value.tile);
  if (
    value.kind !== "area" ||
    !isTileCoordinate(value.min) ||
    !isTileCoordinate(value.max)
  ) {
    return false;
  }
  const { min, max } = value;
  return min[0] <= max[0] && min[1] <= max[1];
}

function isRoadProfileId(value: unknown): value is RoadProfileId {
  return typeof value === "string" && roadProfileIds.has(value);
}

function isRoadTriangle(value: unknown): value is RoadTriangle {
  return value === "n" || value === "e" || value === "s" || value === "w";
}

function isRoadHeightOptions(value: Record<string, unknown>): boolean {
  if ("startLevel" in value) {
    return (
      isRoadLevel(value.startLevel) &&
      isRoadLevel(value.endLevel) &&
      typeof value.constantHeight === "boolean" &&
      typeof value.join === "boolean" &&
      (!value.constantHeight || value.startLevel === value.endLevel)
    );
  }
  return (
    isRoadHeightMode(value.heightMode) && Number.isSafeInteger(value.level)
  );
}

function isRoadHeightMode(value: unknown): value is RoadHeightMode {
  return value === "follow" || value === "hold" || value === "fixed";
}

function isRoadLevel(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= GAME_CONSTANTS.roads.roadMaxLevel
  );
}

function isBuildingRotation(value: unknown): value is BuildingRotation {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
