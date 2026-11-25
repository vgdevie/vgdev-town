import init, {
  coreVersion,
  createFlatChunk,
  editChunk,
  echoBuffer,
} from "../../../../packages/sim-core/pkg/sim_core.js";
import type {
  ErrorMessage,
  WorkerReadyMessage,
  WorkerToMainMessage,
} from "@vgdev/shared";

type WorkerScope = typeof globalThis & {
  close(): void;
  postMessage(message: WorkerToMainMessage, transfer?: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
};

const workerScope = globalThis as WorkerScope;

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function postError(message: ErrorMessage): void {
  workerScope.postMessage(message);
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

  const chunks = new Map<string, Uint8Array>();
  const chunkHistory = new Map<
    string,
    { undo: Uint8Array[]; redo: Uint8Array[] }
  >();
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
  void handleMessage(event.data);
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
              typeof value === "number" && Number.isSafeInteger(value),
          ),
      )
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid chunk coordinate list.",
      });
      return;
    }
    if (input.t === "chunks.want") {
      for (const [cx, cz] of input.list) {
        const chunk = createFlatChunk().slice();
        const key = `${cx},${cz}`;
        const stored = chunks.get(key);
        const buffer = stored ?? chunk;
        if (!stored) {
          chunks.set(key, buffer);
        }
        workerScope.postMessage({
          t: "chunk.data",
          cx,
          cz,
          kinds: ["terrain"],
          buffers: [buffer.buffer],
        }, [buffer.buffer]);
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
      });
    }
    return;
  }

  if (input.t === "terrain.edit") {
    if (
      !["raise", "lower", "flatten", "smooth"].includes(String(input.op)) ||
      !isRecord(input.area) ||
      typeof input.amount !== "number" ||
      !Number.isSafeInteger(input.amount) ||
      typeof input.sharp !== "boolean"
    ) {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid terrain edit command.",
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
    if (area.kind === "tile" && Array.isArray(area.tile) && area.tile.length === 2) {
      [minX, maxX] = [Number(area.tile[0]), Number(area.tile[0])];
      [minZ, maxZ] = [Number(area.tile[1]), Number(area.tile[1])];
    } else if (
      area.kind === "area" &&
      Array.isArray(area.min) &&
      Array.isArray(area.max)
    ) {
      minX = Number(area.min[0]);
      minZ = Number(area.min[1]);
      maxX = Number(area.max[0]);
      maxZ = Number(area.max[1]);
    } else {
      postError({
        t: "error",
        code: "UNSUPPORTED_MESSAGE",
        message: "Invalid terrain edit area.",
      });
      return;
    }
    const changed = new Set<string>();
    for (const [key, encoded] of chunks) {
      const [cx, cz] = key.split(",").map(Number);
      const localMinX = Math.max(0, minX - cx * 16);
      const localMinZ = Math.max(0, minZ - cz * 16);
      const localMaxX = Math.min(15, maxX - cx * 16);
      const localMaxZ = Math.min(15, maxZ - cz * 16);
      if (localMinX <= localMaxX && localMinZ <= localMaxZ) {
        const history = chunkHistory.get(key) ?? { undo: [], redo: [] };
        history.undo.push(encoded.slice());
        history.redo.length = 0;
        const result = editChunk(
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
        chunks.set(key, result);
        chunkHistory.set(key, history);
        changed.add(key);
      }
    }
    for (const key of changed) {
      const [cx, cz] = key.split(",").map(Number);
      const buffer = chunks.get(key);
      if (buffer) {
        workerScope.postMessage({
          t: "chunk.data",
          cx,
          cz,
          kinds: ["terrain"],
          buffers: [buffer.buffer],
        }, [buffer.buffer]);
      }
    }
    if (changed.size > 0) {
      workerScope.postMessage({
        t: "world.delta",
        chunks: [...changed].map((key) => {
          const [cx, cz] = key.split(",").map(Number);
          return [cx, cz, ["terrain"]];
        }),
      });
    }
    return;
  }

  if (input.t === "undo" || input.t === "redo") {
    const changed = new Set<string>();
    for (const [key, history] of chunkHistory) {
      const source = input.t === "undo" ? history.undo : history.redo;
      const target = input.t === "undo" ? history.redo : history.undo;
      const encoded = source.pop();
      if (!encoded) {
        continue;
      }
      const current = chunks.get(key);
      if (current) {
        target.push(current.slice());
      }
      chunks.set(key, encoded);
      changed.add(key);
    }
    for (const key of changed) {
      const [cx, cz] = key.split(",").map(Number);
      const buffer = chunks.get(key);
      if (buffer) {
        workerScope.postMessage({
          t: "chunk.data",
          cx,
          cz,
          kinds: ["terrain"],
          buffers: [buffer.buffer],
        }, [buffer.buffer]);
      }
    }
    if (changed.size > 0) {
      workerScope.postMessage({
        t: "world.delta",
        chunks: [...changed].map((key) => {
          const [cx, cz] = key.split(",").map(Number);
          return [cx, cz, ["terrain"]];
        }),
      });
    }
    return;
  }

  postError({
    t: "error",
    code: "UNSUPPORTED_MESSAGE",
    message: `Worker command "${input.t}" is not implemented yet.`,
  });
}
