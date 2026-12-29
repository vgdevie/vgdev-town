/** createLayerChoice: which layer is shown, with the automatic layer of a tool. */
// spec: 38#интерфейс

import type { TileCoordinate } from "@vgdev/shared";

export interface LayerChoiceOptions {
  current(): string | undefined;
  apply(layerId: string | undefined, source?: TileCoordinate): void;
  storage?: Pick<Storage, "getItem" | "setItem">;
}

const AUTO_KEY = "vgdev-town.auto-layer.zones";

export interface LayerChoice {
  /**
   * The player picked a layer or closed it: a tool no longer restores.
   * `source` is the origin of the building whose service the layer shows.
   */
  openLayer(layerId: string | undefined, source?: TileCoordinate): void;
  /** Opens the zone layer with the zone tool and restores the previous state. */
  setZoneTool(active: boolean): void;
  /** Whether the zone tool opens the zone layer. */
  autoZones(): boolean;
  setAutoZones(enabled: boolean): void;
}

export function createLayerChoice({
  current,
  apply,
  storage,
}: LayerChoiceOptions): LayerChoice {
  let tool = false;
  let restore: { layerId: string | undefined } | undefined;
  let enabled = true;
  // Private modes may refuse storage: the choice then lasts for the session.
  try {
    enabled = storage?.getItem(AUTO_KEY) !== "off";
  } catch {
    enabled = true;
  }
  return {
    openLayer(layerId, source) {
      restore = undefined;
      apply(layerId, source);
    },
    setZoneTool(active) {
      if (active === tool) return;
      tool = active;
      if (active) {
        if (!enabled || current() === "zones") return;
        restore = { layerId: current() };
        apply("zones");
      } else if (restore) {
        const { layerId } = restore;
        restore = undefined;
        apply(layerId);
      }
    },
    autoZones: () => enabled,
    setAutoZones(next) {
      enabled = next;
      try {
        storage?.setItem(AUTO_KEY, next ? "on" : "off");
      } catch {
        // Kept for the session only.
      }
    },
  };
}
