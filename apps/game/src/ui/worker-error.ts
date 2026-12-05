import { ROAD_PREVIEW_REASON_CODES } from "@vgdev/shared";
import type { SimulationError } from "../bridge/simulation-client";
import type { UI_STRINGS } from "./strings";

type Strings = (typeof UI_STRINGS)[keyof typeof UI_STRINGS];

export function workerErrorReason(
  error: SimulationError,
  strings: Strings,
): string {
  if (error.code === "WORKER_COMMAND_FAILED") {
    const reasonCode = /road build rejected: ([a-z_]+) at /.exec(
      error.message,
    )?.[1];
    const roadReason = ROAD_PREVIEW_REASON_CODES.find(
      (code) => code === reasonCode,
    );
    if (roadReason) return strings.roadReasons[roadReason];
  }

  const known: Partial<Record<SimulationError["code"], string>> = {
    CHUNK_OUTSIDE_WORLD: strings.roadReasons.outside_world,
    outside_world: strings.roadReasons.outside_world,
    footprint_occupied: strings.roadReasons.footprint_occupied,
    road_on_footprint: strings.workerErrors.roadOnFootprint,
    water_on_footprint: strings.workerErrors.waterOnFootprint,
    terrace_not_supported: strings.workerErrors.terraceNotSupported,
    unsupported_terrace: strings.workerErrors.unsupportedTerrace,
    chunk_not_loaded: strings.workerErrors.chunkNotLoaded,
    unsupported_buildings_version: strings.workerErrors.buildingsVersion,
    not_implemented: strings.toolComingSoon,
  };
  return known[error.code] ?? error.message;
}
