import { GAME_CONSTANTS } from "@vgdev/shared";
import type { CameraFootprint } from "./chunk-plan";
import type { TerrainGeometry } from "./terrain-geometry";
import type { MeshRequest, MeshResponse } from "./mesh-protocol";

interface MeshWorkerPort {
  postMessage(message: MeshRequest, transfer?: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<MeshResponse>) => void,
  ): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  addEventListener(type: "messageerror", listener: () => void): void;
  terminate(): void;
}

interface MeshTarget {
  set(cx: number, cz: number, geometry: TerrainGeometry): void;
  remove(cx: number, cz: number): void;
}

interface Entry {
  cx: number;
  cz: number;
  revision: number;
  rendered: boolean;
}

interface Job {
  id: number;
  entry: Entry;
  revision: number;
}

const key = (cx: number, cz: number) => `${cx},${cz}`;
const neighbors = [
  [0, 1],
  [1, 0],
  [0, -1],
  [-1, 0],
] as const;

export class TerrainMeshQueue {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Set<Entry>();
  private active: Job | undefined;
  private nextId = 0;
  private disposed = false;

  constructor(
    private readonly target: MeshTarget,
    private readonly onError: (error: Error) => void,
    private readonly worker: MeshWorkerPort = new Worker(
      new URL("./mesh-worker.ts", import.meta.url),
      { type: "module", name: "mesh-worker" },
    ),
  ) {
    worker.addEventListener("message", (event) => this.receive(event.data));
    worker.addEventListener("error", (event) =>
      this.fail(new Error(event.message)),
    );
    worker.addEventListener("messageerror", () =>
      this.fail(new Error("Mesh worker sent an unreadable message.")),
    );
  }

  setChunk(cx: number, cz: number, buffer: ArrayBuffer): void {
    this.assertActive();
    const id = key(cx, cz);
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { cx, cz, revision: 0, rendered: false };
      this.entries.set(id, entry);
    }
    this.worker.postMessage({ t: "store", cx, cz, buffer }, [buffer]);
    this.schedule(entry);
    this.scheduleNeighbors(cx, cz);
  }

  remove(cx: number, cz: number): void {
    this.assertActive();
    const id = key(cx, cz);
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`Terrain chunk ${id} is not queued.`);
    this.entries.delete(id);
    this.pending.delete(entry);
    this.worker.postMessage({ t: "remove", cx, cz });
    if (entry.rendered) this.target.remove(cx, cz);
    this.scheduleNeighbors(cx, cz);
  }

  updateCamera(camera: CameraFootprint): void {
    this.assertActive();
    if (this.active || this.pending.size === 0) return;
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    const distance = (entry: Entry) =>
      (entry.cx * size + size / 2 - camera.x) ** 2 +
      (entry.cz * size + size / 2 - camera.z) ** 2;
    const next = [...this.pending].sort(
      (a, b) => distance(a) - distance(b) || a.cz - b.cz || a.cx - b.cx,
    )[0];
    this.pending.delete(next);
    const job = { id: this.nextId++, entry: next, revision: next.revision };
    this.active = job;
    this.worker.postMessage({
      t: "build",
      cx: next.cx,
      cz: next.cz,
      requestId: job.id,
    });
  }

  isIdle(): boolean {
    return (
      !this.disposed &&
      !this.active &&
      this.pending.size === 0 &&
      this.entries.size > 0 &&
      [...this.entries.values()].every((entry) => entry.rendered)
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.worker.terminate();
    for (const entry of this.entries.values()) {
      if (entry.rendered) this.target.remove(entry.cx, entry.cz);
    }
    this.entries.clear();
    this.pending.clear();
    this.active = undefined;
  }

  private schedule(entry: Entry): void {
    entry.revision++;
    this.pending.add(entry);
  }

  private scheduleNeighbors(cx: number, cz: number): void {
    for (const [dx, dz] of neighbors) {
      const entry = this.entries.get(key(cx + dx, cz + dz));
      if (entry) this.schedule(entry);
    }
  }

  private receive(message: MeshResponse): void {
    if (this.disposed) return;
    if (message.t === "error") {
      this.fail(new Error(`Mesh worker: ${message.message}`));
      return;
    }
    const job = this.active;
    if (!job || job.id !== message.requestId) {
      this.fail(new Error("Mesh worker returned an unexpected request."));
      return;
    }
    this.active = undefined;
    const entry = this.entries.get(key(job.entry.cx, job.entry.cz));
    if (entry === job.entry && entry.revision === job.revision) {
      try {
        this.target.set(entry.cx, entry.cz, message.geometry);
        entry.rendered = true;
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private fail(error: Error): void {
    if (this.disposed) return;
    this.dispose();
    this.onError(error);
  }

  private assertActive(): void {
    if (this.disposed) throw new Error("Mesh queue is disposed.");
  }
}
