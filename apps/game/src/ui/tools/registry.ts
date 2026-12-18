import type { RoadProfileId } from "@vgdev/shared";
import type { IconName } from "../icons";

export type ToolLabelKey =
  | RoadProfileId
  | "roadsTitle"
  | "terrainTitle"
  | "demolishTitle"
  | "eyedropperTitle"
  | "debugTitle"
  | "toolRaise"
  | "buildToolLower"
  | "toolSmooth"
  | "buildToolWater"
  | "debugHome"
  | "debugWork"
  | "debugShop"
  | "debugWarehouse"
  | "debugRemoveMarker"
  | "debugMarkerSize"
  | "debugMarkerSizeDecrease"
  | "debugMarkerSizeIncrease"
  | "debugMarkerSizeMinimum"
  | "debugMarkerSizeMaximum"
  | "debugWallType"
  | "debugWallAuto"
  | "debugWallRetaining"
  | "debugWallCliff"
  | "debugWallQuay"
  | "debugWallTypePrevious"
  | "debugWallTypeNext"
  | "debugTrafficBench"
  | "debugTrafficBenchSize"
  | "debugTrafficBenchVehicles"
  | "debugTrafficBenchSeed"
  | "buildingsTitle"
  | "buildToolRoadGraph";

type ToolCategoryId = "roads" | "terrain" | "buildings" | "debug";

interface ToolDefinition {
  id: string;
  parent: ToolCategoryId | null;
  icon: IconName;
  labelKey: ToolLabelKey;
  kind: "category" | "tool" | "toggle";
}

export const TOOL_REGISTRY = [
  {
    id: "roads",
    parent: null,
    icon: "road",
    labelKey: "roadsTitle",
    kind: "category",
  },
  {
    id: "terrain",
    parent: null,
    icon: "terrain",
    labelKey: "terrainTitle",
    kind: "category",
  },
  {
    id: "buildings",
    parent: null,
    icon: "building",
    labelKey: "buildingsTitle",
    kind: "category",
  },
  {
    id: "demolish",
    parent: null,
    icon: "demolish",
    labelKey: "demolishTitle",
    kind: "tool",
  },
  {
    id: "eyedropper",
    parent: null,
    icon: "eyedropper",
    labelKey: "eyedropperTitle",
    kind: "tool",
  },
  {
    id: "debug",
    parent: null,
    icon: "debug",
    labelKey: "debugTitle",
    kind: "category",
  },
  {
    id: "dirt",
    parent: "roads",
    icon: "dirt-road",
    labelKey: "dirt",
    kind: "tool",
  },
  {
    id: "street",
    parent: "roads",
    icon: "street-road",
    labelKey: "street",
    kind: "tool",
  },
  {
    id: "street_oneway",
    parent: "roads",
    icon: "street-oneway",
    labelKey: "street_oneway",
    kind: "tool",
  },
  {
    id: "regional",
    parent: "roads",
    icon: "regional-road",
    labelKey: "regional",
    kind: "tool",
  },
  {
    id: "transit",
    parent: "roads",
    icon: "transit-road",
    labelKey: "transit",
    kind: "tool",
  },
  {
    id: "transit_oneway",
    parent: "roads",
    icon: "transit-oneway",
    labelKey: "transit_oneway",
    kind: "tool",
  },
  {
    id: "highway",
    parent: "roads",
    icon: "highway",
    labelKey: "highway",
    kind: "tool",
  },
  { id: "ramp", parent: "roads", icon: "ramp", labelKey: "ramp", kind: "tool" },
  {
    id: "raise",
    parent: "terrain",
    icon: "raise",
    labelKey: "toolRaise",
    kind: "tool",
  },
  {
    id: "lower",
    parent: "terrain",
    icon: "lower",
    labelKey: "buildToolLower",
    kind: "tool",
  },
  {
    id: "smooth",
    parent: "terrain",
    icon: "smooth",
    labelKey: "toolSmooth",
    kind: "tool",
  },
  {
    id: "water",
    parent: "terrain",
    icon: "water",
    labelKey: "buildToolWater",
    kind: "tool",
  },
  {
    id: "home",
    parent: "debug",
    icon: "home",
    labelKey: "debugHome",
    kind: "tool",
  },
  {
    id: "work",
    parent: "debug",
    icon: "work",
    labelKey: "debugWork",
    kind: "tool",
  },
  {
    id: "shop",
    parent: "debug",
    icon: "shop",
    labelKey: "debugShop",
    kind: "tool",
  },
  {
    id: "warehouse",
    parent: "debug",
    icon: "warehouse",
    labelKey: "debugWarehouse",
    kind: "tool",
  },
  {
    id: "remove-marker",
    parent: "debug",
    icon: "remove-marker",
    labelKey: "debugRemoveMarker",
    kind: "tool",
  },
  {
    id: "wall",
    parent: "debug",
    icon: "wall",
    labelKey: "debugWallType",
    kind: "tool",
  },
  {
    id: "traffic-bench",
    parent: "debug",
    icon: "graph",
    labelKey: "debugTrafficBench",
    kind: "tool",
  },
  {
    id: "road-graph",
    parent: "debug",
    icon: "graph",
    labelKey: "buildToolRoadGraph",
    kind: "toggle",
  },
] as const satisfies readonly ToolDefinition[];

type RegistryEntry = (typeof TOOL_REGISTRY)[number];

export type CategoryId = Extract<RegistryEntry, { kind: "category" }>["id"];
export type ToggleId = Extract<RegistryEntry, { kind: "toggle" }>["id"];
/** Tools generated from the approved building catalog: `building:<assetId>`. */
export type BuildingToolId = `building:${string}`;
export type ActiveToolId =
  | Extract<RegistryEntry, { kind: "tool" }>["id"]
  | "flatten"
  | "erase"
  | BuildingToolId;

export function buildingToolId(assetId: string): BuildingToolId {
  return `building:${assetId}`;
}

export function buildingAssetId(
  tool: ActiveToolId | null | undefined,
): string | undefined {
  return typeof tool === "string" && tool.startsWith("building:")
    ? tool.slice("building:".length)
    : undefined;
}
