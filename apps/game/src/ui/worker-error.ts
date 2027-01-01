/** workerErrorReason: maps Worker command rejection codes to localized messages. */
import { isCommandRejection, type CommandRejectionCode } from "@vgdev/shared";
import type { SimulationError } from "../bridge/simulation-client";
import type { UI_STRINGS } from "./strings";

type Strings = (typeof UI_STRINGS)[keyof typeof UI_STRINGS];

export function workerErrorReason(
  error: SimulationError,
  strings: Strings,
): string {
  if (isCommandRejection(error.reason))
    return rejectionLabel(error.reason.code, strings);
  return fallbackLabel(error, strings);
}

export function rejectionLabel(code: CommandRejectionCode, strings: Strings) {
  const reasons: Record<CommandRejectionCode, string> = {
    ...strings.roadReasons,
    footprint_occupied: strings.demolishBuildingFirst,
    road_on_footprint: strings.workerErrors.roadOnFootprint,
    water_on_footprint: strings.workerErrors.waterOnFootprint,
    terrace_not_supported: strings.workerErrors.terraceNotSupported,
    unsupported_terrace: strings.workerErrors.unsupportedTerrace,
    chunk_not_loaded: strings.workerErrors.chunkNotLoaded,
    unsupported_buildings_version: strings.workerErrors.buildingsVersion,
    unsupported_props_version: strings.workerErrors.propsVersion,
    unsupported_zones_version: strings.workerErrors.zonesVersion,
    zone_nothing_to_paint: strings.workerErrors.zoneNothingToPaint,
    zone_rect_too_large: strings.workerErrors.zoneRectTooLarge,
    invalid_building: strings.workerErrors.invalidBuilding,
    too_many_buildings: strings.workerErrors.tooManyBuildings,
    too_many_building_types: strings.workerErrors.tooManyBuildingTypes,
    too_many_road_types: strings.workerErrors.tooManyRoadTypes,
    terrain_height_out_of_range: strings.workerErrors.terrainHeightOutOfRange,
    road_height_out_of_range: strings.workerErrors.roadHeightOutOfRange,
    edge_without_wall: strings.workerErrors.edgeWithoutWall,
    template_requires_flat: strings.workerErrors.templateRequiresFlat,
    template_on_water: strings.workerErrors.templateOnWater,
    intersection_requires_flat: strings.workerErrors.intersectionRequiresFlat,
    debug_area_too_large: strings.workerErrors.debugAreaTooLarge,
    invalid_marker: strings.workerErrors.invalidMarker,
    too_many_markers: strings.workerErrors.tooManyMarkers,
    regional_locked: strings.workerErrors.regionalLocked,
    demolish_regional_gate: strings.workerErrors.regionalGate,
    demolish_area_too_large: strings.workerErrors.demolishAreaTooLarge,
    demolish_last_connection: strings.workerErrors.demolishLastConnection,
    not_an_intersection: strings.workerErrors.notAnIntersection,
    not_implemented: strings.toolComingSoon,
  };
  return reasons[code];
}
function fallbackLabel(error: SimulationError, strings: Strings) {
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
