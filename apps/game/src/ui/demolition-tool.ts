import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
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
  container: HTMLElement,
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
  cancel(): void;
  dispose(): void;
} {
  const strings: DemolishStrings = navigator.language
    .toLowerCase()
    .startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const marker = document.createElement("span");
  marker.className = "demolish-marker";
  marker.textContent = "1";
  marker.hidden = true;
  marker.setAttribute("aria-hidden", "true");
  container.append(marker);

  let firstCorner: TileCoordinate | undefined;
  let active = false;
  let locked = false;
  let pending = false;
  let pointerId: number | undefined;
  let pointerStart: { x: number; y: number } | undefined;

  const clearCorner = () => {
    firstCorner = undefined;
    marker.hidden = true;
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
  const renderMarker = () => {
    if (!firstCorner) {
      marker.hidden = true;
      return;
    }
    const camera = scene.activeCamera;
    if (!camera) {
      marker.hidden = true;
      return;
    }
    const outline = meshes.tileOutline(firstCorner[0], firstCorner[1]);
    if (!outline) {
      marker.hidden = true;
      return;
    }
    const corners = outline.slice(0, -1);
    const position = corners.reduce(
      (center, point) => center.addInPlace(point),
      Vector3.Zero(),
    );
    position.scaleInPlace(1 / corners.length);
    const engine = scene.getEngine();
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    const point = Vector3.Project(
      position,
      Matrix.IdentityReadOnly,
      scene.getTransformMatrix(),
      camera.viewport.toGlobal(width, height),
    );
    marker.hidden =
      point.z < 0 ||
      point.z > 1 ||
      point.x < 0 ||
      point.x > width ||
      point.y < 0 ||
      point.y > height;
    if (marker.hidden) return;
    const canvasRect = canvas.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    marker.style.left = `${canvasRect.left - containerRect.left + (point.x * canvasRect.width) / width}px`;
    marker.style.top = `${canvasRect.top - containerRect.top + (point.y * canvasRect.height) / height}px`;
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
      renderMarker();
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
      await demolish({ t: "demolish.area", min, max });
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
  const markerObserver = scene.onBeforeRenderObservable.add(renderMarker);

  return {
    setActive(value) {
      active = value;
      if (!active) cancel();
    },
    setLocked(value) {
      locked = value;
      if (locked) cancel();
    },
    cancel,
    dispose() {
      scene.onBeforeRenderObservable.remove(markerObserver);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", finishTap);
      canvas.removeEventListener("pointercancel", finishTap);
      cancel();
      marker.remove();
    },
  };
}
