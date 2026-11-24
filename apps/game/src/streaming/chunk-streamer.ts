import type { ChunkCoordinate, ChunkDataMessage } from "@vgdev/shared";
import { planChunks, type CameraFootprint, type ChunkZone } from "./chunk-plan";

interface ChunkEntry {
  zone: ChunkZone;
  state: "loading" | "meshed";
}

export interface ChunkTransport {
  want(list: readonly [number, number, number][]): void;
  release(list: readonly ChunkCoordinate[]): void;
}

export interface ChunkMeshes {
  add(cx: number, cz: number): void;
  remove(cx: number, cz: number): void;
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

  update(camera: CameraFootprint): void {
    const zones = planChunks(camera, this.mapTiles);
    const desired = new Set(zones.map(({ cx, cz }) => key(cx, cz)));
    const released: ChunkCoordinate[] = [];
    for (const [id, entry] of this.entries) {
      if (!desired.has(id)) {
        const { cx, cz } = entry.zone;
        if (entry.state === "meshed") {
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
    for (const zone of zones) {
      const id = key(zone.cx, zone.cz);
      const entry = this.entries.get(id);
      if (entry) {
        entry.zone = zone;
      } else {
        this.entries.set(id, { zone, state: "loading" });
        wanted.push([zone.cx, zone.cz, zone.visible ? 0 : 1]);
      }
    }
    if (wanted.length) {
      wanted.sort((a, b) => a[2] - b[2]);
      this.transport.want(wanted);
    }
  }

  receive(message: ChunkDataMessage): void {
    const entry = this.entries.get(key(message.cx, message.cz));
    if (!entry || entry.state !== "loading") {
      return;
    }
    this.meshes.add(message.cx, message.cz);
    entry.state = "meshed";
  }

  reconnect(): void {
    const wanted: [number, number, number][] = [];
    for (const entry of this.entries.values()) {
      wanted.push([entry.zone.cx, entry.zone.cz, entry.zone.visible ? 0 : 1]);
    }
    if (wanted.length) {
      wanted.sort((a, b) => a[2] - b[2]);
      this.transport.want(wanted);
    }
  }

  dispose(): void {
    const released: ChunkCoordinate[] = [];
    for (const entry of this.entries.values()) {
      const { cx, cz } = entry.zone;
      if (entry.state === "meshed") {
        this.meshes.remove(cx, cz);
      }
      released.push([cx, cz]);
    }
    this.entries.clear();
    if (released.length) {
      this.transport.release(released);
    }
  }
}
