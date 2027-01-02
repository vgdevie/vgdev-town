import { afterEach, expect, it, vi } from "vitest";
import {
  GAME_CONSTANTS,
  type TripMarker,
  type WorkerToMainMessage,
} from "@vgdev/shared";

const source = vi.hoisted(() => ({
  fail: false,
  failMask: false,
  emptyHistoryDelta: false,
  historyKindOverride: undefined as number | undefined,
  roadRejected: false,
  edgeRejected: false,
  technicalFailure: false,
  wasmPanic: false,
  demolitionCalls: [] as {
    minX: number;
    minZ: number;
    maxX: number;
    maxZ: number;
    layer: string;
  }[],
  onewayCalls: [] as {
    tiles: number[];
    reversed: boolean;
    underBridge: boolean;
    triangle: string;
  }[],
  removeCalls: [] as {
    tiles: number[];
    underBridge: boolean;
    triangle: string;
  }[],
  edgeOverrideCalls: [] as {
    x: number;
    z: number;
    side: number;
    wallType: number;
  }[],
  intersectionCalls: [] as {
    action: "get" | "set";
    x: number;
    z: number;
    crosswalks?: boolean;
  }[],
  roadPathCalls: [] as {
    action: "preview" | "build";
    path: number[];
    profile: string;
    startLevel: number;
    endLevel: number;
    constantHeight: boolean;
    join: boolean;
  }[],
  roadRulerCalls: [] as {
    x: number;
    z: number;
    profile: string;
    startLevel: number;
    endLevel: number;
    constantHeight: boolean;
    join: boolean;
  }[],
  templateCalls: [] as {
    placements: string;
    originX: number;
    originZ: number;
  }[],
  restoredPresets: [] as string[],
  growthHashes: [] as (string | undefined)[],
  cityFiles: [] as (number[] | undefined)[],
  growthSeconds: [] as number[],
  builtChunks: [] as number[],
  transitRebuilds: 0,
  demandRefreshes: 0,
  demandRefreshFails: false,
  transitControls: [] as { scale: number; intensity: number }[],
  transitFrames: [] as {
    elapsed: number;
    origin: [number, number];
    regions: number[];
  }[],
}));

function sourceFailure(): Error {
  return Object.assign(new Error("chunk source failed: missing"), {
    worldSourceFailure: true,
  });
}

