import init, {
  coreVersion,
  FlatWorld,
  editChunk,
  echoBuffer,
} from "../../../../packages/sim-core/pkg/sim_core.js";
import type {
  ErrorMessage,
  WorkerReadyMessage,
  WorkerToMainMessage,
  WorldBounds,
} from "@vgdev/shared";
import { GAME_CONSTANTS } from "@vgdev/shared";

type WorkerScope = typeof globalThis & {
  close(): void;
  postMessage(message: WorkerToMainMessage, transfer?: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
};

const workerScope = globalThis as WorkerScope;

let world: FlatWorld | undefined;
let worldBounds: WorldBounds | undefined;
let activeWorldId: number | undefined;
const residentChunks = new Set<string>();
type ChunkChange = { key: string; before: Uint8Array; after: Uint8Array };
const undoStack: ChunkChange[][] = [];
const redoStack: ChunkChange[][] = [];

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class ChunkSourceError extends Error {}

function getChunk(world: FlatWorld, cx: number, cz: number): Uint8Array {
  try {
    return world.getChunk(cx, cz);
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) throw error;
    throw new ChunkSourceError(getErrorMessage(error));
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

function postError(message: ErrorMessage): void {
  workerScope.postMessage(message);
}

function postChangedChunks(keys: readonly string[]): void {
  for (const key of keys) {
    const [cx, cz] = key.split(",").map(Number);
    if (!world || activeWorldId === undefined)
      throw new Error("World is not initialized.");
    const buffer = new Uint8Array(getChunk(world, cx, cz));
    workerScope.postMessage(
      {
        t: "chunk.data",
        worldId: activeWorldId,
        cx,
        cz,
        kinds: ["terrain"],
        buffers: [buffer.buffer],
      },
      [buffer.buffer],
    );
    if (!residentChunks.has(key)) world.releaseChunk(cx, cz);
  }
  if (keys.length > 0) {
    if (activeWorldId === undefined)
      throw new Error("World is not initialized.");
    workerScope.postMessage({
      t: "world.delta",
      worldId: activeWorldId,
      chunks: keys.map((key) => {
        const [cx, cz] = key.split(",").map(Number);
        return [cx, cz, ["terrain"]];
      }),
    });
  }
}

function getWasmErrorCode(error: unknown): ErrorMessage["code"] {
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
  void handleMessage(event.data).catch((error: unknown) => {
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
  });
});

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
    const bounds = input.bounds;
    const limit = 2 ** (GAME_CONSTANTS.coordinates.tileCoordinateBits - 1);
    if (
      typeof input.worldId !== "number" ||
      !Number.isSafeInteger(input.worldId) ||
      input.worldId < 0 ||
      (activeWorldId !== undefined && input.worldId <= activeWorldId) ||
      !isRecord(input.source) ||
      input.source.kind !== "flat" ||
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
    let nextWorld: FlatWorld;
    try {
      nextWorld = new FlatWorld(
        bounds.minX,
        bounds.minZ,
        bounds.maxX,
        bounds.maxZ,
      );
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
    worldBounds = {
      minX: bounds.minX,
      minZ: bounds.minZ,
      maxX: bounds.maxX,
      maxZ: bounds.maxZ,
    };
    activeWorldId = input.worldId;
    residentChunks.clear();
    undoStack.length = 0;
    redoStack.length = 0;
    workerScope.postMessage({ t: "world.ready", worldId: activeWorldId });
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
    !worldBounds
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
      for (const [cx, cz] of input.list) {
        const key = `${cx},${cz}`;
        const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
        if (
          cx * side > worldBounds.maxX ||
          (cx + 1) * side - 1 < worldBounds.minX ||
          cz * side > worldBounds.maxZ ||
          (cz + 1) * side - 1 < worldBounds.minZ
        ) {
          postError({
            t: "error",
            code: "CHUNK_OUTSIDE_WORLD",
            message: `Chunk (${cx}, ${cz}) is outside the world.`,
            worldId: activeWorldId,
          });
          continue;
        }
        const buffer = new Uint8Array(getChunk(world, cx, cz));
        residentChunks.add(key);
        workerScope.postMessage(
          {
            t: "chunk.data",
            worldId: activeWorldId,
            cx,
            cz,
            kinds: ["terrain"],
            buffers: [buffer.buffer],
          },
          [buffer.buffer],
        );
      }
    } else {
      for (const [cx, cz] of input.list) {
        const key = `${cx},${cz}`;
        residentChunks.delete(key);
        world.releaseChunk(cx, cz);
      }
    }
    return;
  }
  if (input.t === "origin.set") {
    if (
      !Array.isArray(input.chunk) ||
      input.chunk.length !== 2 ||
      !input.chunk.every(
        (value: unknown) =>
          typeof value === "number" && Number.isSafeInteger(value),
      )
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid origin chunk.",
        worldId: activeWorldId,
      });
    }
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
      minX < worldBounds.minX ||
      maxX > worldBounds.maxX ||
      minZ < worldBounds.minZ ||
      maxZ > worldBounds.maxZ
    ) {
      postError({
        t: "error",
        code: "CHUNK_OUTSIDE_WORLD",
        message: "Terrain edit area is outside the world.",
        worldId: activeWorldId,
      });
      return;
    }
    const changes: ChunkChange[] = [];
    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const minChunkX = Math.floor(minX / side);
    const maxChunkX = Math.floor(maxX / side);
    const minChunkZ = Math.floor(minZ / side);
    const maxChunkZ = Math.floor(maxZ / side);
    const count = (maxChunkX - minChunkX + 1) * (maxChunkZ - minChunkZ + 1);
    const requested: {
      key: string;
      cx: number;
      cz: number;
      encoded: Uint8Array;
    }[] = [];
    if (count <= residentChunks.size) {
      for (let cz = minChunkZ; cz <= maxChunkZ; cz++) {
        for (let cx = minChunkX; cx <= maxChunkX; cx++) {
          const key = `${cx},${cz}`;
          if (residentChunks.has(key))
            requested.push({ key, cx, cz, encoded: getChunk(world, cx, cz) });
        }
      }
    }
    if (requested.length !== count) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "All chunks in the terrain edit area must be resident.",
        worldId: activeWorldId,
      });
      return;
    }
    for (const { key, cx, cz, encoded } of requested) {
      const localMinX = Math.max(0, minX - cx * side);
      const localMinZ = Math.max(0, minZ - cz * side);
      const localMaxX = Math.min(side - 1, maxX - cx * side);
      const localMaxZ = Math.min(side - 1, maxZ - cz * side);
      if (localMinX <= localMaxX && localMinZ <= localMaxZ) {
        let result: Uint8Array;
        try {
          result = editChunk(
            encoded,
            operations[String(input.op)],
            localMinX,
            localMinZ,
            localMaxX,
            localMaxZ,
            input.amount,
            input.sharp,
            input.amount,
          );
        } catch (error) {
          const code =
            error instanceof WebAssembly.RuntimeError
              ? "WASM_PANIC"
              : "UNSUPPORTED_MESSAGE";
          postError({
            t: "error",
            code,
            message: getErrorMessage(error),
            worldId: activeWorldId,
          });
          if (code === "WASM_PANIC") workerScope.close();
          return;
        }
        changes.push({ key, before: encoded, after: result });
      }
    }
    if (changes.length > 0) {
      for (const change of changes) {
        const [cx, cz] = change.key.split(",").map(Number);
        world.putChunk(cx, cz, change.after);
      }
      undoStack.push(changes);
      redoStack.length = 0;
      postChangedChunks(changes.map((change) => change.key));
    }
    return;
  }

  if (input.t === "undo" || input.t === "redo") {
    const source = input.t === "undo" ? undoStack : redoStack;
    const target = input.t === "undo" ? redoStack : undoStack;
    const changes = source.pop();
    if (changes) {
      for (const change of changes) {
        const [cx, cz] = change.key.split(",").map(Number);
        world.putChunk(
          cx,
          cz,
          input.t === "undo" ? change.before : change.after,
        );
      }
      target.push(changes);
      postChangedChunks(changes.map((change) => change.key));
    }
    return;
  }

  postError({
    t: "error",
    code: "UNSUPPORTED_MESSAGE",
    message: `Worker command "${input.t}" is not implemented yet.`,
    worldId: activeWorldId,
  });
}
