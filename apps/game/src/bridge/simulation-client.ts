/** SimulationClient: main-thread API to the sim worker with requests, listeners and restart. */
import {
  GAME_CONSTANTS,
  isDemolishResultMessage,
  isIntersectionInfoMessage,
  isBuildingResultMessage,
  isPlacementForecastMessage,
  isBuildingInfoMessage,
  isLayerDataMessage,
} from "@vgdev/shared";
import type {
  PlacementForecastCommand,
  PlacementForecastMessage,
  BuildingInfoMessage,
  LayerDataMessage,
  BuildingResultMessage,
  BufferTransferResultMessage,
  ChunkDataMessage,
  CommandRejection,
  CitySummaryMessage,
  DemolishResultMessage,
  DebugLanesDataMessage,
  DebugTrafficDataMessage,
  ErrorMessage,
  HistoryState,
  IntersectionInfoMessage,
  MainToSimWorkerMessage,
  PongMessage,
  RoadPreviewResult,
  RoadRulersResultMessage,
  SimWorkerCommand,
  TripMarker,
  WorldExportMessage,
  VehicleFrameMessage,
  WorkerToMainMessage,
  WorldDeltaMessage,
  WorldInitMessage,
  WorkerEventMessage,
} from "@vgdev/shared";

interface WorkerPort {
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<WorkerToMainMessage>) => void,
  ): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  addEventListener(
    type: "messageerror",
    listener: (event: MessageEvent) => void,
  ): void;
  postMessage(message: MainToSimWorkerMessage, transfer?: Transferable[]): void;
  terminate(): void;
}

type WorkerFactory = () => WorkerPort;

export class SimulationError extends Error {
  constructor(
    readonly code: ErrorMessage["code"] | "WORKER_FAILURE",
    message: string,
    readonly reason?: CommandRejection,
  ) {
    super(message);
    this.name = "SimulationError";
  }

  get fatal(): boolean {
    return (
      this.code === "WASM_PANIC" ||
      this.code === "WORLD_NOT_READY" ||
      this.code === "WORKER_FAILURE"
    );
  }
}

type PendingRequest =
  | {
      kind: "ping";
      resolve: (message: PongMessage) => void;
      reject: (error: Error) => void;
    }
  | {
      kind: "transfer";
      resolve: (message: BufferTransferResultMessage) => void;
      reject: (error: Error) => void;
    }
  | {
      kind: "export";
      resolve: (message: WorldExportMessage) => void;
      reject: (error: Error) => void;
    }
  | {
      kind: "intersection";
      resolve: (message: IntersectionInfoMessage) => void;
      reject: (error: Error) => void;
    }
  | {
      kind: "forecast";
      resolve: (message: PlacementForecastMessage) => void;
      reject: (error: Error) => void;
    }
  | {
      kind: "buildingInfo";
      resolve: (message: BuildingInfoMessage) => void;
      reject: (error: Error) => void;
    }
  | {
      kind: "building";
      resolve: (message: BuildingResultMessage) => void;
      reject: (error: Error) => void;
    };

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function isHistoryState(value: unknown): value is HistoryState {
  return (
    typeof value === "object" &&
    value !== null &&
    "canUndo" in value &&
    typeof value.canUndo === "boolean" &&
    "canRedo" in value &&
    typeof value.canRedo === "boolean"
  );
}

function createWorker(): WorkerPort {
  return new Worker(new URL("./sim-worker.ts", import.meta.url), {
    type: "module",
    name: "sim-worker",
  });
}

