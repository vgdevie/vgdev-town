export type ChunkCoordinate = readonly [cx: number, cz: number];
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
  | { t: "redo" };

export interface PingMessage {
  t: "system.ping";
  requestId: number;
}

export interface BufferTransferTestMessage {
  t: "system.transfer-test";
  requestId: number;
  buffer: ArrayBuffer;
}

export type MainToSimWorkerMessage =
  SimWorkerCommand | PingMessage | BufferTransferTestMessage;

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
  cx: number;
  cz: number;
  kinds: unknown;
  buffers: ArrayBuffer[];
}

export interface WorldDeltaMessage {
  t: "world.delta";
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
  code: "WASM_INIT_FAILED" | "WASM_PANIC" | "UNSUPPORTED_MESSAGE";
  message: string;
}

export type WorkerToMainMessage =
  | WorkerReadyMessage
  | PongMessage
  | BufferTransferResultMessage
  | ChunkDataMessage
  | WorldDeltaMessage
  | PreviewMessage
  | VehicleFrameMessage
  | ErrorMessage;

export type SimWorkerMessage = MainToSimWorkerMessage | WorkerToMainMessage;
