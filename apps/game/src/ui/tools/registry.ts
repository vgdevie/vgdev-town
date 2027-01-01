/** TOOL_REGISTRY: build tool categories, tools and toggles with ids, including building tools. */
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
  | "zonesTitle"
  | "zoneLogistics"
  | "zoneMixed"
  | "zoneResidentialLow"
  | "zoneResidentialMedium"
  | "zoneResidentialHigh"
  | "zoneCommercialLow"
  | "zoneCommercialHigh"
  | "zoneOfficeLow"
  | "zoneOfficeHigh"
  | "zoneIndustrialLow"
  | "zoneIndustrialHigh"
  | FolderId
  | "zoneModeLabel"
  | "zoneModeZones"
  | "zoneModeManual"
  | "buildToolRoadGraph";

type FolderId = keyof typeof import("../strings").UI_STRINGS.en.toolFolders;
type ToolCategoryId = "roads" | "terrain" | "debug" | "zones" | FolderId;
function folder<
  const Id extends FolderId,
  const Parent extends ToolCategoryId | null,
>(id: Id, parent: Parent, icon: IconName) {
  return { id, parent, icon, labelKey: id, kind: "category" } as const;
}
const buildingFolders: ReadonlyMap<string, FolderId> = new Map(
  Object.entries({
    "utility/power": "power",
    "utility/water": "waterSupply",
    "utility/sewage": "sewage",
    "utility/waste": "waste",
    "civic/health": "health",
    "civic/fire": "fire",
    "civic/police": "police",
    "leisure/parks": "parks",
    "leisure/sport": "sport",
    "leisure/culture": "culture",
    "leisure/religion": "religion",
    "decor/objects": "objects",
    "decor/landmarks": "landmarks",
    special: "special",
  } as const),
);
export function buildingFolder(category?: string) {
  if (category?.startsWith("civic/education/")) return "education";
  return buildingFolders.get(category ?? "");
}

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
    id: "zones",
    parent: null,
    icon: "zones",
    labelKey: "zonesTitle",
    kind: "category",
  },
  folder("transport", null, "bus"),
  folder("buses", "transport", "bus"),
  folder("rail", "transport", "rail"),
  folder("airport", "transport", "plane"),
  folder("port", "transport", "ship"),
  folder("utility", null, "power"),
  folder("power", "utility", "power"),
  folder("waterSupply", "utility", "water"),
  folder("sewage", "utility", "pipe"),
  folder("waste", "utility", "trash"),
  folder("civic", null, "building"),
  folder("education", "civic", "education"),
  folder("health", "civic", "health"),
  folder("fire", "civic", "fire"),
  folder("police", "civic", "shield"),
  folder("leisure", null, "sport"),
  folder("parks", "leisure", "tree"),
  folder("sport", "leisure", "sport"),
  folder("culture", "leisure", "culture"),
  folder("religion", "leisure", "church"),
  folder("nature", null, "tree"),
  folder("decor", null, "star"),
  folder("objects", "decor", "dice"),
  folder("landmarks", "decor", "culture"),
  {
    id: "terrain",
    parent: "nature",
    icon: "terrain",
    labelKey: "terrainTitle",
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
    parent: "nature",
    icon: "water",
    labelKey: "buildToolWater",
    kind: "tool",
  },
  {
    id: "zone-residential-low",
    parent: "zones",
    icon: "building",
    labelKey: "zoneResidentialLow",
    kind: "tool",
  },
  {
    id: "zone-residential-medium",
    parent: "zones",
    icon: "building",
    labelKey: "zoneResidentialMedium",
    kind: "tool",
  },
  {
    id: "zone-residential-high",
    parent: "zones",
    icon: "building",
    labelKey: "zoneResidentialHigh",
    kind: "tool",
  },
  {
    id: "zone-commercial-low",
    parent: "zones",
    icon: "building",
    labelKey: "zoneCommercialLow",
    kind: "tool",
  },
  {
    id: "zone-commercial-high",
    parent: "zones",
    icon: "building",
    labelKey: "zoneCommercialHigh",
    kind: "tool",
  },
  {
    id: "zone-office-low",
    parent: "zones",
    icon: "building",
    labelKey: "zoneOfficeLow",
    kind: "tool",
  },
  {
    id: "zone-office-high",
    parent: "zones",
    icon: "building",
    labelKey: "zoneOfficeHigh",
    kind: "tool",
  },
  {
    id: "zone-industrial-low",
    parent: "zones",
    icon: "building",
    labelKey: "zoneIndustrialLow",
    kind: "tool",
  },
  {
    id: "zone-industrial-high",
    parent: "zones",
    icon: "building",
    labelKey: "zoneIndustrialHigh",
    kind: "tool",
  },
  {
    id: "zone-logistics",
    parent: "zones",
    icon: "building",
    labelKey: "zoneLogistics",
    kind: "tool",
  },
  {
    id: "zone-mixed",
    parent: "zones",
    icon: "building",
    labelKey: "zoneMixed",
    kind: "tool",
  },
  folder("special", "zones", "warehouse"),
  folder("plants", "nature", "leaf"),
  folder("surfaces", "nature", "layers"),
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
