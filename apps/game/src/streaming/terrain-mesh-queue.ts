/** TerrainMeshQueue: prioritizes chunk mesh builds in the worker and applies the results. */
import { GAME_CONSTANTS, MENU_PLANET, type WorldBounds } from "@vgdev/shared";
import type { CameraFootprint } from "./chunk-plan";
import type { TerrainGeometry } from "./terrain-geometry";
import type { WaterGeometry } from "./water-geometry";
import type { ChunkTerrainTexture } from "../render/terrain-texture";
import type {
  MeshRequest,
  MeshResponse,
  TerrainTextureConfig,
} from "./mesh-protocol";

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
  set(
    cx: number,
    cz: number,
    geometry: TerrainGeometry,
    water: WaterGeometry,
    texture?: ChunkTerrainTexture,
  ): void;
  remove(cx: number, cz: number): void;
  updateCamera?(camera: CameraFootprint): void;
  clearLoadingCoverage?(): void;
  dispose?(): void;
}

interface Entry {
  cx: number;
  cz: number;
  revision: number;
  render: boolean;
  rendered: boolean;
}

interface Job {
  id: number;
  entry: Entry;
  revision: number;
  startedAt?: number;
}

interface MeshPerformance {
  completed: number;
  discarded: number;
  workerMs: number;
  workerMaxMs: number;
  textureMs: number;
  textureMaxMs: number;
  applyMs: number;
  applyMaxMs: number;
}

function emptyPerformance(): MeshPerformance {
  return {
    completed: 0,
    discarded: 0,
    workerMs: 0,
    workerMaxMs: 0,
    textureMs: 0,
    textureMaxMs: 0,
    applyMs: 0,
    applyMaxMs: 0,
  };
}

const key = (cx: number, cz: number) => `${cx},${cz}`;
const haloRings = Math.ceil(
  (GAME_CONSTANTS.water.depthSearchRadiusTiles +
    GAME_CONSTANTS.water.renderHaloTiles) /
    GAME_CONSTANTS.grid.tilesPerChunkEdge,
);

export class TerrainMeshQueue {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Set<Entry>();
  private active: Job | undefined;
  private nextId = 0;
  private disposed = false;
  private recording = false;
  private performance = emptyPerformance();
  /** Totals since the last `takeLoadTotals`, kept regardless of recording. */
  private loadTotals = emptyPerformance();
  private eager = false;
  private appliedMs = 0;
  private deferred?: {
    job: Job;
    message: Extract<MeshResponse, { t: "mesh" }>;
  };
  private lastCamera: CameraFootprint | undefined;

  constructor(
    private readonly target: MeshTarget,
    private readonly onError: (error: Error) => void,
    private readonly bounds: WorldBounds,
    private readonly worker: MeshWorkerPort = new Worker(
      new URL("./mesh-worker.ts", import.meta.url),
      { type: "module", name: "mesh-worker" },
    ),
    seaLevelSteps?: number,
    terrainTexture?: TerrainTextureConfig,
  ) {
    worker.addEventListener("message", (event) => this.receive(event.data));
    worker.addEventListener("error", (event) =>
      this.fail(new Error(event.message)),
    );
    worker.addEventListener("messageerror", () =>
      this.fail(new Error("Mesh worker sent an unreadable message.")),
    );
    worker.postMessage({
      t: "configure",
      bounds,
      seaLevelSteps,
      terrainTexture,
    });
  }

