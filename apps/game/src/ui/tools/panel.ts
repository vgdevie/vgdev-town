import { createIcon } from "../icons";
import { UI_STRINGS } from "../strings";
import {
  TOOL_REGISTRY,
  type ActiveToolId,
  type CategoryId,
  type ToggleId,
  type ToolLabelKey,
} from "./registry";

export const TOOL_CHANGE_EVENT = "toolchange";

export interface ToolChangeDetail {
  id: ActiveToolId | null;
}

export interface BuildToolsPanel {
  root: HTMLElement;
  readonly currentTool: ActiveToolId | null;
  setCurrentTool(tool: ActiveToolId | null): void;
  setToggle(id: ToggleId, enabled: boolean): void;
  close(): void;
  dispose(): void;
}

let lastCategory: CategoryId | null = null;

export function createBuildToolsPanel(
  container: HTMLElement,
  options: {
    graphVisible: boolean;
    onToolChange(tool: ActiveToolId | null): void;
    onToggle(id: ToggleId, enabled: boolean): void;
    onError(error: Error): void;
  },
): BuildToolsPanel {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const labels: Record<ToolLabelKey, string> = {
    ...strings.roadProfiles,
    roadsTitle: strings.roadsTitle,
    terrainTitle: strings.terrainTitle,
    demolishTitle: strings.demolishTitle,
    debugTitle: strings.debugTitle,
    toolRaise: strings.toolRaise,
    buildToolLower: strings.buildToolLower,
    toolSmooth: strings.toolSmooth,
    buildToolWater: strings.buildToolWater,
    debugHome: strings.debugHome,
    debugWork: strings.debugWork,
    debugShop: strings.debugShop,
    debugWarehouse: strings.debugWarehouse,
    debugRemoveMarker: strings.debugRemoveMarker,
    debugWallType: strings.debugWallType,
    buildToolRoadGraph: strings.buildToolRoadGraph,
  };
  const root = document.createElement("section");
  root.className = "build-tools";
  root.dataset.currentTool = "";
  const shield = document.createElement("div");
  shield.className = "build-tools__shield";
  shield.hidden = true;
  shield.setAttribute("aria-hidden", "true");
  const panel = document.createElement("section");
  panel.className = "build-tools__panel";
  panel.id = "build-tools-panel";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", strings.buildToolsTitle);
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "build-tools__toggle";
  toggle.setAttribute("aria-label", strings.buildToolsTitle);
  toggle.setAttribute("aria-controls", panel.id);
  toggle.setAttribute("aria-expanded", "false");
  toggle.title = strings.buildToolsTitle;
  toggle.append(createIcon("hammer"));
  const header = document.createElement("header");
  header.className = "build-tools__header";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "build-tools__back";
  back.textContent = `‹ ${strings.back}`;
  const path = document.createElement("nav");
  path.className = "build-tools__path";
  path.setAttribute("aria-label", strings.buildToolsPath);
  header.append(back, path);
  const grid = document.createElement("div");
  grid.className = "build-tools__grid";
  panel.append(header, grid);
  root.append(shield, panel, toggle);
  container.append(root);

  let currentCategory = lastCategory;
  let currentTool: ActiveToolId | null = null;
  const toggleValues: Record<ToggleId, boolean> = {
    "road-graph": options.graphVisible,
  };
  const toggleButtons = new Map<ToggleId, HTMLButtonElement>();
  const shieldPointers = new Set<number>();
  let pendingClose = false;

  const category = (id: CategoryId) => {
    const entry = TOOL_REGISTRY.find(
      (item) => item.kind === "category" && item.id === id,
    );
    if (!entry || entry.kind !== "category") {
      throw new Error(`Unknown tool category: ${id}`);
    }
    return entry;
  };
  const setToggle = (id: ToggleId, enabled: boolean) => {
    toggleValues[id] = enabled;
    toggleButtons.get(id)?.setAttribute("aria-pressed", String(enabled));
  };
  const setCurrentTool = (tool: ActiveToolId | null) => {
    if (currentTool === tool) return;
    currentTool = tool;
    root.dataset.currentTool = tool ?? "";
    options.onToolChange(tool);
    root.dispatchEvent(
      new CustomEvent<ToolChangeDetail>(TOOL_CHANGE_EVENT, {
        bubbles: true,
        detail: { id: tool },
      }),
    );
  };
  const hide = () => {
    panel.hidden = true;
    shield.hidden = true;
    pendingClose = false;
    toggle.setAttribute("aria-expanded", "false");
    toggle.focus({ preventScroll: true });
  };
  const close = () => {
    if (panel.hidden) return;
    if (shieldPointers.size > 0) {
      pendingClose = true;
      return;
    }
    hide();
  };
  const render = () => {
    const segments: string[] = [strings.buildToolsTitle];
    let id = currentCategory;
    while (id !== null) {
      const entry = category(id);
      segments.splice(1, 0, labels[entry.labelKey]);
      id = entry.parent;
    }
    path.textContent = segments.join(" › ");
    back.hidden = currentCategory === null;
    toggleButtons.clear();
    grid.replaceChildren();
    for (const entry of TOOL_REGISTRY) {
      if (entry.parent !== currentCategory) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "build-tools__item";
      button.dataset.toolId = entry.id;
      button.dataset.kind = entry.kind;
      button.setAttribute("aria-label", labels[entry.labelKey]);
      const icon = createIcon(entry.icon);
      const label = document.createElement("span");
      label.textContent = labels[entry.labelKey];
      button.append(icon, label);
      if (entry.kind === "category") {
        button.addEventListener("click", () => {
          currentCategory = entry.id;
          lastCategory = currentCategory;
          render();
        });
      } else if (entry.kind === "toggle") {
        button.setAttribute("aria-pressed", String(toggleValues[entry.id]));
        toggleButtons.set(entry.id, button);
        button.addEventListener("click", () => {
          const enabled = !toggleValues[entry.id];
          try {
            options.onToggle(entry.id, enabled);
            setToggle(entry.id, enabled);
          } catch (error) {
            options.onError(
              error instanceof Error ? error : new Error(String(error)),
            );
          }
        });
      } else {
        button.setAttribute("aria-pressed", String(currentTool === entry.id));
        button.addEventListener("click", () => {
          setCurrentTool(entry.id);
          close();
        });
      }
      grid.append(button);
    }
  };
  const open = () => {
    render();
    shield.hidden = false;
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
  };
  toggle.addEventListener("click", () => {
    if (panel.hidden) open();
    else close();
  });
  back.addEventListener("click", () => {
    if (currentCategory === null) return;
    currentCategory = category(currentCategory).parent;
    lastCategory = currentCategory;
    render();
  });
  shield.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    shieldPointers.add(event.pointerId);
    shield.setPointerCapture(event.pointerId);
  });
  const finishShieldPointer = (event: PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    shieldPointers.delete(event.pointerId);
    if (event.type === "pointerup") pendingClose = true;
    if (pendingClose && shieldPointers.size === 0) hide();
  };
  shield.addEventListener("pointerup", finishShieldPointer);
  shield.addEventListener("pointercancel", finishShieldPointer);
  const keydown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !panel.hidden) {
      event.preventDefault();
      close();
    }
  };
  document.addEventListener("keydown", keydown);

  return {
    root,
    get currentTool() {
      return currentTool;
    },
    setCurrentTool,
    setToggle,
    close,
    dispose() {
      document.removeEventListener("keydown", keydown);
      root.remove();
    },
  };
}
