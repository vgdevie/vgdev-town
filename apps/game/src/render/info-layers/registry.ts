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

export interface InfoText {
  en: string;
  ru: string;
}

/** A named group of values of a categorical layer; shades go low to high. */
export interface InfoClass {
  label: InfoText;
  colors: readonly string[];
}

export interface InfoLayerDefinition {
  id: string;
  group: InfoLayerGroup;
  /** Short symbol until the layer window has its own icons. */
  icon: string;
  title: InfoText;
  /** The main way and at most one more. */
  methods:
    readonly [InfoLayerMethod] | readonly [InfoLayerMethod, InfoLayerMethod];
  palette: InfoPalette;
  /** How buildings merged into one far-zoom column combine their values. */
  aggregate: "sum" | "mean";
  /** Provider of the data in the simulation worker. */
  source: "debug" | "zones" | "traffic" | "people";
  /** Field values are class codes (1…11), coloured by these instead of steps. */
  categories?: readonly string[];
  /** Legend of a categorical layer; other layers show the palette steps. */
  classes?: readonly InfoClass[];
  /** Ends of the palette in the legend. */
  scale?: { low: InfoText; high: InfoText };
  /** City numbers, in the order of `LayerDataMessage.summary`. */
  stats: readonly { label: InfoText; unit: "" | "%" }[];
}

/** Bit of a zone field value: a building stands on the tile. */
export const ZONE_OCCUPIED_BIT = 128;

/**
 * Colours of the zone codes 1…11 (spec 17): the hue is the type, a darker shade
 * is a higher density. Checked for deuteranopia and protanopia, no light blue.
 */
export const ZONE_COLORS = [
  "#6ceea2",
  "#27a059",
  "#0b6953",
  "#425cce",
  "#011085",
  "#ca7e9e",
  "#752172",
  "#f3dc32",
  "#bc881f",
  "#a50401",
  "#142325",
] as const;

const zoneClass = (
  en: string,
  ru: string,
  from: number,
  to: number,
): InfoClass => ({
  label: { en, ru },
  colors: ZONE_COLORS.slice(from, to),
});

/** Internal field-only subscription for the normal city, not a menu item. */
export const VACANT_ZONES = "vacant-zones";

const accessScale = {
  low: { en: "Close · seats available", ru: "Рядом · есть места" },
  high: { en: "Far / full", ru: "Далеко / мест нет" },
};
const accessStats = [
  { label: { en: "Enrolled", ru: "Учатся" }, unit: "" },
  { label: { en: "Waiting", ru: "В очереди" }, unit: "" },
] as const;
const peopleLayer = {
  methods: ["buildings"],
  aggregate: "mean",
  source: "people",
  group: "city",
  palette: QUANTITY_PALETTE,
} as const;

/** A new layer is an entry here and a data provider in the worker. */
export const INFO_LAYERS: readonly InfoLayerDefinition[] = [
  {
    id: "zones",
    group: "city",
    icon: "▦",
    title: { en: "Zones", ru: "Зоны" },
    methods: ["field", "buildings"],
    palette: QUANTITY_PALETTE,
    aggregate: "mean",
    source: "zones",
    categories: ZONE_COLORS,
    classes: [
      zoneClass("Housing", "Жильё", 0, 3),
      zoneClass("Commerce", "Торговля", 3, 5),
      zoneClass("Offices", "Офисы", 5, 7),
      zoneClass("Industry", "Промышленность", 7, 9),
      zoneClass("Logistics", "Склады", 9, 10),
      zoneClass("Mixed", "Смешанная", 10, 11),
    ],
    stats: [
      { label: { en: "Zoned tiles", ru: "Размечено тайлов" }, unit: "" },
      { label: { en: "Built up", ru: "Застроено" }, unit: "%" },
    ],
  },
  {
    ...peopleLayer,
    id: "satisfaction",
    icon: "☺",
    title: { en: "Satisfaction", ru: "Довольство" },
    palette: QUALITY_PALETTE,
    scale: {
      low: { en: "Happy", ru: "Довольны" },
      high: { en: "Unhappy", ru: "Недовольны" },
    },
    stats: [
      { label: { en: "City average", ru: "В среднем по городу" }, unit: "%" },
    ],
  },
  {
    ...peopleLayer,
    id: "income",
    icon: "¤",
    title: { en: "Income", ru: "Доход" },
    scale: {
      low: { en: "Low", ru: "Низкий" },
      high: { en: "High", ru: "Высокий" },
    },
    stats: [
      { label: { en: "Low income", ru: "Низкий доход" }, unit: "%" },
      { label: { en: "High income", ru: "Высокий доход" }, unit: "%" },
    ],
  },
  {
    ...peopleLayer,
    id: "education",
    icon: "A",
    title: { en: "Residents’ education", ru: "Образование жителей" },
    scale: {
      low: { en: "No schooling", ru: "Без образования" },
      high: { en: "University", ru: "Университет" },
    },
    stats: [
      {
        label: { en: "College or university", ru: "Колледж или университет" },
        unit: "%",
      },
    ],
  },
  {
    id: "traffic",
    group: "transport",
    icon: "≡",
    title: { en: "Traffic", ru: "Пробки" },
    methods: ["lines"],
    palette: QUALITY_PALETTE,
    aggregate: "mean",
    source: "traffic",
    scale: {
      low: { en: "Free", ru: "Свободно" },
      high: { en: "Jam", ru: "Пробка" },
    },
    stats: [
      {
        label: { en: "Speed of free flow", ru: "Скорость от свободной" },
        unit: "%",
      },
      { label: { en: "Jammed sections", ru: "Участков в пробке" }, unit: "" },
    ],
  },
  {
    ...peopleLayer,
    id: "schools",
    group: "services",
    icon: "▤",
    title: { en: "Schools", ru: "Школы" },
    palette: QUALITY_PALETTE,
    scale: accessScale,
    stats: accessStats,
  },
  {
    ...peopleLayer,
    id: "higher-education",
    group: "services",
    icon: "∑",
    title: { en: "Colleges and universities", ru: "Колледжи и университеты" },
    palette: QUALITY_PALETTE,
    scale: accessScale,
    stats: accessStats,
  },
  {
    id: "debug-ground",
    group: "debug",
    icon: "▦",
    title: { en: "Debug: field and lines", ru: "Отладка: поле и линии" },
    methods: ["field", "lines"],
    palette: QUALITY_PALETTE,
    aggregate: "mean",
    source: "debug",
    scale: {
      low: { en: "Low", ru: "Мало" },
      high: { en: "High", ru: "Много" },
    },
    stats: [{ label: { en: "Average", ru: "Среднее" }, unit: "" }],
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
    scale: {
      low: { en: "Low", ru: "Мало" },
      high: { en: "High", ru: "Много" },
    },
    stats: [{ label: { en: "Average", ru: "Среднее" }, unit: "" }],
  },
];

export function infoLayer(id: string): InfoLayerDefinition | undefined {
  return INFO_LAYERS.find((layer) => layer.id === id);
}
