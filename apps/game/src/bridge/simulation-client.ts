import type {
  BufferTransferResultMessage,
  ChunkDataMessage,
  ErrorMessage,
  MainToSimWorkerMessage,
  PongMessage,
  WorkerToMainMessage,
  WorldDeltaMessage,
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
    };

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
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
  private readonly readyListeners = new Set<() => void>();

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

  onReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    return () => this.readyListeners.delete(listener);
  }

  isReady(): boolean {
    return this.ready && this.worker !== undefined && !this.disposed;
  }

  sendCommand(
    message: MainToSimWorkerMessage,
  ): void {
    this.getWorker().postMessage(message);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const error = new Error("Simulation client was disposed.");
    this.rejectOutstanding(error);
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

    if (message.t === "error") {
      this.handleWorkerError(message);
      return;
    }

    if (message.t === "chunk.data") {
      for (const listener of this.chunkListeners) {
        listener(message);
      }
      return;
    }

    if (message.t === "world.delta") {
      for (const listener of this.worldDeltaListeners) {
        listener(message);
      }
      return;
    }

    console.warn(`Unhandled simulation worker message: ${message.t}`);
  }

  private handleWorkerError(message: ErrorMessage): void {
    const error = new Error(`${message.code}: ${message.message}`);
    console.error(error);
    if (!this.ready) {
      this.rejectReady?.(error);
      this.rejectReady = undefined;
      this.resolveReady = undefined;
    }
    this.rejectOutstanding(error);

    if (message.code === "WASM_PANIC") {
      this.restartWorker();
    }
  }

  private handleWorkerFailure(error: Error): void {
    console.error("Simulation worker failed.", error);
    if (!this.ready) {
      this.rejectReady?.(error);
      this.rejectReady = undefined;
      this.resolveReady = undefined;
    }
    this.rejectOutstanding(error);
    this.worker?.terminate();
    this.worker = undefined;
    this.ready = false;
  }

  private restartWorker(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.startWorker();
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
