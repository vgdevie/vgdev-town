/** createLayerChoice: which layer is shown, with the automatic layer of a tool. */
// spec: 38#интерфейс

import type { TileCoordinate } from "@vgdev/shared";

export interface LayerChoiceOptions {
  current(): string | undefined;
  apply(layerId: string | undefined, source?: TileCoordinate): void;
}

export interface LayerChoice {
  /**
   * The player picked a layer or closed it: a tool no longer restores.
   * `source` is the origin of the building whose service the layer shows.
   */
  openLayer(layerId: string | undefined, source?: TileCoordinate): void;
  /** Shows the normal city with the zone tool and restores the previous state. */
  setZoneTool(active: boolean): void;
}

export function createLayerChoice({
  current,
  apply,
}: LayerChoiceOptions): LayerChoice {
  let tool = false;
  let restore: { layerId: string | undefined } | undefined;
  return {
    openLayer(layerId, source) {
      restore = undefined;
      apply(layerId, source);
    },
    setZoneTool(active) {
      if (active === tool) return;
      tool = active;
      if (active) {
        if (current() === undefined) return;
        restore = { layerId: current() };
        apply(undefined);
      } else if (restore) {
        const { layerId } = restore;
        restore = undefined;
        apply(layerId);
      }
    },
  };
}
