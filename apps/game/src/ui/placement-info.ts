/** A single in-flight forecast, with only the latest stationary position queued. */
import {
  GAME_CONSTANTS,
  type PlacementForecast,
  type PlacementForecastCommand,
  type CommandRejectionCode,
} from "@vgdev/shared";
import type { SimulationClient } from "../bridge/simulation-client";
import type { BuildingCatalogEntry } from "../render/building-catalog";
import type { BuildingLayer } from "../render/building-layer";
import { buildingCardModel } from "./building-card-model";
import { UI_STRINGS } from "./strings";
import { rejectionLabel } from "./worker-error";
import "./placement-info.css";

type Query = Omit<PlacementForecastCommand, "requestId" | "t">;
export function forecastQueue(
  request: (q: Query) => Promise<PlacementForecast | null>,
  show: (value: PlacementForecast | null) => void,
  onError: (error: Error) => void,
) {
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queued: Query | undefined;
  let running = false;
  const pump = async () => {
    if (running || !queued) return;
    running = true;
    const version = revision;
    const query = queued;
    queued = undefined;
    try {
      const result = await request(query);
      if (version === revision) show(result);
    } catch (error) {
      if (version === revision)
        onError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      running = false;
      void pump();
    }
  };
  return (query?: Query) => {
    ++revision;
    clearTimeout(timer);
    queued = undefined;
    show(null);
    if (query)
      timer = setTimeout(() => {
        queued = query;
        void pump();
      }, GAME_CONSTANTS.buildingCard.placementDelayMs);
  };
}

export function createPlacementInfo(
  canvas: HTMLCanvasElement,
  client: SimulationClient,
  layer: BuildingLayer,
  onError: (e: Error) => void,
) {
  const strings = navigator.language.toLowerCase().startsWith("ru")
    ? UI_STRINGS.ru
    : UI_STRINGS.en;
  const root = document.createElement("aside");
  root.className = "placement-info";
  root.hidden = true;
  const title = document.createElement("strong");
  const detail = document.createElement("div");
  const site = document.createElement("output");
  root.append(title, detail, site);
  canvas.parentElement?.append(root);
  const providers: Record<
    PlacementForecast["kind"],
    (f: PlacementForecast) => string
  > = {
    noRoad: () => strings.placement.noRoad,
    job: (f) =>
      f.kind !== "job"
        ? ""
        : strings.placement.job.replace("{value}", String(f.minutes)),
    workers: (f) =>
      f.kind !== "workers"
        ? ""
        : strings.placement.workers
            .replace(
              "{time}",
              String(GAME_CONSTANTS.population.commuteFullMinutes),
            )
            .replace("{value}", String(f.workers)),
    study: (f) =>
      f.kind !== "study"
        ? ""
        : strings.placement.study
            .replace(
              "{time}",
              String(GAME_CONSTANTS.population.studyFullMinutes),
            )
            .replace("{value}", String(f.students)),
  };
  const schedule = forecastQueue(
    async (q) => (await client.forecastPlacement(q)).forecast,
    (f) => {
      layer.highlightHomes(f?.kind === "study" ? f.homes : []);
      site.textContent = f
        ? ("estimated" in f && f.estimated ? "≈ " : "") + providers[f.kind](f)
        : "";
    },
    onError,
  );
  return {
    select(entry?: BuildingCatalogEntry) {
      schedule();
      root.hidden = !entry;
      if (!entry) return;
      const model = buildingCardModel(
        {
          assetId: entry.assetId,
          origin: [0, 0],
          size: entry.size,
          auto: false,
          baseHeight: 0,
          rotation: 0,
        },
        strings.buildingCard,
        true,
      );
      title.textContent = model.name + " · " + entry.size.join("×");
      detail.replaceChildren();
      for (const { rows } of model.blocks)
        for (const row of rows) {
          if (row.id === "origin" || row.id === "category") continue;
          const line = document.createElement("span");
          line.textContent = row.label + ": " + row.value;
          detail.append(line);
        }
    },
    schedule,
    reject(code: CommandRejectionCode) {
      schedule();
      site.textContent = rejectionLabel(code, strings);
    },
    dispose() {
      schedule();
      root.remove();
    },
  };
}