vi.mock("../../../../packages/sim-core/pkg/sim_core.js", () => ({
  default: vi.fn(async () => {}),
  coreVersion: () => "test",
  FlatWorld: class {
    private zoneChanges: number[] = [];
    takeZoneChanges() {
      return Int32Array.from(this.zoneChanges.splice(0));
    }
    setZone(minX: number, minZ: number) {
      this.zoneChanges = [Math.floor(minX / 16), Math.floor(minZ / 16)];
      return Int32Array.from(this.zoneChanges);
    }
    clearZone(minX: number, minZ: number) {
      return this.setZone(minX, minZ);
    }
    private readonly chunks = new Map<string, number>();
    private readonly undoStack: {
      changed: number[];
      kind: number;
      markersBefore?: TripMarker[];
      markersAfter?: TripMarker[];
    }[] = [];
    private readonly redoStack: {
      changed: number[];
      kind: number;
      markersBefore?: TripMarker[];
      markersAfter?: TripMarker[];
    }[] = [];
    private markers: TripMarker[] = [];
    tripMarkers() {
      return JSON.stringify(this.markers);
    }
    restoreTripMarkers(markers: string) {
      this.markers = JSON.parse(markers) as TripMarker[];
    }
    placeTripMarker(
      x: number,
      z: number,
      kind: TripMarker["kind"],
      size: number,
    ) {
      const markersBefore = [...this.markers];
      this.markers.push({ x, z, kind, size });
      const changed = [Math.floor(x / 16), Math.floor(z / 16)];
      this.undoStack.push({
        changed,
        kind: 16,
        markersBefore,
        markersAfter: [...this.markers],
      });
      this.redoStack.length = 0;
      return Int32Array.from(changed);
    }
    removeTripMarker(x: number, z: number) {
      const index = this.markers.findIndex(
        (marker) => marker.x === x && marker.z === z,
      );
      if (index < 0) return new Int32Array();
      const markersBefore = [...this.markers];
      this.markers.splice(index, 1);
      const changed = [Math.floor(x / 16), Math.floor(z / 16)];
      this.undoStack.push({
        changed,
        kind: 16,
        markersBefore,
        markersAfter: [...this.markers],
      });
      this.redoStack.length = 0;
      return Int32Array.from(changed);
    }
    getChunk(cx: number, cz: number) {
      if (source.fail) throw sourceFailure();
      if (source.technicalFailure)
        throw new Error("invalid chunk: corrupt data");
      return new Uint8Array([this.chunks.get(`${cx},${cz}`) ?? 0]);
    }
    buildingOccupancyMask() {
      if (source.failMask)
        throw Object.assign(new Error("unsupported building data"), {
          reason: { code: "unsupported_buildings_version" },
        });
      return new Uint8Array(GAME_CONSTANTS.grid.tilesPerChunkEdge ** 2 / 8);
    }
    releaseChunk() {}
    laneGraph(minX: number, minZ: number, maxX: number, maxZ: number) {
      if (source.fail) throw sourceFailure();
      return JSON.stringify({ lanes: [], area: [minX, minZ, maxX, maxZ] });
    }
    previewBuilding(_id: string, _w: number, _d: number, x: number) {
      if (x < 0)
        throw Object.assign(new Error("occupied"), {
          reason: { code: "footprint_occupied" },
        });
      return 2;
    }
    placeBuilding(_id: string, _w: number, _d: number, x: number, z: number) {
      const changed = [Math.floor(x / 16), Math.floor(z / 16)];
      this.undoStack.push({ changed, kind: 4 });
      this.redoStack.length = 0;
      return this.shift(changed, 1);
    }
    removeBuilding(x: number, z: number) {
      return Int32Array.from([Math.floor(x / 16), Math.floor(z / 16)]);
    }
    editTerrain(_operation: number, minX: number, minZ: number) {
      if (source.fail) throw sourceFailure();
      const cx = Math.floor(minX / 16);
      const cz = Math.floor(minZ / 16);
      const changed = [cx - 1, cz, cx, cz];
      this.undoStack.push({ changed, kind: 1 });
      this.redoStack.length = 0;
      return this.shift(changed, 1);
    }
    paintSurface() {
      return new Int32Array();
    }
    paintWater(tiles: Int32Array, add: boolean) {
      if (source.fail) throw sourceFailure();
      const cx = Math.floor(tiles[0] / 16);
      const cz = Math.floor(tiles[1] / 16);
      const changed = [cx - 1, cz, cx, cz];
      this.undoStack.push({ changed, kind: 1 });
      this.redoStack.length = 0;
      return this.shift(changed, add ? 1 : -1);
    }
    setEdgeOverride(x: number, z: number, side: number, wallType: number) {
      if (source.fail) throw sourceFailure();
      if (source.edgeRejected)
        throw Object.assign(new Error("edge diagnostic"), {
          reason: { code: "edge_without_wall" },
        });
      source.edgeOverrideCalls.push({ x, z, side, wallType });
      return Int32Array.from([Math.floor(x / 16), Math.floor(z / 16)]);
    }
    placementForecast() {
      return JSON.stringify({ kind: "noRoad" });
    }
    buildingInfo(x: number, z: number) {
      return x === 4 && z === 3
        ? JSON.stringify({
            origin: [4, 3],
            assetId: "core:building/test",
            size: [1, 1],
            rotation: 0,
            baseHeight: 0,
            auto: true,
          })
        : "null";
    }
    getIntersection(x: number, z: number) {
      source.intersectionCalls.push({ action: "get", x, z });
      return JSON.stringify({ crosswalks: true, default: true });
    }
    setIntersectionCrosswalks(x: number, z: number, crosswalks: boolean) {
      source.intersectionCalls.push({ action: "set", x, z, crosswalks });
      const changed = [Math.floor(x / 16), Math.floor(z / 16)];
      this.undoStack.push({ changed, kind: 8 });
      this.redoStack.length = 0;
      return this.shift(changed, crosswalks ? 1 : -1);
    }
    previewRoadLevels(
      tiles: Int32Array,
      profile: string,
      startLevel: number,
      endLevel: number,
      constantHeight: boolean,
      join: boolean,
    ) {
      if (source.fail) throw sourceFailure();
      source.roadPathCalls.push({
        action: "preview",
        path: [...tiles],
        profile,
        startLevel,
        endLevel,
        constantHeight,
        join,
      });
      return JSON.stringify({
        status: source.roadRejected ? "red" : "green",
        reasons: source.roadRejected
          ? [{ code: "unsupported_piece", tiles: [[0, 0]] }]
          : [],
        pieces: [],
        terrainChanges: [],
        bridges: [],
      });
    }
    buildRoadPathLevels(
      tiles: Int32Array,
      profile: string,
      startLevel: number,
      endLevel: number,
      constantHeight: boolean,
      join: boolean,
    ) {
      if (source.fail) throw sourceFailure();
      if (source.wasmPanic)
        throw Object.assign(new WebAssembly.RuntimeError("unreachable"), {
          reason: { code: "unsupported_piece", tiles: [[0, 0]] },
        });
      if (source.roadRejected)
        throw Object.assign(new Error("road diagnostic"), {
          reason: { code: "unsupported_piece", tiles: [[0, 0]] },
        });
      if (source.technicalFailure)
        throw Object.assign(
          new Error("internal road build rejected: unsupported_piece at x"),
          { reason: { code: "unsupported_piece", tiles: [[0.5, 0]] } },
        );
      source.roadPathCalls.push({
        action: "build",
        path: [...tiles],
        profile,
        startLevel,
        endLevel,
        constantHeight,
        join,
      });
      const cx = Math.floor(tiles[0] / 16);
      const cz = Math.floor(tiles[1] / 16);
      const changed = [cx, cz];
      this.undoStack.push({ changed, kind: 2 });
      this.redoStack.length = 0;
      return this.shift(changed, 1);
    }
    roadRulers(
      x: number,
      z: number,
      profile: string,
      startLevel: number,
      endLevel: number,
      constantHeight: boolean,
      join: boolean,
    ) {
      if (source.fail) throw sourceFailure();
      source.roadRulerCalls.push({
        x,
        z,
        profile,
        startLevel,
        endLevel,
        constantHeight,
        join,
      });
      return JSON.stringify({ startOk: true, directions: [] });
    }
    placeRoadTemplate(placements: string, originX: number, originZ: number) {
      source.templateCalls.push({ placements, originX, originZ });
      const changed = [
        Math.floor(originX / GAME_CONSTANTS.grid.tilesPerChunkEdge),
        Math.floor(originZ / GAME_CONSTANTS.grid.tilesPerChunkEdge),
      ];
      this.undoStack.push({ changed, kind: 2 });
      this.redoStack.length = 0;
      return this.shift(changed, 1);
    }
    removeRoads(tiles: Int32Array, underBridge: boolean, triangle: string) {
      source.removeCalls.push({ tiles: [...tiles], underBridge, triangle });
      return new Int32Array();
    }
    demolishArea(
      minX: number,
      minZ: number,
      maxX: number,
      maxZ: number,
      layer: string,
    ) {
      source.demolitionCalls.push({ minX, minZ, maxX, maxZ, layer });
      return JSON.stringify({
        changedChunks: [
          [0, 0],
          [1, 0],
        ],
        removed: {
          roadPieces: 2,
          buildings: 1,
          props: 3,
          markers: 1,
          edgeOverrides: 1,
        },
      });
    }
    setRoadOnewayAtTiles(
      tiles: Int32Array,
      reversed: boolean,
      underBridge: boolean,
      triangle: string,
    ) {
      source.onewayCalls.push({
        tiles: [...tiles],
        reversed,
        underBridge,
        triangle,
      });
      const changed = [Math.floor(tiles[0] / 16), Math.floor(tiles[1] / 16)];
      this.undoStack.push({ changed, kind: 2 });
      this.redoStack.length = 0;
      return this.shift(changed, 1);
    }
    canUndo() {
      return this.undoStack.length > 0;
    }
    canRedo() {
      return this.redoStack.length > 0;
    }
    undoWithKinds() {
      const edit = this.undoStack.pop();
      if (!edit) return new Int32Array();
      this.redoStack.push(edit);
      if (edit.markersBefore) this.markers = [...edit.markersBefore];
      const changed = this.shift(edit.changed, -1);
      return source.emptyHistoryDelta
        ? new Int32Array()
        : this.tag(changed, source.historyKindOverride ?? edit.kind);
    }
    redoWithKinds() {
      const edit = this.redoStack.pop();
      if (!edit) return new Int32Array();
      this.undoStack.push(edit);
      if (edit.markersAfter) this.markers = [...edit.markersAfter];
      const changed = this.shift(edit.changed, 1);
      return source.emptyHistoryDelta
        ? new Int32Array()
        : this.tag(changed, source.historyKindOverride ?? edit.kind);
    }
    private tag(changed: Int32Array, kind: number) {
      const result: number[] = [];
      for (let index = 0; index < changed.length; index += 2) {
        result.push(changed[index], changed[index + 1], kind);
      }
      return Int32Array.from(result);
    }
    private shift(changed: number[], delta: number) {
      for (let index = 0; index < changed.length; index += 2) {
        const key = `${changed[index]},${changed[index + 1]}`;
        this.chunks.set(key, (this.chunks.get(key) ?? 0) + delta);
      }
      return Int32Array.from(changed);
    }
    free() {}
  },
  GeneratedWorld: class GeneratedWorldMock {
    worldCreatePhaseMs() {
      return Float64Array.of(3, 11);
    }
    takeZoneChanges() {
      return new Int32Array();
    }
    setRegionalLocked() {}
    setGrowthCatalog(_catalogJson: string, savedHash?: string) {
      source.growthHashes.push(savedHash);
    }
    growthCatalogHash() {
      return "catalog-hash";
    }
    advanceGrowth(seconds: number) {
      source.growthSeconds.push(seconds);
    }
    enablePopulation(saved?: Uint8Array) {
      source.cityFiles.push(saved && [...saved]);
      return saved?.length !== 0;
    }
    exportPopulation() {
      return Uint8Array.of(7, 7);
    }
    advancePopulation() {}
    populationWork() {
      return false;
    }
    citySummary() {
      return Float64Array.of(
        12,
        1,
        2,
        3,
        55,
        2,
        4,
        5,
        6,
        1,
        2,
        0,
        10,
        -20,
        0,
        30,
        -40,
        11,
        12,
        13,
        14,
        15,
        1,
        2,
        3,
        4,
        5,
      );
    }
    growthWork() {
      return false;
    }
    takeBuildingChanges() {
      return Int32Array.from(source.builtChunks.splice(0));
    }
    refreshTripDemand() {
      source.demandRefreshes++;
      return !source.demandRefreshFails;
    }
    unlinkedBuildings() {
      return Float64Array.of(1.5, 2.5);
    }
    setTransitActiveRegions(regionsJson: string) {
      void regionsJson;
    }
    setTransitControls(scale: number, intensity: number) {
      source.transitControls.push({ scale, intensity });
    }
    transitGameTimeSeconds() {
      return 123;
    }
    rebuildTransit() {
      source.transitRebuilds++;
      return new Uint16Array();
    }
    transitActiveCount() {
      return 1;
    }
    transitTickStats() {
      return JSON.stringify({
        trip_generation_ms: 0,
        route_queue_ms: 0,
        ordering_ms: 0,
        lane_changes_ms: 0,
        movement_ms: 0,
        intersections_ms: 0,
        frame_build_ms: 0,
        tick_ms_avg: 0,
        tick_ms_max: 0,
        ticks: 5,
      });
    }
    transitVehicleIds() {
      return new BigUint64Array([42n]);
    }
    transitCongestionData() {
      return "[]";
    }
    transitDebugCounters() {
      return '{"stuck_vehicles":0,"stuck_reroutes":0,"stuck_removals":0,"removed_lane_agents":0}';
    }
    transitRouteMetrics() {
      return '{"searches":0,"cache_hits":0,"cache_misses":0,"invalidations":0}';
    }
    transitFlowBalance() {
      return "[0,0,0,0]";
    }
    transitMergeMetrics() {
      return '{"completed":0,"elapsed_ticks":0,"stops":0}';
    }
    transitDebugRoute() {
      return '["lane-0"]';
    }
    transitDebugVehicle() {
      return JSON.stringify({
        vehicleType: "car_a",
        stuckTimeSeconds: 0,
        currentLaneId: "lane-0",
        currentGoal: "lane-1",
        route: ["lane-0", "lane-1"],
      });
    }
    transitTripMarkers() {
      return "[]";
    }
    transitGates() {
      return "[]";
    }
    transitFrame(elapsed: number, x: number, z: number, regions: Int32Array) {
      source.transitFrames.push({
        elapsed,
        origin: [x, z],
        regions: [...regions],
      });
      return Float64Array.of(5, 1, 2, 0, 3, 0, 0, 0);
    }
    static fromSave(
      seed: string,
      preset: string,
      minX: number,
      minZ: number,
      maxX: number,
      maxZ: number,
      seaLevelSteps: number,
    ) {
      source.restoredPresets.push(preset);
      return new GeneratedWorldMock(
        seed,
        preset,
        minX,
        minZ,
        maxX,
        maxZ,
        seaLevelSteps,
      );
    }
    constructor(
      private readonly seed: string,
      private readonly preset: string,
      _minX: number,
      _minZ: number,
      _maxX: number,
      _maxZ: number,
      private readonly seaLevelSteps: number,
    ) {}
    private readonly chunks = new Map<string, number>();
    private markers: TripMarker[] = [];
    tripMarkers() {
      return JSON.stringify(this.markers);
    }
    restoreTripMarkers(markers: string) {
      this.markers = JSON.parse(markers) as TripMarker[];
    }
    placeTripMarker(
      x: number,
      z: number,
      kind: TripMarker["kind"],
      size: number,
    ) {
      this.markers.push({ x, z, kind, size });
      return new Int32Array([Math.floor(x / 16), Math.floor(z / 16)]);
    }
    removeTripMarker(x: number, z: number) {
      const index = this.markers.findIndex(
        (marker) => marker.x === x && marker.z === z,
      );
      if (index < 0) return new Int32Array();
      this.markers.splice(index, 1);
      return new Int32Array([Math.floor(x / 16), Math.floor(z / 16)]);
    }
    modifiedChunks() {
      return new Int32Array();
    }
    buildingOccupancyMask() {
      return new Uint8Array(GAME_CONSTANTS.grid.tilesPerChunkEdge ** 2 / 8);
    }
    getChunk(cx: number, cz: number) {
      if (source.fail) throw sourceFailure();
      const key = `${cx},${cz}`;
      if (!this.chunks.has(key)) {
        this.chunks.set(
          key,
          Number(BigInt(this.seed) % 100n) +
            (this.preset === "plain" ? 0 : 1) +
            this.seaLevelSteps,
        );
      }
      return new Uint8Array([this.chunks.get(key) ?? 0]);
    }
    releaseChunk(cx: number, cz: number) {
      this.chunks.delete(`${cx},${cz}`);
    }
    demolishArea(
      minX: number,
      minZ: number,
      maxX: number,
      maxZ: number,
      layer: string,
    ) {
      source.demolitionCalls.push({ minX, minZ, maxX, maxZ, layer });
      return JSON.stringify({
        changedChunks: [[0, 0]],
        removed: {
          roadPieces: 0,
          buildings: 0,
          props: 0,
          markers: 0,
          edgeOverrides: 0,
        },
      });
    }
    laneGraph() {
      if (source.fail) throw sourceFailure();
      return JSON.stringify({ lanes: [] });
    }
    editTerrain() {
      return new Int32Array();
    }
    paintSurface() {
      return new Int32Array();
    }
    paintWater() {
      return new Int32Array();
    }
    setEdgeOverride() {
      return new Int32Array();
    }
    getIntersection() {
      return JSON.stringify({ crosswalks: true, default: true });
    }
    setIntersectionCrosswalks() {
      return new Int32Array();
    }
    canUndo() {
      return false;
    }
    canRedo() {
      return false;
    }
    undoWithKinds() {
      return new Int32Array();
    }
    redoWithKinds() {
      return new Int32Array();
    }
    putChunk() {}
    free() {}
  },
  echoBuffer: (buffer: Uint8Array) => buffer,
}));

