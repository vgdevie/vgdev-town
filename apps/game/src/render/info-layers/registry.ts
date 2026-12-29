/**
 * Registry of information layers: their ways of showing data and palettes. Pure
 * data, also read by the simulation worker.
 */
// spec: 38#список-слоёв

/** How a layer shows its data (spec 38#как-показываются-данные). */
export type InfoLayerMethod = "field" | "buildings" | "columns" | "lines";

export type InfoLayerGroup =
  "city" | "transport" | "services" | "networks" | "environment" | "debug";

/** Colours from the low to the high step. */
export type InfoPalette = readonly [string, string, string, string, string];

/** Quality: good to bad; the lightness drops too, for colour vision deficiency. */
export const QUALITY_PALETTE: InfoPalette = [
  "#1a7f37",
  "#8cc63f",
  "#ffd23f",
  "#f08a24",
  "#a50f15",
];

/** Quantity: light to saturated. */
export const QUANTITY_PALETTE: InfoPalette = [
  "#fde3b0",
  "#f9bd6a",
  "#ee8a32",
  "#c9540f",
  "#7f2704",
];

export interface InfoLayerDefinition {
  id: string;
  group: InfoLayerGroup;
  /** Short symbol until the layer window has its own icons. */
  icon: string;
  title: { en: string; ru: string };
  /** The main way and at most one more. */
  methods:
    readonly [InfoLayerMethod] | readonly [InfoLayerMethod, InfoLayerMethod];
  palette: InfoPalette;
  /** How buildings merged into one far-zoom column combine their values. */
  aggregate: "sum" | "mean";
  /** Provider of the data in the simulation worker. */
  source: "debug";
}

/** A new layer is an entry here and a data provider in the worker. */
export const INFO_LAYERS: readonly InfoLayerDefinition[] = [
  {
    id: "debug-ground",
    group: "debug",
    icon: "▦",
    title: { en: "Debug: field and lines", ru: "Отладка: поле и линии" },
    methods: ["field", "lines"],
    palette: QUALITY_PALETTE,
    aggregate: "mean",
    source: "debug",
  },
  {
    id: "debug-buildings",
    group: "debug",
    icon: "▮",
    title: {
      en: "Debug: buildings and columns",
      ru: "Отладка: здания и столбики",
    },
    methods: ["columns", "buildings"],
    palette: QUANTITY_PALETTE,
    aggregate: "sum",
    source: "debug",
  },
];

export function infoLayer(id: string): InfoLayerDefinition | undefined {
  return INFO_LAYERS.find((layer) => layer.id === id);
}
