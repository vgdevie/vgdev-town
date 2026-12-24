import "@babylonjs/core/Culling/ray.js";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS, MENU_PLANET } from "@vgdev/shared";
import {
  clampCameraViewHeight,
  getMouseRotationDelta,
  getNorthFacingAlpha,
  getOrthographicBounds,
  getWheelZoomViewHeight,
  getWorldPanDelta,
  snapToTexelGrid,
} from "./camera-math";
import { TouchTapTracker } from "./touch-tap";

interface PointerPosition {
  x: number;
  y: number;
}

interface TwoPointerGesture {
  distance: number;
  angle: number;
}

function measureTwoPointerGesture(
  pointers: Map<number, PointerPosition>,
): TwoPointerGesture | undefined {
  const points = [...pointers.values()].slice(0, 2);
  if (points.length !== 2) {
    return undefined;
  }
  const [first, second] = points;
  return {
    distance: Math.hypot(second.x - first.x, second.y - first.y),
    angle: Math.atan2(second.y - first.y, second.x - first.x),
  };
}

function angleDelta(current: number, previous: number): number {
  return Math.atan2(Math.sin(current - previous), Math.cos(current - previous));
}

export function createCamera(
  name: string,
  scene: Scene,
  canvas: HTMLCanvasElement,
  viewHeight: number = GAME_CONSTANTS.grid.metersPerChunkEdge,
): ArcRotateCamera {
  const pitchRadians = (GAME_CONSTANTS.camera.pitchDegrees * Math.PI) / 180;
  const beta = Math.PI / 2 - pitchRadians;
  const bounds = getOrthographicBounds(
    viewHeight,
    canvas.clientWidth / canvas.clientHeight,
  );
  const camera = new ArcRotateCamera(
    name,
    getNorthFacingAlpha() +
      (GAME_CONSTANTS.camera.initialYawOffsetDegrees * Math.PI) / 180,
    beta,
    GAME_CONSTANTS.grid.metersPerSimulationRegionEdge,
    Vector3.Zero(),
    scene,
  );

  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.lowerBetaLimit = beta;
  camera.upperBetaLimit = beta;
  camera.orthoLeft = bounds.left;
  camera.orthoRight = bounds.right;
  camera.orthoTop = bounds.top;
  camera.orthoBottom = bounds.bottom;
  camera.inertia = 0;

  return camera;
}