afterEach(() => {
  source.fail = false;
  source.failMask = false;
  source.emptyHistoryDelta = false;
  source.historyKindOverride = undefined;
  source.roadRejected = false;
  source.edgeRejected = false;
  source.technicalFailure = false;
  source.wasmPanic = false;
  source.demolitionCalls.length = 0;
  source.onewayCalls.length = 0;
  source.removeCalls.length = 0;
  source.edgeOverrideCalls.length = 0;
  source.intersectionCalls.length = 0;
  source.roadPathCalls.length = 0;
  source.roadRulerCalls.length = 0;
  source.templateCalls.length = 0;
  source.restoredPresets.length = 0;
  source.growthHashes.length = 0;
  source.cityFiles.length = 0;
  source.growthSeconds.length = 0;
  source.builtChunks.length = 0;
  source.transitRebuilds = 0;
  source.demandRefreshes = 0;
  source.demandRefreshFails = false;
  source.transitFrames.length = 0;
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("streams origin-relative traffic and rebuilds after road or marker edits", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) =>
    messages.push(message),
  );
  const clock = vi.spyOn(performance, "now");
  clock.mockReturnValue(100);
  try {
    await import("./sim-worker");
    const send = (data: unknown) =>
      listener?.({ data } as MessageEvent<unknown>);
    send({
      t: "world.init",
      worldId: 0,
      bounds: { minX: -512, minZ: -512, maxX: 511, maxZ: 511 },
      source: {
        kind: "generated",
        seed: "42",
        preset: "plain",
        seaLevelSteps: 0,
      },
    });
    await vi.waitFor(() =>
      expect(messages.some(({ t }) => t === "world.ready")).toBe(true),
    );
    const command = (value: unknown) =>
      send({ t: "world.command", worldId: 0, command: value });
    const frustum = new Float32Array(24);
    frustum.set([1, 0, 0, 10, -1, 0, 0, 10, 0, 0, 1, 10, 0, 0, -1, 10], 8);
    const view = {
      t: "view.update",
      frustum,
      cameraChunk: [17, -15],
      cameraLocal: [0, 0, 0],
    };
    command({ t: "origin.set", chunk: view.cameraChunk });
    command(view);
    expect(source.transitFrames).toHaveLength(0);
    command({
      t: "vehicles.request",
      requestedAtMs: performance.timeOrigin + 91,
    });
    await vi.waitFor(() => expect(source.transitFrames).toHaveLength(1));
    expect(source.transitFrames[0]).toEqual({
      elapsed: 0,
      origin: [2720, -2400],
      regions: [3, -5, 4, -5, 5, -5, 3, -4, 4, -4, 5, -4, 3, -3, 4, -3, 5, -3],
    });
    const frame = messages.find((message) => message.t === "vehicles.frame");
    expect(frame?.tick).toBe(5);
    expect(frame?.stats?.ticks).toBe(5);
    expect(frame?.stats?.requestQueueWaitMs).toBe(9);
    expect(frame?.count).toBe(1);
    expect(frame?.gameTimeSeconds).toBe(123);
    expect(frame?.vehicleIds).toEqual(new BigUint64Array([42n]));
    expect(frame && [...new Float64Array(frame.buffer)]).toEqual([
      2, 0, 3, 0, 0, 0,
    ]);
    command({
      t: "debug.traffic",
      layers: ["load", "selected_vehicle_route", "counters"],
      vehicleId: "42",
    });
    await vi.waitFor(() =>
      expect(
        messages.find((message) => message.t === "debug.traffic.data")?.data
          .selectedVehicle,
      ).toEqual({
        id: "42",
        vehicleType: "car_a",
        stuckTimeSeconds: 0,
        currentLaneId: "lane-0",
        currentGoal: "lane-1",
        route: ["lane-0", "lane-1"],
      }),
    );

    clock.mockReturnValue(116);
    command({ t: "vehicles.request" });
    await vi.waitFor(() => expect(source.transitFrames).toHaveLength(2));
    expect(source.transitFrames[1]?.elapsed).toBeCloseTo(0.016);
    expect(source.transitFrames[1]?.regions).toEqual(
      source.transitFrames[0]?.regions,
    );
    expect(source.transitRebuilds).toBe(1);

    command({ t: "sim.speed", value: 0 });
    command({ t: "sim.intensity", value: 2.5 });
    command({ t: "sim.speed", value: 2 });
    await vi.waitFor(() =>
      expect(source.transitControls.slice(-3)).toEqual([
        { scale: 0, intensity: 1 },
        { scale: 0, intensity: 2.5 },
        { scale: 2, intensity: 2.5 },
      ]),
    );
    command({ t: "sim.intensity", value: -1 });
    await vi.waitFor(() =>
      expect(messages).toContainEqual(
        expect.objectContaining({ t: "error", code: "UNSUPPORTED_MESSAGE" }),
      ),
    );

    command({ t: "demolish.area", min: [0, 0], max: [1, 1] });
    await vi.waitFor(() =>
      expect(messages.some(({ t }) => t === "demolish.result")).toBe(true),
    );
    clock.mockReturnValue(100000);
    command({ t: "vehicles.request" });
    await vi.waitFor(() => expect(source.transitFrames).toHaveLength(3));
    expect(source.transitFrames[2]?.elapsed).toBe(0);
    expect(source.transitRebuilds).toBe(2);

    command({ t: "debug.marker.place", tile: [0, 2], kind: "home", size: 1 });
    command({ t: "vehicles.request" });
    await vi.waitFor(() => expect(source.transitFrames).toHaveLength(4));
    expect(source.transitRebuilds).toBe(3);

    command({ t: "debug.marker.remove", tile: [0, 2] });
    command({ t: "vehicles.request" });
    await vi.waitFor(() => expect(source.transitFrames).toHaveLength(5));
    expect(source.transitRebuilds).toBe(4);

    command({ t: "origin.set", chunk: [0, 0] });
    command({ t: "vehicles.request" });
    await vi.waitFor(() => expect(source.transitFrames).toHaveLength(6));
    expect(source.transitFrames[5]?.origin).toEqual([0, 0]);
  } finally {
    clock.mockRestore();
  }
});

