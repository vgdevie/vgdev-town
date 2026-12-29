/** createDemolitionTool: two-corner area selection with preview that sends demolish.area. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { Scene } from "@babylonjs/core/scene.js";
import {
  GAME_CONSTANTS,
  type DemolishResultMessage,
  type SimWorkerCommand,
  type WorldBounds,
} from "@vgdev/shared";
import type { ChunkMeshSet } from "../streaming/chunk-meshes";
import { UI_STRINGS } from "./strings";

type TileCoordinate = readonly [x: number, z: number];
type DemolishCommand = Extract<SimWorkerCommand, { t: "demolish.area" }>;
type DemolishStrings = (typeof UI_STRINGS)["en"] | (typeof UI_STRINGS)["ru"];

function isWithinBounds(tile: TileCoordinate, bounds: WorldBounds): boolean {
  return (
    tile[0] >= bounds.minX &&
    tile[0] <= bounds.maxX &&
    tile[1] >= bounds.minZ &&
    tile[1] <= bounds.maxZ
  );
}

export function createDemolitionTool(
  canvas: HTMLCanvasElement,
  scene: Scene,
  meshes: Pick<ChunkMeshSet, "isGround" | "tileOutline">,
  bounds: WorldBounds,
  origin: () => readonly [number, number],
  demolish: (command: DemolishCommand) => Promise<DemolishResultMessage>,
  onError: (error: Error) => void,
  onNotice: (message: string) => void,
): {
  setActive(active: boolean): void;
  setLocked(locked: boolean): void;
  isUnderBridge(): boolean;
  setUnderBridge(underBridge: boolean): void;
  cancel(): void;
  dispose(): void;
} {
  const strings: DemolishStrings = navigator.language
    .toLowerCase()
    .startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const previewColor = Color3.FromHexString("#ef4b4b");
  let firstCorner: TileCoordinate | undefined;
  let hoverTile: TileCoordinate | undefined;
  let previewKey = "";
  let preview: LinesMesh | undefined;
  let active = false;
  let locked = false;
  let pending = false;
  let underBridge = false;
  let pointerId: number | undefined;
  let pointerStart: { x: number; y: number } | undefined;

  const clearPreview = () => {
    preview?.dispose();
    preview = undefined;
    previewKey = "";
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
    const lines: Vector3[][] = [];
    const area = (maxX - minX + 1) * (maxZ - minZ + 1);
    if (area <= GAME_CONSTANTS.buildTools.demolishMaxTiles) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          const outline = meshes.tileOutline(x, z);
          if (outline) lines.push(outline);
        }
      }
    }
    if (lines.length === 0) return;
    preview = MeshBuilder.CreateLineSystem(
      "demolish-preview",
      { lines },
      scene,
    );
    preview.color = previewColor;
    preview.isPickable = false;
  };
  const clearCorner = () => {
    firstCorner = undefined;
    hoverTile = undefined;
    clearPreview();
  };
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
    return isWithinBounds(tile, bounds) ? tile : undefined;
  };
  const finishTap = async (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    const start = pointerStart;
    pointerId = undefined;
    pointerStart = undefined;
    if (canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
    if (
      event.type === "pointercancel" ||
      !active ||
      locked ||
      pending ||
      !start ||
      Math.hypot(event.clientX - start.x, event.clientY - start.y) >
        GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    ) {
      return;
    }
    const tile = pickTile(event.clientX, event.clientY);
    if (!tile) {
      onNotice(strings.roadUnavailable);
      return;
    }
    if (!firstCorner) {
      firstCorner = tile;
      hoverTile = undefined;
      renderPreview();
      onNotice(strings.demolishChooseSecondCorner);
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
    clearCorner();
    pending = true;
    try {
      await demolish({
        t: "demolish.area",
        min,
        max,
        layer: underBridge ? "lower" : "upper",
      });
      onNotice(
        strings.demolishComplete((max[0] - min[0] + 1) * (max[1] - min[1] + 1)),
      );
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      pending = false;
    }
  };
  const down = (event: PointerEvent) => {
    if (!active || locked || pending || event.button > 0) {
      return;
    }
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
    if (event.pointerId !== pointerId || !pointerStart) return;
    if (
      Math.hypot(
        event.clientX - pointerStart.x,
        event.clientY - pointerStart.y,
      ) > GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    ) {
      pointerId = undefined;
      pointerStart = undefined;
    }
  };
  const cancelPointer = () => {
    if (pointerId !== undefined && canvas.hasPointerCapture(pointerId)) {
      canvas.releasePointerCapture(pointerId);
    }
    pointerId = undefined;
    pointerStart = undefined;
  };
  const cancel = () => {
    clearCorner();
    cancelPointer();
  };

  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", finishTap);
  canvas.addEventListener("pointercancel", finishTap);

  return {
    setActive(value) {
      active = value;
      if (!active) {
        underBridge = false;
        cancel();
      }
    },
    setLocked(value) {
      locked = value;
      if (locked) cancel();
    },
    isUnderBridge: () => underBridge,
    setUnderBridge(value) {
      underBridge = value;
    },
    cancel,
    dispose() {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", finishTap);
      canvas.removeEventListener("pointercancel", finishTap);
      cancel();
    },
  };
}
