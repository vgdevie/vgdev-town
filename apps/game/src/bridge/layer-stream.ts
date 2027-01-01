/** Worker side of information layers: computes the subscribed layer and sends changes. */
// spec: 38#данные
import {
  GAME_CONSTANTS,
  type LayerChunkData,
  type LayerDataMessage,
} from "@vgdev/shared/worker-runtime";
import {
  infoLayer,
  VACANT_ZONES,
  ZONE_OCCUPIED_BIT,
} from "../render/info-layers/registry";
import {
  debugBuildingValue,
  debugField,
  debugLines,
  type LayerLaneGraph,
} from "./info-layer-debug";
import {
  trafficLines,
  trafficSummary,
  zoneSummary,
  type SegmentSpeed,
} from "./info-layer-data";

import {
  populationValue,
  populationSummary,
  type LayerPeople,
} from "./population-layer";
type Origin = readonly [number, number];

export interface LayerStreamHost {
  people?(cx: number, cz: number, source?: Origin): readonly LayerPeople[];
  city?(): Float64Array;
  worldId(): number | undefined;
  /** Keys `cx,cz` of the chunks the client holds. */
  residentChunks(): Iterable<string>;
  buildings(
    cx: number,
    cz: number,
  ): Promise<readonly { originX: number; originZ: number }[]>;
  lanes(cx: number, cz: number): LayerLaneGraph;
  /** Zone field of a chunk, see `zoneField`. */
  zones(cx: number, cz: number): Uint8Array;
  /** Chunks of the city that may hold zones, loaded or not. */
  zonedChunks(): Iterable<readonly [number, number]>;
  /** Road sections of the traffic; `undefined` before it runs. */
  congestion(): readonly SegmentSpeed[] | undefined;
  post(message: LayerDataMessage, transfer: Transferable[]): void;
  onError(error: unknown): void;
}

type ChannelName = "field" | "buildings" | "lines";
type SentChunk = Partial<Record<ChannelName, Uint8Array>>;

interface Subscription {
  source?: Origin;
  layerId: string;
  requestId: number;
  version: number;
  sent: Map<string, SentChunk>;
  summary?: string;
  postedAt: number;
  sending: boolean;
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
  private readonly zoneCache = new Map<string, Uint8Array>();
  private zoneTotals: [number, number] | undefined;