it("routes area demolition through WASM and publishes result and chunk delta", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: 0, minZ: 0, maxX: 31, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  const command = (value: unknown) =>
    send({ t: "world.command", worldId: 0, command: value });
  command({
    t: "chunks.want",
    list: [
      [0, 0, 0],
      [1, 0, 0],
    ],
  });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "chunk.data"),
    ).toHaveLength(2),
  );

  command({
    t: "demolish.area",
    min: [15, 2],
    max: [18, 5],
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "demolish.result")).toBe(
      true,
    ),
  );
  expect(source.demolitionCalls).toEqual([
    { minX: 15, minZ: 2, maxX: 18, maxZ: 5, layer: "upper" },
  ]);
  expect(messages).toContainEqual({
    t: "demolish.result",
    worldId: 0,
    removed: {
      roadPieces: 2,
      buildings: 1,
      props: 3,
      markers: 1,
      edgeOverrides: 1,
    },
  });
  expect(messages).toContainEqual({
    t: "world.delta",
    worldId: 0,
    chunks: [
      [0, 0, ["terrain", "roads", "buildings", "props"]],
      [1, 0, ["terrain", "roads", "buildings", "props"]],
    ],
  });
  command({ t: "demolish.area", min: [16, 3], max: [16, 3], layer: "lower" });
  await vi.waitFor(() =>
    expect(source.demolitionCalls.at(-1)).toEqual({
      minX: 16,
      minZ: 3,
      maxX: 16,
      maxZ: 3,
      layer: "lower",
    }),
  );
});

it("routes intersection settings through WASM and publishes road deltas", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: 0, minZ: 0, maxX: 31, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  const command = (value: unknown) =>
    send({ t: "world.command", worldId: 0, command: value });
  command({
    t: "chunks.want",
    list: [
      [0, 0, 0],
      [1, 0, 0],
    ],
  });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "chunk.data"),
    ).toHaveLength(2),
  );

  command({
    t: "placement.forecast",
    assetId: "test:school",
    origin: [4, 3],
    rotation: 1,
    requestId: 4,
  });
  await vi.waitFor(() =>
    expect(messages).toContainEqual({
      t: "placement.forecast.result",
      worldId: 0,
      requestId: 4,
      forecast: { kind: "noRoad" },
    }),
  );
  command({ t: "building.get", tile: [4, 3], requestId: 1 });
  command({ t: "building.get", tile: [5, 3], requestId: 2 });
  command({ t: "building.get", tile: [500, 3], requestId: 3 });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "building.info"),
    ).toHaveLength(3),
  );
  expect(messages).toContainEqual(
    expect.objectContaining({
      t: "building.info",
      requestId: 1,
      building: expect.objectContaining({ origin: [4, 3], auto: true }),
    }),
  );
  for (const requestId of [2, 3]) {
    expect(messages).toContainEqual({
      t: "building.info",
      worldId: 0,
      requestId,
      building: null,
    });
  }
  expect(messages.some((message) => message.t === "error")).toBe(false);

  command({ t: "intersection.get", tile: [4, 3], requestId: 12 });
  command({ t: "intersection.set", tile: [17, 3], crosswalks: false });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "intersection.info")).toBe(
      true,
    ),
  );
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.delta")).toBe(true),
  );

  expect(messages).toContainEqual({
    t: "intersection.info",
    worldId: 0,
    requestId: 12,
    crosswalks: true,
    default: true,
  });
  expect(source.intersectionCalls).toEqual([
    { action: "get", x: 4, z: 3 },
    { action: "set", x: 17, z: 3, crosswalks: false },
  ]);
  expect(messages).toContainEqual({
    t: "world.delta",
    worldId: 0,
    chunks: [[1, 0, ["roads"]]],
  });
});

it("loads and reports chunks whose building occupancy is unsupported", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((m) => m.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: 0, minZ: 0, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((m) => m.t === "world.ready")).toBe(true),
  );
  source.failMask = true;
  send({
    t: "world.command",
    worldId: 0,
    command: { t: "chunks.want", list: [[0, 0, 0]] },
  });
  await vi.waitFor(() =>
    expect(
      messages.some(
        (m) => m.t === "error" && m.code === "unsupported_buildings_version",
      ),
    ).toBe(true),
  );
  expect(messages.find((m) => m.t === "chunk.data")).toMatchObject({
    buildingMaskError: "unsupported_buildings_version",
    buffers: [expect.any(ArrayBuffer)],
  });
});

it("accepts building quarter-turn indices and rejects degree values", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  const place = {
    t: "building.place",
    assetId: "core:building/test",
    size: [2, 1],
    origin: [0, 0],
    terrace: "none",
  };
  for (const rotation of [1, 90]) {
    send({
      t: "world.command",
      worldId: 0,
      command: { ...place, rotation },
    });
  }
  await vi.waitFor(() =>
    expect(messages.filter((message) => message.t === "error")).toHaveLength(1),
  );
  expect(
    messages
      .filter((message) => message.t === "error")
      .map((message) => message.code),
  ).toEqual(["UNSUPPORTED_MESSAGE"]);
  expect(
    messages.filter((message) => message.t === "world.delta"),
  ).toMatchObject([{ chunks: [[0, 0, ["terrain", "buildings"]]] }]);
});

