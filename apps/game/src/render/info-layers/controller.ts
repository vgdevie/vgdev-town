/**
 * InfoLayerController: switches the information layer, subscribes to its data and
 * hands it to the field, building, column and line renderers.
 */
// spec: 38#данные
import type { Scene } from "@babylonjs/core/scene.js";
import {
  GAME_CONSTANTS,
  type LayerCommand,
  type LayerDataMessage,
  type TileCoordinate,
} from "@vgdev/shared";
import type { InfoWhiteController } from "../info-white";
import { InfoColumns, type ColumnSource } from "./columns";
import type { InfoDataStore } from "./data-store";
import { InfoLines } from "./lines";
import { VACANT_ZONES, infoLayer, type InfoLayerDefinition } from "./registry";

export interface InfoLayerControllerOptions {
  scene: Scene;
  store: InfoDataStore;
  infoWhite: InfoWhiteController;
  /** Absent in test scenes, whose data is fed to `receive` directly. */
  send?: (command: LayerCommand) => void;
  buildings?: ColumnSource;
}

let nextRequestId = 0;

export class InfoLayerController {
  private layer: InfoLayerDefinition | undefined;
  private readonly changeListeners: (() => void)[] = [];
  private readonly dataListeners: ((message: LayerDataMessage) => void)[] = [];
  private source: TileCoordinate | undefined;
  private requestId = 0;
  private version = 0;
  private readonly chunkOrigins = new Map<string, readonly string[]>();
  readonly columns: InfoColumns;
  readonly lines: InfoLines;
  /** City totals of the last data, for the legend. */
  summary: readonly number[] = [];

  constructor(private readonly options: InfoLayerControllerOptions) {
    this.columns = new InfoColumns(options.scene, (origin) =>
      options.store.buildingValue(origin),
    );
    this.lines = new InfoLines(options.scene);
  }

  get active(): string | undefined {
    return this.layer?.id;
  }

  get definition(): InfoLayerDefinition | undefined {
    return this.layer;
  }

  /** `requestId` of the running subscription. */
  get subscription(): number {
    return this.requestId;
  }

  /** Runs after the active layer changes. */
  onChange(listener: () => void): void {
    this.changeListeners.push(listener);
  }

  /** Runs for every accepted message of the active layer. */
  onData(listener: (message: LayerDataMessage) => void): void {
    this.dataListeners.push(listener);
  }

  /**
   * `undefined` leaves the layers and the white world. `source` is the origin of
   * the building whose service the layer shows.
   */
  setLayer(id: string | undefined, source?: TileCoordinate): void {
    const next = id === undefined ? undefined : infoLayer(id);
    if (id !== undefined && !next)
      throw new Error(`Unknown information layer: ${id}.`);
    if (
      this.requestId &&
      next === this.layer &&
      String(source) === String(this.source)
    )
      return;
    const { store, infoWhite, send } = this.options;
    this.layer = next;
    this.source = source;
    this.requestId = ++nextRequestId;
    this.version = 0;
    this.summary = [];
    this.chunkOrigins.clear();
    store.clearData();
    store.setLayer(next ?? infoLayer("zones"));
    store.colorBuildings = next?.methods.includes("buildings") ?? false;
    this.columns.setLayer(
      next?.methods.includes("columns") ? next.palette : undefined,
      next?.aggregate,
    );
    this.lines.setLayer(
      next?.methods.includes("lines") ? next.palette : undefined,
      next?.source === "traffic",
    );
    infoWhite.setEnabled(next !== undefined);
    send?.({
      t: "layer.subscribe",
      layerId: next?.id ?? VACANT_ZONES,
      requestId: this.requestId,
      ...(source ? { source } : {}),
    });

    for (const listener of this.changeListeners) listener();
  }

  /** Data of an older subscription or an older version is dropped. */
  receive(message: LayerDataMessage): void {
    if (
      message.layerId !== (this.layer?.id ?? VACANT_ZONES) ||
      message.requestId !== this.requestId ||
      message.version <= this.version
    )
      return;
    this.version = message.version;
    this.summary = message.summary;
    const { store } = this.options;
    let buildingsChanged = false;
    for (const chunk of message.chunks) {
      const key = `${chunk.cx},${chunk.cz}`;
      if (chunk.field) store.setField(key, new Uint8Array(chunk.field));
      if (chunk.lines)
        this.lines.set(chunk.cx, chunk.cz, new Float32Array(chunk.lines));
      if (this.layer && chunk.buildings) {
        this.setBuildings(key, new Int32Array(chunk.buildings));
        buildingsChanged = true;
      }
    }
    for (const [cx, cz] of message.removed) {
      const key = `${cx},${cz}`;
      store.removeField(key);
      this.lines.remove(key);
      if (this.chunkOrigins.has(key)) {
        this.setBuildings(key, new Int32Array(0));
        this.chunkOrigins.delete(key);
        buildingsChanged = true;
      }
    }
    if (buildingsChanged) this.columns.invalidate();
    for (const listener of this.dataListeners) listener(message);
  }

  setOrigin(x: number, z: number): void {
    this.options.store.setOrigin(x, z);
    this.columns.setOrigin(x, z);
    this.lines.setOrigin(x, z);
  }

  /** Call every rendered frame. */
  update(viewHeight: number): void {
    if (!this.layer) return;
    const { store, infoWhite, buildings } = this.options;
    store.flush();
    this.lines.setVisible(infoWhite.enabled);
    if (buildings)
      this.columns.update(
        buildings,
        viewHeight >= GAME_CONSTANTS.building.lod2ViewHeightMeters,
        infoWhite.enabled,
      );
  }

  dispose(): void {
    this.columns.dispose();
    this.lines.dispose();
  }

  private setBuildings(key: string, values: Int32Array): void {
    const { store } = this.options;
    const origins: string[] = [];
    for (let index = 0; index < values.length; index += 3) {
      const origin = `${values[index]},${values[index + 1]}`;
      origins.push(origin);
      store.setBuildingValue(origin, values[index + 2]!);
    }
    for (const origin of this.chunkOrigins.get(key) ?? [])
      if (!origins.includes(origin)) store.setBuildingValue(origin, 0);
    this.chunkOrigins.set(key, origins);
  }
}
