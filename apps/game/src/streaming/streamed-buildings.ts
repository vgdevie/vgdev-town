/** Shows decoded buildings only for chunks whose terrain the streamer renders. */
// spec: 14#зоны вокруг камеры
import type { PlacedBuildingInstance } from "./chunk-buildings";

export interface BuildingChunkTarget {
  setChunk(
    cx: number,
    cz: number,
    instances: readonly PlacedBuildingInstance[],
  ): void;
  removeChunk(cx: number, cz: number): void;
  /** Buildings that appeared in a chunk already known. */
  construct?(instances: readonly PlacedBuildingInstance[]): void;
  /** Buildings that are gone: demolished or unloaded with their chunk. */
  forget?(instances: readonly PlacedBuildingInstance[]): void;
}

const key = (cx: number, cz: number) => `${cx},${cz}`;

/** Same lot, model and facing mean the same building across chunk updates. */
export const buildingIdentity = (instance: PlacedBuildingInstance): string =>
  `${instance.originX},${instance.originZ},${instance.assetId},${instance.rotation}`;

export class StreamedBuildings {
  private readonly data = new Map<string, readonly PlacedBuildingInstance[]>();
  private readonly decoding = new Map<string, { cx: number; cz: number }>();
  private readonly shown = new Set<string>();
  instancesAt(cx: number, cz: number) {
    return this.data.get(key(cx, cz));
  }

  get decodingVisible(): boolean {
    for (const { cx, cz } of this.decoding.values()) {
      if (this.isRendered(cx, cz)) return true;
    }
    return false;
  }

  constructor(
    private readonly target: BuildingChunkTarget,
    private readonly isTracked: (cx: number, cz: number) => boolean,
    private readonly isRendered: (cx: number, cz: number) => boolean,
    private readonly onError: (error: Error) => void,
  ) {}

  /** Chunk data arrived; mini-map scans and other untracked chunks are ignored. */
  receive(
    cx: number,
    cz: number,
    decoded: Promise<readonly PlacedBuildingInstance[]>,
  ): void {
    const id = key(cx, cz);
    if (!this.isTracked(cx, cz)) {
      void decoded.catch(() => undefined);
      return;
    }
    const version = { cx, cz };
    this.decoding.set(id, version);
    decoded.then(
      (instances) => {
        if (this.decoding.get(id) !== version) return;
        this.decoding.delete(id);
        this.compare(this.data.get(id), instances);
        this.data.set(id, instances);
        if (this.isRendered(cx, cz) || this.shown.has(id)) this.show(cx, cz);
      },
      (error: unknown) => {
        if (this.decoding.get(id) !== version) return;
        this.decoding.delete(id);
        this.onError(error instanceof Error ? error : new Error(String(error)));
      },
    );
  }

  /** Chunk terrain was built; called again on every rebuild. */
  rendered(cx: number, cz: number): void {
    if (!this.shown.has(key(cx, cz))) this.show(cx, cz);
  }

  /** Chunk terrain was removed but its data may stay as a halo. */
  hidden(cx: number, cz: number): void {
    if (this.shown.delete(key(cx, cz))) this.target.removeChunk(cx, cz);
  }

  /** The streamer no longer tracks the chunk. */
  released(cx: number, cz: number): void {
    const id = key(cx, cz);
    this.hidden(cx, cz);
    const instances = this.data.get(id);
    if (instances) this.target.forget?.(instances);
    this.data.delete(id);
    this.decoding.delete(id);
  }

  /** The first data of a chunk holds existing buildings; only later ones are new. */
  private compare(
    previous: readonly PlacedBuildingInstance[] | undefined,
    next: readonly PlacedBuildingInstance[],
  ): void {
    if (!previous) return;
    const before = new Set(previous.map(buildingIdentity));
    const after = new Set(next.map(buildingIdentity));
    const removed = previous.filter((i) => !after.has(buildingIdentity(i)));
    const added = next.filter((i) => !before.has(buildingIdentity(i)));
    if (removed.length) this.target.forget?.(removed);
    if (added.length) this.target.construct?.(added);
  }

  private show(cx: number, cz: number): void {
    const instances = this.data.get(key(cx, cz));
    if (!instances) return;
    this.shown.add(key(cx, cz));
    this.target.setChunk(cx, cz, instances);
  }
}