it("previews without a delta and acknowledges accepted or rejected building commits", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) =>
    messages.push(message),
  );
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((m) => m.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((m) => m.t === "world.ready")).toBe(true),
  );
  const request = {
    assetId: "core:building/test",
    size: [2, 1],
    origin: [0, 0],
    rotation: 0,
    terrace: "none",
  };
  send({
    t: "world.command",
    worldId: 0,
    command: { ...request, t: "building.preview", requestId: 1 },
  });
  send({
    t: "world.command",
    worldId: 0,
    command: {
      ...request,
      origin: [-1, 0],
      t: "building.commit",
      requestId: 2,
    },
  });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "building.result")).toHaveLength(2),
  );
  expect(messages.filter((m) => m.t === "world.delta")).toHaveLength(0);
  expect(messages.filter((m) => m.t === "building.result")).toMatchObject([
    { requestId: 1, action: "preview", result: { valid: true, baseHeight: 2 } },
    {
      requestId: 2,
      action: "commit",
      result: { valid: false, reason: { code: "footprint_occupied" } },
    },
  ]);
  send({
    t: "world.command",
    worldId: 0,
    command: { ...request, t: "building.commit", requestId: 3 },
  });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "building.result")).toHaveLength(3),
  );
  expect(messages.filter((m) => m.t === "world.delta")).toHaveLength(1);
});

it.each([
  [2, "roads"],
  [8, "props"],
])("reports history kind %i through worker deltas", async (mask, kind) => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  const command = (value: unknown) =>
    send({ t: "world.command", worldId: 0, command: value });
  command({ t: "chunks.want", list: [[0, 0, 0]] });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "chunk.data")).toBe(true),
  );
  command({
    t: "road.build",
    path: [[0, 0]],
    profile: "regional",
    startLevel: 0,
    endLevel: 0,
    constantHeight: true,
    join: true,
  });
  source.historyKindOverride = mask;
  command({ t: "undo" });
  command({ t: "redo" });
  command({ t: "road.setOneway", tiles: [[0, 0]], reversed: true });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "world.delta"),
    ).toHaveLength(4),
  );
  const deltas = messages.filter((message) => message.t === "world.delta");
  expect(deltas.map((message) => message.chunks)).toEqual([
    [[0, 0, ["roads", "terrain"]]],
    [[0, 0, [kind]]],
    [[0, 0, [kind]]],
    [[0, 0, ["roads"]]],
  ]);
  expect(
    messages
      .filter((message) => message.t === "chunk.data")
      .slice(1)
      .map((message) => message.kinds),
  ).toEqual([["roads", "terrain"], [kind], [kind], ["roads"]]);
  expect(source.onewayCalls).toEqual([
    { tiles: [0, 0], reversed: true, underBridge: false, triangle: "" },
  ]);
  expect(source.roadPathCalls).toEqual([
    {
      action: "build",
      path: [0, 0],
      profile: "regional",
      startLevel: 0,
      endLevel: 0,
      constantHeight: true,
      join: true,
    },
  ]);
});

it("routes road ruler requests through the new height options", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  send({
    t: "world.command",
    worldId: 0,
    command: {
      t: "road.rulers",
      requestId: 7,
      start: [2, -3],
      profile: "street",
      startLevel: 1,
      endLevel: 2,
      constantHeight: false,
      join: false,
    },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "road.rulers.result")).toBe(
      true,
    ),
  );
  expect(source.roadRulerCalls).toEqual([
    {
      x: 2,
      z: -3,
      profile: "street",
      startLevel: 1,
      endLevel: 2,
      constantHeight: false,
      join: false,
    },
  ]);
  expect(
    messages.find((message) => message.t === "road.rulers.result"),
  ).toEqual({
    t: "road.rulers.result",
    requestId: 7,
    startOk: true,
    directions: [],
  });
});

it("returns lane graph bytes and clears the overlay when disabled", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  const command = (value: unknown) =>
    send({ t: "world.command", worldId: 0, command: value });
  command({
    t: "debug.lanes",
    enabled: true,
    area: { kind: "area", min: [0, 0], max: [2, 1] },
  });
  command({
    t: "debug.lanes",
    enabled: false,
    area: { kind: "tile", tile: [0, 0] },
  });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "debug.lanes.data"),
    ).toHaveLength(2),
  );
  const responses = messages.filter(
    (message) => message.t === "debug.lanes.data",
  );
  if (responses[0]?.t !== "debug.lanes.data") throw new Error("Missing graph");
  expect(new TextDecoder().decode(responses[0].buffers[0])).toContain(
    '"area":[0,0,2,1]',
  );
  if (responses[1]?.t !== "debug.lanes.data") throw new Error("Missing clear");
  expect(responses[1].buffers).toEqual([]);
});

it("places, removes, restores and exports trip markers through Worker history", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  const marker = { x: 1, z: 2, kind: "home" as const, size: 3 };
  const command = (value: unknown) =>
    send({ t: "world.command", worldId: 0, command: value });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "debug.markers.data"),
    ).toHaveLength(1),
  );
  command({ t: "chunks.want", list: [[0, 0, 0]] });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "chunk.data")).toBe(true),
  );
  const beforeMarkerPlace = messages.length;
  command({
    t: "debug.marker.place",
    tile: [marker.x, marker.z],
    kind: marker.kind,
    size: marker.size,
  });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "debug.markers.data"),
    ).toHaveLength(2),
  );
  expect(
    messages
      .slice(beforeMarkerPlace)
      .some((message) => message.t === "chunk.data"),
  ).toBe(false);
  expect(messages.at(-1)).toMatchObject({
    t: "world.delta",
    chunks: [[0, 0, []]],
  });
  command({ t: "undo" });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "debug.markers.data"),
    ).toHaveLength(3),
  );
  expect(
    messages.filter((message) => message.t === "debug.markers.data").at(-1),
  ).toMatchObject({ tripMarkers: [] });
  command({ t: "redo" });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "debug.markers.data"),
    ).toHaveLength(4),
  );
  expect(
    messages.filter((message) => message.t === "debug.markers.data").at(-1),
  ).toMatchObject({ tripMarkers: [marker] });
  command({ t: "debug.marker.remove", tile: [marker.x, marker.z] });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "debug.markers.data"),
    ).toHaveLength(5),
  );
  command({
    t: "world.export",
    requestId: 0,
  });
  await vi.waitFor(() =>
    expect(
      messages.some(
        (message) =>
          message.t === "world.export-result" &&
          message.tripMarkers.length === 0,
      ),
    ).toBe(true),
  );
});

it("restores saved markers before exporting a generated world", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  const marker = { x: -3, z: 5, kind: "depot" as const, size: 4 };
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: {
      kind: "generated",
      seed: "0",
      preset: "plain",
      seaLevelSteps: 0,
      savedChunks: [],
      tripMarkers: [marker],
    },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  expect(source.restoredPresets).toEqual(["plain"]);
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "debug.markers.data").at(-1),
    ).toMatchObject({ tripMarkers: [marker] }),
  );
  send({
    t: "world.command",
    worldId: 0,
    command: { t: "world.export", requestId: 0 },
  });
  await vi.waitFor(() =>
    expect(
      messages.some(
        (message) =>
          message.t === "world.export-result" &&
          message.tripMarkers[0]?.kind === "depot",
      ),
    ).toBe(true),
  );
});

it("restores an existing islands save without creating new highways", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  listener?.({
    data: {
      t: "world.init",
      worldId: 0,
      bounds: { minX: -64, minZ: -64, maxX: 63, maxZ: 63 },
      source: {
        kind: "generated",
        seed: "42",
        preset: "islands",
        seaLevelSteps: 0,
        savedChunks: [],
      },
    },
  } as MessageEvent<unknown>);
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  expect(source.restoredPresets).toEqual(["islands"]);
});