export class SimulationClient {
  private readonly workerFactory: WorkerFactory;
  private worker: WorkerPort | undefined;
  private readyPromise: Promise<void> = Promise.resolve();
  private resolveReady: (() => void) | undefined;
  private rejectReady: ((error: Error) => void) | undefined;
  private ready = false;
  private disposed = false;
  private nextRequestId = 0;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly chunkListeners = new Set<
    (message: ChunkDataMessage) => void
  >();
  private readonly worldDeltaListeners = new Set<
    (message: WorldDeltaMessage) => void
  >();
  private readonly citySummaryListeners = new Set<
    (message: CitySummaryMessage) => void
  >();
  private readonly demolishResultListeners = new Set<
    (message: DemolishResultMessage) => void
  >();
  private readonly historyListeners = new Set<
    (history: HistoryState | undefined) => void
  >();
  private readonly roadPreviewListeners = new Set<
    (result: RoadPreviewResult) => void
  >();
  private readonly roadRulersListeners = new Set<
    (result: RoadRulersResultMessage) => void
  >();
  private readonly laneListeners = new Set<
    (message: DebugLanesDataMessage) => void
  >();
  private readonly layerListeners = new Set<
    (message: LayerDataMessage) => void
  >();
  private readonly trafficDebugListeners = new Set<
    (message: DebugTrafficDataMessage) => void
  >();
  private readonly vehicleFrameListeners = new Set<
    (message: VehicleFrameMessage) => void
  >();
  private readonly workerEventListeners = new Set<
    (message: WorkerEventMessage) => void
  >();
  private readonly markerListeners = new Set<
    (markers: readonly TripMarker[]) => void
  >();
  private readonly readyListeners = new Set<() => void>();
  private readonly errorListeners = new Set<(error: SimulationError) => void>();
  private currentWorldId: number | undefined;
  private nextWorldId = 0;
  private worldReady = false;
  /** `city.bin` of the last opened world was unknown or damaged. */
  cityFileRejected = false;
  private history: HistoryState | undefined;
  private tripMarkers: readonly TripMarker[] | undefined;
  private pendingWorld:
    | { id: number; resolve: () => void; reject: (error: Error) => void }
    | undefined;

  constructor(workerFactory: WorkerFactory = createWorker) {
    this.workerFactory = workerFactory;
    this.startWorker();
  }

  async waitUntilReady(): Promise<void> {
    while (!this.disposed) {
      const readiness = this.readyPromise;
      try {
        await readiness;
      } catch (error) {
        if (readiness === this.readyPromise || this.disposed) {
          throw error;
        }
        continue;
      }

      if (readiness === this.readyPromise && this.ready) {
        return;
      }
    }

    throw new Error("Simulation client was disposed before becoming ready.");
  }

  async ping(): Promise<PongMessage> {
    await this.waitUntilReady();
    const requestId = this.nextRequestId++;
    const worker = this.getWorker();
    return new Promise<PongMessage>((resolve, reject) => {
      this.pending.set(requestId, { kind: "ping", resolve, reject });
      this.postMessage(worker, { t: "system.ping", requestId }, requestId);
    });
  }

  async transferBuffer(buffer: ArrayBuffer): Promise<ArrayBuffer> {
    await this.waitUntilReady();
    const requestId = this.nextRequestId++;
    const worker = this.getWorker();
    return new Promise<ArrayBuffer>((resolve, reject) => {
      this.pending.set(requestId, {
        kind: "transfer",
        resolve: (message) => resolve(message.buffer),
        reject,
      });
      this.postMessage(
        worker,
        { t: "system.transfer-test", requestId, buffer },
        requestId,
        [buffer],
      );
    });
  }

  onChunkData(listener: (message: ChunkDataMessage) => void): () => void {
    this.chunkListeners.add(listener);
    return () => this.chunkListeners.delete(listener);
  }

  onWorldDelta(listener: (message: WorldDeltaMessage) => void): () => void {
    this.worldDeltaListeners.add(listener);
    return () => this.worldDeltaListeners.delete(listener);
  }

  onCitySummary(listener: (message: CitySummaryMessage) => void): () => void {
    this.citySummaryListeners.add(listener);
    return () => this.citySummaryListeners.delete(listener);
  }

  onDemolishResult(
    listener: (message: DemolishResultMessage) => void,
  ): () => void {
    this.demolishResultListeners.add(listener);
    return () => this.demolishResultListeners.delete(listener);
  }

  onHistoryState(
    listener: (history: HistoryState | undefined) => void,
  ): () => void {
    this.historyListeners.add(listener);
    listener(this.history);
    return () => this.historyListeners.delete(listener);
  }

  onRoadPreview(listener: (result: RoadPreviewResult) => void): () => void {
    this.roadPreviewListeners.add(listener);
    return () => this.roadPreviewListeners.delete(listener);
  }

  onRoadRulers(
    listener: (result: RoadRulersResultMessage) => void,
  ): () => void {
    this.roadRulersListeners.add(listener);
    return () => this.roadRulersListeners.delete(listener);
  }

  onDebugLanes(listener: (message: DebugLanesDataMessage) => void): () => void {
    this.laneListeners.add(listener);
    return () => this.laneListeners.delete(listener);
  }
  onLayerData(listener: (message: LayerDataMessage) => void): () => void {
    this.layerListeners.add(listener);
    return () => this.layerListeners.delete(listener);
  }

