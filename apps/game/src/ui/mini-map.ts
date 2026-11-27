import { GAME_CONSTANTS, type WorldBounds } from "@vgdev/shared";
import type { ChunkMeshSet } from "../streaming/chunk-meshes";
import { createIcon } from "./icons";
import { UI_STRINGS } from "./strings";

export interface MiniMap {
  root: HTMLElement;
  updateCamera(globalX: number, globalZ: number): void;
  refresh(): void;
  dispose(): void;
}

export function createMiniMap(
  container: HTMLElement,
  meshes: ChunkMeshSet,
  bounds: WorldBounds,
): MiniMap {
  const strings = UI_STRINGS.en;
  const width = bounds.maxX - bounds.minX + 1;
  const height = bounds.maxZ - bounds.minZ + 1;
  const root = document.createElement("section");
  root.className = "mini-map";
  root.setAttribute("aria-label", strings.miniMapTitle);

  const toggle = document.createElement("button");
  toggle.className = "mini-map__toggle";
  toggle.type = "button";
  toggle.setAttribute("aria-label", strings.miniMapTitle);
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", "game-mini-map");
  toggle.title = strings.miniMapTitle;
  const toggleLabel = document.createElement("span");
  toggleLabel.className = "visually-hidden";
  toggleLabel.textContent = strings.miniMapTitle;
  toggle.append(createIcon("map"), toggleLabel);

  const panel = document.createElement("div");
  panel.className = "mini-map__panel";
  panel.id = "game-mini-map";
  panel.hidden = true;
  const viewport = document.createElement("div");
  viewport.className = "mini-map__viewport";
  const canvas = document.createElement("canvas");
  canvas.className = "mini-map__canvas";
  canvas.width = width;
  canvas.height = height;
  canvas.setAttribute("aria-label", strings.miniMapCanvasLabel);
  const marker = document.createElement("span");
  marker.className = "mini-map__camera";
  marker.setAttribute("aria-hidden", "true");
  viewport.append(canvas, marker);
  panel.append(viewport);
  root.append(toggle, panel);
  container.append(root);

  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Unable to create the mini-map canvas context.");
  }
  let drawRequest: number | undefined;
  let open = false;
  const draw = () => {
    context.fillStyle = "#263634";
    context.fillRect(0, 0, width, height);
    meshes.drawMiniMap(context, bounds);
    context.strokeStyle = "#d9c46c";
    context.lineWidth = 1;
    context.strokeRect(0, 0, width, height);
  };
  const refresh = () => {
    if (!open || drawRequest !== undefined) return;
    drawRequest = requestAnimationFrame(() => {
      drawRequest = undefined;
      if (open) draw();
    });
  };
  const onToggle = () => {
    open = !open;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) draw();
  };
  toggle.addEventListener("click", onToggle);

  return {
    root,
    updateCamera(globalX, globalZ) {
      const metersPerTile = GAME_CONSTANTS.grid.metersPerTile;
      const tileX = globalX / metersPerTile;
      const tileZ = globalZ / metersPerTile;
      const x = Math.min(1, Math.max(0, (tileX - bounds.minX) / width));
      const y = Math.min(1, Math.max(0, (bounds.maxZ - tileZ) / height));
      marker.style.left = `${x * 100}%`;
      marker.style.top = `${y * 100}%`;
    },
    refresh,
    dispose() {
      if (drawRequest !== undefined) cancelAnimationFrame(drawRequest);
      toggle.removeEventListener("click", onToggle);
      root.remove();
    },
  };
}
