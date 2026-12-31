/** Plans deterministic chunk requests and tracks the resident chunk window. */
// spec: 14#стриминг чанков
import {
  GAME_CONSTANTS,
  type ChunkCoordinate,
  type ChunkDataMessage,
} from "@vgdev/shared";
import {
  footprintDistance,
  limitZones,
  planChunks,
  preloadRingsFor,
  type CameraFootprint,
  type ChunkZone,
} from "./chunk-plan";

interface ChunkEntry {
  zone: ChunkZone;
  render: boolean;
  state: "loading" | "resident";
}

export interface ChunkTransport {
  want(list: readonly [number, number, number][]): void;
  release(list: readonly ChunkCoordinate[]): void;
}

export interface ChunkMeshes {
  setChunk(
    cx: number,
    cz: number,
    buffer: ArrayBuffer,
    render: boolean,
    buildingMask: ArrayBuffer,
  ): void;
  setRenderable(cx: number, cz: number, render: boolean): void;
  remove(cx: number, cz: number): void;
  updateCamera(camera: CameraFootprint): void;
  isRendered(cx: number, cz: number): boolean;
  isIdle(): boolean;
  dispose(): void;
}

function key(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

export class ChunkStreamer {
  private readonly entries = new Map<string, ChunkEntry>();

  constructor(
    private readonly mapTiles: number,
    private readonly transport: ChunkTransport,
    private readonly meshes: ChunkMeshes,
  ) {}

  update(camera: CameraFootprint, preload = true): void {
    const rings = preload ? preloadRingsFor(camera.height) : 0;
    const zones = limitZones(planChunks(camera, this.mapTiles, rings), camera);
    const desired = new Map<string, { zone: ChunkZone; render: boolean }>();
    for (const zone of zones)
      desired.set(key(zone.cx, zone.cz), { zone, render: true });
    // Rendered chunks survive a little past the preload zone, so panning back
    // and forth across its edge does not rebuild them; nearest ones first while
    // the rendered-chunk cap allows.
    const retained = (
      preload
        ? planChunks(
            camera,
            this.mapTiles,
            rings + GAME_CONSTANTS.streaming.unloadHysteresisChunkRings,
          )
        : []
    )
      .filter((zone) => {
        const id = key(zone.cx, zone.cz);
        return !desired.has(id) && this.entries.get(id)?.render;
      })
      .map((zone) => ({ zone, d: footprintDistance(camera, zone.cx, zone.cz) }))
      .sort(
        (a, b) => a.d - b.d || a.zone.cz - b.zone.cz || a.zone.cx - b.zone.cx,
      );
    for (const { zone } of retained) {
      if (desired.size >= GAME_CONSTANTS.streaming.maxRenderedChunks) break;
      desired.set(key(zone.cx, zone.cz), { zone, render: true });
    }
    const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
    const halfChunks =
      this.mapTiles / side / 2 + GAME_CONSTANTS.mapGenerator.fogRingChunks;
    const haloRings = Math.ceil(
      (GAME_CONSTANTS.water.depthSearchRadiusTiles +
        GAME_CONSTANTS.water.renderHaloTiles) /
        side,
    );
    for (const { zone } of [...desired.values()]) {
      const { cx, cz } = zone;
      for (let dz = -haloRings; dz <= haloRings; dz++) {
        for (let dx = -haloRings; dx <= haloRings; dx++) {
          const x = cx + dx;
          const z = cz + dz;
          if (
            x < -halfChunks ||
            x >= halfChunks ||
            z < -halfChunks ||
            z >= halfChunks
          )
            continue;
          const id = key(x, z);
          if (!desired.has(id)) {
            desired.set(id, {
              zone: { cx: x, cz: z, visible: false },
              render: false,
            });
          }
        }
      }
    }
    const released: ChunkCoordinate[] = [];
    for (const [id, entry] of this.entries) {
      if (!desired.has(id)) {
        const { cx, cz } = entry.zone;
        if (entry.state === "resident") {
          this.meshes.remove(cx, cz);
        }
        released.push([cx, cz]);
        this.entries.delete(id);
      }
    }
    if (released.length) {
      this.transport.release(released);
    }

    const wanted: [number, number, number][] = [];
    for (const { zone, render } of desired.values()) {
      const id = key(zone.cx, zone.cz);
      const entry = this.entries.get(id);
      if (entry) {
        entry.zone = zone;
        if (entry.render !== render && entry.state === "resident") {
          this.meshes.setRenderable(zone.cx, zone.cz, render);
        }
        entry.render = render;
      } else {
        this.entries.set(id, { zone, render, state: "loading" });
        wanted.push([
          zone.cx,
          zone.cz,
          zone.visible
            ? GAME_CONSTANTS.streaming.chunkPriorityVisible
            : render
              ? GAME_CONSTANTS.streaming.chunkPriorityPreload
              : GAME_CONSTANTS.streaming.chunkPriorityBackground,
        ]);
      }
    }
    if (wanted.length) {
      wanted.sort((a, b) => a[2] - b[2]);
      this.transport.want(wanted);
    }
    this.meshes.updateCamera(camera);
  }

  hasChunk(cx: number, cz: number): boolean {
    return this.entries.has(key(cx, cz));
  }

  get diagnostics(): {
    loading: number;
    resident: number;
    visible: number;
    render: number;
  } {
    let loading = 0;
    let resident = 0;
    let visible = 0;
    let render = 0;
    for (const entry of this.entries.values()) {
      if (entry.state === "loading") loading++;
      else resident++;
      if (entry.zone.visible) visible++;
      if (entry.render) render++;
    }
    return { loading, resident, visible, render };
  }

  receive(message: ChunkDataMessage): void {
    const entry = this.entries.get(key(message.cx, message.cz));
    if (!entry) {
      return;
    }
    if (message.buildingMaskError) {
      throw new Error(
        `Cannot build chunk ${message.cx},${message.cz}: ${message.buildingMaskError}.`,
      );
    }
    if (
      !Array.isArray(message.kinds) ||
      message.kinds.length === 0 ||
      message.kinds.some(
        (kind) =>
          kind !== "terrain" &&
          kind !== "roads" &&
          kind !== "buildings" &&
          kind !== "props" &&
          kind !== "zones",
      ) ||
      new Set(message.kinds).size !== message.kinds.length ||
      message.buffers.length !== 2 ||
      !(message.buffers[0] instanceof ArrayBuffer) ||
      !(message.buffers[1] instanceof ArrayBuffer) ||
      message.buffers[1].byteLength !==
        GAME_CONSTANTS.grid.tilesPerChunkEdge ** 2 / 8
    ) {
      throw new Error("Invalid terrain chunk data.");
    }
    // Zones are drawn by the info layer, so meshes do not change with them.
    if (entry.state === "resident" && message.kinds.join() === "zones") return;
    this.meshes.setChunk(
      message.cx,
      message.cz,
      message.buffers[0],
      entry.render,
      message.buffers[1],
    );
    entry.state = "resident";
  }

  reconnect(): void {
    const wanted: [number, number, number][] = [];
    for (const entry of this.entries.values()) {
      wanted.push([
        entry.zone.cx,
        entry.zone.cz,
        entry.zone.visible
          ? GAME_CONSTANTS.streaming.chunkPriorityVisible
          : entry.render
            ? GAME_CONSTANTS.streaming.chunkPriorityPreload
            : GAME_CONSTANTS.streaming.chunkPriorityBackground,
      ]);
    }
    if (wanted.length) {
      wanted.sort((a, b) => a[2] - b[2]);
      this.transport.want(wanted);
    }
  }

  getLoadingProgress(): { completed: number; total: number } {
    let total = this.entries.size;
    let completed = 0;
    for (const { state, render, zone } of this.entries.values()) {
      if (state === "resident") completed++;
      if (render) {
        total++;
        if (this.meshes.isRendered(zone.cx, zone.cz)) completed++;
      }
    }
    return { completed, total };
  }

  getStageProgress(visibleOnly = false): {
    chunks: { completed: number; total: number };
    meshes: { completed: number; total: number };
  } {
    let chunksCompleted = 0;
    let chunksTotal = 0;
    let meshesCompleted = 0;
    let meshesTotal = 0;
    for (const { state, render, zone } of this.entries.values()) {
      if (visibleOnly && !zone.visible) continue;
      chunksTotal++;
      if (state === "resident") chunksCompleted++;
      if (render) {
        meshesTotal++;
        if (this.meshes.isRendered(zone.cx, zone.cz)) meshesCompleted++;
      }
    }
    return {
      chunks: { completed: chunksCompleted, total: chunksTotal },
      meshes: { completed: meshesCompleted, total: meshesTotal },
    };
  }

  isVisibleReady(): boolean {
    let total = 0;
    for (const { state, zone } of this.entries.values()) {
      if (!zone.visible) continue;
      total++;
      if (state !== "resident" || !this.meshes.isRendered(zone.cx, zone.cz))
        return false;
    }
    return total > 0;
  }

  isReady(): boolean {
    return (
      this.entries.size > 0 &&
      [...this.entries.values()].every((entry) => entry.state === "resident") &&
      this.meshes.isIdle()
    );
  }

  dispose(): void {
    const released: ChunkCoordinate[] = [];
    for (const entry of this.entries.values()) {
      const { cx, cz } = entry.zone;
      released.push([cx, cz]);
    }
    this.entries.clear();
    if (released.length) {
      this.transport.release(released);
    }
    this.meshes.dispose();
  }
}