  onDebugTraffic(
    listener: (message: DebugTrafficDataMessage) => void,
  ): () => void {
    this.trafficDebugListeners.add(listener);
    return () => this.trafficDebugListeners.delete(listener);
  }

  onVehicleFrame(listener: (message: VehicleFrameMessage) => void): () => void {
    this.vehicleFrameListeners.add(listener);
    return () => this.vehicleFrameListeners.delete(listener);
  }

  onWorkerEvent(listener: (message: WorkerEventMessage) => void): () => void {
    this.workerEventListeners.add(listener);
    return () => this.workerEventListeners.delete(listener);
  }

  onDebugMarkers(
    listener: (markers: readonly TripMarker[]) => void,
  ): () => void {
    this.markerListeners.add(listener);
    if (this.tripMarkers) listener(this.tripMarkers);
    return () => this.markerListeners.delete(listener);
  }

  onReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    return () => this.readyListeners.delete(listener);
  }

  onError(listener: (error: SimulationError) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  async initializeWorld(
    world: Omit<WorldInitMessage, "t" | "worldId">,
  ): Promise<void> {
    await this.waitUntilReady();
    const worker = this.getWorker();
    const id = this.nextWorldId++;
    this.pendingWorld?.reject(
      new Error("World initialization was superseded."),
    );
    for (const [requestId, request] of this.pending) {
      if (request.kind === "building") {
        this.pending.delete(requestId);
        request.reject(
          new Error("Building request was superseded by a new world."),
        );
      }
    }
    this.currentWorldId = id;
    this.worldReady = false;
    this.setHistoryState(undefined);
    return new Promise<void>((resolve, reject) => {
      this.pendingWorld = { id, resolve, reject };
      try {
        worker.postMessage({ t: "world.init", worldId: id, ...world });
      } catch (error) {
        this.pendingWorld = undefined;
        reject(asError(error));
      }
    });
  }

  isReady(): boolean {
    return (
      this.ready &&
      this.worldReady &&
      this.worker !== undefined &&
      !this.disposed
    );
  }

  async exportWorld(): Promise<WorldExportMessage> {
    await this.waitUntilReady();
    if (!this.isReady()) {
      throw new Error("Simulation world is not ready.");
    }
    const requestId = this.nextRequestId++;
    const worldId = this.currentWorldId;
    if (worldId === undefined) {
      throw new Error("Simulation world is not initialized.");
    }
    const worker = this.getWorker();
    return new Promise<WorldExportMessage>((resolve, reject) => {
      this.pending.set(requestId, { kind: "export", resolve, reject });
      this.postMessage(
        worker,
        {
          t: "world.command",
          worldId,
          command: { t: "world.export", requestId },
        },
        requestId,
      );
    });
  }

  async getIntersection(
    tile: readonly [number, number],
  ): Promise<IntersectionInfoMessage> {
    await this.waitUntilReady();
    if (!this.isReady()) {
      throw new Error("Simulation world is not ready.");
    }
    const requestId = this.nextRequestId++;
    const worldId = this.currentWorldId;
    if (worldId === undefined) {
      throw new Error("Simulation world is not initialized.");
    }
    const worker = this.getWorker();
    return new Promise<IntersectionInfoMessage>((resolve, reject) => {
      this.pending.set(requestId, {
        kind: "intersection",
        resolve,
        reject,
      });
      this.postMessage(
        worker,
        {
          t: "world.command",
          worldId,
          command: { t: "intersection.get", tile, requestId },
        },
        requestId,
      );
    });
  }

  async forecastPlacement(
    input: Omit<PlacementForecastCommand, "requestId" | "t">,
  ): Promise<PlacementForecastMessage> {
    await this.waitUntilReady();
    if (!this.isReady() || this.currentWorldId === undefined) {
      throw new Error("Simulation world is not ready.");
    }
    const requestId = this.nextRequestId++;
    const worldId = this.currentWorldId;
    const worker = this.getWorker();
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { kind: "forecast", resolve, reject });
      this.postMessage(
        worker,
        {
          t: "world.command",
          worldId,
          command: { ...input, t: "placement.forecast", requestId },
        },
        requestId,
      );
    });
  }

  async getBuilding(
    tile: readonly [number, number],
  ): Promise<BuildingInfoMessage> {
    await this.waitUntilReady();
    if (!this.isReady() || this.currentWorldId === undefined) {
      throw new Error("Simulation world is not ready.");
    }
    const requestId = this.nextRequestId++;
    const worldId = this.currentWorldId;
    const worker = this.getWorker();
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { kind: "buildingInfo", resolve, reject });
      this.postMessage(
        worker,
        {
          t: "world.command",
          worldId,
          command: { t: "building.get", tile, requestId },
        },
        requestId,
      );
    });
  }

  async requestBuilding(
    command: Omit<
      Extract<SimWorkerCommand, { t: "building.preview" | "building.commit" }>,
      "requestId"
    >,
  ): Promise<BuildingResultMessage> {
    await this.waitUntilReady();
    if (!this.isReady() || this.currentWorldId === undefined) {
      throw new Error("Simulation world is not ready.");
    }
    const requestId = this.nextRequestId++;
    const worldId = this.currentWorldId;
    const worker = this.getWorker();
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { kind: "building", resolve, reject });
      this.postMessage(
        worker,
        {
          t: "world.command",
          worldId,
          command: { ...command, requestId },
        },
        requestId,
      );
    });
  }

  sendCommand(message: SimWorkerCommand): void {
    if (!this.isReady() || this.currentWorldId === undefined) {
      throw new Error("Simulation world is not ready.");
    }
    this.getWorker().postMessage({
      t: "world.command",
      worldId: this.currentWorldId,
      command: message,
    });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.setHistoryState(undefined);
    const error = new Error("Simulation client was disposed.");
    this.rejectOutstanding(error);
    this.pendingWorld?.reject(error);
    this.pendingWorld = undefined;
    this.worker?.terminate();
    this.worker = undefined;
    if (!this.ready) {
      this.rejectReady?.(error);
    }
  }

  private startWorker(): void {
    if (this.disposed) {
      throw new Error("Cannot start a disposed simulation client.");
    }

    const worker = this.workerFactory();
    this.worker = worker;
    this.ready = false;
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });

    worker.addEventListener("message", (event) => {
      if (worker === this.worker) {
        this.handleMessage(event.data);
      }
    });
    worker.addEventListener("error", (event) => {
      if (worker === this.worker) {
        this.handleWorkerFailure(new Error(event.message));
      }
    });
    worker.addEventListener("messageerror", () => {
      if (worker === this.worker) {
        this.handleWorkerFailure(
          new Error("Simulation worker sent an unreadable message."),
        );
      }
    });
  }

  private handleMessage(message: WorkerToMainMessage): void {
    if (message.t === "system.ready") {
      this.ready = true;
      this.resolveReady?.();
      this.resolveReady = undefined;
      this.rejectReady = undefined;
      for (const listener of this.readyListeners) {
        listener();
      }
      return;
    }

    if (message.t === "world.ready") {
      if (
        message.worldId === this.currentWorldId &&
        this.pendingWorld?.id === message.worldId
      ) {
        if (!isHistoryState(message.history)) {
          this.handleWorkerFailure(new Error("Invalid world history state."));
          return;
        }
        this.worldReady = true;
        this.cityFileRejected = message.cityFileRejected === true;
        this.tripMarkers = undefined;
        this.setHistoryState(message.history);
        this.pendingWorld.resolve();
        this.pendingWorld = undefined;
      }
      return;
    }

    if (message.t === "world.history") {
      if (!this.worldReady || message.worldId !== this.currentWorldId) return;
      if (!isHistoryState(message.history)) {
        this.handleWorkerFailure(new Error("Invalid world history state."));
        return;
      }
      this.setHistoryState(message.history);
      return;
    }

    if (message.t === "system.pong") {
      const pending = this.pending.get(message.requestId);
      if (pending?.kind === "ping") {
        this.pending.delete(message.requestId);
        pending.resolve(message);
      }
      return;
    }

    if (message.t === "system.transfer-result") {
      const pending = this.pending.get(message.requestId);
      if (pending?.kind === "transfer") {
        this.pending.delete(message.requestId);
        pending.resolve(message);
      }
      return;
    }

    if (message.t === "world.export-result") {
      if (message.worldId !== this.currentWorldId) return;
      const pending = this.pending.get(message.requestId);
      if (pending?.kind === "export") {
        this.pending.delete(message.requestId);
        pending.resolve(message);
      }
      return;
    }

    if (message.t === "building.result") {
      if (!this.worldReady || message.worldId !== this.currentWorldId) return;
      if (!isBuildingResultMessage(message)) {
        this.handleWorkerFailure(new Error("Invalid building result."));
        return;
      }
      const pending = this.pending.get(message.requestId);
      if (pending?.kind === "building") {
        this.pending.delete(message.requestId);
        pending.resolve(message);
      }
      return;
    }

    if (message.t === "intersection.info") {
      if (!this.worldReady || message.worldId !== this.currentWorldId) return;
      if (!isIntersectionInfoMessage(message)) {
        this.handleWorkerFailure(new Error("Invalid intersection info."));
        return;
      }
      const pending = this.pending.get(message.requestId);
      if (pending?.kind === "intersection") {
        this.pending.delete(message.requestId);
        pending.resolve(message);
      }
      return;
    }

    if (message.t === "error") {
      if (
        message.worldId !== undefined &&
        message.worldId !== this.currentWorldId &&
        message.code !== "WASM_PANIC"
      )
        return;
      this.handleWorkerError(message);
      return;
    }

    if (message.t === "chunk.data") {
      if (!this.worldReady || message.worldId !== this.currentWorldId) return;
      for (const listener of this.chunkListeners) {
        listener(message);
      }
      return;
    }

    if (message.t === "world.delta") {
      if (!this.worldReady || message.worldId !== this.currentWorldId) return;
      for (const listener of this.worldDeltaListeners) {
        listener(message);
      }
      return;
    }

    if (message.t === "city.summary") {
      if (!this.worldReady || message.worldId !== this.currentWorldId) return;
      for (const listener of this.citySummaryListeners) {
        listener(message);
      }
      return;
    }

    if (message.t === "placement.forecast.result") {
      if (message.worldId !== this.currentWorldId) return;
      if (!isPlacementForecastMessage(message)) {
        this.handleWorkerFailure(new Error("Invalid placement forecast."));
        return;
      }
      const pending = this.pending.get(message.requestId);
      if (pending?.kind === "forecast") {
        this.pending.delete(message.requestId);
        pending.resolve(message);
      }
      return;
    }

    if (message.t === "building.info") {
      if (message.worldId !== this.currentWorldId) return;
      if (!isBuildingInfoMessage(message)) {
        this.handleWorkerFailure(new Error("Invalid building information."));
        return;
      }
      const pending = this.pending.get(message.requestId);
      if (pending?.kind === "buildingInfo") {
        this.pending.delete(message.requestId);
        pending.resolve(message);
      }
      return;
    }

    if (message.t === "demolish.result") {
      if (!this.worldReady || message.worldId !== this.currentWorldId) return;
      if (!isDemolishResultMessage(message)) {
        this.handleWorkerFailure(new Error("Invalid demolition result."));
        return;
      }
      for (const listener of this.demolishResultListeners) {
        listener(message);
      }
      return;
    }

    if (message.t === "preview") {
      if (!this.worldReady) return;
      for (const listener of this.roadPreviewListeners) {
        listener(message.result);
      }
      return;
    }

    if (message.t === "road.rulers.result") {
      if (!this.worldReady) return;
      for (const listener of this.roadRulersListeners) listener(message);
      return;
    }

    if (message.t === "debug.lanes.data") {
      if (!this.worldReady) return;
      for (const listener of this.laneListeners) listener(message);
      return;
    }

    if (message.t === "layer.data") {
      if (!this.worldReady || message.worldId !== this.currentWorldId) return;
      if (!isLayerDataMessage(message)) {
        this.handleWorkerFailure(new Error("Invalid layer data."));
        return;
      }
      for (const listener of this.layerListeners) listener(message);
      return;
    }

    if (message.t === "debug.traffic.data") {
      if (!this.worldReady) return;
      for (const listener of this.trafficDebugListeners) listener(message);
      return;
    }

    if (message.t === "worker.event") {
      if (!this.worldReady) return;
      for (const listener of this.workerEventListeners) listener(message);
      return;
    }

    if (message.t === "vehicles.frame") {
      if (!this.worldReady) return;
      if (
        !Number.isSafeInteger(message.tick) ||
        !Number.isSafeInteger(message.count) ||
        message.count < 0 ||
        message.count > GAME_CONSTANTS.traffic.defaultAgentCapacity ||
        !(message.buffer instanceof ArrayBuffer) ||
        message.buffer.byteLength !==
          message.count *
            GAME_CONSTANTS.traffic.vehicleFrameComponents *
            Float64Array.BYTES_PER_ELEMENT ||
        !(message.vehicleIds instanceof BigUint64Array) ||
        message.vehicleIds.length !== message.count
      ) {
        this.handleWorkerFailure(new Error("Invalid vehicle frame."));
        return;
      }
      for (const listener of this.vehicleFrameListeners) listener(message);
      return;
    }

    if (message.t === "debug.markers.data") {
      if (!this.worldReady || message.worldId !== this.currentWorldId) return;
      if (
        !Array.isArray(message.tripMarkers) ||
        message.tripMarkers.length >
          GAME_CONSTANTS.worldFormat.maxTripMarkers ||
        message.tripMarkers.some(
          (marker) =>
            !Number.isSafeInteger(marker.x) ||
            !Number.isSafeInteger(marker.z) ||
            !["home", "work", "shop", "depot"].includes(marker.kind) ||
            !Number.isSafeInteger(marker.size) ||
            marker.size < GAME_CONSTANTS.worldFormat.minTripMarkerSize ||
            marker.size > GAME_CONSTANTS.worldFormat.maxTripMarkerSize,
        )
      ) {
        this.handleWorkerFailure(new Error("Invalid trip marker data."));
        return;
      }
      this.tripMarkers = message.tripMarkers;
      for (const listener of this.markerListeners)
        listener(message.tripMarkers);
      return;
    }

    console.warn(`Unhandled simulation worker message: ${message.t}`);
  }

  private handleWorkerError(message: ErrorMessage): void {
    const detail = `${message.code}: ${message.message}`;
    const error = new SimulationError(
      message.code,
      message.code === "WASM_PANIC" && this.currentWorldId !== undefined
        ? `${detail}; session world state was lost and cannot be restored.`
        : detail,
      message.reason,
    );
    const wasReady = this.ready;
    if (message.requestId !== undefined) {
      const pending = this.pending.get(message.requestId);
      if (pending?.kind === "intersection") {
        this.pending.delete(message.requestId);
        pending.reject(error);
        if (
          message.reason?.code === "not_an_intersection" ||
          message.code === "CHUNK_OUTSIDE_WORLD"
        ) {
          return;
        }
      }
    }
    console.error(error);
    const pendingWorld = this.pendingWorld;
    if (
      message.code === "WORLD_INIT_FAILED" &&
      pendingWorld &&
      pendingWorld.id === message.worldId
    ) {
      pendingWorld.reject(error);
      this.pendingWorld = undefined;
    }
    if (message.code === "WASM_PANIC") {
      this.worldReady = false;
      this.setHistoryState(undefined);
      this.pendingWorld?.reject(error);
      this.pendingWorld = undefined;
    } else if (message.code === "WORLD_NOT_READY") {
      this.worldReady = false;
      this.setHistoryState(undefined);
    }
    for (const listener of this.errorListeners) listener(error);
    if (!this.ready) {
      this.rejectReady?.(error);
      this.rejectReady = undefined;
      this.resolveReady = undefined;
    }
    this.rejectOutstanding(error);

    if (message.code === "WASM_PANIC") {
      if (wasReady) {
        this.restartWorker();
      } else {
        this.worker?.terminate();
        this.worker = undefined;
      }
    }
  }

  private handleWorkerFailure(error: Error): void {
    console.error("Simulation worker failed.", error);
    const failure = new SimulationError(
      "WORKER_FAILURE",
      this.currentWorldId === undefined
        ? `Simulation worker failed: ${error.message}`
        : `Simulation worker failed; session world state was lost: ${error.message}`,
    );
    this.worldReady = false;
    this.setHistoryState(undefined);
    for (const listener of this.errorListeners) listener(failure);
    this.pendingWorld?.reject(failure);
    this.pendingWorld = undefined;
    if (!this.ready) {
      this.rejectReady?.(failure);
      this.rejectReady = undefined;
      this.resolveReady = undefined;
    }
    this.rejectOutstanding(failure);
    this.worker?.terminate();
    this.worker = undefined;
    this.ready = false;
  }

  private restartWorker(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.startWorker();
  }

  private setHistoryState(history: HistoryState | undefined): void {
    this.history = history;
    for (const listener of this.historyListeners) listener(history);
  }

  private rejectOutstanding(error: Error): void {
    for (const request of this.pending.values()) {
      request.reject(error);
    }
    this.pending.clear();
  }

  private getWorker(): WorkerPort {
    if (this.disposed || !this.worker || !this.ready) {
      throw new Error("Simulation worker is not ready.");
    }
    return this.worker;
  }

  private postMessage(
    worker: WorkerPort,
    message: MainToSimWorkerMessage,
    requestId: number,
    transfer: Transferable[] = [],
  ): void {
    try {
      worker.postMessage(message, transfer);
    } catch (error) {
      this.pending.delete(requestId);
      const workerError = asError(error);
      throw workerError;
    }
  }
}
