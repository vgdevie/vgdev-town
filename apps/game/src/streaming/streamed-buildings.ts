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
}

const key = (cx: number, cz: number) => `${cx},${cz}`;

export class StreamedBuildings {
  private readonly data = new Map<string, readonly PlacedBuildingInstance[]>();
  private readonly decoding = new Map<string, { cx: number; cz: number }>();
  private readonly shown = new Set<string>();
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
    this.data.delete(id);
    this.decoding.delete(id);
  }

  private show(cx: number, cz: number): void {
    const instances = this.data.get(key(cx, cz));
    if (!instances) return;
    this.shown.add(key(cx, cz));
    this.target.setChunk(cx, cz, instances);
  }
}