it("opens an old save with growth and reports grown chunks as building deltas", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  const clock = vi.spyOn(performance, "now").mockReturnValue(100);
  await import("./sim-worker");
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -64, minZ: -64, maxX: 63, maxZ: 63 },
    source: {
      kind: "generated",
      seed: "42",
      preset: "plain",
      seaLevelSteps: 0,
      savedChunks: [{ cx: 0, cz: 0, buffer: Uint8Array.of(1).buffer }],
      tripMarkers: [{ x: 1, z: 2, kind: "home", size: 3 }],
      growth: { cityState: Uint8Array.of(1, 2).buffer },
    },
  });
  await vi.waitFor(() =>
    expect(messages.some(({ t }) => t === "world.ready")).toBe(true),
  );
  expect(source.growthHashes).toEqual([undefined]);
  expect(source.cityFiles).toEqual([[1, 2]]);
  expect(messages.find(({ t }) => t === "world.ready")).not.toHaveProperty(
    "cityFileRejected",
  );
  expect(
    messages
      .filter(
        (message) =>
          message.t === "worker.event" && message.kind === "load_phase",
      )
      .map(({ phase, durationMs }) => [phase, durationMs]),
  ).toEqual([
    ["world_create", 0],
    ["world_source", 3],
    ["world_regional_highways", 11],
    ["world_saved_chunks", 0],
    ["world_trip_markers", 0],
    ["world_growth_catalog", 0],
    ["world_population", 0],
  ]);

  const command = (value: unknown) =>
    send({ t: "world.command", worldId: 0, command: value });
  const frustum = new Float32Array(24);
  frustum.set([1, 0, 0, 10, -1, 0, 0, 10, 0, 0, 1, 10, 0, 0, -1, 10], 8);
  command({ t: "origin.set", chunk: [0, 0] });
  command({
    t: "view.update",
    frustum,
    cameraChunk: [0, 0],
    cameraLocal: [0, 0, 0],
  });
  source.builtChunks.push(1, 2);
  command({ t: "vehicles.request" });
  await vi.waitFor(() =>
    expect(messages).toContainEqual({
      t: "world.delta",
      worldId: 0,
      chunks: [[1, 2, ["buildings"]]],
    }),
  );
  expect(source.growthSeconds).toEqual([0]);

  // Building changes refresh trip demand, at most once per interval, and never
  // rebuild the road network.
  const frames = async (count: number) => {
    command({ t: "vehicles.request" });
    await vi.waitFor(() => expect(source.transitFrames).toHaveLength(count));
  };
  await vi.waitFor(() => expect(source.transitFrames).toHaveLength(1));
  await frames(2);
  expect([source.demandRefreshes, source.transitRebuilds]).toEqual([1, 1]);
  source.builtChunks.push(1, 2);
  await frames(3);
  await frames(4);
  expect(source.demandRefreshes).toBe(1);
  clock.mockReturnValue(5000);
  source.demandRefreshFails = true;
  await frames(5);
  expect([source.demandRefreshes, source.transitRebuilds]).toEqual([2, 2]);
  command({ t: "debug.traffic", layers: [] });
  await vi.waitFor(() =>
    expect(
      messages.find((message) => message.t === "debug.traffic.data")?.data
        .unlinkedBuildings,
    ).toEqual([[1.5, 2.5]]),
  );
  clock.mockRestore();
  command({ t: "world.export", requestId: 0 });
  await vi.waitFor(() =>
    expect(messages).toContainEqual(
      expect.objectContaining({
        t: "world.export-result",
        growthCatalogHash: "catalog-hash",
        city: Uint8Array.of(7, 7).buffer,
      }),
    ),
  );
  // The summary is sent once, not on every frame.
  expect(messages.filter(({ t }) => t === "city.summary")).toEqual([
    {
      t: "city.summary",
      worldId: 0,
      population: 12,
      freeHousing: [1, 2, 3],
      demand: {
        rating: 55,
        unemployed: 2,
        freeJobs: [4, 5, 6],
        eligible: [1, 2, 0],
        values: [10, -20, 0, 30, -40],
        needed: [11, 12, 13, 14, 15],
        supplied: [1, 2, 3, 4, 5],
      },
    },
  ]);
});

it("forwards the selected road level and rejects invalid flags", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  const command = (value: unknown) =>
    send({ t: "world.command", worldId: 0, command: value });
  command({ t: "road.remove", tiles: [[0, 0]] });
  command({ t: "road.remove", tiles: [[1, 0]], underBridge: true });
  command({ t: "road.remove", tiles: [[2, 0]], triangle: "n" });
  command({
    t: "road.setOneway",
    tiles: [[2, 0]],
    reversed: true,
    underBridge: true,
    triangle: "w",
  });
  command({ t: "road.remove", tiles: [[0, 0]], underBridge: "true" });
  await vi.waitFor(() =>
    expect(
      messages.some(
        (message) =>
          message.t === "error" && message.code === "UNSUPPORTED_MESSAGE",
      ),
    ).toBe(true),
  );
  expect(source.removeCalls).toEqual([
    { tiles: [0, 0], underBridge: false, triangle: "" },
    { tiles: [1, 0], underBridge: true, triangle: "" },
    { tiles: [2, 0], underBridge: false, triangle: "n" },
  ]);
  expect(source.onewayCalls).toEqual([
    { tiles: [2, 0], reversed: true, underBridge: true, triangle: "w" },
  ]);
});

it("initializes generated worlds and rejects invalid generation parameters", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal(
    "postMessage",
    (message: WorkerToMainMessage, transfer: Transferable[] = []) => {
      messages.push(structuredClone(message, { transfer }));
    },
  );
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  if (!listener) throw new Error("Missing message listener.");
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  const bounds = { minX: -64, minZ: -64, maxX: 63, maxZ: 63 };

  send({
    t: "world.init",
    worldId: 0,
    bounds,
    source: {
      kind: "generated",
      seed: "42",
      preset: "coast",
      seaLevelSteps: 0,
    },
  });
  await vi.waitFor(() =>
    expect(messages).toContainEqual({
      t: "world.ready",
      worldId: 0,
      history: { canUndo: false, canRedo: false },
    }),
  );
  send({
    t: "world.command",
    worldId: 0,
    command: { t: "chunks.want", list: [[0, 0, 0]] },
  });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "chunk.data"),
    ).toHaveLength(1),
  );

  send({
    t: "world.init",
    worldId: 1,
    bounds,
    source: {
      kind: "generated",
      seed: "-1",
      preset: "coast",
      seaLevelSteps: 0,
    },
  });
  send({
    t: "world.init",
    worldId: 2,
    bounds,
    source: {
      kind: "generated",
      seed: "18446744073709551616",
      preset: "unknown",
      seaLevelSteps: 0,
    },
  });
  send({
    t: "world.init",
    worldId: 3,
    bounds,
    source: {
      kind: "generated",
      seed: "42",
      preset: "coast",
      seaLevelSteps: 0,
      savedChunks: "invalid",
    },
  });
  await vi.waitFor(() =>
    expect(
      messages.filter(
        (message) =>
          message.t === "error" && message.code === "WORLD_INIT_FAILED",
      ),
    ).toHaveLength(3),
  );

  send({
    t: "world.init",
    worldId: 4,
    bounds,
    source: {
      kind: "generated",
      seed: "42",
      preset: "bench_plateau",
      seaLevelSteps: 0,
    },
    profileTrafficLoad: true,
  });
  await vi.waitFor(() =>
    expect(messages).toContainEqual({
      t: "world.ready",
      worldId: 4,
      history: { canUndo: false, canRedo: false },
    }),
  );
  expect(
    messages
      .filter(
        (message) =>
          message.t === "worker.event" && message.kind === "load_phase",
      )
      .map(({ phase }) => phase),
  ).toEqual([
    "world_create",
    "world_source",
    "world_regional_highways",
    "world_create",
  ]);
});

it("places built-in templates as one road edit and validates their footprint", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  const command = (value: unknown) =>
    send({ t: "world.command", worldId: 0, command: value });
  command({
    t: "template.place",
    id: "diamond",
    origin: [10, 10],
    rotation: 90,
  });
  command({
    t: "template.place",
    id: "unknown",
    origin: [0, 0],
    rotation: 0,
  });
  command({
    t: "template.place",
    id: "cloverleaf",
    origin: [14, 14],
    rotation: 0,
  });

  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "world.delta"),
    ).toHaveLength(1),
  );
  expect(source.templateCalls).toHaveLength(1);
  const call = source.templateCalls[0];
  if (!call) throw new Error("Missing template placement.");
  expect([call.originX, call.originZ]).toEqual([10, 10]);
  const placements = JSON.parse(call.placements) as {
    id: string;
    x: number;
    z: number;
    rotMirror: number;
  }[];
  expect(placements[0]).toMatchObject({
    id: "core:street/turn_90",
    x: 12,
    z: 12,
    rotMirror: 1,
  });
  expect(
    messages
      .filter((message) => message.t === "error")
      .map((message) => message.code),
  ).toEqual(["UNSUPPORTED_MESSAGE", "CHUNK_OUTSIDE_WORLD"]);
  expect(messages.find((message) => message.t === "world.delta")).toMatchObject(
    { chunks: [[0, 0, ["roads"]]] },
  );
});