  setChunk(
    cx: number,
    cz: number,
    buffer: ArrayBuffer,
    render: boolean,
    buildingMask: ArrayBuffer,
  ): void {
    this.assertActive();
    const id = key(cx, cz);
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { cx, cz, revision: 0, render, rendered: false };
      this.entries.set(id, entry);
    } else if (entry.render !== render) {
      this.setRenderable(cx, cz, render);
    }
    this.worker.postMessage({ t: "store", cx, cz, buffer, buildingMask }, [
      buffer,
      buildingMask,
    ]);
    this.schedule(entry);
    this.scheduleNeighbors(cx, cz);
  }

  setRenderable(cx: number, cz: number, render: boolean): void {
    this.assertActive();
    const entry = this.entries.get(key(cx, cz));
    if (!entry) throw new Error(`Terrain chunk ${cx},${cz} is not queued.`);
    if (entry.render === render) return;
    entry.render = render;
    entry.revision++;
    if (render) {
      this.pending.add(entry);
    } else {
      this.pending.delete(entry);
      if (entry.rendered) {
        this.target.remove(cx, cz);
        entry.rendered = false;
      }
    }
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
    this.lastCamera = camera;
    this.target.updateCamera?.(camera);
    this.appliedMs = 0;
    if (this.deferred) {
      const { job, message } = this.deferred;
      this.deferred = undefined;
      this.apply(job, message);
      if (this.disposed || !this.eager) return;
    }
    this.dispatch(camera);
  }

  /**
   * While eager (loading screen), the next job starts as soon as the previous one
   * returns instead of on the next frame.
   */
  setEager(eager: boolean): void {
    this.eager = eager;
  }

  takeLoadTotals(): MeshPerformance {
    const result = this.loadTotals;
    this.loadTotals = emptyPerformance();
    return result;
  }

  private dispatch(camera: CameraFootprint): void {
    if (this.active || this.pending.size === 0) return;
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    const distance = (entry: Entry) =>
      (entry.cx * size + size / 2 - camera.x) ** 2 +
      (entry.cz * size + size / 2 - camera.z) ** 2;
    const next = [...this.pending]
      .filter((entry) => this.hasHalo(entry))
      .sort(
        (a, b) => distance(a) - distance(b) || a.cz - b.cz || a.cx - b.cx,
      )[0];
    if (!next) return;
    this.pending.delete(next);
    const job: Job = {
      id: this.nextId++,
      entry: next,
      revision: next.revision,
      startedAt: performance.now(),
    };
    this.active = job;
    this.worker.postMessage({
      t: "build",
      cx: next.cx,
      cz: next.cz,
      requestId: job.id,
    });
  }

  isRendered(cx: number, cz: number): boolean {
    return this.entries.get(key(cx, cz))?.rendered === true;
  }

  setRecording(recording: boolean): void {
    if (this.recording === recording) return;
    this.recording = recording;
    this.performance = emptyPerformance();
  }

  takeDiagnostics(): MeshPerformance & { pending: number; active: boolean } {
    const result = {
      ...this.performance,
      pending: this.pending.size + Number(Boolean(this.deferred)),
      active: Boolean(this.active),
    };
    this.performance = emptyPerformance();
    return result;
  }

  isIdle(): boolean {
    return (
      !this.disposed &&
      !this.active &&
      !this.deferred &&
      this.pending.size === 0 &&
      this.entries.size > 0 &&
      [...this.entries.values()].every(
        (entry) => !entry.render || entry.rendered,
      )
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.worker.terminate();
    for (const entry of this.entries.values()) {
      if (entry.rendered) this.target.remove(entry.cx, entry.cz);
    }
    this.target.dispose?.();
    this.entries.clear();
    this.pending.clear();
    this.deferred = undefined;
    this.active = undefined;
  }

  private schedule(entry: Entry): void {
    entry.revision++;
    if (entry.render) this.pending.add(entry);
  }

  private scheduleNeighbors(cx: number, cz: number): void {
    for (let dz = -haloRings; dz <= haloRings; dz++) {
      for (let dx = -haloRings; dx <= haloRings; dx++) {
        if (dx === 0 && dz === 0) continue;
        const entry = this.entries.get(key(cx + dx, cz + dz));
        if (entry) this.schedule(entry);
      }
    }
  }

  private hasHalo(entry: Entry): boolean {
    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    for (let dz = -haloRings; dz <= haloRings; dz++) {
      for (let dx = -haloRings; dx <= haloRings; dx++) {
        const cx = entry.cx + dx;
        const cz = entry.cz + dz;
        const inside =
          cx * side <= this.bounds.maxX &&
          (cx + 1) * side > this.bounds.minX &&
          cz * side <= this.bounds.maxZ &&
          (cz + 1) * side > this.bounds.minZ;
        if (inside && !this.entries.has(key(cx, cz))) return false;
      }
    }
    return true;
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
    const totals = this.recording
      ? [this.performance, this.loadTotals]
      : [this.loadTotals];
    if (job.startedAt !== undefined) {
      const elapsed = performance.now() - job.startedAt;
      for (const total of totals) {
        total.textureMs += message.textureMs ?? 0;
        total.textureMaxMs = Math.max(
          total.textureMaxMs,
          message.textureMs ?? 0,
        );
        total.workerMs += elapsed;
        total.workerMaxMs = Math.max(total.workerMaxMs, elapsed);
      }
    }
    // Hold at most one result; stop issuing builds until the next frame.
    if (this.eager && this.appliedMs >= MENU_PLANET.meshApplyBudgetMs) {
      this.deferred = { job, message };
      return;
    }
    this.apply(job, message);
  }

  private apply(job: Job, message: Extract<MeshResponse, { t: "mesh" }>): void {
    const totals = this.recording
      ? [this.performance, this.loadTotals]
      : [this.loadTotals];
    const entry = this.entries.get(key(job.entry.cx, job.entry.cz));
    const current = entry === job.entry && entry.revision === job.revision;
    // The worker builds the next chunk while this one is applied.
    if (this.eager && this.lastCamera) this.dispatch(this.lastCamera);
    if (current && entry) {
      try {
        const startedAt = performance.now();
        this.target.set(
          entry.cx,
          entry.cz,
          message.geometry,
          message.water,
          message.texture,
        );
        const elapsed = performance.now() - startedAt;
        this.appliedMs += elapsed;
        for (const total of totals) {
          total.completed++;
          total.applyMs += elapsed;
          total.applyMaxMs = Math.max(total.applyMaxMs, elapsed);
        }
        entry.rendered = true;
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
    } else {
      for (const total of totals) total.discarded++;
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
