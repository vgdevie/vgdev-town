/** createTerrainTools: brush tools for terrain height edits and water painting with preview. */
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder.js";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import {
  GAME_CONSTANTS,
  type SimWorkerCommand,
  type WorldBounds,
} from "@vgdev/shared";
import type { ChunkMeshSet } from "../streaming/chunk-meshes";

export const surfaceTools = {
  surfaceDirt: GAME_CONSTANTS.terrain.surfaceDirt,
  surfaceSand: GAME_CONSTANTS.terrain.surfaceSand,
  surfaceRock: GAME_CONSTANTS.terrain.surfaceRock,
  surfaceGrass: GAME_CONSTANTS.terrain.surfaceGrass,
  surfacePavement: GAME_CONSTANTS.terrain.surfacePavement,
  surfaceTile: GAME_CONSTANTS.terrain.surfaceTile,
} as const;
export function isSurfaceTool(
  tool: string | null,
): tool is keyof typeof surfaceTools {
  return tool !== null && Object.hasOwn(surfaceTools, tool);
}
export type TerrainTool =
  | keyof typeof surfaceTools
  | "navigate"
  | "raise"
  | "lower"
  | "flatten"
  | "smooth"
  | "water"
  | "erase";
type Area = { minX: number; minZ: number; maxX: number; maxZ: number };

export function brushArea(
  x: number,
  z: number,
  size: number,
  bounds: WorldBounds,
): Area {
  if (
    !Number.isInteger(size) ||
    !Number.isInteger(x) ||
    !Number.isInteger(z) ||
    !GAME_CONSTANTS.terrain.brushSizesTiles.some(
      (brushSize) => brushSize === size,
    ) ||
    x < bounds.minX ||
    x > bounds.maxX ||
    z < bounds.minZ ||
    z > bounds.maxZ
  )
    throw new RangeError("Invalid brush position or size.");
  const offset = Math.floor((size - 1) / 2);
  return {
    minX: Math.max(bounds.minX, x - offset),
    minZ: Math.max(bounds.minZ, z - offset),
    maxX: Math.min(bounds.maxX, x - offset + size - 1),
    maxZ: Math.min(bounds.maxZ, z - offset + size - 1),
  };
}