it("forwards structured rejection reasons and preserves unexpected diagnostics", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  const command = (value: unknown) =>
    send({ t: "world.command", worldId: 0, command: value });
  const road = {
    path: [[0, 0]],
    profile: "street",
    startLevel: 0,
    endLevel: 0,
    constantHeight: false,
    join: true,
  };
  source.roadRejected = true;
  command({ t: "road.preview", ...road });
  command({ t: "road.build", ...road });
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "error")).toBe(true),
  );
  const preview = messages.find((message) => message.t === "preview");
  const rejected = messages.find((message) => message.t === "error");
  if (!preview || !rejected || rejected.code !== "COMMAND_REJECTED")
    throw new Error("Missing structured road rejection.");
  expect(rejected.reason).toEqual(preview.result.reasons[0]);
  expect(rejected.message).toBe("road diagnostic");

  source.roadRejected = false;
  source.edgeRejected = true;
  command({
    t: "edge.override",
    tile: [0, 0],
    edge: "north",
    wallType: "cliff",
  });
  await vi.waitFor(() =>
    expect(messages.filter((message) => message.t === "error")).toHaveLength(2),
  );
  expect(
    messages.filter((message) => message.t === "error").at(-1),
  ).toMatchObject({
    code: "COMMAND_REJECTED",
    reason: { code: "edge_without_wall" },
    message: "edge diagnostic",
  });

  source.edgeRejected = false;
  source.technicalFailure = true;
  command({ t: "road.build", ...road });
  await vi.waitFor(() =>
    expect(messages.filter((message) => message.t === "error")).toHaveLength(3),
  );
  expect(messages.filter((message) => message.t === "error").at(-1)).toEqual({
    t: "error",
    code: "WORKER_COMMAND_FAILED",
    message: "internal road build rejected: unsupported_piece at x",
    worldId: 0,
  });
  command({ t: "chunks.want", list: [[0, 0, 0]] });
  await vi.waitFor(() =>
    expect(messages.filter((message) => message.t === "error")).toHaveLength(4),
  );
  expect(messages.filter((message) => message.t === "error").at(-1)).toEqual({
    t: "error",
    code: "WORKER_COMMAND_FAILED",
    message: "invalid chunk: corrupt data",
    worldId: 0,
  });
  source.technicalFailure = false;
  source.wasmPanic = true;
  const close = vi.fn();
  vi.stubGlobal("close", close);
  command({ t: "road.build", ...road });
  await vi.waitFor(() =>
    expect(messages.filter((message) => message.t === "error")).toHaveLength(5),
  );
  expect(messages.filter((message) => message.t === "error").at(-1)).toEqual({
    t: "error",
    code: "WASM_PANIC",
    message: "unreachable",
    worldId: 0,
  });
  expect(close).toHaveBeenCalledOnce();
  expect(messages.filter((message) => message.t === "world.delta")).toEqual([]);
  expect(messages.filter((message) => message.t === "world.history")).toEqual(
    [],
  );
});

it("reports actual history state across edits, empty deltas, errors and worlds", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  const bounds = { minX: -16, minZ: -16, maxX: 15, maxZ: 15 };
  send({ t: "world.init", worldId: 0, bounds, source: { kind: "flat" } });
  await vi.waitFor(() =>
    expect(messages).toContainEqual({
      t: "world.ready",
      worldId: 0,
      history: { canUndo: false, canRedo: false },
    }),
  );
  let requestId = 0;
  const command = async (value: unknown) => {
    send({ t: "world.command", worldId: 0, command: value });
    const currentRequestId = requestId++;
    send({ t: "system.ping", requestId: currentRequestId });
    await vi.waitFor(() =>
      expect(
        messages.some(
          (message) =>
            message.t === "system.pong" &&
            message.requestId === currentRequestId,
        ),
      ).toBe(true),
    );
  };
  const histories = () =>
    messages
      .filter((message) => message.t === "world.history")
      .map((message) => message.history);

  await command({ t: "undo" });
  expect(histories()).toEqual([]);
  await command({ t: "water.paint", tiles: [[0, 0]], add: true });
  expect(histories()).toEqual([{ canUndo: true, canRedo: false }]);

  source.emptyHistoryDelta = true;
  const deltasBeforeUndo = messages.filter((m) => m.t === "world.delta").length;
  await command({ t: "undo" });
  source.emptyHistoryDelta = false;
  expect(histories().at(-1)).toEqual({ canUndo: false, canRedo: true });
  expect(messages.filter((m) => m.t === "world.delta")).toHaveLength(
    deltasBeforeUndo,
  );
  await command({ t: "undo" });
  await command({ t: "road.remove", tiles: [[0, 0]] });
  source.fail = true;
  await command({ t: "water.paint", tiles: [[0, 0]], add: true });
  source.fail = false;
  expect(messages.filter((m) => m.t === "error").at(-1)).toMatchObject({
    code: "CHUNK_SOURCE_FAILED",
  });
  expect(histories()).toHaveLength(2);

  await command({ t: "redo" });
  expect(histories().at(-1)).toEqual({ canUndo: true, canRedo: false });
  await command({ t: "undo" });
  expect(histories().at(-1)).toEqual({ canUndo: false, canRedo: true });
  await command({ t: "water.paint", tiles: [[1, 0]], add: true });
  expect(histories().at(-1)).toEqual({ canUndo: true, canRedo: false });
  send({ t: "world.init", worldId: 1, bounds, source: { kind: "flat" } });
  await vi.waitFor(() =>
    expect(messages).toContainEqual({
      t: "world.ready",
      worldId: 1,
      history: { canUndo: false, canRedo: false },
    }),
  );
  await command({ t: "undo" });
  expect(messages.filter((m) => m.t === "error").at(-1)).toMatchObject({
    code: "WORLD_NOT_READY",
    worldId: 0,
  });
  expect(histories()).toHaveLength(5);
});

it("routes water painting and history, validates tiles and reports source errors", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal("postMessage", (message: WorkerToMainMessage) => {
    messages.push(message);
  });
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((m) => m.t === "system.ready")).toBe(true),
  );
  if (!listener) throw new Error("Missing message listener.");
  const send = (data: unknown) => listener?.({ data } as MessageEvent<unknown>);
  send({
    t: "world.init",
    worldId: 0,
    bounds: { minX: -16, minZ: -16, maxX: 15, maxZ: 15 },
    source: { kind: "flat" },
  });
  await vi.waitFor(() =>
    expect(messages.some((m) => m.t === "world.ready")).toBe(true),
  );
  const command = (value: unknown) =>
    send({ t: "world.command", worldId: 0, command: value });
  command({ t: "water.paint", tiles: [[0, 0]], add: true });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "world.delta")).toHaveLength(1),
  );
  command({ t: "undo" });
  command({ t: "redo" });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "world.delta")).toHaveLength(3),
  );
  command({
    t: "edge.override",
    tile: [0, 0],
    edge: "north",
    wallType: "cliff",
  });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "world.delta")).toHaveLength(4),
  );
  expect(source.edgeOverrideCalls).toEqual([
    {
      x: 0,
      z: 0,
      side: GAME_CONSTANTS.edge.north,
      wallType: GAME_CONSTANTS.edge.overrideCliff,
    },
  ]);
  command({
    t: "edge.override",
    tile: [16, 0],
    edge: "north",
    wallType: "cliff",
  });
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "error").at(-1)?.code,
    ).toBe("CHUNK_OUTSIDE_WORLD"),
  );
  command({ t: "water.paint", tiles: [[16, 0]], add: true });
  command({ t: "water.paint", tiles: [[0.5, 0]], add: true });
  source.fail = true;
  command({ t: "water.paint", tiles: [[0, 0]], add: false });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "error").map((m) => m.code)).toEqual([
      "CHUNK_OUTSIDE_WORLD",
      "CHUNK_OUTSIDE_WORLD",
      "UNSUPPORTED_MESSAGE",
      "CHUNK_SOURCE_FAILED",
    ]),
  );
  source.fail = false;
  command({
    t: "road.preview",
    path: [[0, 0]],
    profile: "street",
    heightMode: "follow",
    level: 0,
  });
  command({
    t: "road.preview",
    path: [[0.5, 0]],
    profile: "street",
    heightMode: "follow",
    level: 0,
  });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "error").map((m) => m.code)).toEqual([
      "CHUNK_OUTSIDE_WORLD",
      "CHUNK_OUTSIDE_WORLD",
      "UNSUPPORTED_MESSAGE",
      "CHUNK_SOURCE_FAILED",
      "UNSUPPORTED_MESSAGE",
    ]),
  );
  expect(messages.filter((m) => m.t === "preview")).toEqual([
    {
      t: "preview",
      result: {
        status: "green",
        reasons: [],
        pieces: [],
        terrainChanges: [],
        bridges: [],
      },
    },
  ]);
  expect(source.roadPathCalls).toEqual([
    {
      action: "preview",
      path: [0, 0],
      profile: "street",
      startLevel: 0,
      endLevel: 0,
      constantHeight: false,
      join: true,
    },
  ]);
  expect(messages.filter((m) => m.t === "world.delta")).toHaveLength(4);
  command({
    t: "zone.set",
    rect: { min: [0, 0], max: [1, 1] },
    zone: "mixed",
    density: "one",
  });
  await vi.waitFor(() =>
    expect(messages.filter((m) => m.t === "world.delta").at(-1)).toMatchObject({
      chunks: [[0, 0, ["zones"]]],
    }),
  );
});