export function attachCameraControls(
  camera: ArcRotateCamera,
  canvas: HTMLCanvasElement,
  isGround: (mesh: AbstractMesh) => boolean,
  scene: Scene,
  compassButton: HTMLButtonElement,
  onRotationChange?: (rotating: boolean) => void,
  canFocus: () => boolean = () => true,
  allowSinglePointerPan: () => boolean = () => true,
) {
  if (camera.orthoTop === null || camera.orthoBottom === null) {
    throw new Error("Orthographic camera bounds are unavailable.");
  }
  let viewHeight = camera.orthoTop - camera.orthoBottom;
  let flight = 0;
  const idleRadius = camera.radius;
  const pointers = new Map<number, PointerPosition>();
  const pendingEditPans = new Map<number, PointerPosition>();
  const rotationPointerIds = new Set<number>();
  let previousTwoPointerGesture: TwoPointerGesture | undefined;
  let rotationInProgress = false;
  const setRotationInProgress = (rotating: boolean) => {
    if (rotationInProgress !== rotating) {
      rotationInProgress = rotating;
      onRotationChange?.(rotating);
    }
  };
  const tapTracker = new TouchTapTracker();
  let suppressDoubleClickUntil = -Infinity;

  const syncProjection = () => {
    const farHeight = GAME_CONSTANTS.grid.metersPerSimulationRegionEdge;
    const bounds = getOrthographicBounds(
      flight === 1
        ? farHeight
        : viewHeight * (farHeight / viewHeight) ** flight,
      canvas.clientWidth / canvas.clientHeight,
    );
    camera.orthoLeft = bounds.left;
    camera.orthoRight = bounds.right;
    camera.orthoTop = bounds.top;
    camera.orthoBottom = bounds.bottom;
  };
  const resize = () => {
    scene.getEngine().resize();
    syncProjection();
  };

  const snapTarget = () => {
    camera.target.x = snapToTexelGrid(camera.target.x);
    camera.target.z = snapToTexelGrid(camera.target.z);
  };

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);

  const handlePointerDown = (event: PointerEvent) => {
    if (event.pointerType === "mouse") {
      if (event.button === 1) {
        rotationPointerIds.add(event.pointerId);
        event.preventDefault();
      } else if (event.button !== 0) {
        return;
      }
    }
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!canFocus() && event.button !== 1 && allowSinglePointerPan()) {
      pendingEditPans.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });
    }
    if (event.pointerType === "touch" && canFocus()) {
      tapTracker.start(
        event.pointerId,
        event.clientX,
        event.clientY,
        event.timeStamp,
        pointers.size === 1,
      );
    }
    if (pointers.size > 1) {
      pendingEditPans.clear();
      previousTwoPointerGesture = measureTwoPointerGesture(pointers);
    }
  };

  const handlePointerMove = (event: PointerEvent) => {
    const previousPosition = pointers.get(event.pointerId);
    if (!previousPosition) {
      return;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (event.pointerType === "touch" && canFocus()) {
      tapTracker.move(event.pointerId, event.clientX, event.clientY);
    }

    if (pointers.size === 1) {
      if (rotationPointerIds.has(event.pointerId)) {
        camera.alpha += getMouseRotationDelta(
          event.clientX - previousPosition.x,
          canvas.clientWidth,
        );
        setRotationInProgress(true);
        return;
      }
      const start = pendingEditPans.get(event.pointerId);
      if (!start && !canFocus() && !allowSinglePointerPan()) return;
      if (
        start &&
        Math.hypot(event.clientX - start.x, event.clientY - start.y) <=
          GAME_CONSTANTS.camera.touchTapMaxMovementPixels
      ) {
        return;
      }
      pendingEditPans.delete(event.pointerId);
      const panDelta = getWorldPanDelta(
        event.clientX - (start?.x ?? previousPosition.x),
        event.clientY - (start?.y ?? previousPosition.y),
        viewHeight,
        canvas.clientHeight,
        camera.alpha,
      );
      camera.target.x += panDelta.x;
      camera.target.z += panDelta.z;
      snapTarget();
      return;
    }

    const currentGesture = measureTwoPointerGesture(pointers);
    if (!currentGesture || !previousTwoPointerGesture) {
      previousTwoPointerGesture = currentGesture;
      return;
    }
    if (currentGesture.distance > 0 && previousTwoPointerGesture.distance > 0) {
      viewHeight = clampCameraViewHeight(
        viewHeight *
          (previousTwoPointerGesture.distance / currentGesture.distance),
      );
      syncProjection();
    }
    const rotationDelta = angleDelta(
      currentGesture.angle,
      previousTwoPointerGesture.angle,
    );
    if (rotationDelta !== 0) {
      camera.alpha += rotationDelta;
      setRotationInProgress(true);
    }
    previousTwoPointerGesture = currentGesture;
  };

  const finishPointer = (event: PointerEvent) => {
    if (!pointers.has(event.pointerId)) return;
    if (event.pointerType === "touch" && canFocus()) {
      if (event.type === "pointercancel" || pointers.size !== 1) {
        tapTracker.cancel();
      } else if (
        tapTracker.end(
          event.pointerId,
          event.clientX,
          event.clientY,
          event.timeStamp,
        )
      ) {
        focusAt(event.clientX, event.clientY);
        suppressDoubleClickUntil =
          event.timeStamp + GAME_CONSTANTS.camera.touchDoubleTapMaxIntervalMs;
      }
    }
    if (canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
    rotationPointerIds.delete(event.pointerId);
    pendingEditPans.delete(event.pointerId);
    pointers.delete(event.pointerId);
    if (rotationInProgress) {
      snapTarget();
      setRotationInProgress(false);
    }
    previousTwoPointerGesture = measureTwoPointerGesture(pointers);
  };

  const handleWheel = (event: WheelEvent) => {
    const viewportHeight = canvas.clientHeight;
    if (viewportHeight <= 0 || event.deltaY === 0) {
      return;
    }

    let deltaY = event.deltaY;
    if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
      deltaY *= viewportHeight;
    } else if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
      const style = canvas.ownerDocument.defaultView?.getComputedStyle(canvas);
      const lineHeight = Number.parseFloat(style?.lineHeight ?? "");
      const fontSize = Number.parseFloat(style?.fontSize ?? "");
      const pixelsPerLine = Number.isFinite(lineHeight) ? lineHeight : fontSize;
      if (!Number.isFinite(pixelsPerLine) || pixelsPerLine <= 0) {
        throw new RangeError(
          "Cannot normalize line-based wheel input without a computed line height.",
        );
      }
      deltaY *= pixelsPerLine;
    }

    event.preventDefault();
    viewHeight = getWheelZoomViewHeight(viewHeight, deltaY, viewportHeight);
    syncProjection();
  };

  const focusAt = (clientX: number, clientY: number) => {
    const rectangle = canvas.getBoundingClientRect();
    const pick = scene.pick(
      clientX - rectangle.left,
      clientY - rectangle.top,
      isGround,
    );
    if (pick?.hit && pick.pickedPoint) {
      camera.target.copyFrom(pick.pickedPoint);
      snapTarget();
    }
  };

  const handleDoubleClick = (event: MouseEvent) => {
    if (canFocus() && event.timeStamp > suppressDoubleClickUntil) {
      focusAt(event.clientX, event.clientY);
    }
  };

  const handleCompassClick = () => {
    camera.alpha = getNorthFacingAlpha();
    camera.inertialAlphaOffset = 0;
    camera.inertialBetaOffset = 0;
    camera.inertialRadiusOffset = 0;
    snapTarget();
  };

  canvas.addEventListener("pointerdown", handlePointerDown);
  canvas.addEventListener("pointermove", handlePointerMove);
  canvas.addEventListener("pointerup", finishPointer);
  canvas.addEventListener("pointercancel", finishPointer);
  canvas.addEventListener("wheel", handleWheel, { passive: false });
  canvas.addEventListener("dblclick", handleDoubleClick);
  compassButton.addEventListener("click", handleCompassClick);

  return {
    get viewHeight() {
      return viewHeight;
    },
    setFlight(amount: number) {
      flight = amount;
      camera.radius =
        idleRadius * (1 + flight * (MENU_PLANET.flight.cityRadiusScale - 1));
      syncProjection();
    },
    dispose() {
      observer.disconnect();
      canvas.removeEventListener("pointerdown", handlePointerDown);
      canvas.removeEventListener("pointermove", handlePointerMove);
      canvas.removeEventListener("pointerup", finishPointer);
      canvas.removeEventListener("pointercancel", finishPointer);
      canvas.removeEventListener("wheel", handleWheel);
      canvas.removeEventListener("dblclick", handleDoubleClick);
      compassButton.removeEventListener("click", handleCompassClick);
    },
  };
}
