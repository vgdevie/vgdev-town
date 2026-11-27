export type ChunkCoordinate = readonly [cx: number, cz: number];
export interface SavedChunk {
  cx: number;
  cz: number;
  buffer: ArrayBuffer;
}
export type TileCoordinate = readonly [tx: number, tz: number];
export type QuarterTurn = 0 | 90 | 180 | 270;
export type TerrainEditOperation = "raise" | "lower" | "flatten" | "smooth";
export type TerrainEditArea =
  | { kind: "tile"; tile: TileCoordinate }
  | {
      kind: "area";
      min: TileCoordinate;
      max: TileCoordinate;
    };

export type SimWorkerCommand =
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
      t: "edge.override";
      tile: TileCoordinate;
      edge: unknown;
      wallType: string;
    }
  | {
      t: "road.build";
      path: readonly TileCoordinate[];
      profile: string;
      level: number;
      radius: number;
    }
  | { t: "road.remove"; tiles: readonly TileCoordinate[] }
  | {
      t: "template.place";
      id: string;
      origin: TileCoordinate;
      rotation: QuarterTurn;
    }
  | {
      t: "building.place";
      assetId: string;
      origin: TileCoordinate;
      rotation: QuarterTurn;
      terrace: unknown;
    }
  | { t: "sim.speed"; value: number }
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
  | { t: "undo" }
  | { t: "redo" }
  | { t: "world.export"; requestId: number };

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
  source:
    | { kind: "flat" }
    | {
        kind: "generated";
        seed: string;
        preset: string;
        seaLevelSteps: number;
        savedChunks?: readonly SavedChunk[];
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

export interface WorldReadyMessage {
  t: "world.ready";
  worldId: number;
}

export interface WorldExportMessage {
  t: "world.export-result";
  worldId: number;
  requestId: number;
  chunks: readonly SavedChunk[];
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
}

export interface WorldDeltaMessage {
  t: "world.delta";
  worldId: number;
  chunks: readonly [cx: number, cz: number, kinds: unknown][];
}

export interface PreviewMessage {
  t: "preview";
  result: unknown;
}

export interface VehicleFrameMessage {
  t: "vehicles.frame";
  tick: number;
  count: number;
  buffer: ArrayBuffer;
}

export interface ErrorMessage {
  t: "error";
  code:
    | "WASM_INIT_FAILED"
    | "WASM_PANIC"
    | "UNSUPPORTED_MESSAGE"
    | "WORLD_INIT_FAILED"
    | "WORLD_NOT_READY"
    | "CHUNK_OUTSIDE_WORLD"
    | "CHUNK_SOURCE_FAILED"
    | "WORKER_COMMAND_FAILED";
  message: string;
  worldId?: number;
}

export type WorkerToMainMessage =
  | WorkerReadyMessage
  | WorldReadyMessage
  | PongMessage
  | BufferTransferResultMessage
  | ChunkDataMessage
  | WorldDeltaMessage
  | PreviewMessage
  | VehicleFrameMessage
  | WorldExportMessage
  | ErrorMessage;

export type SimWorkerMessage = MainToSimWorkerMessage | WorkerToMainMessage;
