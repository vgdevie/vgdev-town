/** createBuildingSelection: tap on a building, its outline, card and demolition. */
// spec: 39#открытие
import type { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import "@babylonjs/core/Culling/ray.js";
import type { Scene } from "@babylonjs/core/scene.js";
import {
  GAME_CONSTANTS,
  type BuildingInfo,
  type TileCoordinate,
} from "@vgdev/shared";

import type { SimulationClient } from "../bridge/simulation-client";
import { getWorldPanDelta } from "../camera/camera-math";
import type { BuildingLayer } from "../render/building-layer";
import { prefersReducedMotion } from "../render/info-white";
import { createBuildingCard } from "./building-card";
import {
  buildingCardModel,
  type BuildingCardStrings,
} from "./building-card-model";
import { confirmDialog } from "./confirm-dialog";

export interface BuildingSelectionOptions {
  container: HTMLElement;
  canvas: HTMLCanvasElement;
  scene: Scene;
  camera: ArcRotateCamera;
  layer: Pick<BuildingLayer, "pick" | "outline" | "buildingBounds">;
  client: Pick<
    SimulationClient,
    "getBuilding" | "sendCommand" | "onWorldDelta"
  >;
  strings: BuildingCardStrings;
  viewHeight(): number;
  /** A locked city shows its buildings but cannot demolish them. */
  locked(): boolean;
  openLayer(layerId: string | undefined, source?: TileCoordinate): void;
  activeLayer(): string | undefined;
  onSelect?(assetId: string): void;
  onError(error: Error): void;
}

export interface BuildingSelection {
  /**
   * Handles a tap without a tool, in canvas pixels. `ground` is the terrain
   * under the finger. Resolves to `false` when no building was tapped.
   */
  tap(
    x: number,
    y: number,
    ground: { tile: TileCoordinate; distance: number } | undefined,
  ): Promise<boolean>;
  /** Call after every change of the shown information layer. */
  layerChanged(): void;
  close(): void;
  dispose(): void;
}

interface Selected {
  info: BuildingInfo;
  /** The last shown state, to skip rebuilding an unchanged card. */
  state: string;
}

export function createBuildingSelection({
  container,
  canvas,
  scene,
  camera,
  layer,
  client,
  strings,
  viewHeight,
  locked,
  openLayer,
  activeLayer,
  onSelect,
  onError,
}: BuildingSelectionOptions): BuildingSelection {
  let selected: Selected | undefined;
  /** Grows with every tap and close: older answers are ignored. */
  let sequence = 0;
  let refreshTimer: number | undefined;
  let refreshedAt = 0;
  let shift: number | undefined;
  let disposed = false;

  const report = (error: unknown) => {
    if (!disposed) {
      onError(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const card = createBuildingCard(container, strings, {
    close,
    demolish: () => void demolish().catch(report),
    openLayer(layerId) {
      if (!selected) return;
      openLayer(layerId, selected.info.origin);
      card.setCollapsed(true);
    },
    leaveLayer: () => openLayer(undefined),
  });

  const stopShift = () => {
    if (shift !== undefined) cancelAnimationFrame(shift);
    shift = undefined;
  };

  function close(): void {
    sequence++;
    if (!disposed && card.collapsed && activeLayer()) openLayer(activeLayer());
    selected = undefined;
    stopShift();
    window.clearTimeout(refreshTimer);
    refreshTimer = undefined;
    card.hide();
    card.hideUndo();
    layer.outline(undefined);
  }

  const show = (info: BuildingInfo) => {
    layer.outline({
      assetId: info.assetId,
      width: info.size[0],
      depth: info.size[1],
      originX: info.origin[0],
      originZ: info.origin[1],
      rotation: info.rotation,
      baseHeight: info.baseHeight,
    });
    const state = JSON.stringify([info, locked()]);
    if (selected?.state === state) return;
    selected = { info, state };
    const model = buildingCardModel(info, strings);
    card.show(info.origin.join(), model, !locked());
  };

  /** Screen rectangle of the building in canvas pixels. */
  const screenRect = (info: BuildingInfo) => {
    const bounds = layer.buildingBounds(info.origin[0], info.origin[1]);
    if (!bounds) return undefined;
    const viewport = camera.viewport.toGlobal(
      canvas.clientWidth,
      canvas.clientHeight,
    );
    const rect = {
      left: Infinity,
      top: Infinity,
      right: -Infinity,
      bottom: -Infinity,
    };
    for (let corner = 0; corner < 8; corner++) {
      const point = Vector3.Project(
        new Vector3(
          corner & 1 ? bounds.max.x : bounds.min.x,
          corner & 2 ? bounds.max.y : bounds.min.y,
          corner & 4 ? bounds.max.z : bounds.min.z,
        ),
        Matrix.IdentityReadOnly,
        scene.getTransformMatrix(),
        viewport,
      );
      rect.left = Math.min(rect.left, point.x);
      rect.right = Math.max(rect.right, point.x);
      rect.top = Math.min(rect.top, point.y);
      rect.bottom = Math.max(rect.bottom, point.y);
    }
    return rect;
  };

  const pan = (dx: number, dy: number) => {
    const delta = getWorldPanDelta(
      dx,
      dy,
      viewHeight(),
      canvas.clientHeight,
      camera.alpha,
    );
    camera.target.x += delta.x;
    camera.target.z += delta.z;
  };

  /** Moves a building covered by the card into the free part of the screen. */
  const uncover = (info: BuildingInfo) => {
    stopShift();
    if (card.collapsed) return;
    const building = screenRect(info);
    if (!building) return;
    const view = canvas.getBoundingClientRect();
    const panel = card.root.getBoundingClientRect();
    const left = panel.left - view.left;
    const top = panel.top - view.top;
    if (
      building.right <= left ||
      building.left >= left + panel.width ||
      building.bottom <= top ||
      building.top >= top + panel.height
    ) {
      return;
    }
    // A bottom sheet spans the width; a side panel stands on the right.
    const bottomSheet = panel.width >= view.width / 2;
    const dx =
      (bottomSheet ? view.width / 2 : left / 2) -
      (building.left + building.right) / 2;
    const dy =
      (bottomSheet ? top / 2 : view.height / 2) -
      (building.top + building.bottom) / 2;
    if (prefersReducedMotion()) {
      pan(dx, dy);
      return;
    }
    const start = performance.now();
    let done = 0;
    const step = (now: number) => {
      const progress = Math.min(
        1,
        Math.max(0, now - start) / GAME_CONSTANTS.buildingCard.cameraShiftMs,
      );
      pan(dx * (progress - done), dy * (progress - done));
      done = progress;
      shift = progress < 1 ? requestAnimationFrame(step) : undefined;
    };
    shift = requestAnimationFrame(step);
  };

  const refresh = async () => {
    refreshTimer = undefined;
    if (!selected) return;
    refreshedAt = performance.now();
    const { info } = selected;
    const request = sequence;
    const { building } = await client.getBuilding(info.origin);
    if (request !== sequence || disposed) return;
    if (!building || building.assetId !== info.assetId) close();
    else {
      show(building);
      scheduleRefresh();
    }
  };

  function scheduleRefresh() {
    if (!selected || refreshTimer !== undefined) return;
    const wait =
      refreshedAt + GAME_CONSTANTS.buildingCard.refreshMs - performance.now();
    refreshTimer = window.setTimeout(
      () => void refresh().catch(report),
      Math.max(0, wait),
    );
  }
  const unsubscribe = client.onWorldDelta(scheduleRefresh);

  async function demolish(): Promise<void> {
    if (!selected) return;
    const { info } = selected;
    const model = buildingCardModel(info, strings);
    const request = sequence;
    if (
      model.confirmDemolish &&
      !(await confirmDialog({
        message: strings.confirm(model.name),
        accept: strings.demolish,
        cancel: strings.cancel,
      }))
    ) {
      return;
    }
    if (request !== sequence || disposed || locked()) return;
    client.sendCommand({ t: "building.remove", tile: info.origin });
    close();
    // Answered after the removal: an occupied tile means it was rejected.
    const { building } = await client.getBuilding(info.origin);
    if (building || disposed) return;
    card.showUndo(() => {
      try {
        client.sendCommand({ t: "undo" });
      } catch (error) {
        report(error);
      }
    });
  }

  canvas.addEventListener("pointerdown", stopShift);

  return {
    async tap(x, y, ground) {
      const request = ++sequence;
      card.hideUndo();
      const hit = layer.pick(
        scene.createPickingRay(x, y, Matrix.Identity(), camera),
      );
      // Terrain in front of the model hides it.
      const tile: TileCoordinate | undefined =
        hit && (!ground || hit.distance <= ground.distance)
          ? [hit.originX, hit.originZ]
          : ground?.tile;
      const building = tile ? (await client.getBuilding(tile)).building : null;
      // A newer tap or a close owns the screen now.
      if (request !== sequence || disposed) return true;
      if (!building) {
        close();
        return false;
      }
      if (card.collapsed) {
        openLayer(activeLayer());
        card.setCollapsed(false);
      }
      refreshedAt = performance.now();
      show(building);
      onSelect?.(building.assetId);
      window.clearTimeout(refreshTimer);
      refreshTimer = undefined;
      scheduleRefresh();
      uncover(building);
      return true;
    },
    layerChanged() {
      if (card.collapsed && activeLayer() === undefined) {
        card.setCollapsed(false);
      }
    },
    close,
    dispose() {
      disposed = true;
      close();
      unsubscribe();
      canvas.removeEventListener("pointerdown", stopShift);
      card.dispose();
    },
  };
}
