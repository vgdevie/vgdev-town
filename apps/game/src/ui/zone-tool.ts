/** createZoneTool: two-corner area selection that sends zone.set or zone.clear commands. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { Scene } from "@babylonjs/core/scene.js";
import {
  GAME_CONSTANTS,
  type SimWorkerCommand,
  type WorldBounds,
} from "@vgdev/shared";
import type { ChunkMeshSet } from "../streaming/chunk-meshes";
import type { SimulationClient } from "../bridge/simulation-client";
import { UI_STRINGS } from "./strings";

type TileCoordinate = readonly [x: number, z: number];
type ZoneType =
  Extract<SimWorkerCommand, { t: "zone.set" }>["zone"];
type ZoneDensity =
  Extract<SimWorkerCommand, { t: "zone.set" }>["density"];

export interface ZoneSelection {
  zone: ZoneType;
  density: ZoneDensity;
}

export function createZoneTool(
  canvas: HTMLCanvasElement,
  scene: Scene,
  meshes: Pick<ChunkMeshSet, "isGround" | "tileOutline">,
  bounds: WorldBounds,
  origin: () => readonly [number, number],
  client: SimulationClient,
  onError: (error: Error) => void,
  onNotice: (message: string) => void,
) {
  const strings =
    navigator.language.toLowerCase().startsWith("ru")
      ? UI_STRINGS.ru
      : UI_STRINGS.en;
  let active = false;
  let locked = false;
  let pending = false;
  let selection: ZoneSelection | undefined;
  let clear = false;
  let firstCorner: TileCoordinate | undefined;
  let hoverTile: TileCoordinate | undefined;
  let preview: LinesMesh | undefined;
  let previewKey = "";
  let pointerId: number | undefined;
  let pointerStart: { x: number; y: number } | undefined;

  const clearPreview = () => {
    preview?.dispose();
    preview = undefined;
    previewKey = "";
  };
  const cancelCorner = () => {
    firstCorner = undefined;
    hoverTile = undefined;
    clearPreview();
  };
  const isWithinBounds = (tile: TileCoordinate) =>
    tile[0] >= bounds.minX &&
    tile[0] <= bounds.maxX &&
    tile[1] >= bounds.minZ &&
    tile[1] <= bounds.maxZ;
  const pickTile = (
    clientX: number,
    clientY: number,
  ): TileCoordinate | undefined => {
    const rect = canvas.getBoundingClientRect();
    const pick = scene.pick(clientX - rect.left, clientY - rect.top, (mesh) =>
      meshes.isGround(mesh),
    );
    if (!pick?.hit || !pick.pickedPoint) return undefined;
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    const [originX, originZ] = origin();
    const tile: TileCoordinate = [
      Math.floor((pick.pickedPoint.x + originX) / meters),
      Math.floor((pick.pickedPoint.z + originZ) / meters),
    ];
    return isWithinBounds(tile) ? tile : undefined;
  };
  const renderPreview = () => {
    if (!firstCorner) {
      clearPreview();
      return;
    }
    const other = hoverTile ?? firstCorner;
    const minX = Math.min(firstCorner[0], other[0]);
    const maxX = Math.max(firstCorner[0], other[0]);
    const minZ = Math.min(firstCorner[1], other[1]);
    const maxZ = Math.max(firstCorner[1], other[1]);
    const key = `${minX},${minZ},${maxX},${maxZ}`;
    if (key === previewKey && preview) return;
    clearPreview();
    previewKey = key;
    const count = (maxX - minX + 1) * (maxZ - minZ + 1);
    onNotice(strings.zoneSize(count));
    if (
      count >
      GAME_CONSTANTS.worldFormat.zoneRectMaxTiles *
        GAME_CONSTANTS.worldFormat.zoneRectMaxTiles
    )
      return;
    const lines: Vector3[][] = [];
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        const outline = meshes.tileOutline(x, z);
        if (outline) lines.push(outline);
      }
    }
    if (!lines.length) return;
    preview = MeshBuilder.CreateLineSystem(
      "zone-preview",
      { lines },
      scene,
    );
    preview.color = clear ? Color3.FromHexString("#ef4b4b") : Color3.FromHexString("#f5a74c");
    preview.isPickable = false;
  };
  const finishTap = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    const start = pointerStart;
    pointerId = undefined;
    pointerStart = undefined;
    if (canvas.hasPointerCapture(event.pointerId))
      canvas.releasePointerCapture(event.pointerId);
    if (
      event.type === "pointercancel" ||
      !active ||
      locked ||
      pending ||
      !start ||
      Math.hypot(event.clientX - start.x, event.clientY - start.y) >
        GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    )
      return;
    const tile = pickTile(event.clientX, event.clientY);
    if (!tile) {
      onNotice(strings.roadUnavailable);
      return;
    }
    if (!firstCorner) {
      firstCorner = tile;
      hoverTile = undefined;
      renderPreview();
      onNotice(strings.zoneChooseSecondCorner);
      return;
    }
    const min: TileCoordinate = [
      Math.min(firstCorner[0], tile[0]),
      Math.min(firstCorner[1], tile[1]),
    ];
    const max: TileCoordinate = [
      Math.max(firstCorner[0], tile[0]),
      Math.max(firstCorner[1], tile[1]),
    ];
    cancelCorner();
    pending = true;
    try {
      if (clear) {
        client.sendCommand({ t: "zone.clear", rect: { min, max } });
        onNotice(
          strings.zoneCleared((max[0] - min[0] + 1) * (max[1] - min[1] + 1)),
        );
      } else if (selection) {
        client.sendCommand({
          t: "zone.set",
          rect: { min, max },
          zone: selection.zone,
          density: selection.density,
        });
        onNotice(
          strings.zonePainted((max[0] - min[0] + 1) * (max[1] - min[1] + 1)),
        );
      }
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      pending = false;
    }
  };
  const down = (event: PointerEvent) => {
    if (!active || locked || pending || event.button > 0) return;
    pointerId = event.pointerId;
    pointerStart = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    if (firstCorner && active && !locked && !pending) {
      const tile = pickTile(event.clientX, event.clientY);
      if (tile) {
        hoverTile = tile;
        renderPreview();
      }
    }
  };
  const cancelPointer = () => {
    if (pointerId !== undefined && canvas.hasPointerCapture(pointerId))
      canvas.releasePointerCapture(pointerId);
    pointerId = undefined;
    pointerStart = undefined;
  };

  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", finishTap);
  canvas.addEventListener("pointercancel", finishTap);

  return {
    setActive(value: boolean) {
      active = value;
      if (!value) this.cancel();
    },
    setLocked(value: boolean) {
      locked = value;
      if (value) this.cancel();
    },
    setSelection(value: ZoneSelection | undefined) {
      selection = value;
      clear = false;
      this.cancel();
    },
    setClear(value: boolean) {
      clear = value;
      selection = undefined;
      this.cancel();
    },
    cancel() {
      cancelCorner();
      cancelPointer();
    },
    dispose() {
      this.cancel();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", finishTap);
      canvas.removeEventListener("pointercancel", finishTap);
    },
  };
}
