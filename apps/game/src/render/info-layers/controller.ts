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
} from "@vgdev/shared";
import type { InfoWhiteController } from "../info-white";
import { InfoColumns, type ColumnSource } from "./columns";
import type { InfoDataStore } from "./data-store";
import { InfoLines } from "./lines";
import { infoLayer, type InfoLayerDefinition } from "./registry";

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

  /** `requestId` of the running subscription. */
  get subscription(): number {
    return this.requestId;
  }

  /** `undefined` leaves the layers and the white world. */
  setLayer(id: string | undefined): void {
    const next = id === undefined ? undefined : infoLayer(id);
    if (id !== undefined && !next)
      throw new Error(`Unknown information layer: ${id}.`);
    if (next === this.layer) return;
    const { store, infoWhite, send } = this.options;
    this.layer = next;
    this.requestId = ++nextRequestId;
    this.version = 0;
    this.summary = [];
    this.chunkOrigins.clear();
    store.clearData();
    store.setPalette(next?.palette);
    store.colorBuildings = next?.methods.includes("buildings") ?? false;
    this.columns.setLayer(
      next?.methods.includes("columns") ? next.palette : undefined,
      next?.aggregate,
    );
    this.lines.setLayer(
      next?.methods.includes("lines") ? next.palette : undefined,
    );
    infoWhite.setEnabled(next !== undefined);
    if (next)
      send?.({
        t: "layer.subscribe",
        layerId: next.id,
        requestId: this.requestId,
      });
    else send?.({ t: "layer.unsubscribe" });
  }

  /** Data of an older subscription or an older version is dropped. */
  receive(message: LayerDataMessage): void {
    if (
      !this.layer ||
      message.layerId !== this.layer.id ||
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
      if (chunk.buildings) {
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
