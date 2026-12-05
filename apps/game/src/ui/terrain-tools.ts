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
import { createIcon } from "./icons";
import { UI_STRINGS } from "./strings";

export type TerrainTool =
  "navigate" | "raise" | "lower" | "flatten" | "smooth" | "water" | "erase";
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
    size < GAME_CONSTANTS.terrain.minBrushTiles ||
    size > GAME_CONSTANTS.terrain.maxBrushTiles ||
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
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  scene: Scene,
  meshes: ChunkMeshSet,
  bounds: WorldBounds,
  origin: () => readonly [number, number],
  send: (command: SimWorkerCommand) => void,
  onError: (error: Error) => void,
  onToolChange: (tool: TerrainTool) => void,
): {
  root: HTMLElement;
  isNavigating(): boolean;
  setTool(tool: TerrainTool): void;
  clearPreview(): void;
  cancel(): void;
  dispose(): void;
} {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const root = document.createElement("section");
  root.className = "terrain-tools";
  root.setAttribute("aria-label", strings.toolsTitle);
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.className = "terrain-tools__summary";
  summary.append(createIcon("terrain"));
  summary.setAttribute(
    "aria-label",
    `${strings.toolsTitle}: ${strings.toolNavigate}`,
  );
  summary.title = `${strings.toolsTitle}: ${strings.toolNavigate}`;
  const toolbar = document.createElement("div");
  toolbar.className = "terrain-tools__buttons";
  const options = document.createElement("div");
  options.className = "terrain-tools__options";
  const hint = document.createElement("p");
  hint.textContent = strings.toolHint;
  const status = document.createElement("p");
  status.className = "terrain-tools__status";
  status.setAttribute("role", "status");
  details.append(summary, toolbar, options, hint, status);
  root.append(details);
  container.append(root);

  let tool: TerrainTool = "navigate";
  let size: number = GAME_CONSTANTS.terrain.minBrushTiles;
  let activePointer: number | undefined;
  let pointerStart: { x: number; y: number } | undefined;
  const pointers = new Set<number>();
  let multiPointer = false;
  let preview: LinesMesh | undefined;
  let area: Area | undefined;
  const buttons = new Map<TerrainTool, HTMLButtonElement>();
  const clearPreview = () => {
    preview?.dispose();
    preview = undefined;
    area = undefined;
  };
  details.addEventListener("toggle", () => {
    if (!details.open) {
      activePointer = undefined;
      clearPreview();
    }
  });
  const toolOptions: readonly [TerrainTool, string][] = [
    ["navigate", strings.toolNavigate],
    ["raise", strings.toolRaise],
    ["lower", strings.toolLower],
    ["flatten", strings.toolFlatten],
    ["smooth", strings.toolSmooth],
    ["water", strings.toolWater],
    ["erase", strings.toolEraseWater],
  ];
  const setTool = (nextTool: TerrainTool) => {
    const option = toolOptions.find(([value]) => value === nextTool);
    if (!option) throw new RangeError(`Unknown terrain tool: ${nextTool}`);
    tool = nextTool;
    summary.setAttribute("aria-label", `${strings.toolsTitle}: ${option[1]}`);
    summary.title = `${strings.toolsTitle}: ${option[1]}`;
    activePointer = undefined;
    pointerStart = undefined;
    clearPreview();
    status.textContent = "";
    for (const [name, element] of buttons)
      element.setAttribute("aria-pressed", String(name === tool));
  };
  for (const [value, label] of toolOptions) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.setAttribute("aria-pressed", String(value === tool));
    button.addEventListener("click", () => {
      setTool(value);
      onToolChange(value);
    });
    buttons.set(value, button);
    toolbar.append(button);
  }
  const brushLabel = document.createElement("label");
  brushLabel.textContent = `${strings.brushSize} `;
  const brush = document.createElement("select");
  for (
    let value = GAME_CONSTANTS.terrain.minBrushTiles;
    value <= GAME_CONSTANTS.terrain.maxBrushTiles;
    value++
  ) {
    const option = document.createElement("option");
    option.value = String(value);
    option.textContent = `${value} × ${value}`;
    brush.append(option);
  }
  brush.addEventListener("change", () => {
    size = Number(brush.value);
    clearPreview();
  });
  brushLabel.append(brush);
  const sharpLabel = document.createElement("label");
  const sharp = document.createElement("input");
  sharp.type = "checkbox";
  sharpLabel.append(sharp, ` ${strings.sharpEdge}`);
  options.append(brushLabel, sharpLabel);
  const run = (command: SimWorkerCommand) => {
    if (canvas.inert) return;
    try {
      send(command);
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
    }
  };
  for (const [command, label] of [
    ["undo", strings.undo],
    ["redo", strings.redo],
  ] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => run({ t: command }));
    options.append(button);
  }

  const updatePreview = (event: PointerEvent) => {
    clearPreview();
    if (tool === "navigate" || canvas.inert) return;
    const rect = canvas.getBoundingClientRect();
    const pick = scene.pick(
      event.clientX - rect.left,
      event.clientY - rect.top,
      (mesh) => meshes.isGround(mesh),
    );
    if (!pick?.hit || !pick.pickedPoint) {
      status.textContent = strings.brushUnavailable;
      return;
    }
    const [originX, originZ] = origin();
    const meters = GAME_CONSTANTS.grid.metersPerTile;
    const x = Math.floor((pick.pickedPoint.x + originX) / meters);
    const z = Math.floor((pick.pickedPoint.z + originZ) / meters);
    if (
      x < bounds.minX ||
      x > bounds.maxX ||
      z < bounds.minZ ||
      z > bounds.maxZ
    ) {
      status.textContent = strings.brushUnavailable;
      return;
    }
    const next = brushArea(x, z, size, bounds);
    const lines = [];
    for (let tz = next.minZ; tz <= next.maxZ; tz++) {
      for (let tx = next.minX; tx <= next.maxX; tx++) {
        const outline = meshes.tileOutline(tx, tz);
        if (!outline) {
          status.textContent = strings.brushUnavailable;
          return;
        }
        lines.push(outline);
      }
    }
    preview = MeshBuilder.CreateLineSystem("brush-preview", { lines }, scene);
    preview.color = Color3.White();
    preview.isPickable = false;
    area = next;
    status.textContent = "";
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
    if (!area) return;
    const selected = area;
    if (tool === "water" || tool === "erase") {
      const tiles: [number, number][] = [];
      for (let z = selected.minZ; z <= selected.maxZ; z++)
        for (let x = selected.minX; x <= selected.maxX; x++) tiles.push([x, z]);
      run({ t: "water.paint", tiles, add: tool === "water" });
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
        sharp: sharp.checked,
      });
    }
    clearPreview();
  };
  const leave = () => {
    if (activePointer === undefined) clearPreview();
  };
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
  canvas.addEventListener("pointerleave", leave);
  return {
    root,
    isNavigating: () => tool === "navigate",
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
      root.remove();
    },
  };
}
