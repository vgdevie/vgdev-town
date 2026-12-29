/** Worker side of information layers: computes the subscribed layer and sends changes. */
// spec: 38#данные
import {
  GAME_CONSTANTS,
  type LayerChunkData,
  type LayerDataMessage,
} from "@vgdev/shared/worker-runtime";
import { infoLayer } from "../render/info-layers/registry";
import {
  debugBuildingValue,
  debugField,
  debugLines,
  type LayerLaneGraph,
} from "./info-layer-debug";

export interface LayerStreamHost {
  worldId(): number | undefined;
  /** Keys `cx,cz` of the chunks the client holds. */
  residentChunks(): Iterable<string>;
  buildings(
    cx: number,
    cz: number,
  ): Promise<readonly { originX: number; originZ: number }[]>;
  lanes(cx: number, cz: number): LayerLaneGraph;
  post(message: LayerDataMessage, transfer: Transferable[]): void;
  onError(error: unknown): void;
}

type ChannelName = "field" | "buildings" | "lines";
type SentChunk = Partial<Record<ChannelName, Uint8Array>>;

interface Subscription {
  layerId: string;
  requestId: number;
  version: number;
  sent: Map<string, SentChunk>;
  timer?: ReturnType<typeof setTimeout>;
}

function sameBytes(a: Uint8Array | undefined, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++)
    if (a[index] !== b[index]) return false;
  return true;
}

/** Nothing is computed while there is no subscription. */
export class LayerStream {
  private current: Subscription | undefined;
  private readonly buildingCache = new Map<
    string,
    readonly { originX: number; originZ: number }[]
  >();
  private readonly laneCache = new Map<string, LayerLaneGraph>();

  constructor(
    private readonly host: LayerStreamHost,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Replaces the subscription; `false` for an unknown layer. */
  subscribe(layerId: string, requestId: number): boolean {
    if (!infoLayer(layerId)) return false;
    this.unsubscribe();
    const subscription = { layerId, requestId, version: 0, sent: new Map() };
    this.current = subscription;
    this.schedule(subscription, 0);
    return true;
  }

  unsubscribe(): void {
    clearTimeout(this.current?.timer);
    this.current = undefined;
  }

  /** Forgets the subscription and the data of the previous world. */
  reset(): void {
    this.unsubscribe();
    this.buildingCache.clear();
    this.laneCache.clear();
  }

  /** The buildings or roads of a chunk changed or the chunk was released. */
  invalidate(cx: number, cz: number): void {
    const key = `${cx},${cz}`;
    this.buildingCache.delete(key);
    this.laneCache.delete(key);
  }

  private schedule(subscription: Subscription, delay: number): void {
    subscription.timer = setTimeout(() => {
      void this.send(subscription)
        .catch((error: unknown) => this.host.onError(error))
        .finally(() => {
          if (this.current === subscription)
            this.schedule(subscription, GAME_CONSTANTS.infoLayers.updateMs);
        });
    }, delay);
  }

  private async send(subscription: Subscription): Promise<void> {
    const layer = infoLayer(subscription.layerId)!;
    const worldId = this.host.worldId();
    if (worldId === undefined) return;
    const phase = Math.floor(
      this.now() / GAME_CONSTANTS.infoLayers.debugPhaseMs,
    );
    const wantsBuildings = layer.methods.some(
      (method) => method === "buildings" || method === "columns",
    );
    const keys = [...this.host.residentChunks()];
    const chunks: LayerChunkData[] = [];
    const transfer: Transferable[] = [];
    let total = 0;
    let count = 0;
    for (const key of keys) {
      const [cx, cz] = key.split(",").map(Number) as [number, number];
      const data: Partial<Record<ChannelName, Uint8Array<ArrayBuffer>>> = {};
      if (layer.methods.includes("field")) {
        const field = debugField(cx, cz, phase);
        data.field = field as Uint8Array<ArrayBuffer>;
        for (const value of field) {
          if (value === 0) continue;
          total += value;
          count++;
        }
      }
      if (wantsBuildings) {
        let buildings = this.buildingCache.get(key);
        if (!buildings) {
          buildings = await this.host.buildings(cx, cz);
          // A newer subscription or world took over while decoding.
          if (this.current !== subscription) return;
          this.buildingCache.set(key, buildings);
        }
        const values = new Int32Array(buildings.length * 3);
        buildings.forEach(({ originX, originZ }, index) => {
          const value = debugBuildingValue(originX, originZ, phase);
          values.set([originX, originZ, value], index * 3);
          if (value === 0) return;
          total += value;
          count++;
        });
        data.buildings = new Uint8Array(values.buffer);
      }
      if (layer.methods.includes("lines")) {
        let graph = this.laneCache.get(key);
        if (!graph) {
          graph = this.host.lanes(cx, cz);
          this.laneCache.set(key, graph);
        }
        data.lines = new Uint8Array(
          debugLines(graph, cx, cz, phase).buffer as ArrayBuffer,
        );
      }
      let previous = subscription.sent.get(key) as SentChunk | undefined;
      const message: LayerChunkData = { cx, cz };
      let changed = false;
      for (const name of ["field", "buildings", "lines"] as const) {
        const bytes = data[name];
        if (!bytes || sameBytes(previous?.[name], bytes)) continue;
        previous ??= {};
        previous[name] = bytes.slice();
        message[name] = bytes.buffer;
        transfer.push(bytes.buffer);
        changed = true;
      }
      if (!changed) continue;
      subscription.sent.set(key, previous!);
      chunks.push(message);
    }
    const resident = new Set(keys);
    const removed: [number, number][] = [];
    for (const key of subscription.sent.keys() as Iterable<string>) {
      if (resident.has(key)) continue;
      subscription.sent.delete(key);
      removed.push(key.split(",").map(Number) as [number, number]);
    }
    if (subscription.version > 0 && !chunks.length && !removed.length) return;
    this.host.post(
      {
        t: "layer.data",
        worldId,
        requestId: subscription.requestId,
        layerId: subscription.layerId,
        version: ++subscription.version,
        chunks,
        removed,
        summary: [count ? Math.round(total / count) : 0],
      },
      transfer,
    );
  }
}
