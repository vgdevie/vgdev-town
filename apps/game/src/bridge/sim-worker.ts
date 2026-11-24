import init, {
  coreVersion,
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
        workerScope.postMessage({
          t: "chunk.data",
          cx,
          cz,
          kinds: [],
          buffers: [],
        });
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

  postError({
    t: "error",
    code: "UNSUPPORTED_MESSAGE",
    message: `Worker command "${input.t}" is not implemented yet.`,
  });
}