  constructor(
    private readonly host: LayerStreamHost,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Replaces the subscription; `false` for an unknown layer. */
  subscribe(layerId: string, requestId: number, source?: Origin): boolean {
    if (layerId !== VACANT_ZONES && !infoLayer(layerId)) return false;
    this.unsubscribe();
    const subscription: Subscription = {
      layerId,
      requestId,
      source,
      version: 0,
      sent: new Map(),
      postedAt: -Infinity,
      sending: false,
    };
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
    this.zoneCache.clear();
    this.zoneTotals = undefined;
  }

  /** Zones, buildings or roads of a chunk changed or the chunk was released. */
  invalidate(cx: number, cz: number): void {
    const key = `${cx},${cz}`;
    this.buildingCache.delete(key);
    this.laneCache.delete(key);
    this.zoneCache.delete(key);
    this.zoneTotals = undefined;
  }

  /** Sends the changes as soon as the update rate allows. */
  poke(): void {
    const subscription = this.current;
    if (!subscription || subscription.sending || !subscription.version) return;
    clearTimeout(subscription.timer);
    this.schedule(
      subscription,
      Math.max(
        0,
        subscription.postedAt + GAME_CONSTANTS.infoLayers.updateMs - this.now(),
      ),
    );
  }

  private schedule(subscription: Subscription, delay: number): void {
    subscription.timer = setTimeout(() => {
      subscription.sending = true;
      void this.send(subscription)
        .catch((error: unknown) => this.host.onError(error))
        .finally(() => {
          subscription.sending = false;
          if (this.current === subscription)
            this.schedule(subscription, GAME_CONSTANTS.infoLayers.updateMs);
        });
    }, delay);
  }

  private zoneData(cx: number, cz: number): Uint8Array {
    const key = `${cx},${cz}`;
    let field = this.zoneCache.get(key);
    if (!field) {
      field = this.host.zones(cx, cz);
      this.zoneCache.set(key, field);
    }
    return field;
  }

  private async send(subscription: Subscription): Promise<void> {
    const vacant = subscription.layerId === VACANT_ZONES;
    const layer = infoLayer(vacant ? "zones" : subscription.layerId)!;
    const worldId = this.host.worldId();
    if (worldId === undefined) return;
    const phase = Math.floor(
      this.now() / GAME_CONSTANTS.infoLayers.debugPhaseMs,
    );
    const wantsBuildings =
      !vacant &&
      layer.methods.some(
        (method) => method === "buildings" || method === "columns",
      );
    const keys = [...this.host.residentChunks()];
    const chunks: LayerChunkData[] = [];
    const transfer: Transferable[] = [];
    let total = 0;
    let count = 0;
    const congestion =
      layer.source === "traffic" ? this.host.congestion() : undefined;
    const speeds = new Map(
      congestion?.map(({ id, speedRatio }) => [id, speedRatio]),
    );
    for (const key of keys) {
      const [cx, cz] = key.split(",").map(Number) as [number, number];
      const data: Partial<Record<ChannelName, Uint8Array<ArrayBuffer>>> = {};
      if (layer.source === "zones") {
        data.field = this.zoneData(cx, cz).slice();
      } else if (layer.methods.includes("field")) {
        const field = debugField(cx, cz, phase);
        data.field = field as Uint8Array<ArrayBuffer>;
        for (const value of field) {
          if (value === 0) continue;
          total += value;
          count++;
        }
      }
      if (layer.source === "people") {
        const rows =
          this.host.people?.(
            cx,
            cz,
            layer.group === "services" ? subscription.source : undefined,
          ) ?? [];
        const values = new Int32Array(rows.length * 3);
        rows.forEach((row, i) =>
          values.set([...row.origin, populationValue(layer.id, row)], i * 3),
        );
        data.buildings = new Uint8Array(values.buffer);
      } else if (wantsBuildings) {
        let buildings = this.buildingCache.get(key);
        if (!buildings) {
          buildings = await this.host.buildings(cx, cz);
          // A newer subscription or world took over while decoding.
          if (this.current !== subscription) return;
          this.buildingCache.set(key, buildings);
        }
        const values = new Int32Array(buildings.length * 3);
        buildings.forEach(({ originX, originZ }, index) => {
          const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
          const value =
            layer.source === "zones"
              ? data.field![
                  (originZ - cz * side) * side + originX - cx * side
                ]! & ~ZONE_OCCUPIED_BIT
              : debugBuildingValue(originX, originZ, phase);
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
        const lines =
          layer.source === "traffic"
            ? trafficLines(graph, cx, cz, speeds)
            : debugLines(graph, cx, cz, phase);
        data.lines = new Uint8Array(lines.buffer as ArrayBuffer);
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
    let summary: number[];
    if (vacant) summary = [];
    else if (layer.source === "zones") {
      this.zoneTotals ??= zoneSummary(
        [...this.host.zonedChunks()].map(([cx, cz]) => this.zoneData(cx, cz)),
      );
      summary = [...this.zoneTotals];
    } else if (layer.source === "traffic") {
      summary = congestion ? trafficSummary(congestion) : [];
    } else if (layer.source === "people") {
      summary = populationSummary(
        layer.id,
        this.host.city?.() ?? new Float64Array(),
      );
    } else summary = [count ? Math.round(total / count) : 0];
    // The debug numbers follow the chunks, so only real ones resend on their own.
    const numbers = layer.source === "debug" ? "" : summary.join();
    if (
      subscription.version > 0 &&
      !chunks.length &&
      !removed.length &&
      subscription.summary === numbers
    )
      return;
    subscription.summary = numbers;
    subscription.postedAt = this.now();
    this.host.post(
      {
        t: "layer.data",
        worldId,
        requestId: subscription.requestId,
        layerId: subscription.layerId,
        version: ++subscription.version,
        chunks,
        removed,
        summary,
      },
      transfer,
    );
  }
}