it("edits through non-resident neighbours and sends data only for resident chunks", async () => {
  const messages: WorkerToMainMessage[] = [];
  let listener: ((event: MessageEvent<unknown>) => void) | undefined;
  vi.stubGlobal(
    "addEventListener",
    (_type: string, handler: typeof listener) => {
      listener = handler;
    },
  );
  vi.stubGlobal(
    "postMessage",
    (message: WorkerToMainMessage, transfer: Transferable[] = []) => {
      messages.push(structuredClone(message, { transfer }));
    },
  );
  await import("./sim-worker");
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "system.ready")).toBe(true),
  );
  if (!listener) throw new Error("Worker message listener was not registered.");
  listener({
    data: {
      t: "world.init",
      worldId: 0,
      bounds: { minX: -64, minZ: -64, maxX: 63, maxZ: 63 },
      source: { kind: "flat" },
    },
  } as MessageEvent<unknown>);
  await vi.waitFor(() =>
    expect(messages.some((message) => message.t === "world.ready")).toBe(true),
  );
  const send = (command: unknown) =>
    listener?.({
      data: { t: "world.command", worldId: 0, command },
    } as MessageEvent<unknown>);
  const sent = (from: number) =>
    messages
      .slice(from)
      .flatMap((message): unknown[] =>
        message.t === "chunk.data"
          ? [[message.cx, message.cz, new Uint8Array(message.buffers[0])[0]]]
          : message.t === "world.delta"
            ? [message.chunks]
            : [],
      );
  const raise = (tile: [number, number]) =>
    send({
      t: "terrain.edit",
      op: "raise",
      area: { kind: "tile", tile },
      amount: 1,
      sharp: false,
    });
  const delta = [
    [-1, 0, ["terrain"]],
    [0, 0, ["terrain"]],
  ];

  send({ t: "chunks.want", list: [[0, 0, 0]] });
  await vi.waitFor(() => expect(sent(0)).toEqual([[0, 0, 0]]));
  let from = messages.length;
  raise([0, 0]);
  await vi.waitFor(() => expect(sent(from)).toEqual([[0, 0, 1], delta]));
  from = messages.length;
  send({ t: "undo" });
  await vi.waitFor(() => expect(sent(from)).toEqual([[0, 0, 0], delta]));
  from = messages.length;
  send({ t: "chunks.want", list: [[-1, 0, 0]] });
  await vi.waitFor(() => expect(sent(from)).toEqual([[-1, 0, 0]]));
  from = messages.length;
  send({ t: "redo" });
  await vi.waitFor(() =>
    expect(sent(from)).toEqual([[-1, 0, 1], [0, 0, 1], delta]),
  );
  from = messages.length;
  send({ t: "undo" });
  send({ t: "undo" });
  await vi.waitFor(() => expect(sent(from)).toHaveLength(3));
  expect(messages.filter((message) => message.t === "error")).toEqual([]);

  from = messages.length;
  send({
    t: "terrain.edit",
    op: "raise",
    area: { kind: "area", min: [0, 0], max: [64, 0] },
    amount: 1,
    sharp: false,
  });
  source.fail = true;
  raise([0, 0]);
  await vi.waitFor(() =>
    expect(
      messages.filter((message) => message.t === "error").map((m) => m.code),
    ).toEqual(["CHUNK_OUTSIDE_WORLD", "CHUNK_SOURCE_FAILED"]),
  );
  expect(sent(from)).toEqual([]);
});

it.each([128, 1024])(
  "validates world %i, source failures and reinitialization",
  async (size) => {
    const messages: WorkerToMainMessage[] = [];
    let listener: ((event: MessageEvent<unknown>) => void) | undefined;
    vi.stubGlobal(
      "addEventListener",
      (_type: string, handler: typeof listener) => {
        listener = handler;
      },
    );
    vi.stubGlobal(
      "postMessage",
      (message: WorkerToMainMessage, transfer: Transferable[] = []) => {
        messages.push(structuredClone(message, { transfer }));
      },
    );
    await import("./sim-worker");
    await vi.waitFor(() =>
      expect(messages.some((message) => message.t === "system.ready")).toBe(
        true,
      ),
    );
    if (!listener) throw new Error("Missing message listener.");
    const send = (data: unknown) =>
      listener?.({ data } as MessageEvent<unknown>);
    const half = size / 2;
    const bounds = { minX: -half, minZ: -half, maxX: half - 1, maxZ: half - 1 };
    send({ t: "world.init", worldId: 0, bounds, source: { kind: "flat" } });
    await vi.waitFor(() =>
      expect(messages).toContainEqual({
        t: "world.ready",
        worldId: 0,
        history: { canUndo: false, canRedo: false },
      }),
    );
    const edge = half / 16;
    send({
      t: "world.command",
      worldId: 0,
      command: {
        t: "chunks.want",
        list: [
          [-edge, -edge, 0],
          [edge - 1, edge - 1, 0],
          [-edge - 1, 0, 0],
          [edge, 0, 0],
        ],
      },
    });
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.t === "chunk.data")).toHaveLength(2),
    );
    await vi.waitFor(() =>
      expect(
        messages.filter(
          (m) => m.t === "error" && m.code === "CHUNK_OUTSIDE_WORLD",
        ),
      ).toHaveLength(2),
    );
    source.fail = true;
    send({
      t: "world.command",
      worldId: 0,
      command: { t: "chunks.want", list: [[0, 0, 0]] },
    });
    await vi.waitFor(() =>
      expect(
        messages.some(
          (m) => m.t === "error" && m.code === "CHUNK_SOURCE_FAILED",
        ),
      ).toBe(true),
    );
    source.fail = false;
    send({ t: "world.init", worldId: 1, bounds, source: { kind: "imported" } });
    await vi.waitFor(() =>
      expect(
        messages.some((m) => m.t === "error" && m.code === "WORLD_INIT_FAILED"),
      ).toBe(true),
    );
    send({
      t: "world.init",
      worldId: 1,
      bounds: { ...bounds, minX: half },
      source: { kind: "flat" },
    });
    await vi.waitFor(() =>
      expect(
        messages.filter(
          (m) => m.t === "error" && m.code === "WORLD_INIT_FAILED",
        ),
      ).toHaveLength(2),
    );
    send({ t: "world.init", worldId: 1, bounds, source: { kind: "flat" } });
    await vi.waitFor(() =>
      expect(messages).toContainEqual({
        t: "world.ready",
        worldId: 1,
        history: { canUndo: false, canRedo: false },
      }),
    );
    send({
      t: "world.command",
      worldId: 0,
      command: { t: "chunks.want", list: [[0, 0, 0]] },
    });
    await vi.waitFor(() =>
      expect(
        messages.some(
          (m) =>
            m.t === "error" && m.code === "WORLD_NOT_READY" && m.worldId === 0,
        ),
      ).toBe(true),
    );
  },
);