export function createTerrainTools(
  canvas: HTMLCanvasElement,
  scene: Scene,
  meshes: ChunkMeshSet,
  bounds: WorldBounds,
  origin: () => readonly [number, number],
  send: (command: SimWorkerCommand) => void,
  onError: (error: Error) => void,
  onUnavailable: () => void,
): {
  isNavigating(): boolean;
  getBrushSize(): number;
  setBrushSize(size: number): void;
  setTool(tool: TerrainTool): void;
  clearPreview(): void;
  cancel(): void;
  dispose(): void;
} {
  let tool: TerrainTool = "navigate";
  let size: number = GAME_CONSTANTS.terrain.defaultBrushSizeTiles;
  let activePointer: number | undefined;
  let pointerStart: { x: number; y: number } | undefined;
  const pointers = new Set<number>();
  let multiPointer = false;
  let preview: LinesMesh | undefined;
  let area: Area | undefined;
  let centerTile: readonly [number, number] | undefined;
  let lastPointerEvent: PointerEvent | undefined;
  const clearPreview = () => {
    preview?.dispose();
    preview = undefined;
    area = undefined;
    centerTile = undefined;
    lastPointerEvent = undefined;
  };
  const setBrushSize = (nextSize: number) => {
    if (
      !GAME_CONSTANTS.terrain.brushSizesTiles.some(
        (brushSize) => brushSize === nextSize,
      )
    ) {
      throw new RangeError(`Unsupported brush size: ${nextSize}`);
    }
    const pointer = lastPointerEvent;
    size = nextSize;
    clearPreview();
    if (pointer) updatePreview(pointer);
  };
  const setTool = (nextTool: TerrainTool) => {
    if (
      ![
        ...Object.keys(surfaceTools),
        "navigate",
        "raise",
        "lower",
        "flatten",
        "smooth",
        "water",
        "erase",
      ].includes(nextTool)
    )
      throw new RangeError(`Unknown terrain tool: ${nextTool}`);
    tool = nextTool;
    activePointer = undefined;
    pointerStart = undefined;
    clearPreview();
  };
  const run = (command: SimWorkerCommand) => {
    if (canvas.inert) return;
    try {
      send(command);
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
    }
  };
  const updatePreview = (event: PointerEvent) => {
    clearPreview();
    lastPointerEvent = event;
    if (tool === "navigate" || canvas.inert) return;
    const rect = canvas.getBoundingClientRect();
    const pick = scene.pick(
      event.clientX - rect.left,
      event.clientY - rect.top,
      (mesh) => meshes.isGround(mesh),
    );
    if (!pick?.hit || !pick.pickedPoint) return;
    const [originX, originZ] = origin();
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    const x = Math.floor((pick.pickedPoint.x + originX) / meters);
    const z = Math.floor((pick.pickedPoint.z + originZ) / meters);
    if (
      x < bounds.minX ||
      x > bounds.maxX ||
      z < bounds.minZ ||
      z > bounds.maxZ
    )
      return;
    const next = brushArea(x, z, size, bounds);
    const lines = [];
    for (let tz = next.minZ; tz <= next.maxZ; tz++) {
      for (let tx = next.minX; tx <= next.maxX; tx++) {
        const outline = meshes.tileOutline(tx, tz);
        if (!outline) return;
        lines.push(outline);
      }
    }
    preview = MeshBuilder.CreateLineSystem("brush-preview", { lines }, scene);
    preview.color = Color3.White();
    preview.isPickable = false;
    area = next;
    centerTile = [x, z];
  };

  const down = (event: PointerEvent) => {
    pointers.add(event.pointerId);
    if (pointers.size > 1) {
      multiPointer = true;
      activePointer = undefined;
      pointerStart = undefined;
      clearPreview();
      return;
    }
    if (
      tool === "navigate" ||
      canvas.inert ||
      multiPointer ||
      (event.pointerType === "mouse" && event.button !== 0)
    )
      return;
    if (activePointer !== undefined) {
      activePointer = undefined;
      pointerStart = undefined;
      clearPreview();
      return;
    }
    activePointer = event.pointerId;
    pointerStart = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    updatePreview(event);
  };
  const move = (event: PointerEvent) => {
    if (
      event.pointerId === activePointer &&
      pointerStart &&
      Math.hypot(
        event.clientX - pointerStart.x,
        event.clientY - pointerStart.y,
      ) > GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    ) {
      activePointer = undefined;
      pointerStart = undefined;
      clearPreview();
      return;
    }
    if (
      event.pointerId === activePointer ||
      (activePointer === undefined &&
        event.pointerType === "mouse" &&
        event.buttons === 0)
    )
      updatePreview(event);
  };
  const finish = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    if (pointers.size === 0) multiPointer = false;
    if (event.pointerId !== activePointer) return;
    activePointer = undefined;
    const start = pointerStart;
    pointerStart = undefined;
    if (canvas.hasPointerCapture(event.pointerId))
      canvas.releasePointerCapture(event.pointerId);
    if (
      event.type === "pointercancel" ||
      canvas.inert ||
      !start ||
      Math.hypot(event.clientX - start.x, event.clientY - start.y) >
        GAME_CONSTANTS.camera.touchTapMaxMovementPixels
    ) {
      clearPreview();
      return;
    }
    updatePreview(event);
    if (!area) {
      onUnavailable();
      return;
    }
    const selected = area;
    if (isSurfaceTool(tool)) {
      run({
        t: "surface.paint",
        rect: {
          min: [selected.minX, selected.minZ],
          max: [selected.maxX, selected.maxZ],
        },
        surface: surfaceTools[tool],
      });
    } else if (tool === "water" || tool === "erase") {
      const tiles: [number, number][] = [];
      for (let z = selected.minZ; z <= selected.maxZ; z++)
        for (let x = selected.minX; x <= selected.maxX; x++) tiles.push([x, z]);
      const isWater = centerTile
        ? meshes.isWater(centerTile[0], centerTile[1])
        : undefined;
      if (isWater === undefined) {
        onUnavailable();
        return;
      }
      run({ t: "water.paint", tiles, add: tool === "water" && !isWater });
    } else if (tool !== "navigate") {
      run({
        t: "terrain.edit",
        op: tool,
        area: {
          kind: "area",
          min: [selected.minX, selected.minZ],
          max: [selected.maxX, selected.maxZ],
        },
        amount: GAME_CONSTANTS.terrain.maxCornerHeightDifferenceSteps,
        sharp: false,
      });
    }
  };
  const leave = (event: PointerEvent) => {
    if (activePointer === undefined && event.pointerType === "mouse")
      clearPreview();
  };
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
  canvas.addEventListener("pointerleave", leave);
  return {
    isNavigating: () => tool === "navigate",
    getBrushSize: () => size,
    setBrushSize,
    setTool,
    clearPreview,
    cancel() {
      if (
        activePointer !== undefined &&
        canvas.hasPointerCapture(activePointer)
      )
        canvas.releasePointerCapture(activePointer);
      activePointer = undefined;
      pointerStart = undefined;
      pointers.clear();
      multiPointer = false;
      clearPreview();
    },
    dispose() {
      clearPreview();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", finish);
      canvas.removeEventListener("pointercancel", finish);
      canvas.removeEventListener("pointerleave", leave);
    },
  };
}
